/**
 * Media Buying OS — Safe Refresh.
 *
 * Reapplies:
 *   - Headers (row 1 only — never touches data rows).
 *   - Column widths, formats, frozen rows, hidden gridlines.
 *   - Formulas for derived columns, stamped across the used-data range.
 *   - Data validation dropdowns.
 *   - Conditional formatting rules.
 *   - Summary sheet formulas.
 *   - Dashboard KPI formulas.
 *
 * DOES NOT:
 *   - Delete any sheet.
 *   - Clear any user-entered value.
 *   - Overwrite the Settings sheet's user lists.
 *
 * Safe to run at any time.
 */

function safeRefreshSystem(silent) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!silent) ss.toast('Safe Refresh running…', APP.NAME, -1);

  ensureAllSheetsExist();

  // Order matters: headers → widths → validations → formulas → conditional formatting.
  refreshHeadersAndWidths_(SHEETS.ACCOUNTS_PLAN);
  refreshHeadersAndWidths_(SHEETS.RESULTS_LOG);
  refreshHeadersAndWidths_(SHEETS.CREATIVE_TRACKER);

  refreshDropdowns();

  stampFormulasForSheet_(SHEETS.ACCOUNTS_PLAN);
  stampFormulasForSheet_(SHEETS.RESULTS_LOG);
  stampFormulasForSheet_(SHEETS.CREATIVE_TRACKER);

  applyConditionalFormatting_();

  refreshDashboard();
  refreshAllSummaries_();
  refreshToCreateAndSpare_();

  if (!silent) ss.toast('Safe Refresh complete.', APP.NAME, 5);
}

/** Ensures every managed sheet exists. Creates empty ones if missing. */
function ensureAllSheetsExist() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  SHEET_ORDER.forEach(name => {
    if (!ss.getSheetByName(name)) ss.insertSheet(name);
  });
}

/** Row 1 headers + widths for a sheet whose columns are defined in COLUMNS. */
function refreshHeadersAndWidths_(sheetName) {
  const sh = getSheet(sheetName);
  const cols = COLUMNS[sheetName];
  if (!cols) return;
  sh.setHiddenGridlines(true);
  writeHeaders(sh, cols);
  applyColumnWidths(sh, cols);
  sh.setFrozenRows(1);
}

/**
 * Stamps derived-column formulas across data rows for the sheet.
 * Only overwrites the formula columns — user-entered columns are untouched.
 *
 * Uses lastRow to bound stamping so we don't create phantom formulas across
 * a million empty rows.
 */
function stampFormulasForSheet_(sheetName) {
  const sh = getSheet(sheetName);
  const cols = COLUMNS[sheetName];
  if (!cols) return;

  const lastRow = Math.max(sh.getLastRow(), 1);
  const buffer  = ENTRY_BUFFER_ROWS[sheetName] || 0;
  const stampTo = Math.max(lastRow, buffer + 1);
  if (stampTo < 2) return;

  cols.forEach((c, i) => {
    if (!c.formula) return;
    const colIdx = i + 1;
    const numRows = stampTo - 1;
    const formulas = [];
    for (let r = 2; r <= stampTo; r++) {
      formulas.push([c.formula.replace(/\{row\}/g, r)]);
    }
    sh.getRange(2, colIdx, numRows, 1).setFormulas(formulas);
    if (c.format) sh.getRange(2, colIdx, numRows, 1).setNumberFormat(c.format);
    // Visual hint that column is derived.
    sh.getRange(2, colIdx, numRows, 1).setBackground('#F8FAFC');
  });

  // Apply user-column formats (no formula) so numeric formats survive refresh.
  cols.forEach((c, i) => {
    if (c.formula || !c.format) return;
    const numRows = stampTo - 1;
    sh.getRange(2, i + 1, numRows, 1).setNumberFormat(c.format);
  });
}

/** Rebuilds the derived filter/summary sheets. Safe — reads from Accounts Plan. */
function refreshToCreateAndSpare_() {
  const toCreate = getSheet(SHEETS.TO_CREATE);
  toCreate.clear();
  toCreate.setHiddenGridlines(true);
  toCreate.getRange('A1').setValue(
    `=IFERROR(FILTER('Accounts Plan'!A2:X,'Accounts Plan'!I2:I="To Create"),"No accounts marked To Create.")`
  );
  writeDerivedHeaderRow_(toCreate, COLUMNS[SHEETS.ACCOUNTS_PLAN]);

  const spare = getSheet(SHEETS.SPARE_ACCOUNTS);
  spare.clear();
  spare.setHiddenGridlines(true);
  spare.getRange('A1').setValue(
    `=IFERROR(FILTER('Accounts Plan'!A2:X,('Accounts Plan'!H2:H="Spare")+('Accounts Plan'!I2:I="Spare")),"No spare accounts.")`
  );
  writeDerivedHeaderRow_(spare, COLUMNS[SHEETS.ACCOUNTS_PLAN]);
}

/**
 * Filter sheets return their data starting at A1, so we push it down by one row
 * and stamp headers on top. We do this by moving the FILTER formula to A2 and
 * writing headers in row 1.
 */
function writeDerivedHeaderRow_(sh, cols) {
  const current = sh.getRange('A1').getFormula();
  sh.getRange('A1').clear();
  const headers = [cols.map(c => c.header)];
  sh.getRange(1, 1, 1, headers[0].length).setValues(headers);
  styleHeader(sh.getRange(1, 1, 1, headers[0].length));
  sh.setFrozenRows(1);
  sh.getRange('A2').setFormula(current);
  cols.forEach((c, i) => sh.setColumnWidth(i + 1, c.width || 120));
}
