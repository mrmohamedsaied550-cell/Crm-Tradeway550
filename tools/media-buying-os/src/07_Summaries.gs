/**
 * Media Buying OS — Summary sheets.
 *
 * Each summary is a static header row + a QUERY formula in A2 that pivots
 * Accounts Plan (and, for creative counts, Creative Tracker). If the source
 * data changes, the summary updates automatically — no refresh needed.
 *
 * Safe Refresh rebuilds these headers and the top formula in case config
 * changed, but never touches user data (there's none here to touch).
 */

/* ----- Company Summary ----- */
function buildCompanySummarySheet() {
  const sh = getSheet(SHEETS.COMPANY_SUMMARY);
  writeSummaryHeader_(sh, 'Company Summary — Captain Misr vs Move', [
    ['Company', 130],
    ['Daily Budget',        130], ['Weekly Budget', 130], ['Monthly Budget', 140],
    ['Expected Leads',      130], ['Expected Signups', 140],
    ['Actual Spend',        130], ['Actual Leads', 120], ['Actual CPL', 110],
    ['Actual Signups',      130], ['Signup Rate', 110],
    ['Creative Required',   140], ['Creative Produced', 150], ['Creative Remaining', 160],
  ]);
  stampCompanySummaryFormulas_(sh);
}

function stampCompanySummaryFormulas_(sh) {
  const rows = LISTS.COMPANIES.map((company, i) => {
    const r = i + 3; // header at row 2, data starts row 3
    return [company,
      `=IFERROR(SUMIFS('Accounts Plan'!J:J,'Accounts Plan'!B:B,A${r},'Accounts Plan'!I:I,"Ready"),0)`,
      `=B${r}*7`,
      `=B${r}*30`,
      `=IFERROR(SUMIFS('Accounts Plan'!M:M,'Accounts Plan'!B:B,A${r},'Accounts Plan'!I:I,"Ready"),0)`,
      `=IFERROR(SUMIFS('Accounts Plan'!P:P,'Accounts Plan'!B:B,A${r},'Accounts Plan'!I:I,"Ready"),0)`,
      `=IFERROR(SUMIFS('Accounts Plan'!S:S,'Accounts Plan'!B:B,A${r}),0)`,
      `=IFERROR(SUMIFS('Accounts Plan'!T:T,'Accounts Plan'!B:B,A${r}),0)`,
      `=IFERROR(G${r}/H${r},0)`,
      `=IFERROR(SUMIFS('Accounts Plan'!V:V,'Accounts Plan'!B:B,A${r}),0)`,
      `=IFERROR(J${r}/H${r},0)`,
      `=IFERROR(SUMIFS('Creative Tracker'!K:K,'Creative Tracker'!C:C,A${r}),0)`,
      `=IFERROR(SUMIFS('Creative Tracker'!L:L,'Creative Tracker'!C:C,A${r}),0)`,
      `=IFERROR(SUMIFS('Creative Tracker'!M:M,'Creative Tracker'!C:C,A${r}),0)`,
    ];
  });
  sh.getRange(3, 1, rows.length, rows[0].length).setValues(rows);
  applySummaryFormats_(sh, rows.length);
}

/* ----- Partner Summary ----- */
function buildPartnerSummarySheet() {
  const sh = getSheet(SHEETS.PARTNER_SUMMARY);
  writeSummaryHeader_(sh, 'Partner Summary — Uber vs Indrive', [
    ['Partner', 130],
    ['Daily Budget', 130], ['Weekly Budget', 130], ['Monthly Budget', 140],
    ['Expected Leads', 130], ['Expected Signups', 140],
    ['Actual Spend', 130], ['Actual Leads', 120], ['Actual CPL', 110],
    ['Actual Signups', 130], ['Signup Rate', 110],
    ['Creative Required', 140], ['Creative Produced', 150], ['Creative Remaining', 160],
  ]);
  const rows = LISTS.PARTNERS.map((partner, i) => {
    const r = i + 3;
    return [partner,
      `=IFERROR(SUMIFS('Accounts Plan'!J:J,'Accounts Plan'!E:E,A${r},'Accounts Plan'!I:I,"Ready"),0)`,
      `=B${r}*7`, `=B${r}*30`,
      `=IFERROR(SUMIFS('Accounts Plan'!M:M,'Accounts Plan'!E:E,A${r},'Accounts Plan'!I:I,"Ready"),0)`,
      `=IFERROR(SUMIFS('Accounts Plan'!P:P,'Accounts Plan'!E:E,A${r},'Accounts Plan'!I:I,"Ready"),0)`,
      `=IFERROR(SUMIFS('Accounts Plan'!S:S,'Accounts Plan'!E:E,A${r}),0)`,
      `=IFERROR(SUMIFS('Accounts Plan'!T:T,'Accounts Plan'!E:E,A${r}),0)`,
      `=IFERROR(G${r}/H${r},0)`,
      `=IFERROR(SUMIFS('Accounts Plan'!V:V,'Accounts Plan'!E:E,A${r}),0)`,
      `=IFERROR(J${r}/H${r},0)`,
      `=IFERROR(SUMIFS('Creative Tracker'!K:K,'Creative Tracker'!D:D,A${r}),0)`,
      `=IFERROR(SUMIFS('Creative Tracker'!L:L,'Creative Tracker'!D:D,A${r}),0)`,
      `=IFERROR(SUMIFS('Creative Tracker'!M:M,'Creative Tracker'!D:D,A${r}),0)`,
    ];
  });
  sh.getRange(3, 1, rows.length, rows[0].length).setValues(rows);
  applySummaryFormats_(sh, rows.length);
}

