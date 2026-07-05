/**
 * Media Buying OS — Dashboard.
 *
 * Layout (frozen at row 4):
 *   Row 1: App title
 *   Row 2: subtitle
 *   Row 3: Start Date (B3)   ← the date filter driving Actuals everywhere
 *   Row 4: End Date   (B4)
 *   Row 6+: KPI grid
 *   Then section headers → Company / Partner / Project / Media Buyer / Creative
 *
 * The Actual formulas on Accounts Plan reference $B$3 and $B$4 — those two
 * cells are the global period filter. Change them and every "Actual" metric
 * across the system updates.
 */

function buildDashboardSheet() {
  const sh = getSheet(SHEETS.DASHBOARD);
  sh.clear();
  sh.setHiddenGridlines(true);
  sh.setColumnWidth(1, 30);
  for (let c = 2; c <= 8; c++) sh.setColumnWidth(c, 170);

  // Title.
  sh.getRange('B1').setValue(APP.NAME + ' — Command Center')
    .setFontSize(18).setFontWeight('bold').setFontColor(APP.BRAND_PRIMARY);
  sh.getRange('B2').setValue('Master dashboard. Everything else derives from Accounts Plan + Results Log.')
    .setFontStyle('italic').setFontColor('#475569');

  // Period filter — B3 and B4 are the only date filter for the whole workbook.
  const today = new Date();
  const monthStart = new Date(today.getFullYear(), today.getMonth(), 1);
  sh.getRange('B3').setValue(monthStart).setNumberFormat('yyyy-mm-dd')
    .setFontWeight('bold').setBackground('#FEF9C3');
  sh.getRange('B4').setValue(today).setNumberFormat('yyyy-mm-dd')
    .setFontWeight('bold').setBackground('#FEF9C3');
  sh.getRange('C3').setValue('← Start Date (edit to change period)').setFontColor('#64748B').setFontStyle('italic');
  sh.getRange('C4').setValue('← End Date (edit to change period)').setFontColor('#64748B').setFontStyle('italic');

  sh.setFrozenRows(4);
  refreshDashboard();
}

function refreshDashboard() {
  const sh = getSheet(SHEETS.DASHBOARD);
  if (!sh) return;

  // If Dashboard was never built, build the header block first.
  if (!sh.getRange('B1').getValue()) buildDashboardSheet();

  const AP = "'Accounts Plan'!";
  const CT = "'Creative Tracker'!";

  // Clear the KPI region below the period filter so a refresh is idempotent.
  sh.getRange('B6:H200').clearContent().clearFormat();

  let row = 6;
  row = writeSection_(sh, row, 'Global KPIs', [
    ['Planned Daily Spend',    `=SUMIFS(${AP}J:J,${AP}I:I,"Ready")`,                      '#,##0.00'],
    ['Planned Weekly Spend',   `=SUMIFS(${AP}J:J,${AP}I:I,"Ready")*7`,                    '#,##0.00'],
    ['Planned Monthly Spend',  `=SUMIFS(${AP}J:J,${AP}I:I,"Ready")*30`,                   '#,##0.00'],
    ['Expected Leads / Day',   `=SUMIFS(${AP}M:M,${AP}I:I,"Ready")`,                      '#,##0.00'],
    ['Expected Leads / Month', `=SUMIFS(${AP}O:O,${AP}I:I,"Ready")`,                      '#,##0.00'],
    ['Expected Signups / Month',`=SUMIFS(${AP}R:R,${AP}I:I,"Ready")`,                     '#,##0.00'],
    ['Actual Spend',           `=SUM(${AP}S:S)`,                                          '#,##0.00'],
    ['Actual Leads',           `=SUM(${AP}T:T)`,                                          '#,##0'],
    ['Actual CPL',             `=IFERROR(SUM(${AP}S:S)/SUM(${AP}T:T),0)`,                 '#,##0.00'],
    ['Actual Signups',         `=SUM(${AP}V:V)`,                                          '#,##0'],
    ['Actual Signup Rate',     `=IFERROR(SUM(${AP}V:V)/SUM(${AP}T:T),0)`,                 '0.00%'],
    ['Actual Cost / Signup',   `=IFERROR(SUM(${AP}S:S)/SUM(${AP}V:V),0)`,                 '#,##0.00'],
  ]);

  row = writeSection_(sh, row, 'Account Health', [
    ['Main Accounts Count',    `=COUNTIF(${AP}H:H,"Main")`,                               '#,##0'],
    ['Ready Accounts',         `=COUNTIF(${AP}I:I,"Ready")`,                              '#,##0'],
    ['To Create Accounts',     `=COUNTIF(${AP}I:I,"To Create")`,                          '#,##0'],
    ['Spare Accounts',         `=COUNTIFS(${AP}H:H,"Spare")+COUNTIFS(${AP}I:I,"Spare")-COUNTIFS(${AP}H:H,"Spare",${AP}I:I,"Spare")`, '#,##0'],
    ['Accounts With Budget',   `=COUNTIFS(${AP}J:J,">0")`,                                '#,##0'],
    ['Accounts With Results',  `=SUMPRODUCT((${AP}S2:S1000>0)*1)`,                        '#,##0'],
  ]);

  row = writeSection_(sh, row, 'Creative Overview', [
    ['Creatives Required',  `=SUM(${CT}K:K)`, '#,##0'],
    ['Creatives Produced',  `=SUM(${CT}L:L)`, '#,##0'],
    ['Creatives Remaining', `=SUM(${CT}M:M)`, '#,##0'],
    ['Creatives Live',      `=COUNTIF(${CT}N:N,"Live")`, '#,##0'],
    ['Creatives Delayed',   `=SUMPRODUCT((${CT}P2:P500<>"")*(${CT}P2:P500<TODAY())*(${CT}N2:N500<>"Ready")*(${CT}N2:N500<>"Live")*(${CT}N2:N500<>"Rejected"))`, '#,##0'],
  ]);

  writeDashboardLinks_(sh, row);
}

