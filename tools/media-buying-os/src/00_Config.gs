/**
 * Media Buying OS — Central configuration.
 *
 * Everything downstream (menus, setup, refresh, dashboards) reads from the
 * constants below. To add a new project, media buyer, country, platform, or
 * ad account, edit ONLY this file — the rest of the system adapts.
 *
 * DESIGN RULES
 *   1. The Accounts Plan sheet is the master source of truth for account state.
 *   2. Results Log is the master source of truth for daily performance.
 *   3. Every other sheet is derived. Never hand-edit a summary sheet.
 *   4. Nothing in Safe Refresh deletes user data. Only Rebuild wipes sheets,
 *      and Rebuild is guarded by a confirmation dialog.
 */

const APP = {
  NAME: 'Media Buying OS',
  VERSION: '1.0.0',
  BRAND_PRIMARY: '#0F172A',   // slate-900 — headers
  BRAND_ACCENT:  '#1D4ED8',   // blue-700 — section titles
  BRAND_MUTED:   '#F1F5F9',   // slate-100 — zebra band
  BORDER:        '#CBD5E1',   // slate-300
  TEXT_ON_DARK:  '#FFFFFF',
  STATUS: {
    READY:      { bg: '#DCFCE7', fg: '#166534' }, // green
    TO_CREATE:  { bg: '#FEF9C3', fg: '#854D0E' }, // yellow
    SPARE:      { bg: '#DBEAFE', fg: '#1E40AF' }, // blue
    PAUSED:     { bg: '#F3E8FF', fg: '#6B21A8' }, // purple
    NEEDED:     { bg: '#FEE2E2', fg: '#991B1B' }, // red
    DELAYED:    { bg: '#FFEDD5', fg: '#9A3412' }, // orange
    IN_PROGRESS:{ bg: '#E0F2FE', fg: '#075985' }, // sky
    LIVE:       { bg: '#DCFCE7', fg: '#166534' }, // green
    REJECTED:   { bg: '#FEE2E2', fg: '#991B1B' }, // red
  },
};

/** Canonical sheet names. Keep in sync with SHEET_ORDER. */
const SHEETS = {
  DASHBOARD:        'Dashboard',
  ACCOUNTS_PLAN:    'Accounts Plan',
  RESULTS_LOG:      'Results Log',
  CREATIVE_TRACKER: 'Creative Tracker',
  CREATIVE_SUMMARY: 'Creative Summary',
  MEDIA_BUYER_SUMMARY: 'Media Buyer Summary',
  COMPANY_SUMMARY:  'Company Summary',
  PARTNER_SUMMARY:  'Partner Summary',
  PROJECT_SUMMARY:  'Project Summary',
  TO_CREATE:        'To Create',
  SPARE_ACCOUNTS:   'Spare Accounts',
  SETTINGS:         'Settings',
  HOW_TO_USE:       'How To Use',
  CHANGE_LOG:       'Change Log',
};

/** Order in which sheets are created and appear in the tab bar. */
const SHEET_ORDER = [
  SHEETS.DASHBOARD,
  SHEETS.ACCOUNTS_PLAN,
  SHEETS.RESULTS_LOG,
  SHEETS.CREATIVE_TRACKER,
  SHEETS.CREATIVE_SUMMARY,
  SHEETS.MEDIA_BUYER_SUMMARY,
  SHEETS.COMPANY_SUMMARY,
  SHEETS.PARTNER_SUMMARY,
  SHEETS.PROJECT_SUMMARY,
  SHEETS.TO_CREATE,
  SHEETS.SPARE_ACCOUNTS,
  SHEETS.SETTINGS,
  SHEETS.HOW_TO_USE,
  SHEETS.CHANGE_LOG,
];

