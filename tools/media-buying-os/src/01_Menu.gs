/**
 * Media Buying OS — Custom menu.
 * Runs automatically on spreadsheet open.
 */

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu(APP.NAME)
      .addItem('Safe Refresh System', 'safeRefreshSystem')
      .addItem('Refresh Dashboard',   'refreshDashboard')
      .addItem('Refresh Dropdowns',   'refreshDropdowns')
      .addSeparator()
      .addItem('Detect Duplicate Ad Accounts', 'highlightDuplicateAdAccounts')
      .addItem('Create Backup Copy',           'createBackupCopy')
      .addSeparator()
      .addSubMenu(SpreadsheetApp.getUi()
        .createMenu('Danger Zone')
          .addItem('Setup / Rebuild System (WIPES SHEETS)', 'setupOrRebuildSystem'))
    .addToUi();
}

/** Manual re-installer for the menu, in case onOpen didn't fire. */
function installMenu() {
  onOpen();
}
