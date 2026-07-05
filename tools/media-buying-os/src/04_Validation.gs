/**
 * Media Buying OS — Data validation dropdowns.
 *
 * Every dropdown reads from the Settings sheet where possible, so editing
 * Settings + running Safe Refresh propagates changes everywhere.
 */

function refreshDropdowns() {
  const settingsRanges = getSettingsRanges_();

  applyDropdown_(SHEETS.ACCOUNTS_PLAN, 'A', settingsRanges.countries);
  applyDropdown_(SHEETS.ACCOUNTS_PLAN, 'B', settingsRanges.companies);
  applyDropdown_(SHEETS.ACCOUNTS_PLAN, 'C', settingsRanges.platforms);
  applyDropdown_(SHEETS.ACCOUNTS_PLAN, 'D', settingsRanges.projects);
  applyDropdown_(SHEETS.ACCOUNTS_PLAN, 'F', settingsRanges.buyers);
  applyDropdown_(SHEETS.ACCOUNTS_PLAN, 'H', settingsRanges.accountTypes);
  applyDropdown_(SHEETS.ACCOUNTS_PLAN, 'I', settingsRanges.accountStatuses);

  // Results Log — Ad Account dropdown built from Accounts Plan column G.
  const adAccountRange = getAdAccountRange_();
  applyDropdownFromRange_(SHEETS.RESULTS_LOG, 'B', adAccountRange);

  // Creative Tracker.
  applyDropdownFromRange_(SHEETS.CREATIVE_TRACKER, 'B', adAccountRange);
  applyDropdown_(SHEETS.CREATIVE_TRACKER, 'I', settingsRanges.creativeTypes);
  applyDropdown_(SHEETS.CREATIVE_TRACKER, 'J', settingsRanges.creativeAngles);
  applyDropdown_(SHEETS.CREATIVE_TRACKER, 'N', settingsRanges.creativeStatuses);
  applyDropdown_(SHEETS.CREATIVE_TRACKER, 'O', settingsRanges.priorities);
  applyDropdown_(SHEETS.CREATIVE_TRACKER, 'Q', settingsRanges.owners);
}

/* ------------------- helpers ------------------- */

function getSettingsRanges_() {
  const sh = getSheet(SHEETS.SETTINGS);
  // Settings column order matches buildSettingsSheet — keep in sync.
  //  A: Media Buyers, B: Countries, C: Companies, D: Platforms, E: Projects,
  //  F: Partners, G: Account Types, H: Account Statuses, I: Creative Types,
  //  J: Creative Angles, K: Creative Statuses, L: Priorities, M: Owners
  return {
    buyers:           sh.getRange('A2:A'),
    countries:        sh.getRange('B2:B'),
    companies:        sh.getRange('C2:C'),
    platforms:        sh.getRange('D2:D'),
    projects:         sh.getRange('E2:E'),
    partners:         sh.getRange('F2:F'),
    accountTypes:     sh.getRange('G2:G'),
    accountStatuses:  sh.getRange('H2:H'),
    creativeTypes:    sh.getRange('I2:I'),
    creativeAngles:   sh.getRange('J2:J'),
    creativeStatuses: sh.getRange('K2:K'),
    priorities:       sh.getRange('L2:L'),
    owners:           sh.getRange('M2:M'),
  };
}

function getAdAccountRange_() {
  return getSheet(SHEETS.ACCOUNTS_PLAN).getRange('G2:G');
}

function applyDropdown_(sheetName, colLetter, sourceRange) {
  applyDropdownFromRange_(sheetName, colLetter, sourceRange);
}

function applyDropdownFromRange_(sheetName, colLetter, sourceRange) {
  const sh = getSheet(sheetName);
  const targetRange = sh.getRange(`${colLetter}2:${colLetter}`);
  const rule = SpreadsheetApp.newDataValidation()
    .requireValueInRange(sourceRange, true)
    .setAllowInvalid(true)     // let users type new values; team can update Settings later
    .setHelpText('Pick a value or edit Settings to add a new one, then run Safe Refresh.')
    .build();
  targetRange.setDataValidation(rule);
}
