/**
 * Media Buying OS — Shared utilities.
 * Sheet lookup, header styling, column widths, backup.
 */

function getSheet(name) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);
  return sh;
}

function writeHeaders(sh, cols) {
  const headers = [cols.map(c => c.header)];
  sh.getRange(1, 1, 1, headers[0].length).setValues(headers);
  styleHeader(sh.getRange(1, 1, 1, headers[0].length));
  cols.forEach((c, i) => {
    if (c.note) sh.getRange(1, i + 1).setNote(c.note);
  });
}

function styleHeader(range) {
  range
    .setFontWeight('bold')
    .setFontColor(APP.TEXT_ON_DARK)
    .setBackground(APP.BRAND_PRIMARY)
    .setHorizontalAlignment('left')
    .setVerticalAlignment('middle')
    .setBorder(true, true, true, true, false, false, APP.BORDER, SpreadsheetApp.BorderStyle.SOLID);
  range.getSheet().setRowHeight(range.getRow(), 28);
}

function applyColumnWidths(sh, cols) {
  cols.forEach((c, i) => sh.setColumnWidth(i + 1, c.width || 120));
}

function addNoteHeader(sh, text) {
  sh.getRange(1, 1).setNote(text);
}

/**
 * Backup: copies the entire spreadsheet to Drive with a timestamp suffix.
 * Menu action.
 */
function createBackupCopy() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const name = `${ss.getName()} — Backup ${Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm')}`;
  const file = DriveApp.getFileById(ss.getId()).makeCopy(name);
  const ui = SpreadsheetApp.getUi();
  ui.alert('Backup Created',
    `A copy of this spreadsheet was saved to your Drive as:\n\n${name}\n\nOpen it here:\n${file.getUrl()}`,
    ui.ButtonSet.OK);
}
