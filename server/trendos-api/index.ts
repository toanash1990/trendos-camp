// Trendos Camp Management — server function "trendos-api"  (app v6.12)
// Keeps the AI keys and the WhatsApp token on the server, never in the app.
// Only signed-in, active Trendos users can call it.
//
// Secrets (Supabase cloud: Edge Functions → Secrets · own server: the .env file):
//   AI_PROVIDER         vertex | gemini | anthropic   (optional — picked from the keys below when empty)
//     vertex:    GCP_PROJECT (Google Cloud project id), GCP_LOCATION (default me-central2 = Dammam),
//                GEMINI_MODEL (e.g. gemini-3.5-flash-lite; optional — otherwise the model set in the app), GCP_SA_KEY only when not running on the Google Cloud server
//     gemini:    GEMINI_API_KEY (Google AI Studio), GEMINI_MODEL (optional)
//     anthropic: ANTHROPIC_API_KEY (Claude)
//   AI_DAILY_LIMIT      optional, AI requests per person per day (default 200, 0 = no limit)
//   WA_TOKEN            optional, WhatsApp Business permanent access token
//   WA_PHONE_ID         optional, WhatsApp Business phone number ID
//   WA_API_VERSION      optional, Graph API version (default v26.0)
// Built in (no setup): SUPABASE_URL and the project's service key (SUPABASE_SERVICE_ROLE_KEY or
// SUPABASE_SECRET_KEYS) — used only for the administrator actions on users (create, set password, confirm email).

// ── Gemini helpers (same as gemini.ts, included here so this one file is all you paste) ──
// Trendos — Gemini adapter for the server function "trendos-api".
// The app sends AI requests in Claude's message format (messages, system, tools, tool_choice) and
// reads replies in that format (content blocks text / tool_use, stop_reason). This file translates both
// ways so the same app works with Google Gemini — on Vertex AI in the Dammam region (data stays in
// Saudi Arabia) or with a Google AI Studio key.

type Block = Record<string, any>;
type Msg = { role: string; content: string | Block[] };

const SCHEMA_KEYS = new Set(['type', 'description', 'properties', 'required', 'items', 'enum', 'format', 'nullable', 'minItems', 'maxItems', 'minimum', 'maximum']);

// Claude tool schemas are JSON Schema; Gemini takes an OpenAPI-style subset with upper-case types.
function toGeminiSchema(s: any): any {
  if (!s || typeof s !== 'object') return undefined;
  const out: any = {};
  for (const [k, v] of Object.entries(s)) {
    if (!SCHEMA_KEYS.has(k)) continue;
    if (k === 'type') {
      const t = Array.isArray(v) ? v.find((x) => x !== 'null') : v;
      if (Array.isArray(v) && v.includes('null')) out.nullable = true;
      out.type = String(t || 'string').toUpperCase();
    } else if (k === 'properties') {
      const props: any = {};
      for (const [pk, pv] of Object.entries(v as any)) { const c = toGeminiSchema(pv); if (c) props[pk] = c; }
      if (Object.keys(props).length) out.properties = props;
    } else if (k === 'items') {
      const c = toGeminiSchema(v); if (c) out.items = c;
    } else if (k === 'enum') {
      out.enum = (v as any[]).map(String);
    } else if (k === 'format') {
      if (v === 'date-time' || v === 'enum') out.format = v;
    } else out[k] = v;
  }
  if (out.type === 'OBJECT' && !out.properties) return { type: 'OBJECT', properties: { _: { type: 'STRING', description: 'not used' } } };
  if (out.required && out.properties) out.required = (out.required as string[]).filter((r) => r in out.properties);
  if (out.required && !out.required.length) delete out.required;
  return out;
}

