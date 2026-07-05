# Media Buying OS — Google Sheets + Apps Script

A self-contained Google Sheets operating system for a paid-media agency running
multiple ad accounts across companies, partners, countries, platforms,
projects, media buyers, budgets, and creatives.

The system is one Google Sheet + one Apps Script project. Everything else
(dashboards, summaries, filter views, dropdowns, formatting) derives from two
master sheets and one shared date filter.

---

## 1. Architecture

### 1.1 One master, everything else derived

| Sheet | Role | Who edits |
|---|---|---|
| **Accounts Plan** | Master source of truth for every ad account | Ops lead / Media buyers |
| **Results Log** | Master source of truth for daily actuals | Media buyers |
| **Creative Tracker** | Per-account creative requirements & production | Creative team + media buyers |
| Dashboard | Aggregated KPIs, period filter (B3/B4) | Read-only |
| Company / Partner / Project / Media Buyer / Creative Summary | Slice-by-dimension views | Read-only |
| To Create / Spare Accounts | Filter views of Accounts Plan | Read-only |
| Settings | Dropdown source lists | Ops lead |
| How To Use | User guide | Read-only |
| Change Log | Audit trail | Written by `onEdit` |

The join key across sheets is the **Ad Account name** (a plain string). Duplicate
names would corrupt the join, so we ship a `Detect Duplicate Ad Accounts` menu
action that highlights offenders in red. We deliberately do not use hidden IDs —
users need to be able to read the join column.

### 1.2 One period filter, propagated everywhere

`Dashboard!B3` (Start Date) and `Dashboard!B4` (End Date) are the only period
filter in the whole system. Accounts Plan's "Actual *" columns are `SUMIFS` over
Results Log filtered by that date range. Changing B3/B4 changes every "Actual"
figure everywhere at once — no macros, no refresh needed.

### 1.3 Safe Refresh vs Rebuild

Two distinct operations, exposed as two menu items:

- **Safe Refresh System** — reapplies headers (row 1 only), column widths,
  number formats, dropdowns, conditional formatting, derived-column formulas,
  Dashboard KPIs, and all summary sheets. Guaranteed non-destructive: it never
  clears a user-entered cell, never deletes a sheet.
- **Setup / Rebuild System** — sits under a **Danger Zone** submenu, guarded by
  a confirmation dialog. Deletes every managed sheet and reseeds Accounts Plan
  from the SEED_ACCOUNTS constant. Used only for first-time setup or a full
  reset.

### 1.4 File layout (Apps Script)

Each file is a logical module. Apps Script concatenates them, so ordering is
just for readability.

| File | Responsibility |
|---|---|
| `00_Config.gs` | Constants: sheet names, order, dropdown lists, column definitions, seed accounts |
| `01_Menu.gs` | `onOpen` + custom menu |
| `02_Setup.gs` | `setupOrRebuildSystem` (destructive) + per-sheet builders |
| `03_SafeRefresh.gs` | `safeRefreshSystem` + orchestration |
| `04_Validation.gs` | `refreshDropdowns` + validation helpers |
| `05_Formatting.gs` | Conditional formatting rules + duplicate detection |
| `06_Dashboard.gs` | Dashboard KPI grid |
| `07_Summaries.gs` | Company / Partner / Project / Media Buyer / Creative summaries |
| `08_OnEdit.gs` | Change Log via simple `onEdit` trigger |
| `09_Utils.gs` | Shared helpers + Drive backup |

Every module is <300 lines. Config is data, not code — adding a new project or
media buyer is a one-line edit in `00_Config.gs`.

---

## 2. Install

**Step 1 — Create the spreadsheet.**
1. Open Google Drive → **New → Google Sheets**.
2. Name it e.g. `Media Buying OS`.

**Step 2 — Attach the script.**
1. In the sheet, `Extensions → Apps Script`.
2. Delete the default `Code.gs`.
3. For each `.gs` file in `tools/media-buying-os/src/`, create a matching file
   in the Apps Script editor and paste the contents. (File names in Apps Script
   don't need the numeric prefix — you can rename or keep it. Ordering is
   automatic.)
4. **Save** (💾 icon).

**Step 3 — First-run authorization.**
1. In the Apps Script editor, pick the function `installMenu` and click **Run**.
2. Approve the OAuth scopes: Sheets (read/write), Drive (for backup),
   User email (for change log author).

**Step 4 — Build the system.**
1. Return to the sheet.
2. `Media Buying OS → Danger Zone → Setup / Rebuild System`.
3. Confirm the dialog. In ~10 seconds, every sheet is created, seeded with your
   business context (all companies, partners, projects, and the existing ad
   accounts you specified), formatted, and validated.

The tab bar will end on **Dashboard**.

---

## 3. Everyday usage (after setup)