/** Business master lists. Editing these updates all dropdowns after Safe Refresh. */
const LISTS = {
  MEDIA_BUYERS: ['Mohammed', 'Moustafa', 'Ahmed'],
  COMPANIES:    ['Captain Misr', 'Move'],
  PARTNERS:     ['Uber', 'Indrive'],
  COUNTRIES:    ['Egypt', 'Saudi Arabia', 'Morocco', 'Algeria'],
  PLATFORMS:    ['Meta', 'TikTok'],
  PROJECTS: [
    'Uber X',
    'Uber Scooter',
    'Uber KSA',
    'Indrive',
    'Indrive KSA',
  ],
  ACCOUNT_TYPES:    ['Main', 'Spare'],
  ACCOUNT_STATUSES: ['Ready', 'To Create', 'Spare', 'Paused'],
  CREATIVE_TYPES:   ['Video', 'Static', 'Motion', 'UGC', 'Script', 'Landing Page', 'Other'],
  CREATIVE_ANGLES:  ['Earnings', 'Trust', 'Zero Commission', 'Registration', 'Urgency', 'Comparison', 'Social Proof', 'Other'],
  CREATIVE_STATUSES:['Needed', 'In Progress', 'Ready', 'Live', 'Paused', 'Rejected'],
  PRIORITIES:       ['High', 'Medium', 'Low'],
  OWNERS:           ['Creative Team', 'Media Buyer', 'External Freelancer', 'Client'],
};

/**
 * Seed data for the Accounts Plan master sheet.
 * Each row = one ad account. Rebuild uses this as the initial dataset.
 * Safe Refresh NEVER touches these rows after they exist.
 */