function toGeminiRequest(p: any): any {
  const names: Record<string, string> = {};
  for (const m of (p.messages || []) as Msg[]) if (Array.isArray(m.content)) for (const b of m.content) if (b && b.type === 'tool_use') names[b.id] = b.name;
  const contents: any[] = [];
  for (const m of (p.messages || []) as Msg[]) {
    const role = m.role === 'assistant' ? 'model' : 'user';
    const parts: any[] = [];
    const blocks: Block[] = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : (m.content || []);
    for (const b of blocks) {
      if (!b) continue;
      if (b.type === 'text') { if (b.text) parts.push(b._sig ? { text: b.text, thoughtSignature: b._sig } : { text: b.text }); }
      else if (b.type === 'image' && b.source && b.source.type === 'base64') parts.push({ inlineData: { mimeType: b.source.media_type || 'image/jpeg', data: b.source.data } });
      else if (b.type === 'document' && b.source && b.source.type === 'base64') parts.push({ inlineData: { mimeType: b.source.media_type || 'application/pdf', data: b.source.data } });
      else if (b.type === 'tool_use') { const fc: any = { functionCall: { name: b.name, args: b.input || {} } }; if (b._sig) fc.thoughtSignature = b._sig; parts.push(fc); }
      else if (b.type === 'tool_result') {
        const raw = typeof b.content === 'string' ? b.content : Array.isArray(b.content) ? b.content.map((c: any) => c && c.text || '').join('\n') : JSON.stringify(b.content ?? '');
        let response: any; try { const j = JSON.parse(raw); response = j && typeof j === 'object' && !Array.isArray(j) ? j : { result: j }; } catch (_) { response = { result: raw }; }
        parts.push({ functionResponse: { name: names[b.tool_use_id] || 'tool', response } });
      }
    }
    if (!parts.length) continue;
    const last = contents[contents.length - 1];
    if (last && last.role === role) last.parts.push(...parts); else contents.push({ role, parts });
  }
  const req: any = {
    contents,
    // thinking models count their reasoning against the output limit, so leave room for it
    generationConfig: { maxOutputTokens: Math.min(Math.max((Number(p.max_tokens) || 1024) * 4, 2048), 16384), temperature: 0.2 },
  };
  if (typeof p.system === 'string' && p.system) req.systemInstruction = { parts: [{ text: p.system.slice(0, 20000) }] };
  if (Array.isArray(p.tools) && p.tools.length) {
    req.tools = [{ functionDeclarations: p.tools.slice(0, 20).filter((t: any) => t && t.name).map((t: any) => {
      const d: any = { name: String(t.name), description: String(t.description || t.name) };
      const params = toGeminiSchema(t.input_schema);
      if (params && !(params.properties && params.properties._ && Object.keys(params.properties).length === 1)) d.parameters = params;
      return d;
    }) }];
    const tc = p.tool_choice || {};
    if (tc.type === 'tool' && tc.name) req.toolConfig = { functionCallingConfig: { mode: 'ANY', allowedFunctionNames: [String(tc.name)] } };
    else if (tc.type === 'any') req.toolConfig = { functionCallingConfig: { mode: 'ANY' } };
    else if (tc.type === 'none') req.toolConfig = { functionCallingConfig: { mode: 'NONE' } };
  }
  return req;
}

let n = 0;
function fromGeminiResponse(j: any, model: string): any {
  const c = j && j.candidates && j.candidates[0];
  if (!c) {
    const why = j && j.promptFeedback && j.promptFeedback.blockReason;
    throw new Error(why ? `Gemini refused the request (${why}).` : 'Gemini returned no answer.');
  }
  const content: Block[] = [];
  for (const part of (c.content && c.content.parts) || []) {
    if (part.thought) continue;
    if (part.functionCall) content.push({ type: 'tool_use', id: `toolu_g${Date.now().toString(36)}${(n++).toString(36)}`, name: part.functionCall.name, input: part.functionCall.args || {}, ...(part.thoughtSignature ? { _sig: part.thoughtSignature } : {}) });
    else if (typeof part.text === 'string' && part.text) content.push({ type: 'text', text: part.text, ...(part.thoughtSignature ? { _sig: part.thoughtSignature } : {}) });
  }
  const hasTool = content.some((b) => b.type === 'tool_use');
  if (!content.length && c.finishReason && c.finishReason !== 'STOP') throw new Error(`Gemini stopped without an answer (${c.finishReason}).`);
  const u = j.usageMetadata || {};
  return {
    id: j.responseId || 'gemini', type: 'message', role: 'assistant', model, content,
    stop_reason: hasTool ? 'tool_use' : c.finishReason === 'MAX_TOKENS' ? 'max_tokens' : 'end_turn',
    usage: { input_tokens: u.promptTokenCount || 0, output_tokens: (u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0) },
  };
}