/* ----- Project Summary ----- */
function buildProjectSummarySheet() {
  const sh = getSheet(SHEETS.PROJECT_SUMMARY);
  writeSummaryHeader_(sh, 'Project Summary — one row per unique Company / Country / Platform / Project', [
    ['Company', 130], ['Country', 130], ['Platform', 100], ['Project', 130], ['Partner', 100],
    ['Daily Budget', 130], ['Weekly Budget', 130], ['Monthly Budget', 140],
    ['Expected Leads', 130], ['Expected Signups', 140],
    ['Actual Spend', 130], ['Actual Leads', 120], ['Actual CPL', 110],
    ['Actual Signups', 130], ['Signup Rate', 110],
    ['Creative Required', 140], ['Creative Produced', 150], ['Creative Remaining', 160],
  ]);

  // A single QUERY formula produces one row per project group and joins
  // the aggregates. The trick: build a helper key on Accounts Plan first.
  // For a cleaner solution here, we use a static row per SEED-derived project
  // combo. That way summaries are stable even before results exist.

  const projectCombos = uniqueProjectCombos_();

  const rows = projectCombos.map((combo, i) => {
    const r = i + 3;
    const conds = (colLetter) =>
      `'Accounts Plan'!A:A,B${r},'Accounts Plan'!B:B,A${r},'Accounts Plan'!C:C,C${r},'Accounts Plan'!D:D,D${r}`;
    return [
      combo.company, combo.country, combo.platform, combo.project,
      `=IFERROR(INDEX('Accounts Plan'!E:E,MATCH(1,('Accounts Plan'!A:A=B${r})*('Accounts Plan'!B:B=A${r})*('Accounts Plan'!C:C=C${r})*('Accounts Plan'!D:D=D${r}),0)),"")`,
      `=IFERROR(SUMIFS('Accounts Plan'!J:J,${conds()}, 'Accounts Plan'!I:I,"Ready"),0)`,
      `=F${r}*7`,
      `=F${r}*30`,
      `=IFERROR(SUMIFS('Accounts Plan'!M:M,${conds()}, 'Accounts Plan'!I:I,"Ready"),0)`,
      `=IFERROR(SUMIFS('Accounts Plan'!P:P,${conds()}, 'Accounts Plan'!I:I,"Ready"),0)`,
      `=IFERROR(SUMIFS('Accounts Plan'!S:S,${conds()}),0)`,
      `=IFERROR(SUMIFS('Accounts Plan'!T:T,${conds()}),0)`,
      `=IFERROR(K${r}/L${r},0)`,
      `=IFERROR(SUMIFS('Accounts Plan'!V:V,${conds()}),0)`,
      `=IFERROR(N${r}/L${r},0)`,
      // Creative counts by project (project is a coarser match than the full 4-tuple).
      `=IFERROR(SUMIFS('Creative Tracker'!K:K,'Creative Tracker'!C:C,A${r},'Creative Tracker'!E:E,D${r}),0)`,
      `=IFERROR(SUMIFS('Creative Tracker'!L:L,'Creative Tracker'!C:C,A${r},'Creative Tracker'!E:E,D${r}),0)`,
      `=IFERROR(SUMIFS('Creative Tracker'!M:M,'Creative Tracker'!C:C,A${r},'Creative Tracker'!E:E,D${r}),0)`,
    ];
  });

  if (rows.length) sh.getRange(3, 1, rows.length, rows[0].length).setValues(rows);
  applySummaryFormats_(sh, rows.length);
}

