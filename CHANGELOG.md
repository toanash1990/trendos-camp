# Trendos — version history

Newest first. Each version has a matching Release (tag) in GitHub, e.g. `v6.8.0`.
"Database" tells you which script to run in Supabase → SQL Editor **before** publishing the new site.

## v6.12.1 — 1 Dec 2026
- AI settings: "Test the server function" now says what is really wrong — an old server function, a missing GEMINI_API_KEY, or a model name that does not match the AI provider — and shows the provider and model when ready.
- Server function `trendos-api`: uses the Gemini model typed in the app when the GEMINI_MODEL secret is not set; default model is now gemini-3.5-flash-lite (new Google accounts cannot use gemini-2.5). **Redeploy the function.**
- **Database:** no change.

## v6.12.0 — 29 Nov 2026
- **Room move rule:** moving to a room of the **same type** is a move — mandays and invoices do not change. Moving to a **different type** is recorded as a check-out from the old room and a check-in to the new one, billed at the new type from the move date (the move day is billed once). Shown on Movement In / Out as a check-out and a check-in, and listed with the room moves. Can be undone.
- **Sub-lease booked · agreed · occupied:** each sub-lease contract now records rooms/beds booked from the provider and rooms/beds agreed with the customer. The Sub-Lease screen (today or month so far) and the Mandays Report show booked, agreed and occupied side by side, with warnings when agreed or occupied rooms are more than booked, or more rooms are set up than booked.
- **Profit by place (Management):** revenue, rent, profit after rent, margin and occupancy for the own camp and each sub-lease contract, plus catering.
- **Database:** no change.

## v6.11.0 — 29 Nov 2026
- **Move room:** move a resident to another room from the Residents list ("Move room"). No check-out or check-in is recorded; mandays continue without a break and the move day is billed once. Invoices already issued do not change, and moves into a month locked in Monthly Closing are refused.
- When the new room is a different type, choose to keep billing at the old type's price (default, no change to the bill) or bill at the new type from the move date.
- Room moves are listed separately on Movement In / Out (screen and print) and are not counted as check-ins or check-outs on the dashboard, notifications or Management.
- Occupancy and Daily Rental Records follow the resident day by day; the latest move can be undone.
- **Database:** no change.

## v6.10.0 — 28 Nov 2026
- New report **Reports → Room Occupancy**: every room with total beds (space), occupied, free and occupancy %, totals by block and by room type. On a date or as a month average; filters for block, room type, customer, vacant / partly / full / out of service, own camp or sub-lease. Excel (CSV) and Print / PDF.
- Residents: more filters (room type, own camp / sub-lease, food type, checked-in date range, search also by company) and a Clear filters button.
- Multi check-out: only residents shown by the current filters can be selected and checked out; changing a filter drops hidden selections.
- Fixed: unticking "select all" now clears the selection. New "Select all shown" and "Clear selection" also work on phones.
- **Database:** no change.

## v6.9.0 — 28 Nov 2026
- Mandays: the check-out day is billed as a full day (in 1 Nov, out 3 Nov = 3 days). Switch and start date in Settings → Billing rules; default start 1 Nov 2026. A room move or same-day return is billed once for that day. Locked months keep their figures.
- Customer price approval (switch in Settings → Billing rules): any user can enter or change a customer price; it is used for billing only after a chosen price approver approves it. Nobody approves their own change. New screen: Billing → Price approvals
- Covers every way prices change: customer Rates tab, new customer form, catering prices, "stop room type prices" and Excel import
- **Database:** `database/06-upgrade-v6.9.sql` (undo: `06-rollback-v6.9.sql`)

## v6.8.0 — 27 Nov 2026
- Catering billed by item: 3 times food, 2 times food, 1 time food, parcel delivery fee — prices per customer
- Daily delivery sheet (quantities per customer per day), month summary, CSV export
- Food-only customers; catering added to month-end summaries and tax invoices automatically
- New customers: entry team sends a request, administrator approves or rejects
- Rent screen (camp rent and sub-lease rent); "Rent & profitability" only in the Management report
- Excel import accepts catering prices (Room type "Catering")
- **Database:** `database/05-upgrade-v6.8.sql` (undo: `05-rollback-v6.8.sql`)

## v6.7.0 — 24 Nov 2026
- Erase all data (administrator) and Excel templates for customers, prices and residents
- **Database:** none

## v6.6.0 — 23 Nov 2026
- Security fixes from the web application test; settings and prices protected in the database
- **Database:** `database/04-upgrade-v6.6.sql`

## v6.5.0 — 23 Nov 2026
- One-time bulk import of the Consolidated occupancy sheet; third-party accommodation (Kawther, Jubail)
- **Database:** none

## v6.4.0 — 18 Nov 2026
- Administrator creates logins and emails the first sign-in; audit log for administrators; only administrators upload bulk data and manage master data
- **Database:** `database/03-upgrade-v6.4.sql` and the `trendos-api` server function

## v6.1.0 and earlier
- Cloud version on Supabase, roles and permissions, month-end closing, invoices, Arabic
- **Database:** `database/01-upgrade-v6.0.sql`, `database/02-upgrade-v6.1.sql`
