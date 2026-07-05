/**
 * Media Buying OS — Setup / Rebuild.
 *
 * WARNING — DESTRUCTIVE.
 * setupOrRebuildSystem() deletes every managed sheet and rebuilds it from
 * scratch, seeding Accounts Plan with the SEED_ACCOUNTS from 00_Config.gs.
 * All user data on managed sheets is lost.
 *
 * Only run this on:
 *   - a brand new spreadsheet, or
 *   - a spreadsheet where you have confirmed you want to reset everything.
 *
 * For everyday updates (new formulas, new dropdown values, restored styling)
 * use Safe Refresh from the menu — it never deletes data.
 */

function setupOrRebuildSystem() {
  const ui = SpreadsheetApp.getUi();
  const resp = ui.alert(
    'Rebuild Media Buying OS?',
    'This will DELETE every managed sheet (Dashboard, Accounts Plan, Results Log, '
      + 'Creative Tracker, all Summaries, Settings, How To Use, Change Log) and '
      + 'recreate them from scratch. All data on those sheets will be lost.\n\n'
      + 'Consider using "Safe Refresh System" instead.\n\n'
      + 'Continue?',
    ui.ButtonSet.YES_NO);
  if (resp !== ui.Button.YES) return;

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  ss.toast('Rebuilding system…', APP.NAME, -1);

  // 1. Wipe managed sheets. Keep any unmanaged user sheet intact.
  const managed = new Set(Object.values(SHEETS));
  ss.getSheets().forEach(s => {
    if (managed.has(s.getName())) ss.deleteSheet(s);
  });

  // Google Sheets requires at least one sheet — create a stub then delete later.
  const stub = ss.insertSheet('__stub__');

  // 2. Create sheets in the desired order.
  SHEET_ORDER.forEach(name => ss.insertSheet(name));

  ss.deleteSheet(stub);

  // 3. Populate each sheet.
  buildSettingsSheet();
  buildAccountsPlanSheet(true);   // seed = true
  buildResultsLogSheet();
  buildCreativeTrackerSheet();
  buildDashboardSheet();
  buildCompanySummarySheet();
  buildPartnerSummarySheet();
  buildProjectSummarySheet();
  buildMediaBuyerSummarySheet();
  buildCreativeSummarySheet();
  buildToCreateSheet();
  buildSpareAccountsSheet();
  buildHowToUseSheet();
  buildChangeLogSheet();

  // 4. One full pass of the Safe Refresh so formulas/validations/formatting
  //    are guaranteed consistent with config.
  safeRefreshSystem(/*silent=*/true);

  // 5. Land on Dashboard.
  ss.setActiveSheet(ss.getSheetByName(SHEETS.DASHBOARD));
  ss.toast('Rebuild complete.', APP.NAME, 5);
}

/* ------------------------------------------------------------------ */
/* Per-sheet builders — used ONLY by Rebuild.                          */
/* Safe Refresh calls the header/validation/format helpers, not these. */
/* ------------------------------------------------------------------ */

function buildSettingsSheet() {
  const sh = getSheet(SHEETS.SETTINGS);
  sh.clear();
  sh.setHiddenGridlines(true);

  const groups = [
    ['Media Buyers',      LISTS.MEDIA_BUYERS],
    ['Countries',         LISTS.COUNTRIES],
    ['Companies',         LISTS.COMPANIES],
    ['Platforms',         LISTS.PLATFORMS],
    ['Projects',          LISTS.PROJECTS],
    ['Partners',          LISTS.PARTNERS],
    ['Account Types',     LISTS.ACCOUNT_TYPES],
    ['Account Statuses',  LISTS.ACCOUNT_STATUSES],
    ['Creative Types',    LISTS.CREATIVE_TYPES],
    ['Creative Angles',   LISTS.CREATIVE_ANGLES],
    ['Creative Statuses', LISTS.CREATIVE_STATUSES],
    ['Priorities',        LISTS.PRIORITIES],
    ['Owners',            LISTS.OWNERS],
  ];

  // Header row.
  const headers = groups.map(g => g[0]);
  sh.getRange(1, 1, 1, headers.length).setValues([headers]);
  styleHeader(sh.getRange(1, 1, 1, headers.length));

  // Column data.
  groups.forEach((g, i) => {
    const vals = g[1].map(v => [v]);
    if (vals.length) sh.getRange(2, i + 1, vals.length, 1).setValues(vals);
    sh.setColumnWidth(i + 1, 160);
  });

  sh.setFrozenRows(1);
  addNoteHeader(sh, 'Edit these lists to add/remove dropdown values, then run Safe Refresh.');
}

