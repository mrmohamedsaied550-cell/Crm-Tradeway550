/**
 * Media Buying OS — Conditional formatting.
 *
 * Applied to:
 *   - Accounts Plan Status column (I)   → Ready / To Create / Spare / Paused
 *   - Creative Tracker Status column (N)→ Needed / In Progress / Ready / Live / Paused / Rejected
 *   - Creative Tracker Priority column (O) → High/Medium/Low
 *   - Zebra striping on rows.
 *
 * All rules are rebuilt from scratch on each Safe Refresh, so stray old rules
 * don't accumulate.
 */

function applyConditionalFormatting_() {
  // Rebuild the rule set on managed sheets from scratch so duplicates don't
  // accumulate across repeated Safe Refresh runs.
  [SHEETS.ACCOUNTS_PLAN, SHEETS.RESULTS_LOG, SHEETS.CREATIVE_TRACKER]
    .forEach(name => getSheet(name).setConditionalFormatRules([]));

  applyAccountsPlanCF_();
  applyCreativeTrackerCF_();
  applyZebra_(SHEETS.ACCOUNTS_PLAN);
  applyZebra_(SHEETS.RESULTS_LOG);
  applyZebra_(SHEETS.CREATIVE_TRACKER);
}

function applyAccountsPlanCF_() {
  const sh = getSheet(SHEETS.ACCOUNTS_PLAN);
  const range = sh.getRange('I2:I');
  const rules = [];

  rules.push(cfEquals_(range, 'Ready',     APP.STATUS.READY));
  rules.push(cfEquals_(range, 'To Create', APP.STATUS.TO_CREATE));
  rules.push(cfEquals_(range, 'Spare',     APP.STATUS.SPARE));
  rules.push(cfEquals_(range, 'Paused',    APP.STATUS.PAUSED));

  // Row-level highlight for To Create — draws the eye across the whole row.
  const rowRange = sh.getRange('A2:X');
  rules.push(SpreadsheetApp.newConditionalFormatRule()
    .whenFormulaSatisfied('=$I2="To Create"')
    .setBackground('#FFFBEB')
    .setRanges([rowRange])
    .build());
  rules.push(SpreadsheetApp.newConditionalFormatRule()
    .whenFormulaSatisfied('=$I2="Paused"')
    .setBackground('#FAF5FF')
    .setRanges([rowRange])
    .build());

  setRulesReplacingOld_(sh, rules, ['I2:I', 'A2:X']);
}

function applyCreativeTrackerCF_() {
  const sh = getSheet(SHEETS.CREATIVE_TRACKER);
  const statusRange = sh.getRange('N2:N');
  const priRange    = sh.getRange('O2:O');
  const rules = [];

  rules.push(cfEquals_(statusRange, 'Needed',      APP.STATUS.NEEDED));
  rules.push(cfEquals_(statusRange, 'In Progress', APP.STATUS.IN_PROGRESS));
  rules.push(cfEquals_(statusRange, 'Ready',       APP.STATUS.READY));
  rules.push(cfEquals_(statusRange, 'Live',        APP.STATUS.LIVE));
  rules.push(cfEquals_(statusRange, 'Paused',      APP.STATUS.PAUSED));
  rules.push(cfEquals_(statusRange, 'Rejected',    APP.STATUS.REJECTED));

  rules.push(cfEquals_(priRange, 'High',   { bg: '#FEE2E2', fg: '#991B1B' }));
  rules.push(cfEquals_(priRange, 'Medium', { bg: '#FEF3C7', fg: '#92400E' }));
  rules.push(cfEquals_(priRange, 'Low',    { bg: '#DCFCE7', fg: '#166534' }));

  // Deadline in the past + not Ready/Live/Rejected → red (delayed).
  const rowRange = sh.getRange('A2:S');
  rules.push(SpreadsheetApp.newConditionalFormatRule()
    .whenFormulaSatisfied('=AND($P2<>"",$P2<TODAY(),NOT(OR($N2="Ready",$N2="Live",$N2="Rejected")))')
    .setBackground('#FEE2E2')
    .setFontColor('#991B1B')
    .setRanges([rowRange])
    .build());

  setRulesReplacingOld_(sh, rules, ['N2:N', 'O2:O', 'A2:S']);
}

function applyZebra_(sheetName) {
  const sh = getSheet(sheetName);
  const width = COLUMNS[sheetName] ? COLUMNS[sheetName].length : sh.getLastColumn();
  const range = sh.getRange(2, 1, Math.max(sh.getMaxRows() - 1, 1), width);
  const rule = SpreadsheetApp.newConditionalFormatRule()
    .whenFormulaSatisfied('=MOD(ROW(),2)=0')
    .setBackground(APP.BRAND_MUTED)
    .setRanges([range])
    .build();

  const existing = sh.getConditionalFormatRules();
  existing.push(rule);
  sh.setConditionalFormatRules(existing);
}

/* ------------------- helpers ------------------- */

function cfEquals_(range, text, color) {
  return SpreadsheetApp.newConditionalFormatRule()
    .whenTextEqualTo(text)
    .setBackground(color.bg)
    .setFontColor(color.fg)
    .setRanges([range])
    .build();
}

/**
 * Appends rules on top of the current rule set. applyConditionalFormatting_
 * clears the rule set first so this is safe to call repeatedly.
 */
function setRulesReplacingOld_(sh, newRules /*, unusedTouchedRanges */) {
  const existing = sh.getConditionalFormatRules();
  sh.setConditionalFormatRules(existing.concat(newRules));
}

/**
 * Highlights duplicate Ad Account names on Accounts Plan.
 * Menu action.
 */
function highlightDuplicateAdAccounts() {
  const sh = getSheet(SHEETS.ACCOUNTS_PLAN);
  const lastRow = sh.getLastRow();
  if (lastRow < 2) return;
  const range = sh.getRange(2, 7, lastRow - 1, 1);
  const values = range.getValues();

  const counts = {};
  values.forEach(row => {
    const v = String(row[0] || '').trim();
    if (!v || /^to create$/i.test(v)) return;
    counts[v] = (counts[v] || 0) + 1;
  });

  const bgs = values.map(row => {
    const v = String(row[0] || '').trim();
    if (v && counts[v] > 1 && !/^to create$/i.test(v)) return ['#FEE2E2'];
    return [null];
  });
  range.setBackgrounds(bgs);

  const dupes = Object.keys(counts).filter(k => counts[k] > 1);
  const ui = SpreadsheetApp.getUi();
  if (dupes.length) {
    ui.alert('Duplicate Ad Accounts Found',
      `The following Ad Account names appear more than once and were highlighted in red:\n\n${dupes.join('\n')}\n\n`
      + 'Rename duplicates so each account is unique — the join between Results Log and '
      + 'Accounts Plan depends on it.', ui.ButtonSet.OK);
  } else {
    ui.alert('No Duplicates', 'All Ad Account names are unique.', ui.ButtonSet.OK);
  }
}