const SEED_ACCOUNTS = [
  // Captain Misr / Egypt / Meta / Uber X
  { country: 'Egypt', company: 'Captain Misr', platform: 'Meta', project: 'Uber X', buyer: 'Mohammed', account: 'uber Tarek',      type: 'Main',  status: 'Ready' },
  { country: 'Egypt', company: 'Captain Misr', platform: 'Meta', project: 'Uber X', buyer: 'Moustafa', account: 'Uber New',        type: 'Main',  status: 'Ready' },
  { country: 'Egypt', company: 'Captain Misr', platform: 'Meta', project: 'Uber X', buyer: 'Ahmed',    account: 'Uber Misr 3',     type: 'Main',  status: 'Ready' },
  { country: 'Egypt', company: 'Captain Misr', platform: 'Meta', project: 'Uber X', buyer: '',         account: 'Uber EGYPT X',    type: 'Spare', status: 'Spare' },

  // Captain Misr / Egypt / Meta / Indrive
  { country: 'Egypt', company: 'Captain Misr', platform: 'Meta', project: 'Indrive', buyer: 'Mohammed', account: 'Indrive Egypt Media Buyer 1', type: 'Main', status: 'Ready' },
  { country: 'Egypt', company: 'Captain Misr', platform: 'Meta', project: 'Indrive', buyer: 'Moustafa', account: 'Esraa ALex indrive',          type: 'Main', status: 'Ready' },
  { country: 'Egypt', company: 'Captain Misr', platform: 'Meta', project: 'Indrive', buyer: 'Ahmed',    account: 'Indrive EG ad account',       type: 'Main', status: 'Ready' },

  // Captain Misr / Morocco / Meta / Indrive
  { country: 'Morocco', company: 'Captain Misr', platform: 'Meta', project: 'Indrive', buyer: 'Mohammed', account: 'Indrive Morocco',   type: 'Main', status: 'Ready' },
  { country: 'Morocco', company: 'Captain Misr', platform: 'Meta', project: 'Indrive', buyer: 'Moustafa', account: 'Indrive Morocco 2', type: 'Main', status: 'Ready' },
  { country: 'Morocco', company: 'Captain Misr', platform: 'Meta', project: 'Indrive', buyer: 'Ahmed',    account: 'To Create',         type: 'Main', status: 'To Create' },

  // Captain Misr / Algeria / Meta / Indrive
  { country: 'Algeria', company: 'Captain Misr', platform: 'Meta', project: 'Indrive', buyer: 'Mohammed', account: 'Indrive algeria new',    type: 'Main', status: 'Ready' },
  { country: 'Algeria', company: 'Captain Misr', platform: 'Meta', project: 'Indrive', buyer: 'Moustafa', account: 'indrive Algeria ad acc', type: 'Main', status: 'Ready' },
  { country: 'Algeria', company: 'Captain Misr', platform: 'Meta', project: 'Indrive', buyer: 'Ahmed',    account: 'indrive algeria 2',      type: 'Main', status: 'Ready' },

  // Captain Misr / Saudi Arabia / TikTok / Uber KSA
  { country: 'Saudi Arabia', company: 'Captain Misr', platform: 'TikTok', project: 'Uber KSA', buyer: 'Mohammed', account: 'Uber new KSA MO', type: 'Main',  status: 'Ready' },
  { country: 'Saudi Arabia', company: 'Captain Misr', platform: 'TikTok', project: 'Uber KSA', buyer: 'Moustafa', account: 'Uber - saudi',    type: 'Main',  status: 'Ready' },
  { country: 'Saudi Arabia', company: 'Captain Misr', platform: 'TikTok', project: 'Uber KSA', buyer: 'Ahmed',    account: 'captain saudi',   type: 'Main',  status: 'Ready' },
  { country: 'Saudi Arabia', company: 'Captain Misr', platform: 'TikTok', project: 'Uber KSA', buyer: '',         account: 'Captains saudi',  type: 'Spare', status: 'Spare' },

  // Captain Misr / Saudi Arabia / TikTok / Indrive KSA (spares only)
  { country: 'Saudi Arabia', company: 'Captain Misr', platform: 'TikTok', project: 'Indrive KSA', buyer: '', account: 'Indrive Ksa Mo',      type: 'Spare', status: 'Spare' },
  { country: 'Saudi Arabia', company: 'Captain Misr', platform: 'TikTok', project: 'Indrive KSA', buyer: '', account: 'Indrive Saudi New',   type: 'Spare', status: 'Spare' },

  // Captain Misr / Egypt / TikTok / Uber X (all to create)
  { country: 'Egypt', company: 'Captain Misr', platform: 'TikTok', project: 'Uber X', buyer: 'Mohammed', account: 'To Create', type: 'Main', status: 'To Create' },
  { country: 'Egypt', company: 'Captain Misr', platform: 'TikTok', project: 'Uber X', buyer: 'Moustafa', account: 'To Create', type: 'Main', status: 'To Create' },
  { country: 'Egypt', company: 'Captain Misr', platform: 'TikTok', project: 'Uber X', buyer: 'Ahmed',    account: 'To Create', type: 'Main', status: 'To Create' },

  // Move / Egypt / Meta / Uber Scooter
  { country: 'Egypt', company: 'Move', platform: 'Meta', project: 'Uber Scooter', buyer: 'Mohammed', account: 'Uber Scooter Move Misr', type: 'Main', status: 'Ready' },
  { country: 'Egypt', company: 'Move', platform: 'Meta', project: 'Uber Scooter', buyer: 'Moustafa', account: 'Esraa ALex Scooter',     type: 'Main', status: 'Ready' },
  { country: 'Egypt', company: 'Move', platform: 'Meta', project: 'Uber Scooter', buyer: 'Ahmed',    account: 'To Create',              type: 'Main', status: 'To Create' },

  // Move / Egypt / Meta / Indrive
  { country: 'Egypt', company: 'Move', platform: 'Meta', project: 'Indrive', buyer: 'Ahmed',    account: 'indrive Misr (Move)',   type: 'Main', status: 'Ready' },
  { country: 'Egypt', company: 'Move', platform: 'Meta', project: 'Indrive', buyer: 'Mohammed', account: 'indrive Misr (Move) 2', type: 'Main', status: 'Ready' },
  { country: 'Egypt', company: 'Move', platform: 'Meta', project: 'Indrive', buyer: 'Moustafa', account: 'To Create',             type: 'Main', status: 'To Create' },

  // Move / Saudi Arabia / TikTok / Uber KSA
  { country: 'Saudi Arabia', company: 'Move', platform: 'TikTok', project: 'Uber KSA', buyer: 'Mohammed', account: 'To Create', type: 'Main', status: 'To Create' },
  { country: 'Saudi Arabia', company: 'Move', platform: 'TikTok', project: 'Uber KSA', buyer: 'Moustafa', account: 'To Create', type: 'Main', status: 'To Create' },
  { country: 'Saudi Arabia', company: 'Move', platform: 'TikTok', project: 'Uber KSA', buyer: 'Ahmed',    account: 'To Create', type: 'Main', status: 'To Create' },
];