/**
 * Writes a KPI section:
 *   ┌─ Section Header ────────────────┐
 *   │ Label 1        Value 1          │
 *   │ Label 2        Value 2          │
 *   └─────────────────────────────────┘
 * Returns the row after the section (with 1 blank line gap).
 */
function writeSection_(sh, startRow, title, items) {
  const hdr = sh.getRange(startRow, 2, 1, 4).merge()
    .setValue(title.toUpperCase())
    .setFontWeight('bold')
    .setFontColor(APP.TEXT_ON_DARK)
    .setBackground(APP.BRAND_ACCENT)
    .setHorizontalAlignment('left')
    .setVerticalAlignment('middle');
  hdr.getSheet().setRowHeight(startRow, 26);

  let r = startRow + 1;
  items.forEach(([label, formula, fmt]) => {
    sh.getRange(r, 2).setValue(label).setFontWeight('bold').setFontColor('#334155');
    const valCell = sh.getRange(r, 3, 1, 2).merge()
      .setFormula(formula)
      .setFontSize(13)
      .setFontColor(APP.BRAND_PRIMARY)
      .setHorizontalAlignment('right');
    if (fmt) valCell.setNumberFormat(fmt);
    sh.getRange(r, 2, 1, 3)
      .setBorder(false, false, true, false, false, false, APP.BORDER, SpreadsheetApp.BorderStyle.SOLID);
    r++;
  });

  return r + 1;
}

function writeDashboardLinks_(sh, startRow) {
  sh.getRange(startRow, 2, 1, 4).merge()
    .setValue('QUICK LINKS')
    .setFontWeight('bold')
    .setFontColor(APP.TEXT_ON_DARK)
    .setBackground(APP.BRAND_PRIMARY);
  const links = [
    ['Company Summary',     SHEETS.COMPANY_SUMMARY],
    ['Partner Summary',     SHEETS.PARTNER_SUMMARY],
    ['Project Summary',     SHEETS.PROJECT_SUMMARY],
    ['Media Buyer Summary', SHEETS.MEDIA_BUYER_SUMMARY],
    ['Creative Summary',    SHEETS.CREATIVE_SUMMARY],
    ['To Create',           SHEETS.TO_CREATE],
    ['Spare Accounts',      SHEETS.SPARE_ACCOUNTS],
  ];
  const ssUrl = SpreadsheetApp.getActiveSpreadsheet().getUrl();
  let r = startRow + 1;
  links.forEach(([label, target]) => {
    const gid = getSheet(target).getSheetId();
    sh.getRange(r, 2, 1, 3).merge()
      .setFormula(`=HYPERLINK("${ssUrl}#gid=${gid}","→  ${label}")`)
      .setFontColor(APP.BRAND_ACCENT);
    r++;
  });
}