function buildAccountsPlanSheet(seed) {
  const sh = getSheet(SHEETS.ACCOUNTS_PLAN);
  sh.clear();
  sh.setHiddenGridlines(true);

  const cols = COLUMNS[SHEETS.ACCOUNTS_PLAN];
  writeHeaders(sh, cols);
  applyColumnWidths(sh, cols);
  sh.setFrozenRows(1);

  if (seed) {
    const rows = SEED_ACCOUNTS.map(a => [
      a.country, a.company, a.platform, a.project,
      '', // Partner is a formula, filled by stampFormulas
      a.buyer, a.account, a.type, a.status,
      '', '', '', // Daily Budget / Max CPL / Signup% — team fills in
    ]);
    if (rows.length) {
      // Only the first 12 columns are user/seed data; formulas fill the rest.
      const width = 12;
      const padded = rows.map(r => r.concat(new Array(width - r.length).fill('')));
      sh.getRange(2, 1, padded.length, width).setValues(padded);
    }
  }
}

function buildResultsLogSheet() {
  const sh = getSheet(SHEETS.RESULTS_LOG);
  sh.clear();
  sh.setHiddenGridlines(true);

  const cols = COLUMNS[SHEETS.RESULTS_LOG];
  writeHeaders(sh, cols);
  applyColumnWidths(sh, cols);
  sh.setFrozenRows(1);
  addNoteHeader(sh, 'Enter Date, Ad Account, Spend, Leads, Signups. Everything else auto-fills.');
}

function buildCreativeTrackerSheet() {
  const sh = getSheet(SHEETS.CREATIVE_TRACKER);
  sh.clear();
  sh.setHiddenGridlines(true);

  const cols = COLUMNS[SHEETS.CREATIVE_TRACKER];
  writeHeaders(sh, cols);
  applyColumnWidths(sh, cols);
  sh.setFrozenRows(1);
}

function buildHowToUseSheet() {
  const sh = getSheet(SHEETS.HOW_TO_USE);
  sh.clear();
  sh.setHiddenGridlines(true);
  sh.setColumnWidth(1, 900);

  const rows = [
    ['Media Buying OS — How To Use'],
    [''],
    ['1. Accounts Plan is the master. Every ad account lives here exactly once.'],
    ['   Fill in Daily Budget, Max CPL, and Expected Signup % for each account.'],
    ['   Partner, expected leads, expected signups, and actuals auto-calculate.'],
    [''],
    ['2. Results Log is where the team enters daily actuals.'],
    ['   Pick the Ad Account from the dropdown — Media Buyer, Company, Partner,'],
    ['   Project auto-fill. Enter Spend, Leads, Signups. CPL / Signup % / Cost per'],
    ['   Signup auto-calculate.'],
    [''],
    ['3. Dashboard shows the current period. Change Start Date and End Date (B3/B4)'],
    ['   to filter Actual metrics across every sheet in the system.'],
    [''],
    ['4. Creative Tracker: enter Required and Produced counts per ad account.'],
    ['   Remaining auto-calculates.'],
    [''],
    ['5. Summaries (Company / Partner / Project / Media Buyer / Creative) are read-only.'],
    ['   Do NOT edit them. They rebuild from Accounts Plan + Results Log + Creative Tracker.'],
    [''],
    ['6. To Create and Spare Accounts are filtered views of Accounts Plan.'],
    [''],
    ['7. Menu — Media Buying OS:'],
    ['     • Safe Refresh System — reapply formulas, dropdowns, formatting. Never deletes data.'],
    ['     • Refresh Dashboard    — recompute Dashboard KPIs.'],
    ['     • Refresh Dropdowns    — pull latest Settings values into every dropdown.'],
    ['     • Detect Duplicate Ad Accounts — highlights duplicates in red.'],
    ['     • Create Backup Copy   — snapshot the spreadsheet to Drive.'],
    ['     • Danger Zone → Setup / Rebuild System — WIPES managed sheets. Confirmation required.'],
    [''],
    ['8. Change Log: every edit outside of formula/derived columns is logged automatically.'],
  ];
  sh.getRange(1, 1, rows.length, 1).setValues(rows);
  sh.getRange(1, 1).setFontSize(16).setFontWeight('bold').setFontColor(APP.BRAND_ACCENT);
}

function buildChangeLogSheet() {
  const sh = getSheet(SHEETS.CHANGE_LOG);
  sh.clear();
  sh.setHiddenGridlines(true);
  const headers = [['Timestamp', 'Sheet', 'Cell', 'Old Value', 'New Value', 'User']];
  sh.getRange(1, 1, 1, 6).setValues(headers);
  styleHeader(sh.getRange(1, 1, 1, 6));
  sh.setColumnWidths(1, 6, 150);
  sh.setColumnWidth(4, 220);
  sh.setColumnWidth(5, 220);
  sh.setFrozenRows(1);
}