/**
 * Column definitions per sheet.
 *
 * Fields:
 *   header  — text in row 1
 *   width   — pixel width
 *   format  — number/date format string (optional)
 *   formula — formula template (optional). Placeholder `{row}` is replaced with
 *             the actual row number when the formula is stamped.
 *   note    — column note (optional)
 *
 * The `formula` marker signals that this column is derived — the setup routines
 * apply light background tint and (optionally) protection so users leave it alone.
 */
const COLUMNS = {};

COLUMNS[SHEETS.ACCOUNTS_PLAN] = [
  { header: 'Country',                 width: 130 },
  { header: 'Company',                 width: 130 },
  { header: 'Platform',                width: 90  },
  { header: 'Project',                 width: 140 },
  { header: 'Partner',                 width: 90,
    formula: '=IF(D{row}="","",IF(REGEXMATCH(LOWER(D{row}),"uber"),"Uber",IF(REGEXMATCH(LOWER(D{row}),"indrive"),"Indrive","")))' },
  { header: 'Media Buyer',             width: 120 },
  { header: 'Ad Account',              width: 220 },
  { header: 'Type',                    width: 80  },
  { header: 'Status',                  width: 110 },
  { header: 'Daily Budget',            width: 110, format: '#,##0.00' },
  { header: 'Max CPL',                 width: 90,  format: '#,##0.00' },
  { header: 'Expected Signup %',       width: 130, format: '0.00%' },
  { header: 'Expected Leads / Day',    width: 130, format: '#,##0.00',
    formula: '=IFERROR(J{row}/K{row},0)' },
  { header: 'Expected Leads / Week',   width: 130, format: '#,##0.00',
    formula: '=M{row}*7' },
  { header: 'Expected Leads / Month',  width: 140, format: '#,##0.00',
    formula: '=M{row}*30' },
  { header: 'Expected Signups / Day',  width: 140, format: '#,##0.00',
    formula: '=M{row}*L{row}' },
  { header: 'Expected Signups / Week', width: 150, format: '#,##0.00',
    formula: '=P{row}*7' },
  { header: 'Expected Signups / Month',width: 160, format: '#,##0.00',
    formula: '=P{row}*30' },
  { header: 'Actual Spend',            width: 110, format: '#,##0.00',
    formula: '=IFERROR(SUMIFS(\'Results Log\'!G:G,\'Results Log\'!B:B,G{row},\'Results Log\'!A:A,">="&Dashboard!$B$3,\'Results Log\'!A:A,"<="&Dashboard!$B$4),0)' },
  { header: 'Actual Leads',            width: 110, format: '#,##0',
    formula: '=IFERROR(SUMIFS(\'Results Log\'!H:H,\'Results Log\'!B:B,G{row},\'Results Log\'!A:A,">="&Dashboard!$B$3,\'Results Log\'!A:A,"<="&Dashboard!$B$4),0)' },
  { header: 'Actual CPL',              width: 100, format: '#,##0.00',
    formula: '=IFERROR(S{row}/T{row},0)' },
  { header: 'Actual Signups',          width: 110, format: '#,##0',
    formula: '=IFERROR(SUMIFS(\'Results Log\'!I:I,\'Results Log\'!B:B,G{row},\'Results Log\'!A:A,">="&Dashboard!$B$3,\'Results Log\'!A:A,"<="&Dashboard!$B$4),0)' },
  { header: 'Actual Signup %',         width: 120, format: '0.00%',
    formula: '=IFERROR(V{row}/T{row},0)' },
  { header: 'Cost / Signup',           width: 120, format: '#,##0.00',
    formula: '=IFERROR(S{row}/V{row},0)' },
  { header: 'Notes',                   width: 260 },
];

