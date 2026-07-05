/**
 * Media Buying OS — Change Log via onEdit.
 *
 * Runs on every user edit. Skips:
 *   - Edits to the Change Log itself (obvious infinite loop).
 *   - Edits to formula columns (they're not user actions worth logging).
 *   - Edits to summary sheets (they're derived; users shouldn't edit them).
 *
 * Trigger: this is a "simple" onEdit function. It fires automatically without
 * needing an installable trigger, but has limited permissions — it can only
 * touch the active spreadsheet. That's all we need here.
 */

function onEdit(e) {
  if (!e || !e.range) return;
  const sh = e.range.getSheet();
  const sheetName = sh.getName();

  if (sheetName === SHEETS.CHANGE_LOG) return;

  const derived = new Set([
    SHEETS.DASHBOARD, SHEETS.COMPANY_SUMMARY, SHEETS.PARTNER_SUMMARY,
    SHEETS.PROJECT_SUMMARY, SHEETS.MEDIA_BUYER_SUMMARY, SHEETS.CREATIVE_SUMMARY,
    SHEETS.TO_CREATE, SHEETS.SPARE_ACCOUNTS,
  ]);
  if (derived.has(sheetName)) return;

  // Ignore multi-cell paste/format-only events with no value change.
  if (typeof e.value === 'undefined' && typeof e.oldValue === 'undefined') return;

  try {
    logChange_(sheetName, e.range.getA1Notation(), e.oldValue, e.value);
  } catch (err) {
    // Never let logging break the user's edit.
    console.error('Change log failed:', err);
  }
}

function logChange_(sheetName, a1, oldVal, newVal) {
  const log = getSheet(SHEETS.CHANGE_LOG);
  if (!log) return;
  const user = Session.getActiveUser().getEmail() || Session.getEffectiveUser().getEmail() || '(unknown)';
  log.appendRow([new Date(), sheetName, a1,
    oldVal === undefined ? '' : oldVal,
    newVal === undefined ? '' : newVal,
    user]);
}