function uniqueProjectCombos_() {
  const key = a => `${a.company}||${a.country}||${a.platform}||${a.project}`;
  const seen = new Set(), out = [];
  SEED_ACCOUNTS.forEach(a => {
    const k = key(a);
    if (seen.has(k)) return;
    seen.add(k);
    out.push({ company: a.company, country: a.country, platform: a.platform, project: a.project });
  });
  return out;
}

/* ----- Media Buyer Summary ----- */
function buildMediaBuyerSummarySheet() {
  const sh = getSheet(SHEETS.MEDIA_BUYER_SUMMARY);
  writeSummaryHeader_(sh, 'Media Buyer Summary — Mohammed, Moustafa, Ahmed', [
    ['Media Buyer', 130],
    ['Ready Accounts', 130], ['To Create Accounts', 150], ['Spare Accounts', 130],
    ['Daily Budget', 130], ['Weekly Budget', 130], ['Monthly Budget', 140],
    ['Expected Leads', 130], ['Expected Signups', 140],
    ['Actual Spend', 130], ['Actual Leads', 120], ['Actual CPL', 110],
    ['Actual Signups', 130], ['Signup Rate', 110],
    ['Creative Required', 140], ['Creative Produced', 150], ['Creative Remaining', 160],
  ]);
  const rows = LISTS.MEDIA_BUYERS.map((buyer, i) => {
    const r = i + 3;
    return [buyer,
      `=COUNTIFS('Accounts Plan'!F:F,A${r},'Accounts Plan'!I:I,"Ready")`,
      `=COUNTIFS('Accounts Plan'!F:F,A${r},'Accounts Plan'!I:I,"To Create")`,
      `=COUNTIFS('Accounts Plan'!F:F,A${r},'Accounts Plan'!H:H,"Spare")`,
      `=IFERROR(SUMIFS('Accounts Plan'!J:J,'Accounts Plan'!F:F,A${r},'Accounts Plan'!I:I,"Ready"),0)`,
      `=E${r}*7`, `=E${r}*30`,
      `=IFERROR(SUMIFS('Accounts Plan'!M:M,'Accounts Plan'!F:F,A${r},'Accounts Plan'!I:I,"Ready"),0)`,
      `=IFERROR(SUMIFS('Accounts Plan'!P:P,'Accounts Plan'!F:F,A${r},'Accounts Plan'!I:I,"Ready"),0)`,
      `=IFERROR(SUMIFS('Accounts Plan'!S:S,'Accounts Plan'!F:F,A${r}),0)`,
      `=IFERROR(SUMIFS('Accounts Plan'!T:T,'Accounts Plan'!F:F,A${r}),0)`,
      `=IFERROR(J${r}/K${r},0)`,
      `=IFERROR(SUMIFS('Accounts Plan'!V:V,'Accounts Plan'!F:F,A${r}),0)`,
      `=IFERROR(M${r}/K${r},0)`,
      `=IFERROR(SUMIFS('Creative Tracker'!K:K,'Creative Tracker'!H:H,A${r}),0)`,
      `=IFERROR(SUMIFS('Creative Tracker'!L:L,'Creative Tracker'!H:H,A${r}),0)`,
      `=IFERROR(SUMIFS('Creative Tracker'!M:M,'Creative Tracker'!H:H,A${r}),0)`,
    ];
  });
  sh.getRange(3, 1, rows.length, rows[0].length).setValues(rows);
  applySummaryFormats_(sh, rows.length);
}

/* ----- Creative Summary ----- */
function buildCreativeSummarySheet() {
  const sh = getSheet(SHEETS.CREATIVE_SUMMARY);
  sh.clear();
  sh.setHiddenGridlines(true);

  // Multi-block: by Company, by Partner, by Project, by Media Buyer, by Status.
  let row = 1;
  row = writeCreativeBlock_(sh, row, 'By Company',      LISTS.COMPANIES,     'C'); // company col in Creative Tracker
  row = writeCreativeBlock_(sh, row, 'By Partner',      LISTS.PARTNERS,      'D');
  row = writeCreativeBlock_(sh, row, 'By Project',      LISTS.PROJECTS,      'E');
  row = writeCreativeBlock_(sh, row, 'By Media Buyer',  LISTS.MEDIA_BUYERS,  'H');
  row = writeCreativeBlock_(sh, row, 'By Status',       LISTS.CREATIVE_STATUSES, 'N');
}