**Enter a budget.** On **Accounts Plan**, fill in Daily Budget (col J), Max CPL
(col K), Expected Signup % (col L) for any Ready account. Every "Expected *"
column populates automatically.

**Log a day's results.** On **Results Log**, add a row: Date, Ad Account (pick
from dropdown), Spend, Leads, Signups. Media Buyer / Company / Partner /
Project auto-fill from Accounts Plan. Actual CPL / Signup % / Cost per Signup
compute.

**Change the reporting period.** Edit `Dashboard!B3` (start) and `Dashboard!B4`
(end). Every "Actual" figure across the workbook — on Accounts Plan, every
summary, and the Dashboard tiles — updates instantly.

**Add a new ad account.** Add a row on Accounts Plan and pick values from the
dropdowns. Partner auto-derives from the project name. Run **Safe Refresh
System** so the new account appears in the Ad Account dropdown on Results Log
and Creative Tracker.

**Track creatives.** On **Creative Tracker**, pick the Ad Account. Company /
Partner / Project / Country / Platform / Media Buyer auto-fill. Enter Required
and Produced counts — Remaining calculates. Set Status and Deadline. Overdue
items with non-terminal status turn red automatically.

**Add a new media buyer, country, project, etc.** Add the value in the
**Settings** sheet under the right column, then run **Safe Refresh System**.
Every dropdown that reads from that list picks it up.

---

## 4. Menu reference

| Menu item | What it does | Destructive? |
|---|---|---|
| Safe Refresh System | Re-stamps formulas, dropdowns, formatting, dashboard, summaries | No |
| Refresh Dashboard | Recomputes Dashboard KPI formulas only | No |
| Refresh Dropdowns | Rebuilds every dropdown from Settings + Accounts Plan | No |
| Detect Duplicate Ad Accounts | Highlights duplicate names in red on Accounts Plan | No |
| Create Backup Copy | Saves a timestamped copy of the sheet to Drive | No |
| **Danger Zone → Setup / Rebuild System** | Wipes managed sheets and reseeds | **YES** — confirms first |

---

## 5. Guarantees & guardrails

- **Nothing except Rebuild deletes data.** Safe Refresh only overwrites row 1
  (headers) and derived formula columns. User-entered values are never touched.
- **Formula columns are visually distinct** (light-grey background) so users
  know not to type into them. If you want hard protection, `Data → Protect
  sheets and ranges` and restrict the derived columns.
- **Change Log** records every user edit outside derived sheets — timestamp,
  sheet, cell, old value, new value, editor email. Backed by a simple `onEdit`
  trigger (no installable trigger needed).
- **Backup** dumps a full copy of the sheet to Drive. Run it before any big
  reorganization.
- **Duplicate detection** for the Ad Account column is a menu action, not
  silent, so the user sees which accounts collide and can rename them.

---

## 6. Assumptions

1. **Currency**: budgets, spend, CPL, and cost/signup are unitless numbers.
   Format them (e.g., "$#,##0.00") in Settings → Formatting or by editing the
   column format if you want a currency symbol. I left them unit-agnostic
   because you buy media in multiple countries with different currencies.
2. **Period filter**: Dashboard B3/B4 default to month-to-date. Team can widen
   or narrow.
3. **Partner auto-detect** matches `uber` / `indrive` in the Project string,
   case-insensitive. Uber X / Uber Scooter / Uber KSA → Uber; Indrive / Indrive
   KSA → Indrive. Add other partners by extending the formula in the Partner
   column definition in `00_Config.gs`.
4. **Expected Leads/Month uses 30 days**, not 30.44 or exact calendar month —
   consistent with how ad ops usually plans.
5. **"Ready" is the only Status that counts as active for plans/expectations.**
   To Create, Spare, Paused accounts don't contribute to Planned budget /
   Expected leads / Expected signups totals. Actuals count from any account
   because a paused/spare account may still have historical spend.
6. **Ad Account name is the join key.** No hidden IDs — the user asked for
   that. The duplicate-detection menu action is the safety net.
7. **Creative deadlines**: an item is "Delayed" when Deadline is in the past
   and Status isn't Ready / Live / Rejected. That definition is one line in
   `05_Formatting.gs` and `07_Summaries.gs` if you want to change it.
8. **Change Log uses a simple `onEdit`.** It can't attribute programmatic edits
   or capture some paste operations perfectly, but it's zero-config and covers
   99% of hand edits. If you need bulletproof auditing, replace it with an
   installable `onEdit` trigger.
9. **Row buffers.** Results Log pre-formats 500 rows; Creative Tracker 300.
   Bump `ENTRY_BUFFER_ROWS` in `00_Config.gs` if teams outgrow those.
10. **`onEdit` does not currently trigger auto-refresh of derived sheets.**
    Summaries are formula-based so they update live; the Dashboard is
    formula-based too. Only the "which projects exist" static list on Project
    Summary is regenerated on Safe Refresh.