COLUMNS[SHEETS.RESULTS_LOG] = [
  { header: 'Date',          width: 100, format: 'yyyy-mm-dd' },
  { header: 'Ad Account',    width: 220 },
  { header: 'Media Buyer',   width: 120,
    formula: '=IFERROR(INDEX(\'Accounts Plan\'!F:F,MATCH(B{row},\'Accounts Plan\'!G:G,0)),"")' },
  { header: 'Company',       width: 130,
    formula: '=IFERROR(INDEX(\'Accounts Plan\'!B:B,MATCH(B{row},\'Accounts Plan\'!G:G,0)),"")' },
  { header: 'Partner',       width: 90,
    formula: '=IFERROR(INDEX(\'Accounts Plan\'!E:E,MATCH(B{row},\'Accounts Plan\'!G:G,0)),"")' },
  { header: 'Project',       width: 140,
    formula: '=IFERROR(INDEX(\'Accounts Plan\'!D:D,MATCH(B{row},\'Accounts Plan\'!G:G,0)),"")' },
  { header: 'Spend',         width: 100, format: '#,##0.00' },
  { header: 'Leads',         width: 90,  format: '#,##0' },
  { header: 'Signups',       width: 90,  format: '#,##0' },
  { header: 'Actual CPL',    width: 100, format: '#,##0.00',
    formula: '=IFERROR(G{row}/H{row},0)' },
  { header: 'Signup %',      width: 100, format: '0.00%',
    formula: '=IFERROR(I{row}/H{row},0)' },
  { header: 'Cost / Signup', width: 110, format: '#,##0.00',
    formula: '=IFERROR(G{row}/I{row},0)' },
  { header: 'Notes',         width: 260 },
];

COLUMNS[SHEETS.CREATIVE_TRACKER] = [
  { header: 'Creative Ref',    width: 140 },
  { header: 'Ad Account',      width: 220 },
  { header: 'Company',         width: 130,
    formula: '=IFERROR(INDEX(\'Accounts Plan\'!B:B,MATCH(B{row},\'Accounts Plan\'!G:G,0)),"")' },
  { header: 'Partner',         width: 90,
    formula: '=IFERROR(INDEX(\'Accounts Plan\'!E:E,MATCH(B{row},\'Accounts Plan\'!G:G,0)),"")' },
  { header: 'Project',         width: 140,
    formula: '=IFERROR(INDEX(\'Accounts Plan\'!D:D,MATCH(B{row},\'Accounts Plan\'!G:G,0)),"")' },
  { header: 'Country',         width: 120,
    formula: '=IFERROR(INDEX(\'Accounts Plan\'!A:A,MATCH(B{row},\'Accounts Plan\'!G:G,0)),"")' },
  { header: 'Platform',        width: 90,
    formula: '=IFERROR(INDEX(\'Accounts Plan\'!C:C,MATCH(B{row},\'Accounts Plan\'!G:G,0)),"")' },
  { header: 'Media Buyer',     width: 120,
    formula: '=IFERROR(INDEX(\'Accounts Plan\'!F:F,MATCH(B{row},\'Accounts Plan\'!G:G,0)),"")' },
  { header: 'Creative Type',   width: 110 },
  { header: 'Creative Angle',  width: 140 },
  { header: 'Required Count',  width: 110, format: '#,##0' },
  { header: 'Produced Count',  width: 110, format: '#,##0' },
  { header: 'Remaining Count', width: 120, format: '#,##0',
    formula: '=IFERROR(MAX(0,K{row}-L{row}),0)' },
  { header: 'Status',          width: 110 },
  { header: 'Priority',        width: 90  },
  { header: 'Deadline',        width: 110, format: 'yyyy-mm-dd' },
  { header: 'Owner',           width: 160 },
  { header: 'Asset Link',      width: 220 },
  { header: 'Notes',           width: 260 },
];

/** How many empty entry rows to pre-format on entry sheets. */
const ENTRY_BUFFER_ROWS = {
  [SHEETS.RESULTS_LOG]:      500,
  [SHEETS.CREATIVE_TRACKER]: 300,
};