function writeCreativeBlock_(sh, startRow, title, values, matchCol) {
  sh.getRange(startRow, 1, 1, 7).merge()
    .setValue(title.toUpperCase())
    .setFontWeight('bold').setFontColor(APP.TEXT_ON_DARK).setBackground(APP.BRAND_ACCENT);
  const headers = ['Group', 'Required', 'Produced', 'Remaining', 'Ready', 'Live', 'Delayed'];
  sh.getRange(startRow + 1, 1, 1, headers.length).setValues([headers]);
  styleHeader(sh.getRange(startRow + 1, 1, 1, headers.length));

  const rows = values.map((v, i) => {
    const r = startRow + 2 + i;
    return [v,
      `=IFERROR(SUMIFS('Creative Tracker'!K:K,'Creative Tracker'!${matchCol}:${matchCol},A${r}),0)`,
      `=IFERROR(SUMIFS('Creative Tracker'!L:L,'Creative Tracker'!${matchCol}:${matchCol},A${r}),0)`,
      `=IFERROR(SUMIFS('Creative Tracker'!M:M,'Creative Tracker'!${matchCol}:${matchCol},A${r}),0)`,
      `=COUNTIFS('Creative Tracker'!${matchCol}:${matchCol},A${r},'Creative Tracker'!N:N,"Ready")`,
      `=COUNTIFS('Creative Tracker'!${matchCol}:${matchCol},A${r},'Creative Tracker'!N:N,"Live")`,
      `=SUMPRODUCT(('Creative Tracker'!${matchCol}2:${matchCol}500=A${r})*('Creative Tracker'!P2:P500<>"")*('Creative Tracker'!P2:P500<TODAY())*('Creative Tracker'!N2:N500<>"Ready")*('Creative Tracker'!N2:N500<>"Live")*('Creative Tracker'!N2:N500<>"Rejected"))`,
    ];
  });
  if (rows.length) sh.getRange(startRow + 2, 1, rows.length, headers.length).setValues(rows);
  sh.setColumnWidths(1, headers.length, 130);
  sh.setColumnWidth(1, 180);
  return startRow + 2 + rows.length + 1;
}

/* ----- To Create / Spare filter views built as sheets ----- */
function buildToCreateSheet()      { getSheet(SHEETS.TO_CREATE).clear(); }
function buildSpareAccountsSheet() { getSheet(SHEETS.SPARE_ACCOUNTS).clear(); }

/* ----- Refresh summaries (called by Safe Refresh) ----- */
function refreshAllSummaries_() {
  stampCompanySummaryFormulas_(getSheet(SHEETS.COMPANY_SUMMARY));
  buildPartnerSummarySheet();
  buildProjectSummarySheet();
  buildMediaBuyerSummarySheet();
  buildCreativeSummarySheet();
}

/* ----- shared helpers ----- */

function writeSummaryHeader_(sh, title, cols) {
  sh.clear();
  sh.setHiddenGridlines(true);

  sh.getRange(1, 1, 1, cols.length).merge()
    .setValue(title)
    .setFontSize(14).setFontWeight('bold').setFontColor(APP.TEXT_ON_DARK)
    .setBackground(APP.BRAND_PRIMARY);
  const headers = [cols.map(c => c[0])];
  sh.getRange(2, 1, 1, headers[0].length).setValues(headers);
  styleHeader(sh.getRange(2, 1, 1, headers[0].length));
  cols.forEach((c, i) => sh.setColumnWidth(i + 1, c[1] || 120));
  sh.setFrozenRows(2);
}

function applySummaryFormats_(sh, dataRows) {
  if (!dataRows) return;
  // Currency-ish columns and percentages need formatting.
  const range = sh.getRange(3, 2, dataRows, sh.getLastColumn() - 1);
  range.setNumberFormat('#,##0.00');
  // Percentages are the "Signup Rate" column. Find it by header text so we
  // don't couple to layout.
  const headers = sh.getRange(2, 1, 1, sh.getLastColumn()).getValues()[0];
  headers.forEach((h, i) => {
    if (/rate|%/i.test(h)) sh.getRange(3, i + 1, dataRows, 1).setNumberFormat('0.00%');
    if (/count|accounts|leads|signups(?! \/)|required|produced|remaining|live|delayed|ready/i.test(h) && !/rate/i.test(h)) {
      sh.getRange(3, i + 1, dataRows, 1).setNumberFormat('#,##0');
    }
  });
}