// ── Google access token for Vertex AI ──
// On the Google Cloud server the token comes from the server's own service account (no key file).
// Elsewhere, put a service-account JSON key in GCP_SA_KEY.
const cache: Record<string, { token: string; exp: number }> = {};
const b64url = (b: ArrayBuffer | Uint8Array | string): string => {
  const bytes = typeof b === 'string' ? new TextEncoder().encode(b) : b instanceof Uint8Array ? b : new Uint8Array(b);
  let s = ''; for (const x of bytes) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
async function googleToken(saKeyJson: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const ck = saKeyJson ? 'sa:' + saKeyJson.length + ':' + saKeyJson.slice(-48) : 'server';
  const hit = cache[ck]; if (hit && hit.exp - 120 > now) return hit.token;
  if (saKeyJson) {
    let sa: any; try { sa = JSON.parse(saKeyJson); } catch (_) { throw new Error('GCP_SA_KEY is not valid JSON (paste the whole key file).'); }
    const head = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const claim = b64url(JSON.stringify({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/cloud-platform', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 }));
    const pem = String(sa.private_key).replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
    const der = Uint8Array.from(atob(pem), (ch) => ch.charCodeAt(0));
    const key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
    const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(`${head}.${claim}`));
    const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${head}.${claim}.${b64url(sig)}` }) });
    const j: any = await r.json().catch(() => ({}));
    if (!r.ok || !j.access_token) throw new Error('Google sign-in for AI failed: ' + (j.error_description || j.error || r.status));
    cache[ck] = { token: j.access_token, exp: now + (Number(j.expires_in) || 3600) };
    return j.access_token;
  }
  const r = await fetch('http://169.254.169.254/computeMetadata/v1/instance/service-accounts/default/token', { headers: { 'Metadata-Flavor': 'Google' } }).catch(() => null);
  if (!r || !r.ok) throw new Error('No Google credentials for AI: run on the Google Cloud server with the AI service account, or set GCP_SA_KEY.');
  const j: any = await r.json();
  cache[ck] = { token: j.access_token, exp: now + (Number(j.expires_in) || 3000) };
  return j.access_token;
}

type GeminiCfg = { provider: 'vertex' | 'gemini'; model: string; project?: string; location?: string; apiKey?: string; saKey?: string };
async function callGemini(cfg: GeminiCfg, payload: any): Promise<{ status: number; body: any }> {
  const req = toGeminiRequest(payload);
  let url: string; const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (cfg.provider === 'vertex') {
    const loc = cfg.location || 'me-central2';
    const host = loc === 'global' ? 'aiplatform.googleapis.com' : `${loc}-aiplatform.googleapis.com`;
    url = `https://${host}/v1/projects/${encodeURIComponent(cfg.project || '')}/locations/${loc}/publishers/google/models/${encodeURIComponent(cfg.model)}:generateContent`;
    headers.Authorization = `Bearer ${await googleToken(cfg.saKey || '')}`;
  } else {
    url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cfg.model)}:generateContent`;
    headers['x-goog-api-key'] = cfg.apiKey || '';
  }
  const r = await fetch(url, { method: 'POST', headers, body: JSON.stringify(req) });
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok) {
    const m = (j && j.error && (j.error.message || j.error.status)) || `Gemini request failed (${r.status})`;
    return { status: r.status === 429 ? 429 : 502, body: { error: String(m) } };
  }
  try { return { status: 200, body: fromGeminiResponse(j, cfg.model) }; }
  catch (e) { return { status: 502, body: { error: (e as Error).message } }; }
}

// ── end of Gemini helpers ──


const CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
const env = (k: string): string => (Deno.env.get(k) || '').trim();
function aiProvider(): 'vertex' | 'gemini' | 'anthropic' | '' {
  const p = env('AI_PROVIDER').toLowerCase();
  if (p === 'vertex' || p === 'gemini' || p === 'anthropic') return p;
  if (env('GCP_PROJECT')) return 'vertex';
  if (env('GEMINI_API_KEY')) return 'gemini';
  if (env('ANTHROPIC_API_KEY')) return 'anthropic';
  return '';
}
function aiReady(): boolean {
  const p = aiProvider();
  return p === 'vertex' ? !!env('GCP_PROJECT') : p === 'gemini' ? !!env('GEMINI_API_KEY') : p === 'anthropic' ? !!env('ANTHROPIC_API_KEY') : false;
}
const MASTER_EMAIL = 'toanash@gmail.com';
function serviceKey(): string {
  const legacy = env('SUPABASE_SERVICE_ROLE_KEY');
  if (legacy) return legacy;
  try { const all = JSON.parse(env('SUPABASE_SECRET_KEYS') || '{}'); return all.default || Object.values(all)[0] as string || ''; } catch (_) { return ''; }
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'Use POST' }, 405);
  try {
    const auth = req.headers.get('Authorization') || '';
    const apikey = req.headers.get('apikey') || env('SUPABASE_ANON_KEY');
    if (!auth.startsWith('Bearer ')) return json({ error: 'Sign in first' }, 401);
    const base = env('SUPABASE_URL');
    const rest = (path: string, init: RequestInit = {}): Promise<Response> =>
      fetch(base + path, { ...init, headers: { apikey, Authorization: auth, 'Content-Type': 'application/json', ...(init.headers || {}) } });
    const rpc = async (fn: string, args: Record<string, unknown> = {}): Promise<any> => {
      const r = await rest('/rest/v1/rpc/' + fn, { method: 'POST', body: JSON.stringify(args) });
      if (!r.ok) throw new Error(`${fn} failed (${r.status}) — has supabase-upgrade-v6.sql been run?`);
      return r.json();
    };

    // who is calling?
    const ur = await rest('/auth/v1/user');
    if (!ur.ok) return json({ error: 'Your session has expired. Sign in again.' }, 401);
    const user: any = await ur.json();
    const pr = await rest(`/rest/v1/trendos_users?id=eq.${encodeURIComponent(user.id)}&select=role,active,email`);
    const prof: any = pr.ok ? (await pr.json())[0] : null;
    if (!prof || !prof.active) return json({ error: 'Your account is not active.' }, 403);

    const body: any = await req.json().catch(() => ({}));
    const aiLimit = Number(env('AI_DAILY_LIMIT') || 200);

    switch (body.action) {
      case 'status': {
        let aiToday = 0;
        try { aiToday = await rpc('trendos_ai_today'); } catch (_) { /* table not created yet */ }
        const aiModel = aiProvider() === 'anthropic' ? '' : (env('GEMINI_MODEL') || 'set in the app (default gemini-3.5-flash-lite)');
        return json({ ai: aiReady(), aiProvider: aiProvider(), aiModel, whatsapp: !!(env('WA_TOKEN') && env('WA_PHONE_ID')), users: !!serviceKey(), aiToday, aiLimit });
      }

      case 'ai': {
        const provider = aiProvider();
        if (!aiReady()) return json({ error: 'AI is not set up yet: add GCP_PROJECT (Gemini on Google Cloud), GEMINI_API_KEY or ANTHROPIC_API_KEY to the server secrets.' }, 400);
        const p: any = body.payload || {};
        if (provider === 'anthropic' && (typeof p.model !== 'string' || !/^claude-[a-z0-9.\-]+$/.test(p.model))) return json({ error: 'Unknown AI model name.' }, 400);
        if (!Array.isArray(p.messages) || !p.messages.length) return json({ error: 'Nothing to send.' }, 400);
        const request: Record<string, unknown> = { model: p.model, max_tokens: Math.min(Math.max(Number(p.max_tokens) || 1024, 1), 4000), messages: p.messages };
        if (typeof p.system === 'string') request.system = p.system.slice(0, 20000);
        if (Array.isArray(p.tools)) request.tools = p.tools.slice(0, 20);
        if (p.tool_choice && typeof p.tool_choice === 'object') request.tool_choice = p.tool_choice;
        if (JSON.stringify(request).length > 3_000_000) return json({ error: 'The request is too large (photo too big?).' }, 413);
        const n = await rpc('trendos_ai_tick');
        if (aiLimit > 0 && n > aiLimit) return json({ error: `Daily AI limit reached (${aiLimit} requests per person). It resets tomorrow.` }, 429);
        if (provider !== 'anthropic') {
          // the GEMINI_MODEL secret wins; otherwise the Gemini model typed in the app; otherwise the default
          const model = env('GEMINI_MODEL') || (typeof p.model === 'string' && /^gemini-[a-z0-9.\-]+$/.test(p.model) ? p.model : '') || 'gemini-3.5-flash-lite';
          if (!/^[a-z0-9.\-]+$/.test(model)) return json({ error: 'GEMINI_MODEL is not a valid model name.' }, 500);
          const g = await callGemini({ provider: provider as 'vertex' | 'gemini', model, project: env('GCP_PROJECT'), location: env('GCP_LOCATION') || 'me-central2', apiKey: env('GEMINI_API_KEY'), saKey: env('GCP_SA_KEY') }, request);
          return json(g.body, g.status);
        }
        const r = await fetch('https://api.anthropic.com/v1/messages', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-api-key': env('ANTHROPIC_API_KEY'), 'anthropic-version': '2023-06-01' },
          body: JSON.stringify(request),
        });
        const j: any = await r.json().catch(() => ({}));
        if (!r.ok) return json({ error: (j && j.error && j.error.message) || `AI request failed (${r.status})` }, r.status === 429 ? 429 : 502);
        return json(j);
      }

      case 'whatsapp': {
        const token = env('WA_TOKEN'), phoneId = env('WA_PHONE_ID');
        if (!token || !phoneId) return json({ error: 'WhatsApp is not set up yet: add the WA_TOKEN and WA_PHONE_ID secrets.' }, 400);
        if ((await rpc('trendos_can_edit', { p_collection: 'residents' })) !== true) return json({ error: 'Your role cannot send messages.' }, 403);
        const to = String(body.to || '').replace(/\D/g, '');
        if (!/^\d{8,15}$/.test(to)) return json({ error: 'Invalid phone number.' }, 400);
        const template = String(body.template || '');
        if (!/^[a-z0-9_]{1,512}$/.test(template)) return json({ error: 'Invalid template name.' }, 400);
        const lang = /^[a-z]{2}(_[A-Z]{2})?$/.test(String(body.lang || '')) ? String(body.lang) : 'en';
        const params = (Array.isArray(body.params) ? body.params : []).slice(0, 10)
          .map((x: unknown) => ({ type: 'text', text: (String(x ?? '').replace(/[\n\t]+/g, ' ').slice(0, 1000)) || '-' }));
        const r = await fetch(`https://graph.facebook.com/${env('WA_API_VERSION') || 'v26.0'}/${phoneId}/messages`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'template',
            template: { name: template, language: { code: lang }, components: params.length ? [{ type: 'body', parameters: params }] : [] },
          }),
        });
        const j: any = await r.json().catch(() => ({}));
        if (!r.ok) return json({ error: (j && j.error && j.error.message) || `WhatsApp failed (${r.status})` }, 502);
        return json({ id: (j.messages && j.messages[0] && j.messages[0].id) || '' });
      }

      case 'users.create':
      case 'users.setPassword':
      case 'users.confirm': {
        const isMaster = String(user.email || '').toLowerCase() === MASTER_EMAIL;
        if (prof.role !== 'admin' && !isMaster) return json({ error: 'Only administrators can do this.' }, 403);
        const key = serviceKey();
        if (!key) return json({ error: 'The service key is not available to the server function.' }, 500);
        const admin = (path: string, method: string, payload: unknown): Promise<Response> => fetch(base + '/auth/v1/admin' + path, {
          method,
          headers: { apikey: key, 'Content-Type': 'application/json', ...(key.startsWith('sb_secret_') ? {} : { Authorization: `Bearer ${key}` }) },
          body: JSON.stringify(payload),
        });
        // audit log entry, recorded as the administrator who asked (needs supabase-upgrade-v6-4.sql; skipped before that)
        const audit = async (action: string, label: string, detail: Record<string, unknown> = {}): Promise<void> => {
          try { await rest('/rest/v1/rpc/trendos_log', { method: 'POST', body: JSON.stringify({ p_action: action, p_label: label, p_detail: detail }) }); } catch (_) { /* not critical */ }
        };
        const mustChange = body.mustChange === true;
        const fail = async (r: Response, what: string): Promise<Response> => {
          const j: any = await r.json().catch(() => ({}));
          const m = String(j.msg || j.message || j.error_description || j.error || r.status);
          return json({ error: /already been registered|already exists|email_exists/i.test(m) ? 'That email already has an account.' : /weak|password/i.test(m) && r.status === 422 ? 'Password not accepted: ' + m : `${what} failed: ${m}` }, r.status >= 500 ? 502 : 400);
        };
        if (body.action === 'users.create') {
          const email = String(body.email || '').trim().toLowerCase();
          const password = String(body.password || '');
          if (!/^\S+@\S+\.\S+$/.test(email)) return json({ error: 'Invalid email address.' }, 400);
          if (password.length < 8) return json({ error: 'Password must be at least 8 characters.' }, 400);
          const r = await admin('/users', 'POST', { email, password, email_confirm: true, user_metadata: { name: String(body.name || ''), username: String(body.username || '').toLowerCase(), must_change_password: mustChange } });
          if (!r.ok) return fail(r, 'Creating the user');
          const j: any = await r.json();
          await audit('login-created', email, { username: String(body.username || '').toLowerCase(), mustChange });
          return json({ id: j.id || (j.user && j.user.id) });
        }
        const id = String(body.id || '');
        if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ error: 'Invalid user.' }, 400);
        const tr = await rest(`/rest/v1/trendos_users?id=eq.${id}&select=email,username`);
        const target: any = tr.ok ? (await tr.json())[0] : null;
        if (!target) return json({ error: 'User not found.' }, 404);
        if (String(target.email || '').toLowerCase() === MASTER_EMAIL && !isMaster) return json({ error: 'Only the master administrator can change this account.' }, 403);
        if (body.action === 'users.setPassword') {
          const password = String(body.password || '');
          if (password.length < 8) return json({ error: 'Password must be at least 8 characters.' }, 400);
          const r = await admin('/users/' + id, 'PUT', { password, email_confirm: true, user_metadata: { must_change_password: mustChange } });
          if (!r.ok) return fail(r, 'Setting the password');
          await audit('password-set', target.username || target.email, { email: target.email, mustChange });
          return json({ ok: true });
        }
        const r = await admin('/users/' + id, 'PUT', { email_confirm: true });
        if (!r.ok) return fail(r, 'Confirming the email');
        await audit('email-confirmed', target.username || target.email, { email: target.email });
        return json({ ok: true });
      }

      default:
        return json({ error: 'Unknown action' }, 400);
    }
  } catch (e) {
    return json({ error: String((e as Error)?.message || e) }, 500);
  }
});
