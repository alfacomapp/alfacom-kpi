// @ts-nocheck
// KPI rules run inside Supabase. Each request gets isolated state and WITA dates.
function createKpiEngine(ctx) {
  const NativeDate = globalThis.Date;
  const WITA_OFFSET = 8 * 60 * 60 * 1000;
  class WitaDate extends NativeDate {
    constructor(...args) {
      if (args.length >= 2) {
        super(NativeDate.UTC(args[0], args[1], args[2] === undefined ? 1 : args[2],
          args[3] || 0, args[4] || 0, args[5] || 0, args[6] || 0) - WITA_OFFSET);
      } else if (args.length === 1) {
        super(args[0]);
      } else {
        super();
      }
    }
    local_() { return new NativeDate(this.getTime() + WITA_OFFSET); }
    getFullYear() { return this.local_().getUTCFullYear(); }
    getMonth() { return this.local_().getUTCMonth(); }
    getDate() { return this.local_().getUTCDate(); }
    getDay() { return this.local_().getUTCDay(); }
    getHours() { return this.local_().getUTCHours(); }
    getTimezoneOffset() { return -480; }
    setFullYear(...args) { const d = this.local_(); d.setUTCFullYear(...args); return this.setTime(d.getTime() - WITA_OFFSET); }
    setMonth(...args) { const d = this.local_(); d.setUTCMonth(...args); return this.setTime(d.getTime() - WITA_OFFSET); }
    setDate(...args) { const d = this.local_(); d.setUTCDate(...args); return this.setTime(d.getTime() - WITA_OFFSET); }
    setHours(...args) { const d = this.local_(); d.setUTCHours(...args); return this.setTime(d.getTime() - WITA_OFFSET); }
  }
  const Date = WitaDate;
  const cacheData = new Map();
  cacheData.set('session:' + ctx.jwt, JSON.stringify({
    ...ctx.userRecord, authSource: 'sla-v1', slaExpiresAt: ctx.expiresAt
  }));
  const CacheService = { getScriptCache: () => ({
    get: key => cacheData.get(key) || null,
    put: (key, value) => { cacheData.set(key, value); },
    putAll: data => { Object.keys(data).forEach(key => cacheData.set(key, data[key])); },
    getAll: keys => Object.fromEntries(keys.filter(key => cacheData.has(key)).map(key => [key, cacheData.get(key)])),
    remove: key => { cacheData.delete(key); }
  }) };
  const scriptProperties = new Map();
  const PropertiesService = { getScriptProperties: () => ({
    getProperty: key => scriptProperties.get(key) || null,
    setProperty: (key, value) => { scriptProperties.set(key, value); },
    deleteProperty: key => { scriptProperties.delete(key); }
  }) };
  const LockService = { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) };
  const Session = { getScriptTimeZone: () => 'Asia/Makassar' };
  const Utilities = {
    getUuid: () => crypto.randomUUID(),
    formatDate: (value, timezone, pattern) => {
      const d = new WitaDate(value);
      const pad = n => String(n).padStart(2, '0');
      const parts = {
        yyyy: String(d.getFullYear()), MM: pad(d.getMonth() + 1), M: String(d.getMonth() + 1),
        dd: pad(d.getDate()), HH: pad(d.getHours()),
        mm: pad(d.local_().getUTCMinutes()), ss: pad(d.local_().getUTCSeconds())
      };
      return String(pattern).replace(/yyyy|MM|dd|HH|mm|ss|M/g, key => parts[key]);
    }
  };

/*
 * KPI Karyawan - Supabase storage + Apps Script business logic.
 *
 * Cara pakai:
 * 1. Simpan KPI_SUPABASE_SECRET_KEY dan SHARED_SECRET di Script Properties.
 * 2. Deploy sebagai Web app melalui Google Apps Script.
 * 3. Login pengguna berasal dari Lobby SLA; frontend di GitHub Pages.
 * 4. Tabel KPI berada di Supabase; absensi memakai tabel SLA yang sudah ada.
 */

const KPI_APP = {
  name: 'KPI Karyawan',
  version: '2.0.0-supabase',
  timezone: 'Asia/Makassar',
  cacheSeconds: 90,
  sessionSeconds: 21600,
  workdayStartHour: 8,
  workdayEndHour: 17,
  uploadRootProperty: 'KPI_UPLOAD_ROOT_FOLDER_ID',
  cacheVersionProperty: 'KPI_DATA_VERSION',
  sheets: {
    users: {
      name: 'users',
      headers: [
        'Id', 'Username', 'Name', 'Role', 'Location', 'Email', 'Phone',
        'PasswordSalt', 'PasswordHash', 'Active', 'CreatedAt', 'UpdatedAt', 'LastLogin'
      ]
    },
    notes: {
      name: 'notes',
      headers: [
        'Id', 'Text', 'Done', 'CreatedById', 'CreatedByName',
        'CreatedAt', 'UpdatedAt', 'UpdatedById',
        'AssignedToId', 'AssignedToName', 'AssignedTaskId', 'AttachmentUrlsJson'
      ]
    },
    reports: {
      name: 'reports',
      headers: [
        'Id', 'TaskType', 'TaskLabel', 'ReporterId', 'ReporterName', 'ReporterRole',
        'Location', 'ReportDate', 'Amount', 'PayloadJson', 'AttachmentUrlsJson',
        'Status', 'CreatedAt', 'UpdatedAt'
      ]
    },
    tasks: {
      name: 'tasks',
      headers: [
        'Id', 'TaskType', 'Title', 'AssigneeRole', 'AssigneeLocation', 'AssigneeName',
        'RelatedReportId', 'TimeLimitHours', 'StartedAt', 'Status', 'KpiStatus',
        'PayloadJson', 'AttachmentUrlsJson', 'CreatedById', 'CreatedByName',
        'CreatedAt', 'UpdatedAt', 'CompletedAt', 'CompletedBy', 'Notes', 'PeriodKey'
      ]
    },
    absen: {
      name: 'absen',
      headers: ['tanggal', 'nama', 'status']
    },
    activityLogs: {
      name: 'activity_logs',
      headers: [
        'Id', 'UserId', 'UserName', 'Role', 'Location',
        'Action', 'DetailJson', 'Url', 'UserAgent', 'CreatedAt'
      ]
    }
  }
};

const ROLE_LABELS = {
  owner: 'Owner',
  manager: 'Manager',
  supervisor: 'Supervisor',
  auditor: 'Auditor',
  admin_kendari: 'Admin Kendari',
  admin_raha: 'Admin Raha',
  sales_director: 'Sales Director',
  user: 'User'
};

const KPI_LABELS = {
  berjalan: 'Berjalan',
  pause: 'Pause',
  tepat_waktu: 'Tepat Waktu',
  meleset: 'Meleset'
};

const MONTH_LABELS = [
  'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
  'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'
];

const REPORT_TYPES = {
  note_tugas: {
    label: 'Tugas Notes',
    roles: [],
    timeLimitHours: 24
  },
  kasbon_di_atas_limit: {
    label: 'Upload Bukti Persetujuan Pengambilan Kasbon di Atas Limit',
    roles: ['admin_kendari', 'admin_raha'],
    timeLimitHours: 0,
    excludeFromKpi: true
  },
  stok_opname_raha: {
    label: 'Stok Opname', roles: ['admin_raha'], timeLimitHours: 0, excludeFromKpi: true
  },
  stok_opname_auditor: {
    label: 'Stok Opname', roles: ['auditor'], timeLimitHours: 24, deadlineHour: 23, deadlineMinute: 59
  },
  audit_alat_teknisi: {
    label: 'Audit Alat-Alat Teknisi', roles: ['auditor'], timeLimitHours: 24, deadlineHour: 23, deadlineMinute: 59
  },
  pendapatan_harian: {
    label: 'Pendapatan Harian',
    roles: ['admin_kendari', 'admin_raha'],
    timeLimitHours: 24
  },
  bukti_storan_bank: {
    label: 'Bukti Storan Bank',
    roles: ['admin_raha'],
    timeLimitHours: 24
  },
  laporan_akun_bank: {
    label: 'Laporan Akun Bank Pekanan',
    roles: ['admin_kendari'],
    timeLimitHours: 144
  },
  laporan_keadaan_kas_bank: {
    label: 'Laporan Keadaan Kas Bank',
    roles: ['admin_kendari'],
    timeLimitHours: 14,
    deadlineHour: 22
  },
  follow_up_nota_tagihan: {
    label: 'Follow up nota tagihan ke user',
    roles: ['admin_raha'],
    timeLimitHours: 0
  },
  laporan_saldo_bank_jago: {
    label: 'Laporan Isi Saldo Bank Jago',
    roles: ['admin_kendari'],
    timeLimitHours: 48,
    deadlineWeekday: 2
  },
  audit_bank_jago: {
    label: 'Stor Laporan Audit Bank Jago',
    roles: ['auditor'],
    timeLimitHours: 72,
    periodDays: 3
  },
  sales_upload_harian_10: {
    label: 'Upload Harian Sales Director 10 File',
    roles: ['sales_director'],
    timeLimitHours: 24,
    deadlineHour: 23,
    deadlineMinute: 59
  },
  sales_upload_harian_1_10: {
    label: 'Upload Harian Sales Director 1-10 File',
    roles: ['sales_director'],
    timeLimitHours: 24,
    deadlineHour: 23,
    deadlineMinute: 59
  },
  sales_penawaran: {
    label: 'Buat Penawaran',
    roles: ['sales_director'],
    timeLimitHours: 24
  },
  rekap_storan_setengah_bulan: {
    label: 'Laporan Ganti Oli',
    roles: ['admin_raha'],
    timeLimitHours: 288,
    deadlineDay: 12
  },
  input_pengiriman: {
    label: 'Input Pengiriman Barang',
    roles: ['admin_kendari', 'admin_raha'],
    timeLimitHours: 24
  },
  rincian_barang_tiba: {
    label: 'Rincian Barang Tiba',
    roles: ['admin_kendari', 'admin_raha'],
    timeLimitHours: 48
  },
  audit_harian: {
    label: 'Audit Harian',
    roles: ['auditor'],
    timeLimitHours: 24
  },
  audit_pekanan: {
    label: 'Audit Pekanan',
    roles: ['auditor'],
    timeLimitHours: 168
  },
  audit_kasbon: {
    label: 'Pemeriksaan Persetujuan Kasbon',
    roles: ['auditor'],
    timeLimitHours: 24
  },
  audit_barang_tiba: {
    label: 'Pemeriksaan Rincian Barang Tiba',
    roles: ['auditor'],
    timeLimitHours: 48
  },
  audit_nota_ipos: {
    label: 'Sinkronisasi Data Pekerjaan Masuk dengan IPOS',
    roles: ['auditor'],
    timeLimitHours: 336
  },
  audit_piutang: {
    label: 'Audit Piutang',
    roles: ['auditor'],
    timeLimitHours: 336
  },
  audit_hutang: {
    label: 'Audit Hutang',
    roles: ['auditor'],
    timeLimitHours: 336
  },
  revisi_audit: {
    label: 'Upload Revisi Hasil Audit',
    roles: ['admin_kendari', 'admin_raha', 'auditor'],
    timeLimitHours: 24
  },
  audit_revisi: {
    label: 'Pemeriksaan Revisi Audit',
    roles: ['auditor'],
    timeLimitHours: 24
  },
  laporan_investor: {
    label: 'Stor Laporan Investor',
    roles: ['auditor'],
    timeLimitHours: 360,
    deadlineDay: 15
  },
  laporan_raport_fee_freelance: {
    label: 'Stor Laporan Raport & Fee Freelance',
    roles: ['auditor'],
    timeLimitHours: 240,
    deadlineDay: 10
  }
};

const NOTE_REACTIONS = ['👍🏽', '🏳️', '⭐', '🔥', '❤️', '💎', '🕋'];

const BANK_ACCOUNT_BANKS = {
  bri_kendari: 'BRI Kendari',
  bri_raha: 'BRI Raha',
  mandiri: 'Mandiri',
  bank_sultra: 'Bank Sultra',
  aladin_syariah: 'Bank Aladin Syariah'
};

const INVESTOR_CHECK_LABELS = {
  analisa_laba_jual: 'Cek analisa laba jual',
  pegangan_karyawan: 'Cek pegangan karyawan di masing-masing akun piutang mereka',
  validasi_sales: 'Validasi sales kirim ke Abu Caca untuk cek',
  laporan_bank_jago: 'Pastikan laporan Bank Jago sudah terinput pada bulan yang mau dilaporkan laba ruginya',
  penjualan_kredit_bersih: 'Pastikan bulan yang akan di laporkan sudah bersih dari penjualan kredit.'
};

const REPORT_FILE_LIMITS = {
  kasbon_di_atas_limit: { approvalProof: [10, 10] },
  stok_opname_raha: { stockListPhoto: [10, 10], iposStockProof: [10, 10] },
  stok_opname_auditor: { stockListPhoto: [10, 10], iposStockProof: [10, 10] },
  audit_alat_teknisi: { technicianTablePhoto: [10, 10] },
  pendapatan_harian: { physicalCash: [10, 10], cashierState: [10, 10], notaAttachments: [10, 10], bankProof: [1, 10] },
  bukti_storan_bank: { bankProof: [1, 8] },
  laporan_akun_bank: { bankAccountProof: [50, 10], bankStatement: [50, 10] },
  laporan_keadaan_kas_bank: { bankCashStateProof: [10, 10] },
  follow_up_nota_tagihan: { followUpProof: [10, 10] },
  laporan_saldo_bank_jago: { saldoProof: [10, 10] },
  rekap_storan_setengah_bulan: { storanProof: [10, 10] },
  sales_upload_harian_10: { salesFiles: [10, 10] },
  sales_upload_harian_1_10: { salesFiles: [10, 10] },
  sales_penawaran: { proposalProof: [10, 10] },
  input_pengiriman: {},
  rincian_barang_tiba: { arrivalProof: [10, 10] },
  audit_harian: { auditProof: [10, 10] },
  audit_pekanan: { auditProof: [10, 10] },
  audit_bank_jago: { auditProof: [10, 10] },
  audit_kasbon: { auditProof: [10, 10] },
  audit_barang_tiba: { auditProof: [10, 10] },
  audit_nota_ipos: { auditProof: [10, 10] },
  audit_piutang: { auditProof: [10, 10] },
  audit_hutang: { auditProof: [10, 10] },
  revisi_audit: { revisionProof: [10, 10] },
  audit_revisi: { auditProof: [10, 10] },
  laporan_investor: {},
  laporan_raport_fee_freelance: { reportProof: [10, 10] }
};

const PERIOD_REPORT_TASK_TYPES = new Set([
  'pendapatan_harian', 'laporan_akun_bank', 'laporan_keadaan_kas_bank',
  'laporan_saldo_bank_jago', 'rekap_storan_setengah_bulan',
  'sales_upload_harian_10', 'sales_upload_harian_1_10', 'audit_bank_jago',
  'laporan_investor', 'laporan_raport_fee_freelance', 'stok_opname_auditor', 'audit_alat_teknisi'
]);

const SELF_INITIATED_REPORT_TYPES = new Set([
  'kasbon_di_atas_limit', 'stok_opname_raha', 'follow_up_nota_tagihan', 'input_pengiriman'
]);

function doGet() {
  return responseJson({
    ok: true,
    name: KPI_APP.name,
    version: KPI_APP.version,
    message: 'Backend aktif. Frontend berjalan dari GitHub melalui Cloudflare Worker.'
  });
}

function doPost(e) {
  try {
    const contents = JSON.parse(e && e.postData && e.postData.contents || '{}');
    const expectedSecret = PropertiesService.getScriptProperties().getProperty('SHARED_SECRET');

    if (!expectedSecret) {
      return responseJson({ ok: false, message: 'Akses Ditolak: Secret Key backend belum disetel.' });
    }

    if (contents.secret !== expectedSecret) {
      return responseJson({ ok: false, message: 'Akses Ditolak: Secret Key tidak valid!' });
    }

    const action = contents.action;
    const args = contents.args || [];
    const allowedActions = [
      'apiLoginSla',
      'apiLogout',
      'apiGetSession',
      'apiGetDashboard',
      'apiSaveKpiCardOrder',
      'apiGetTaskTimeHistory',
      'apiCreateNote',
      'apiUpdateNote',
      'apiDeleteNote',
      'apiAddNoteComment',
      'apiEditNoteComment',
      'apiReactNote',
      'apiUpdateTaskStatus',
      'apiExtendTaskDeadline',
      'apiGetForgetCorrectionQuota',
      'apiApplyForgetCorrection',
      'apiGetTaskManager',
      'apiSaveTaskAssignments',
      'apiAssignExistingTask',
      'apiAssignExistingTasks',
      'apiCreateManagedUser',
      'apiGetReportMeta',
      'apiSubmitReport',
      'apiGetUploadedFile',
      'apiUpdateProfile',
      'apiUpdateTaskColumnPreferences',
      'apiLogActivity'
    ];

    if (allowedActions.indexOf(action) === -1 || typeof globalThis[action] !== 'function') {
      return responseJson({ ok: false, message: 'Aksi "' + action + '" tidak diizinkan atau tidak ditemukan.' });
    }

    return responseJson(globalThis[action].apply(null, args));
  } catch (error) {
    return responseJson({ ok: false, message: 'Server Error: ' + error.toString() });
  }
}

function responseJson(data) {
  return ContentService.createTextOutput(JSON.stringify(data))
    .setMimeType(ContentService.MimeType.JSON);
}


function onOpen() {
  SpreadsheetApp.getUi().createMenu('KPI App')
    .addItem('Periksa Supabase KPI', 'setupApp')
    .addItem('Pasang Trigger Harian', 'installDailyTrigger').addToUi();
}

function setupApp() {
  setupSpreadsheet_(true);
  ensureKpiTasksAndStatus_(true);
  return ok_({ message: 'Database KPI Supabase siap. Login melalui Lobby SLA.' });
}

function installDailyTrigger() {
  const existing = ScriptApp.getProjectTriggers().filter(function(trigger) {
    return trigger.getHandlerFunction() === 'scheduledDailyCheck';
  });

  existing.forEach(function(trigger) {
    ScriptApp.deleteTrigger(trigger);
  });

  ScriptApp.newTrigger('scheduledDailyCheck')
    .timeBased()
    .everyDays(1)
    .atHour(7)
    .create();

  return ok_({ message: 'Trigger harian terpasang. Sistem akan cek tugas berkala setiap pagi.' });
}

function scheduledDailyCheck() {
  setupSpreadsheet_(true);
  ensureKpiTasksAndStatus_(true);
}


function apiLogin() {
  return fail_(new Error('Login KPI hanya melalui Lobby SLA.'));
}

const SLA_SUPABASE_URL = 'https://oozkqjgllubhjctnkxwl.supabase.co';
const SLA_SUPABASE_ANON_KEY = 'sb_publishable_Wa3EUtroPjqwfCkJOyRSSw_MWnMXH6E';

function peranKpiDariSla_(profil, login) {
  const role = String(profil && profil.role || '').trim().toLowerCase();
  const branch = String(profil && profil.hak_akses_cabang || '').trim().toLowerCase();
  const username = String(login || '').trim().toLowerCase();
  if (role === 'direktur') return { role: 'owner', location: 'all' };
  if (role === 'manager') return { role: username === 'abuanis' ? 'supervisor' : 'manager', location: 'all' };
  if (role === 'teknisi' && username === 'alif') return { role: 'admin_raha', location: 'raha' };
  if (role === 'admin_raha' || (role === 'admin' && branch === 'raha'))
    return { role: 'admin_raha', location: 'raha' };
  if (role === 'admin' && ['', 'semua', 'kendari'].indexOf(branch) !== -1)
    return { role: 'admin_kendari', location: 'kendari' };
  if (role === 'sales' && username === 'juna' && branch === 'kendari')
    return { role: 'sales_director', location: 'sales' };
  throw new Error('Akun SLA ini tidak memiliki akses KPI.');
}

function verifikasiIdentitasSlaKpi_(token) {
  token = String(token || '');
  if (token.length > 12000 || token.split('.').length !== 3)
    throw new Error('Sesi SLA tidak valid. Buka KPI melalui Lobby SLA.');
  const headers = { apikey: SLA_SUPABASE_ANON_KEY, Authorization: 'Bearer ' + token };
  const auth = UrlFetchApp.fetch(SLA_SUPABASE_URL + '/auth/v1/user', {
    method: 'get', headers: headers, muteHttpExceptions: true
  });
  if (auth.getResponseCode() !== 200)
    throw new Error('Sesi SLA sudah berakhir. Buka KPI melalui Lobby SLA.');
  const user = JSON.parse(auth.getContentText());
  const email = String(user.email || '').trim().toLowerCase();
  if (!/^[a-z0-9._-]{1,80}@alfacom\.local$/.test(email) || !user.id)
    throw new Error('Identitas SLA tidak valid.');
  const claims = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(token.split('.')[1])).getDataAsString());
  const expiresAt = Number(claims.exp) * 1000;
  if (claims.sub !== user.id || !isFinite(expiresAt) || expiresAt <= Date.now())
    throw new Error('Sesi SLA sudah berakhir. Buka KPI melalui Lobby SLA.');
  const login = email.slice(0, -'@alfacom.local'.length);
  const url = SLA_SUPABASE_URL + '/rest/v1/users?username_login=eq.' +
    encodeURIComponent(login) + '&select=username,username_login,role,hak_akses_cabang&limit=2';
  const response = UrlFetchApp.fetch(url, { method: 'get', headers: headers, muteHttpExceptions: true });
  if (response.getResponseCode() !== 200)
    throw new Error('Profil SLA belum dapat diverifikasi.');
  const rows = JSON.parse(response.getContentText());
  if (!Array.isArray(rows) || rows.length !== 1 ||
      String(rows[0].username_login || '').trim().toLowerCase() !== login)
    throw new Error('Profil SLA tidak sesuai dengan akun yang login.');
  const access = peranKpiDariSla_(rows[0], login);
  return { username: login, role: access.role, location: access.location, expiresAt: expiresAt };
}

function simpanSesiSlaKpi_(token, session) {
  const seconds = Math.min(KPI_APP.sessionSeconds, Math.floor((session.slaExpiresAt - Date.now()) / 1000));
  if (!isFinite(seconds) || seconds < 1) throw new Error('Sesi SLA sudah berakhir.');
  CacheService.getScriptCache().put(sessionKey_(token), JSON.stringify(session), seconds);
}

function apiLoginSla(accessToken) {
  try {
    const identity = verifikasiIdentitasSlaKpi_(accessToken);
    setupSpreadsheet_();
    const matches = readObjects_('users').filter(function(row) {
      return String(row.Active).toLowerCase() !== 'false' &&
        normalizeRole_(row.Role) === identity.role && getUserLocation_(row) === identity.location;
    });
    if (matches.length !== 1) throw new Error('Akun KPI untuk peran ini belum tersedia atau ambigu.');
    const user = sanitizeUser_(matches[0]);
    const token = Utilities.getUuid() + Utilities.getUuid();
    simpanSesiSlaKpi_(token, Object.assign({}, user, {
      authSource: 'sla-v1', slaUsername: identity.username,
      slaRole: identity.role, slaLocation: identity.location,
      slaExpiresAt: identity.expiresAt, slaAccessToken: accessToken
    }));
    updateObjectById_('users', user.Id, function(row) {
      row.LastLogin = new Date(); row.UpdatedAt = new Date(); return row;
    });
    return ok_({ token: token, user: user, menus: menusForUser_(user) });
  } catch (error) { return fail_(error); }
}

function apiLogout(token) {
  try {
    if (token) {
      CacheService.getScriptCache().remove(sessionKey_(token));
    }
    return ok_({ message: 'Logout berhasil.' });
  } catch (error) {
    return fail_(error);
  }
}

function apiLogActivity(token, request) {
  try {
    const user = requireUser_(token);
    setupSpreadsheet_();

    const payload = request || {};
    const action = String(payload.action || '').slice(0, 120);
    if (!shouldLogActivity_(action)) {
      return ok_({ message: 'Aktivitas dilewati.' });
    }

    appendObject_('activityLogs', {
      Id: makeId_('LOG'),
      UserId: user.Id,
      UserName: user.Name,
      Role: user.Role,
      Location: user.Location,
      Action: action,
      DetailJson: JSON.stringify(payload.detail || {}),
      Url: String(payload.url || '').slice(0, 500),
      UserAgent: String(payload.userAgent || '').slice(0, 500),
      CreatedAt: new Date()
    }, true);

    return ok_({ message: 'Aktivitas dicatat.' });
  } catch (error) {
    return fail_(error);
  }
}

function shouldLogActivity_(action) {
  return ['note_edit', 'note_delete'].indexOf(String(action || '')) !== -1;
}

function latestAppInformation_() {
  return readObjects_('notes').filter(function(note) { return note.NoteType === 'information'; })
    .reduce(function(latest, note) {
      if (!latest) return note;
      const latestAt = Date.parse(latest.UpdatedAt || latest.CreatedAt || '') || 0;
      const noteAt = Date.parse(note.UpdatedAt || note.CreatedAt || '') || 0;
      return noteAt >= latestAt ? note : latest;
    }, null);
}

function apiGetSession(token) {
  try {
    const user = requireUser_(token);
    const latestInformation = latestAppInformation_();
    return ok_({
      user: user,
      menus: menusForUser_(user),
      appInformation: latestInformation ? String(latestInformation.Text || '') : ''
    });
  } catch (error) {
    return fail_(error);
  }
}

function apiGetDashboard(token, filters) {
  try {
    const user = requireUser_(token);
    // Recover scheduled tasks when the daily maintenance request was missed.
    // Period keys keep existing reports and auditor status decisions intact.
    if (ctx.recoverScheduledTasks) ensureKpiTasksAndStatus_(false);
    if (isAuditReviewer_(user.Role)) {
      ensureCurrentLocationAudits_(new Date(), readObjects_('tasks'), { Id: 'system', Name: 'System' });
      ensureAuditorInventoryTasks_(new Date(), readObjects_('tasks'), readObjects_('users'), { Id: 'system', Name: 'System' });
    }

    const safeFilters = filters || {};
    const period = normalizeDashboardPeriod_(safeFilters);
    const activeUsers = getActiveUsers_();
    const noteCreatorFilter = normalizeNoteCreatorFilter_(safeFilters.creatorId);
    const allNotes = readObjects_('notes');
    const notes = getNotesForDashboard_(noteCreatorFilter, allNotes, activeUsers, user.Id);
    const focusNoteId = String(safeFilters.focusNoteId || '');
    if (focusNoteId && !notes.some(function(note) { return note.id === focusNoteId; })) {
      const focused = allNotes.find(function(note) { return note.Id === focusNoteId; });
      if (focused) Array.prototype.push.apply(notes, getNotesForDashboard_('__all', [focused], activeUsers, user.Id));
    }
    const currentUserRow = readObjects_('users').find(function(row) { return row.Id === user.Id; });
    const seenMentionIds = parseJsonSafe_(currentUserRow && currentUserRow.SeenNoteMentionIdsJson, []);
    const noteMentions = getNoteMentionsForUser_(allNotes, user.Id, seenMentionIds);
    const noteCreators = getNoteCreators_(activeUsers);
    const now = new Date();
    const allTaskRows = readObjects_('tasks');
    const taskRowsById = Object.fromEntries(allTaskRows.map(function(task) { return [task.Id, task]; }));
    const visibleDashboardTasks = allTaskRows.filter(function(task) {
      return canUserSeeDashboardTask_(task);
    });
    const periodOptions = dashboardPeriodOptions_(visibleDashboardTasks, period, taskRowsById);
    const periodTasks = visibleDashboardTasks.filter(function(task) {
      return isTaskInDashboardPeriod_(task, period, taskRowsById);
    });
    const attendanceMap = periodTasks.length ? getAttendanceMap_() : {};
    const reportIndex = indexAuditSourceReports_(readObjects_('reports'));
    const dashboardTasks = periodTasks.map(function(task) {
      const enriched = cashBankTaskForViewer_(enrichTask_(task, now, attendanceMap), user);
      enriched.canUseForgetCorrection = canUserCorrectForgottenTask_(user,
        notificationRecipientForTask_(task, activeUsers));
      const revisionAnswer = sourceRevisionAnswerForAudit_(task, taskRowsById);
      if (revisionAnswer) enriched.payload.revisionAnswerAt = revisionAnswer.submittedAt;
      if (enriched.taskType === 'audit_pekanan')
        enriched.payload.auditBankReports = auditBankReportsForCurrentRevision_(task, taskRowsById);
      const sourceId = String(enriched.payload && enriched.payload.sourceTaskId || '');
      const sourceTask = taskRowsById[sourceId];
      if (sourceTask && isAuditReviewer_(enriched.assigneeRole))
        enriched.linkedReferenceNumber = Number(sourceTask.ReferenceNumber || sourceTask.__Sequence || 0);
      enriched.submissionHistory = submissionHistoryForTask_(task, reportIndex);
      if (task.TaskType === 'laporan_keadaan_kas_bank' && user.Role !== 'admin_kendari') {
        enriched.submissionHistory = enriched.submissionHistory.map(function(entry) {
          const fields = Object.assign({}, entry.fields || {});
          delete fields.bankCashEntries;
          delete fields.bankCashTotal;
          return Object.assign({}, entry, { fields: fields });
        });
      }
      enriched.canAddAttachments = canUserAppendTaskFiles_(user, task, enriched);
      return enriched;
    });
    const revisionAlerts = revisionAlertsForUser_(user, allTaskRows, now, attendanceMap);

    const cards = getVisibleCards_(user, activeUsers).map(function(card) {
      return buildCardMetric_(card, dashboardTasks);
    });

    let selectedCardKey = safeFilters.cardKey || defaultCardKeyForUser_(user, cards);
    let selectedCard = cards.find(function(card) {
      return card.key === selectedCardKey;
    });
    if (!selectedCard && cards.length) {
      selectedCard = cards[0];
      selectedCardKey = selectedCard.key;
    }

    const selectedCardTasks = selectedCard ? tasksForCard_(dashboardTasks, selectedCard) : [];
    if (selectedCardKey === 'sales_director') {
      addSalesMonthlyFileCumulative_(selectedCardTasks, period);
    }
    let detailTasks = selectedCardTasks.slice();
    if (safeFilters.taskType) {
      detailTasks = detailTasks.filter(function(task) {
        return task.taskType === safeFilters.taskType;
      });
    }
    if (safeFilters.kpiStatus) {
      const requestedStatus = String(safeFilters.kpiStatus);
      const filterStatus = normalizeKpiStatus_(requestedStatus);
      detailTasks = detailTasks.filter(function(task) {
        if (requestedStatus === 'meleset_done') {
          return task.kpiStatus === 'meleset' && task.status === 'selesai';
        }
        if (requestedStatus === 'meleset') {
          return task.kpiStatus === 'meleset' && task.status === 'berjalan';
        }
        if (requestedStatus === 'berjalan') return task.displayKpiStatus === 'berjalan';
        return filterStatus === 'pause' ? task.displayKpiStatus === 'pause' : task.kpiStatus === filterStatus;
      });
    }
    if (safeFilters.auditStatus) {
      const auditStatus = String(safeFilters.auditStatus || '').trim().toLowerCase();
      detailTasks = detailTasks.filter(function(task) {
        const taskAuditStatus = String(task.payload.auditStatus || task.payload.status || '').trim().toLowerCase();
        return taskAuditStatus === auditStatus;
      });
    }

    const dashboardTaskSort = user.Role === 'manager' ? sortManagerDashboardTasks_ : sortTasks_;
    detailTasks.sort(dashboardTaskSort);

    const taskTypes = uniqueTaskTypes_(selectedCardTasks);

    return ok_({
      serverNow: new Date().toISOString(),
      user: user,
      notes: notes,
      noteMentions: noteMentions,
      mentionUsers: activeUsers.map(function(entry) { return { id: entry.Id, name: entry.Name || entry.Username || entry.Id }; }),
      noteCreators: noteCreators,
      revisionAlerts: revisionAlerts,
      assignableUsers: getAssignableNoteUsers_(activeUsers),
      period: period,
      periodOptions: periodOptions,
      cards: cards,
      selectedCard: selectedCardKey,
      taskTypes: taskTypes,
      cardTasks: selectedCardTasks.slice().sort(dashboardTaskSort).slice(0, 800),
      tasks: detailTasks.slice(0, 400),
      canEditTaskStatus: user.Role === 'owner' || user.Role === 'auditor' || user.Role === 'manager',
      canEditTaskTimer: user.Role === 'manager' || user.Role === 'owner'
    });
  } catch (error) {
    return fail_(error);
  }
}

function apiGetTaskTimeHistory(token, taskId) {
  try {
    const user = requireUser_(token);
    const task = readObjects_('tasks').find(function(row) { return row.Id === String(taskId || ''); });
    if (!task || !canUserSeeDashboardTask_(task)) throw new Error('Tugas tidak ditemukan.');
    const now = new Date();
    const attendanceMap = getAttendanceMap_();
    const enriched = enrichTask_(task, now, attendanceMap);
    if (!canUserSeeTask_(user, enriched)) throw new Error('Anda tidak dapat melihat riwayat tugas ini.');
    return ok_({ taskId: task.Id, history: buildTaskTimeHistory_(task, now, attendanceMap, enriched.timer) });
  } catch (error) {
    return fail_(error);
  }
}

function apiFindTaskByNumber(token, referenceNumber, view) {
  try {
    const user = requireUser_(token);
    const number = Number(referenceNumber);
    if (!Number.isSafeInteger(number) || number < 1 || !['dashboard', 'laporan'].includes(view))
      throw new Error('Nomor tugas tidak valid.');
    const taskRows = readObjects_('tasks');
    const task = taskRows.find(function(row) {
      return Number(row.ReferenceNumber || row.__Sequence || 0) === number;
    });
    if (!task || !canUserSeeDashboardTask_(task)) throw new Error('Nomor tugas tidak ditemukan.');
    const now = new Date();
    const attendanceMap = getAttendanceMap_();
    let enriched = enrichTask_(task, now, attendanceMap);
    if (!canUserSeeTask_(user, enriched) ||
        (view === 'laporan' && !isReportTaskAssignedToUser_(user, enriched)))
      throw new Error('Nomor tugas tidak ditemukan.');
    enriched.canUseForgetCorrection = canUserCorrectForgottenTask_(user,
      notificationRecipientForTask_(task));
    const period = taskDashboardPeriod_(enriched);
    const cards = getVisibleCards_(user, getActiveUsers_());
    const card = cards.find(function(item) { return tasksForCard_([enriched], item).length; });
    if (!period || !card) throw new Error('Nomor tugas tidak ditemukan.');
    const rowsById = Object.fromEntries(taskRows.map(function(row) { return [row.Id, row]; }));
    const reportIndex = indexAuditSourceReports_(readObjects_('reports'));
    reportIndex.tasksById = rowsById;
    const revisionAnswer = sourceRevisionAnswerForAudit_(task, rowsById);
    if (revisionAnswer) enriched.payload.revisionAnswerAt = revisionAnswer.submittedAt;
    if (enriched.taskType === 'audit_pekanan')
      enriched.payload.auditBankReports = auditBankReportsForCurrentRevision_(task, rowsById);
    enriched.submissionHistory = submissionHistoryForTask_(task, reportIndex);
    if (isAuditReviewer_(user.Role)) enriched = attachSourceFilesForAuditor_(enriched, reportIndex);
    if (view === 'dashboard') {
      enriched = cashBankTaskForViewer_(enriched, user);
      if (task.TaskType === 'laporan_keadaan_kas_bank' && user.Role !== 'admin_kendari') {
        enriched.submissionHistory = enriched.submissionHistory.map(function(entry) {
          const fields = Object.assign({}, entry.fields || {});
          delete fields.bankCashEntries;
          delete fields.bankCashTotal;
          return Object.assign({}, entry, { fields: fields });
        });
      }
      enriched.canAddAttachments = canUserAppendTaskFiles_(user, task, enriched);
    }
    return ok_({ task: enriched, period: period, cardKey: card.key });
  } catch (error) {
    return fail_(error);
  }
}

function apiMarkNoteMentionsSeen(token) {
  try {
    const user = requireUser_(token);
    const allMentions = getNoteMentionsForUser_(readObjects_('notes'), user.Id, [], Infinity);
    updateObjectById_('users', user.Id, function(row) {
      const prior = parseJsonSafe_(row.SeenNoteMentionIdsJson, []);
      const seen = new Set(Array.isArray(prior) ? prior : []);
      allMentions.forEach(function(mention) { seen.add(mention.id); });
      row.SeenNoteMentionIdsJson = JSON.stringify(Array.from(seen).slice(-2000));
      row.UpdatedAt = new Date();
      return row;
    });
    return ok_({ message: 'Tag telah dibuka.' });
  } catch (error) { return fail_(error); }
}

function apiCreateNote(token, request, assigneeId) {
  try {
    const user = requireUser_(token);
    const payload = request && typeof request === 'object'
      ? request
      : { text: request, assigneeId: assigneeId, files: {} };
    const isInformation = String(payload.assigneeId || '') === '__information__';
    if (isInformation && user.Role !== 'manager' && user.Role !== 'owner')
      throw new Error('Hanya Manager atau Owner yang dapat mengatur informasi awal aplikasi.');
    const noteText = String(payload.text || '').trim();
    if (!noteText) {
      throw new Error('Isi note belum diisi.');
    }

    const now = new Date();
    const noteId = makeId_('NOTE');
    const files = payload.files || {};
    validateNotePhotoFiles_(files);
    const mentionedUserIds = noteMentionIds_(noteText, payload.mentionedUserIds, getActiveUsers_());
    const savedFiles = saveUploadedFileGroups_(files, 'notes/' + noteId);
    const assignee = isInformation ? null : getNoteAssignee_(payload.assigneeId);
    const task = assignee ? createNoteTask_(noteId, noteText, user, assignee, now, savedFiles) : null;
    const notificationEvents = noteNotificationEvents_(user, noteText, noteId,
      assignee, mentionedUserIds, task && task.id);

    appendObject_('notes', {
      Id: noteId,
      NoteType: isInformation ? 'information' : '',
      Text: noteText,
      MentionsJson: JSON.stringify(mentionedUserIds),
      MentionUpdatedAt: toIso_(now),
      Done: false,
      CreatedById: user.Id,
      CreatedByName: user.Name,
      CreatedAt: now,
      UpdatedAt: now,
      UpdatedById: user.Id,
      AssignedToId: assignee ? assignee.Id : '',
      AssignedToName: assignee ? assignee.Name : '',
      AssignedTaskId: task ? task.id : '',
      AttachmentUrlsJson: JSON.stringify(savedFiles),
      CommentsJson: '[]',
      NotificationEvents: notificationEvents
    });

    touchDataVersion_();
    return ok_({ message: isInformation ? 'Informasi awal aplikasi tersimpan.' : assignee ? 'Note tersimpan dan menjadi tugas.' : 'Note tersimpan.',
      noteId: noteId, assigned: Boolean(assignee), appInformation: isInformation ? noteText : undefined,
      notificationEventIds: notificationEvents.map(function(event) { return event.eventId; }) });
  } catch (error) {
    return fail_(error);
  }
}

function apiUpdateNote(token, noteId, patch) {
  try {
    const user = requireUser_(token);
    const id = String(noteId || '');
    const updates = patch || {};
    const before = readObjects_('notes').find(function(note) {
      return note.Id === id;
    });
    if (!before) {
      throw new Error('Note tidak ditemukan.');
    }
    if (before.NoteType === 'information' && user.Role !== 'manager' && user.Role !== 'owner')
      throw new Error('Hanya Manager atau Owner yang dapat mengubah informasi awal aplikasi.');

    const textChanged = typeof updates.text !== 'undefined';
    const doneChanged = typeof updates.done !== 'undefined';

    if (doneChanged && typeof updates.done !== 'boolean') {
      throw new Error('Nilai ceklis note tidak valid.');
    }
    if (doneChanged && !ctx.notePasswordVerified) {
      throw new Error('Masukkan password login untuk mengubah ceklis note.');
    }
    if (doneChanged && before.AssignedToId && user.Id !== before.AssignedToId && user.Role !== 'owner') {
      throw new Error('Hanya user yang ditugaskan atau owner yang dapat ceklis tugas note ini.');
    }

    const mentionedUserIds = textChanged ? noteMentionIds_(updates.text,
      Array.isArray(updates.mentionedUserIds) ? updates.mentionedUserIds : parseJsonSafe_(before.MentionsJson, []), getActiveUsers_()) : null;
    const parsedOldMentions = parseJsonSafe_(before.MentionsJson, []);
    const oldMentions = Array.isArray(parsedOldMentions) ? parsedOldMentions : [];
    const newMentions = textChanged ? mentionedUserIds.filter(function(id) { return oldMentions.indexOf(id) === -1; }) : [];
    const notificationEvents = newMentions.map(function(id) {
      return notificationEvent_(id, 'note_tag', before.AssignedTaskId || '', user.Name,
        'Anda ditandai di Notes KPI.', updates.text, before.Id);
    });
    const updatedNote = updateObjectById_('notes', id, function(row) {
      if (textChanged) {
        const text = String(updates.text || '').trim();
        if (!text) {
          throw new Error('Isi note tidak boleh kosong.');
        }
        row.Text = text;
        row.MentionsJson = JSON.stringify(mentionedUserIds);
        row.MentionUpdatedAt = toIso_(new Date());
        row.Done = false;
        row.NotificationEvents = notificationEvents;
      }

      if (doneChanged) {
        row.Done = Boolean(updates.done);
      }

      row.UpdatedAt = new Date();
      row.UpdatedById = user.Id;
      return row;
    });

    if (updatedNote.AssignedTaskId) {
      if (doneChanged && String(updatedNote.Done).toLowerCase() === 'true') {
        completeNoteTask_(updatedNote.AssignedTaskId, user);
      } else if (textChanged || doneChanged) {
        resetNoteTask_(updatedNote.AssignedTaskId, updatedNote.Text, user);
      }
    }

    touchDataVersion_();
    return ok_({ message: 'Note diperbarui.', appInformation: before.NoteType === 'information'
      ? String((latestAppInformation_() || {}).Text || '') : undefined,
      notificationEventIds: notificationEvents.map(function(event) { return event.eventId; }) });
  } catch (error) {
    return fail_(error);
  }
}

function apiDeleteNote(token, noteId) {
  try {
    const user = requireUser_(token);
    const id = String(noteId || '');
    const note = readObjects_('notes').find(function(row) {
      return row.Id === id;
    });
    if (!note) {
      throw new Error('Note tidak ditemukan.');
    }
    if (note.NoteType === 'information' && user.Role !== 'manager' && user.Role !== 'owner')
      throw new Error('Hanya Manager atau Owner yang dapat menghapus informasi awal aplikasi.');
    if (String(note.CreatedById || '') !== user.Id) {
      throw new Error('Hanya pembuat note yang dapat menghapus note ini.');
    }
    if (note.AssignedTaskId) {
      deleteTaskQuiet_(note.AssignedTaskId);
    }
    deleteObjectById_('notes', id);
    touchDataVersion_();
    return ok_({ message: 'Note dihapus.', appInformation: note.NoteType === 'information'
      ? String((latestAppInformation_() || {}).Text || '') : undefined });
  } catch (error) {
    return fail_(error);
  }
}

function apiAddNoteComment(token, noteId, commentText, mentionedUserIds) {
  try {
    const user = requireUser_(token);
    const id = String(noteId || '').trim();
    const text = String(commentText || '').replace(/\s+/g, ' ').trim();
    if (!id) throw new Error('Note tidak ditemukan.');
    if (!text) throw new Error('Komentar belum diisi.');
    if (text.length > 1000) throw new Error('Komentar maksimal 1000 karakter.');
    const mentions = noteMentionIds_(text, mentionedUserIds, getActiveUsers_());
    const notificationEvents = mentions.map(function(recipientId) {
      return notificationEvent_(recipientId, 'note_tag', '', user.Name,
        'Anda ditandai dalam komentar Notes KPI.', text, id);
    });

    updateObjectById_('notes', id, function(row) {
      const comments = parseJsonSafe_(row.CommentsJson, []);
      const safeComments = Array.isArray(comments) ? comments.slice(-199) : [];
      safeComments.push({
        id: makeId_('CMT'), text: text, mentionedUserIds: mentions, createdById: user.Id,
        createdByName: user.Name, createdAt: toIso_(new Date())
      });
      row.CommentsJson = JSON.stringify(safeComments);
      row.NotificationEvents = notificationEvents;
      row.UpdatedAt = new Date();
      row.UpdatedById = user.Id;
      return row;
    });

    touchDataVersion_();
    return ok_({ message: 'Komentar tersimpan.',
      notificationEventIds: notificationEvents.map(function(event) { return event.eventId; }) });
  } catch (error) {
    return fail_(error);
  }
}

function apiEditNoteComment(token, noteId, commentId, commentText, mentionedUserIds) {
  try {
    const user = requireUser_(token);
    const id = String(noteId || '').trim();
    const targetId = String(commentId || '').trim();
    const text = String(commentText || '').replace(/\s+/g, ' ').trim();
    if (!id || !targetId) throw new Error('Komentar tidak ditemukan.');
    if (!text) throw new Error('Komentar belum diisi.');
    if (text.length > 1000) throw new Error('Komentar maksimal 1000 karakter.');

    let notificationEvents = [];
    updateObjectById_('notes', id, function(row) {
      const comments = parseJsonSafe_(row.CommentsJson, []);
      if (!Array.isArray(comments)) throw new Error('Komentar tidak ditemukan.');
      const comment = comments.find(function(item) { return String(item.id || '') === targetId; });
      if (!comment) throw new Error('Komentar tidak ditemukan.');
      if (String(comment.createdById || '') !== user.Id) {
        throw new Error('Hanya penulis komentar yang dapat mengedit komentar ini.');
      }
      const oldMentions = Array.isArray(comment.mentionedUserIds) ? comment.mentionedUserIds : [];
      comment.text = text;
      comment.mentionedUserIds = noteMentionIds_(text,
        Array.isArray(mentionedUserIds) ? mentionedUserIds : comment.mentionedUserIds, getActiveUsers_());
      notificationEvents = comment.mentionedUserIds.filter(function(recipientId) {
        return oldMentions.indexOf(recipientId) === -1;
      }).map(function(recipientId) {
        return notificationEvent_(recipientId, 'note_tag', '', user.Name,
          'Anda ditandai dalam komentar Notes KPI.', text, id);
      });
      comment.editedAt = toIso_(new Date());
      row.CommentsJson = JSON.stringify(comments);
      row.NotificationEvents = notificationEvents;
      row.UpdatedAt = new Date();
      row.UpdatedById = user.Id;
      return row;
    });

    touchDataVersion_();
    return ok_({ message: 'Komentar diperbarui.',
      notificationEventIds: notificationEvents.map(function(event) { return event.eventId; }) });
  } catch (error) {
    return fail_(error);
  }
}

function apiReactNote(token, noteId, reaction) {
  try {
    const user = requireUser_(token);
    const id = String(noteId || '').trim();
    const emoji = String(reaction || '');
    if (NOTE_REACTIONS.indexOf(emoji) === -1 && emoji !== '') {
      throw new Error('Reaksi note tidak dikenal.');
    }
    updateObjectById_('notes', id, function(row) {
      const reactions = Object.assign({}, parseJsonSafe_(row.ReactionsJson, {}));
      if (emoji) reactions[user.Id] = emoji;
      else delete reactions[user.Id];
      row.ReactionsJson = JSON.stringify(reactions);
      return row;
    });
    touchDataVersion_();
    return ok_({ message: 'Reaksi tersimpan.' });
  } catch (error) {
    return fail_(error);
  }
}

function getNoteAssignee_(assigneeId) {
  const id = String(assigneeId || '').trim();
  if (!id) {
    return null;
  }

  if (id === '__sales_director_penawaran__') {
    const salesDirector = getActiveUsers_().find(function(user) {
      return normalizeRole_(user.Role) === 'sales_director';
    });
    if (!salesDirector) {
      throw new Error('User Sales Director belum tersedia atau belum aktif.');
    }
    return Object.assign({}, salesDirector, { __noteTaskType: 'sales_penawaran' });
  }

  const assignee = getActiveUsers_().find(function(user) {
    return user.Id === id;
  });

  if (!assignee) {
    throw new Error('User tujuan tugas note tidak ditemukan atau tidak aktif.');
  }

  return assignee;
}

function validateNotePhotoFiles_(files) {
  limitFiles_(files, 'photos', 20, 'Foto notes maksimal 20 lampiran.');
  limitFileGroupSize_(files && files.photos || [], 20, 'Total ukuran foto notes maksimal 20 MB.');

  (files && files.photos || []).forEach(function(file) {
    const mimeType = String(file.mimeType || '').toLowerCase();
    if (mimeType.indexOf('image/') !== 0) {
      throw new Error('Lampiran notes hanya boleh berupa foto.');
    }
  });
}

function createNoteTask_(noteId, noteText, creator, assignee, now, attachments) {
  const specialTaskType = assignee.__noteTaskType || '';
  const taskType = specialTaskType || 'note_tugas';
  const isSalesOffer = taskType === 'sales_penawaran';
  return createTask_({
    taskType: taskType,
    title: (isSalesOffer ? 'Buat penawaran: ' : 'Tugas notes: ') + truncateText_(noteText, 90),
    assigneeRole: normalizeRole_(assignee.Role),
    assigneeLocation: getUserLocation_(assignee),
    assigneeName: assignee.Name,
    relatedReportId: noteId,
    timeLimitHours: (REPORT_TYPES[taskType] || REPORT_TYPES.note_tugas).timeLimitHours,
    startedAt: now,
    deadlineAt: noteDeadline_(now),
    createdBy: creator,
    periodKey: (isSalesOffer ? 'penawaran:' : 'note:') + noteId,
    payload: {
      noteId: noteId,
      noteText: noteText,
      assignedById: creator.Id,
      assignedByName: creator.Name,
      fromNote: true
    },
    attachments: attachments || {}
  });
}

function completeNoteTask_(taskId, user) {
  const now = new Date();
  updateObjectById_('tasks', String(taskId || ''), function(row) {
    if (String(row.TaskType || '') === 'sales_penawaran') {
      row.UpdatedAt = now;
      row.Notes = 'Tugas penawaran diselesaikan melalui form laporan Sales Director.';
      return row;
    }

    row.Status = 'selesai';
    row.KpiStatus = calculateKpiStatus_(row, now);
    row.CompletedAt = now;
    row.CompletedBy = user.Name;
    row.UpdatedAt = now;
    row.Notes = 'Diselesaikan lewat ceklis note.';
    return row;
  });
}

function resetNoteTask_(taskId, noteText, user) {
  const now = new Date();
  updateObjectById_('tasks', String(taskId || ''), function(row) {
    const payload = parseJsonSafe_(row.PayloadJson, {});
    payload.noteText = String(noteText || '');
    payload.editedById = user.Id;
    payload.editedByName = user.Name;
    payload.editedAt = toIso_(now);
    payload.deadlineAt = toIso_(noteDeadline_(now));

    row.Title = (String(row.TaskType || '') === 'sales_penawaran' ? 'Buat penawaran: ' : 'Tugas notes: ') + truncateText_(noteText, 90);
    row.StartedAt = now;
    row.Status = 'berjalan';
    row.KpiStatus = 'berjalan';
    row.PayloadJson = JSON.stringify(payload);
    row.CompletedAt = '';
    row.CompletedBy = '';
    row.UpdatedAt = now;
    row.Notes = 'Timer diulang karena note diedit atau dibuka kembali.';
    return row;
  });
}

function deleteTaskQuiet_(taskId) {
  if (!taskId) {
    return;
  }

  try {
    deleteObjectById_('tasks', String(taskId));
  } catch (error) {
    // Tugas mungkin sudah dibersihkan manual; note tetap boleh dihapus.
  }
}

function noteDeadline_(startAt) {
  const deadline = new Date(parseDate_(startAt));
  deadline.setHours(deadline.getHours() + 24);
  return deadline;
}

function truncateText_(value, maxLength) {
  const text = String(value || '').replace(/\s+/g, ' ').trim();
  const limit = Number(maxLength || 80);
  return text.length > limit ? text.slice(0, limit - 1) + '...' : text;
}

function sourceRevisionAnswerForAudit_(task, rowsById) {
  const type = String(task.TaskType || task.taskType || '');
  if (!['audit_harian', 'audit_kasbon', 'audit_barang_tiba', 'audit_pekanan'].includes(type) ||
      String(task.Status || task.status || 'berjalan') !== 'berjalan') return null;
  const payload = task.payload || parseJsonSafe_(task.PayloadJson, {});
  const source = rowsById && rowsById[String(payload.sourceTaskId || '')];
  const revision = source && parseJsonSafe_(source.PayloadJson, {}).revision;
  if (!revision || Number(revision.count) < 1 || revision.pending || !parseDate_(revision.submittedAt) ||
      String(revision.auditTaskId || '') !== String(task.Id || task.id || '')) return null;
  const bankNames = Array.isArray(revision.bankNames) ? revision.bankNames : [];
  const audited = payload.auditBankReports || {};
  const pendingBanks = type === 'audit_pekanan' ? bankNames.filter(function(name) {
    const checkedAt = audited[name] && parseDate_(audited[name].auditedAt);
    return !checkedAt || checkedAt < parseDate_(revision.submittedAt);
  }) : [];
  if (type === 'audit_pekanan' && !pendingBanks.length) return null;
  return { count: Number(revision.count), submittedAt: revision.submittedAt,
    pendingBanks: pendingBanks };
}

function auditBankReportsForCurrentRevision_(task, rowsById) {
  const payload = task.payload || parseJsonSafe_(task.PayloadJson, {});
  const audited = Object.assign({}, payload.auditBankReports || {});
  const answer = sourceRevisionAnswerForAudit_(task, rowsById);
  if (answer && String(task.TaskType || task.taskType || '') === 'audit_pekanan')
    answer.pendingBanks.forEach(function(name) { delete audited[name]; });
  return audited;
}

function revisionAlertsForUser_(user, taskRows, now, attendanceMap) {
  const rowsById = Object.fromEntries(taskRows.map(function(row) { return [String(row.Id || ''), row]; }));
  return taskRows.reduce(function(alerts, row) {
    if (String(row.Status || 'berjalan') !== 'berjalan') return alerts;
    const task = enrichTask_(row, now, attendanceMap);
    if (isDeprecatedTaskForKpi_(task) || !isReportTaskAssignedToUser_(user, task)) return alerts;

    const payload = task.payload || {};
    let kind = '';
    let revisionRound = 0;
    let eventAt = '';
    if (task.taskType === 'revisi_audit' && Number(payload.revisionCount) > 0) {
      kind = 'revision';
      revisionRound = Number(payload.revisionCount);
      eventAt = task.startedAt;
    } else if (payload.revision && payload.revision.pending) {
      kind = 'revision';
      revisionRound = Number(payload.revision.count || 0);
      eventAt = payload.revision.startedAt || task.startedAt;
    } else if (isAuditReviewer_(user.Role) && task.taskType === 'audit_revisi' && Number(payload.revisionCount) > 0) {
      kind = 'answer';
      revisionRound = Number(payload.revisionCount);
      eventAt = task.startedAt;
    } else if (isAuditReviewer_(user.Role)) {
      const answer = sourceRevisionAnswerForAudit_(row, rowsById);
      if (answer) {
        kind = 'answer';
        revisionRound = answer.count;
        eventAt = answer.submittedAt;
      }
    }
    if (!kind) return alerts;
    const date = parseDate_(eventAt || task.startedAt);
    const period = date ? dashboardPeriodForDate_(date) : null;
    alerts.push({ id: task.id, kind: kind, title: task.title, taskType: task.taskType,
      referenceNumber: task.referenceNumber, revisionRound: revisionRound,
      reportId: kind === 'answer' ? task.relatedReportId : '',
      eventAt: eventAt || task.startedAt, period: period && { month: period.month, year: period.year },
      cardKey: task.assigneeRole === 'admin_kendari' ? 'kendari' :
        task.assigneeRole === 'admin_raha' ? 'raha' : task.assigneeRole });
    return alerts;
  }, []).sort(function(a, b) {
    return (Date.parse(b.eventAt || '') || 0) - (Date.parse(a.eventAt || '') || 0) ||
      Number(b.referenceNumber || 0) - Number(a.referenceNumber || 0);
  });
}

function apiGetReportMeta(token) {
  try {
    const user = requireUser_(token);
    if (ctx.recoverScheduledTasks) ensureKpiTasksAndStatus_(false);
    if (isAuditReviewer_(user.Role)) {
      ensureCurrentLocationAudits_(new Date(), readObjects_('tasks'), { Id: 'system', Name: 'System' });
      ensureAuditorInventoryTasks_(new Date(), readObjects_('tasks'), readObjects_('users'), { Id: 'system', Name: 'System' });
    }

    const now = new Date();
    const attendanceMap = getAttendanceMap_();
    const reportIndex = indexAuditSourceReports_(readObjects_('reports'));
    const taskRows = readObjects_('tasks');
    reportIndex.tasksById = Object.fromEntries(taskRows.map(function(task) { return [task.Id, task]; }));
    const activeUsers = getActiveUsers_();
    const openTasks = taskRows
      .map(function(task) {
        const enriched = enrichTask_(task, now, attendanceMap);
        enriched.canUseForgetCorrection = canUserCorrectForgottenTask_(user,
          notificationRecipientForTask_(task, activeUsers));
        const revisionAnswer = sourceRevisionAnswerForAudit_(task, reportIndex.tasksById);
        if (revisionAnswer) enriched.payload.revisionAnswerAt = revisionAnswer.submittedAt;
        if (enriched.taskType === 'audit_pekanan')
          enriched.payload.auditBankReports = auditBankReportsForCurrentRevision_(task, reportIndex.tasksById);
        enriched.submissionHistory = submissionHistoryForTask_(task, reportIndex);
        return isAuditReviewer_(user.Role) ? attachSourceFilesForAuditor_(enriched, reportIndex) : enriched;
      })
      .filter(function(task) {
        return task.status === 'berjalan' && !isDeprecatedTaskForKpi_(task) && isReportTaskAssignedToUser_(user, task);
      })
      .sort(sortReportTasksByDeadline_);
    const reportTypes = getReportTypesForUser_(user, openTasks).filter(function(type) {
      return (type.value !== 'revisi_audit' && type.value !== 'audit_revisi') ||
        openTasks.some(function(task) { return task.taskType === type.value; });
    });

    return ok_({
      user: user,
      reportTypes: reportTypes,
      openTasks: openTasks,
      bankReportedRanges: user.Role === 'admin_kendari'
        ? bankReportedRanges_(taskRows, reportIndex.reports) : [],
      auditBankJagoReportedDates: isAuditReviewer_(user.Role)
        ? auditBankJagoReportedDates_(reportIndex.reports) : [],
      revisionAlerts: revisionAlertsForUser_(user, taskRows, now, attendanceMap),
      revisionRecipients: isAuditReviewer_(user.Role) ? getActiveUsers_().filter(function(candidate) {
        return ['admin_kendari', 'admin_raha', 'auditor', 'manager', 'supervisor'].indexOf(normalizeRole_(candidate.Role)) !== -1;
      }).map(function(candidate) {
        return { id: candidate.Id, name: candidate.Name,
          role: ROLE_LABELS[normalizeRole_(candidate.Role)] || candidate.Role };
      }) : []
    });
  } catch (error) {
    return fail_(error);
  }
}

function bankReportedRanges_(tasks, reports) {
  const taskIdByReport = {};
  const taskRanges = [];
  (tasks || []).filter(function(task) { return task.TaskType === 'laporan_akun_bank'; }).forEach(function(task) {
    const payload = parseJsonSafe_(task.PayloadJson, {});
    Object.keys(payload.bankReports || {}).forEach(function(bank) {
      const bankReport = payload.bankReports[bank] || {};
      const reportId = String(bankReport.reportId || '');
      if (reportId) taskIdByReport[reportId] = task.Id;
      taskRanges.push({ bankName: bank, start: String(bankReport.reportStartDate || ''),
        end: String(bankReport.reportEndDate || ''), taskId: task.Id, reportId: reportId });
    });
    (Array.isArray(payload.submissionHistory) ? payload.submissionHistory : []).forEach(function(entry) {
      if (entry.reportId) taskIdByReport[String(entry.reportId)] = task.Id;
    });
  });
  const reportRanges = (reports || []).filter(function(report) {
    return report.TaskType === 'laporan_akun_bank';
  }).map(function(report) {
    const fields = parseJsonSafe_(report.PayloadJson, {});
    return { bankName: String(fields.bankName || '').trim().toLowerCase(),
      start: String(fields.reportStartDate || '').trim(), end: String(fields.reportEndDate || '').trim(),
      taskId: String(fields.relatedTaskId || taskIdByReport[report.Id] || ''),
      reportId: String(report.Id || '') };
  });
  const seen = new Set();
  return reportRanges.concat(taskRanges).filter(function(range) {
    return Object.prototype.hasOwnProperty.call(BANK_ACCOUNT_BANKS, range.bankName) &&
      /^\d{4}-\d{2}-\d{2}$/.test(range.start) && /^\d{4}-\d{2}-\d{2}$/.test(range.end) &&
      range.start <= range.end;
  }).filter(function(range) {
    const key = [range.bankName, range.start, range.end, range.taskId].join('|');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function auditBankJagoReportedDates_(reports) {
  return Array.from(new Set((reports || []).filter(function(report) {
    return report.TaskType === 'audit_bank_jago';
  }).map(function(report) {
    const fields = parseJsonSafe_(report.PayloadJson, {});
    const recordedAt = parseDate_(report.ReportDate || report.CreatedAt);
    return String(fields.reportDate || (recordedAt ? dateKey_(recordedAt) : '')).trim();
  }).filter(function(day) { return /^\d{4}-\d{2}-\d{2}$/.test(day); }))).sort();
}

function indexAuditSourceReports_(reports) {
  const index = { byId: {}, byTaskId: {}, reports: reports || [] };
  (reports || []).forEach(function(report) {
    if (report.Id) index.byId[report.Id] = report;
    const taskId = String(parseJsonSafe_(report.PayloadJson, {}).relatedTaskId || '');
    if (taskId) (index.byTaskId[taskId] ||= []).push(report);
  });
  return index;
}

function submissionHistoryForTask_(task, reportIndex) {
  const payload = parseJsonSafe_(task.PayloadJson, {});
  const entries = Array.isArray(payload.submissionHistory) ? payload.submissionHistory.slice() : [];
  const resets = Array.isArray(payload.timerResetHistory) ? payload.timerResetHistory : [];
  const known = new Set(entries.map(function(entry) { return String(entry.reportId || ''); }));
  const addReport = function(report) {
    if (!report || report.TaskType !== task.TaskType || known.has(String(report.Id || ''))) return;
    known.add(String(report.Id || ''));
    entries.push({ reportId: report.Id, submittedAt: toIso_(report.CreatedAt),
      revisionCount: Number(report.RevisionRound || 0),
      reporter: String(report.ReporterName || ''), fields: parseJsonSafe_(report.PayloadJson, {}),
      attachments: attachmentMetadataGroups_(parseJsonSafe_(report.AttachmentUrlsJson, {})) });
  };
  if (reportIndex) {
    (reportIndex.byTaskId[task.Id] || []).forEach(addReport);
    addReport(reportIndex.byId[task.RelatedReportId]);
    addReport(reportIndex.byId[payload.completingReportId]);
    Object.keys(payload.bankReports || {}).forEach(function(key) {
      addReport(reportIndex.byId[payload.bankReports[key] && payload.bankReports[key].reportId]);
    });
  }
  entries.forEach(function(entry) {
    if (entry.changeType === 'file_tambahan' || Number(entry.revisionCount || 0) > 0) return;
    const submittedAt = Date.parse(entry.submittedAt || '');
    const bank = String(entry.fields && entry.fields.bankName || '').toLowerCase();
    const applicable = resets.filter(function(reset) {
      const affected = Array.isArray(reset.bankNames) ? reset.bankNames : payload.revision && payload.revision.bankNames || [];
      return submittedAt >= Date.parse(reset.at || '') && (!bank || affected.includes(bank));
    });
    if (applicable.length) entry.revisionCount = Number(applicable[applicable.length - 1].count || 0);
  });
  const sorted = entries.sort(function(a, b) {
    return Date.parse(a.submittedAt || '') - Date.parse(b.submittedAt || '') ||
      String(a.reportId || '').localeCompare(String(b.reportId || ''));
  });
  const ranges = {};
  sorted.forEach(function(entry) {
    const fields = entry.fields || {};
    const bank = String(fields.bankName || '').toLowerCase();
    if (!bank || (!fields.reportStartDate && !fields.reportEndDate)) return;
    const previous = ranges[bank] || {};
    entry.reportedRange = {
      start: fields.reportStartDate || previous.start || '',
      end: fields.reportEndDate || previous.end || ''
    };
    ranges[bank] = entry.reportedRange;
  });
  return sorted;
}

function mergedAttachmentGroups_(previous, added) {
  const merged = Object.assign({}, previous || {});
  Object.keys(added || {}).forEach(function(field) {
    const seen = new Set((merged[field] || []).map(function(file) { return String(file.id || ''); }));
    merged[field] = (merged[field] || []).concat((added[field] || []).filter(function(file) {
      const id = String(file.id || '');
      if (!id || seen.has(id)) return false;
      seen.add(id);
      return true;
    }));
  });
  return merged;
}

function attachSourceFilesForAuditor_(task, sourceIndex) {
  if (!isAuditReviewer_(task.assigneeRole) || task.taskType === 'audit_bank_jago') return task;
  const sourceReports = [];
  const direct = sourceIndex.byId[task.relatedReportId];
  if (direct) sourceReports.push(direct);
  if (task.taskType === 'stok_opname_auditor') {
    (sourceIndex.reports || []).forEach(function(report) {
      if (report.TaskType === 'stok_opname_raha' && dateKey_(report.CreatedAt) === dateKey_(task.startedAt))
        sourceReports.push(report);
    });
    task.sourceHistory = sourceReports.map(function(report) {
      return { reportId: report.Id, submittedAt: toIso_(report.CreatedAt), reporter: report.ReporterName,
        fields: parseJsonSafe_(report.PayloadJson, {}),
        attachments: attachmentMetadataGroups_(parseJsonSafe_(report.AttachmentUrlsJson, {})) };
    });
  }
  const sourceTaskId = String(task.payload && task.payload.sourceTaskId || '');
  const sourceTask = sourceIndex.tasksById && sourceIndex.tasksById[sourceTaskId];
  if (sourceTask) {
    task.linkedReferenceNumber = Number(sourceTask.ReferenceNumber || sourceTask.__Sequence || 0);
    const history = submissionHistoryForTask_(sourceTask, sourceIndex);
    task.sourceHistory = history;
    const sourceDescriptions = reportDescriptionLines_({
      shipmentItems: parseJsonSafe_(sourceTask.PayloadJson, {}).shipmentItems
    });
    if (sourceDescriptions.length) task.detailText = [task.detailText,
      sourceDescriptions.map(function(line) { return 'Keterangan pengiriman: ' + line; }).join('\n')].filter(Boolean).join('\n');
    history.forEach(function(entry) {
      const sourceReport = sourceIndex.byId[entry.reportId];
      if (sourceReport && !sourceReports.some(function(row) { return row.Id === sourceReport.Id; })) sourceReports.push(sourceReport);
    });
  }
  if (!task.sourceHistory || !task.sourceHistory.length) {
    task.sourceHistory = sourceReports.map(function(report) {
      return { reportId: report.Id, submittedAt: toIso_(report.CreatedAt), reporter: report.ReporterName,
        fields: parseJsonSafe_(report.PayloadJson, {}),
        attachments: attachmentMetadataGroups_(parseJsonSafe_(report.AttachmentUrlsJson, {})) };
    });
  }
  const sourceDescriptions = sourceReports.sort(function(a, b) {
    return Date.parse(a.CreatedAt || '') - Date.parse(b.CreatedAt || '');
  }).flatMap(function(report) {
    return reportDescriptionLines_(parseJsonSafe_(report.PayloadJson, {})).map(function(line) {
      return 'Keterangan pelapor: ' + line + ' (' + String(report.ReporterName || '-') + ', ' + dateKey_(report.CreatedAt) + ')';
    });
  });
  if (sourceDescriptions.length) task.detailText = [task.detailText, sourceDescriptions.join('\n')].filter(Boolean).join('\n');
  if (task.taskType === 'audit_pekanan') {
    const bankRanges = sourceReports.filter(function(report) {
      return report.TaskType === 'laporan_akun_bank';
    }).map(function(report) {
      const fields = parseJsonSafe_(report.PayloadJson, {});
      if (!fields.reportStartDate || !fields.reportEndDate) return '';
      const bank = BANK_ACCOUNT_BANKS[String(fields.bankName || '').toLowerCase()] || fields.bankName || 'Bank';
      const displayDate = function(value) { return String(value).split('-').reverse().join('/'); };
      return 'Rentang laporan ' + bank + ': ' + displayDate(fields.reportStartDate) + ' - ' +
        displayDate(fields.reportEndDate) + ' (' + dateKey_(report.CreatedAt) + ')';
    }).filter(Boolean);
    if (bankRanges.length) task.detailText = [task.detailText, bankRanges.join('\n')].filter(Boolean).join('\n');
  }
  if (task.taskType === 'audit_barang_tiba' && direct && direct.TaskType === 'rincian_barang_tiba') {
    const reportFields = parseJsonSafe_(direct.PayloadJson, {});
    const arrivedSummary = String(reportFields.arrivedSummary || '').trim();
    const iposNotaNumber = String(reportFields.iposNotaNumber || '').trim();
    if (arrivedSummary && String(task.detailText || '').indexOf('Rincian barang tiba: ' + arrivedSummary) === -1) {
      task.detailText = [task.detailText, 'Rincian barang tiba: ' + arrivedSummary].filter(Boolean).join('\n');
    }
    if (iposNotaNumber && String(task.detailText || '').indexOf('Nomor nota IPOS: ' + iposNotaNumber) === -1) {
      task.detailText = [task.detailText, 'Nomor nota IPOS: ' + iposNotaNumber].filter(Boolean).join('\n');
    }
  }
  const knownIds = {};
  Object.keys(task.attachments || {}).forEach(function(field) {
    (task.attachments[field] || []).forEach(function(file) { if (file.id) knownIds[file.id] = true; });
  });
  sourceReports.forEach(function(report) {
    const groups = attachmentMetadataGroups_(parseJsonSafe_(report.AttachmentUrlsJson, {}));
    Object.keys(groups).forEach(function(field) {
      const files = (groups[field] || []).filter(function(file) {
        if (!file.id || knownIds[file.id]) return false;
        knownIds[file.id] = true;
        return true;
      });
      if (files.length) task.attachments['source_' + report.Id + '_' + field] = files;
    });
  });
  return task;
}

function reportDescriptionLines_(fields) {
  const lines = [];
  const add = function(value) {
    const text = String(value || '').trim();
    if (text && lines.indexOf(text) === -1) lines.push(text);
  };
  add(fields.description);
  ['shipmentItems', 'stockItems', 'technicianItems', 'auditBanks', 'investorSubmissions'].forEach(function(key) {
    (Array.isArray(fields[key]) ? fields[key] : []).forEach(function(item) { add(item && item.description); });
  });
  return lines;
}

function apiSubmitReport(token, request) {
  try {
    const user = requireUser_(token);
    setupSpreadsheet_();

    const payload = request || {};
    const type = String(payload.type || '');
    const fields = payload.fields || {};
    const files = payload.files || {};

    if (!REPORT_TYPES[type]) {
      throw new Error('Jenis laporan tidak dikenal.');
    }

    ensureReportPermission_(user, type);
    validateReportPayload_(user, type, fields, files);
    validateReportFileLimits_(type, files);
    validateKendalaProof_(type, fields, files);

    const savedFiles = saveUploadedFileGroups_(files, type);
    const reportId = makeId_('RPT');
    const now = new Date();
    const amount = Number(fields.amount || fields.totalNominal || 0);

    const relatedTask = fields.relatedTaskId && readObjects_('tasks').find(function(task) { return task.Id === fields.relatedTaskId; });
    const activeRevision = relatedTask && activeRevision_(parseJsonSafe_(relatedTask.PayloadJson, {}));
    const revisionBank = String(fields.bankName || '').trim().toLowerCase();
    const revisionRound = relatedTask && relatedTask.TaskType === type && activeRevision && activeRevision.pending &&
      (type !== 'laporan_akun_bank' || (activeRevision.remainingBankNames || []).includes(revisionBank))
      ? Number(activeRevision.count || 0) : 0;
    const report = {
      Id: reportId,
      TaskType: type,
      TaskLabel: REPORT_TYPES[type].label,
      ReporterId: user.Id,
      ReporterName: user.Name,
      ReporterRole: user.Role,
      Location: getUserLocation_(user),
      ReportDate: fields.reportDate ? parseDate_(fields.reportDate) : now,
      Amount: amount || '',
      RevisionRound: revisionRound,
      PayloadJson: JSON.stringify(fields),
      AttachmentUrlsJson: JSON.stringify(savedFiles),
      Status: 'terkirim',
      CreatedAt: now,
      UpdatedAt: now
    };

    appendObject_('reports', report);
    const taskResults = processReportTasks_(user, report, fields, savedFiles);
    const notificationEvents = reportRevisionNotificationEvents_(user, report, fields, taskResults, revisionRound);
    if (notificationEvents.length) updateObjectById_('reports', reportId, function(row) {
      row.NotificationEvents = notificationEvents;
      return row;
    });

    touchDataVersion_();
    return ok_({
      message: 'Laporan tersimpan.',
      reportId: reportId,
      tasks: taskResults,
      notificationEventIds: notificationEvents.map(function(event) { return event.eventId; })
    });
  } catch (error) {
    return fail_(error);
  }
}

function notificationRecipientForTask_(task, activeUsers) {
  if (!task) return null;
  const users = activeUsers || getActiveUsers_();
  const payload = parseJsonSafe_(task.PayloadJson, {});
  if (payload.assigneeUserId)
    return users.find(function(user) { return user.Id === payload.assigneeUserId; }) || null;
  const matches = users.filter(function(user) {
    return normalizeName_(user.Name) === normalizeName_(task.AssigneeName);
  });
  if (matches.length === 1) return matches[0];
  const exactRole = matches.filter(function(user) {
    return normalizeRole_(user.Role) === normalizeRole_(task.AssigneeRole) &&
      getUserLocation_(user) === normalizeLocation_(task.AssigneeLocation);
  });
  return exactRole.length === 1 ? exactRole[0] : null;
}

function reportRevisionNotificationEvents_(actor, report, fields, taskResults, revisionRound) {
  const rows = readObjects_('tasks');
  const byId = Object.fromEntries(rows.map(function(row) { return [row.Id, row]; }));
  const events = [];
  const add = function(kind, task, heading, detail) {
    const recipient = notificationRecipientForTask_(task);
    if (recipient) events.push(notificationEvent_(recipient.Id, kind, task.Id,
      actor.Name, heading, detail, report.Id));
  };
  const isKendala = fields.auditStatus === 'kendala' ||
    (Array.isArray(fields.auditBanks) && fields.auditBanks.some(function(bank) { return bank.auditStatus === 'kendala'; }));
  if (isKendala) {
    const standalone = taskResults.find(function(item) { return item.taskType === 'revisi_audit'; });
    if (standalone) {
      const task = byId[standalone.id];
      if (task && String(task.Status) === 'berjalan')
        add('revision_requested', task, 'Tugas KPI perlu direvisi.',
          task.Title + (fields.description ? '\nKendala: ' + fields.description : ''));
    } else {
      const audit = taskResults.find(function(item) {
        return ['audit_harian', 'audit_kasbon', 'audit_barang_tiba', 'audit_pekanan'].includes(item.taskType);
      });
      const source = audit && auditedSourceTask_(byId[audit.id]);
      const revision = source && parseJsonSafe_(source.PayloadJson, {}).revision;
      if (source && revision && revision.pending)
        add('revision_requested', source, 'Laporan KPI perlu direvisi.',
          source.Title + (revision.reason ? '\nKendala: ' + revision.reason : ''));
    }
  }
  if (report.TaskType === 'revisi_audit' || Number(revisionRound) > 0) {
    const review = taskResults.find(function(item) {
      return ['audit_revisi', 'audit_harian', 'audit_kasbon', 'audit_barang_tiba', 'audit_pekanan'].includes(item.taskType);
    });
    const reviewTask = review && byId[review.id];
    if (reviewTask && String(reviewTask.Status) === 'berjalan')
      add('revision_answer', reviewTask, 'Jawaban revisi KPI telah dikirim untuk diperiksa.',
        reviewTask.Title + (fields.description ? '\nKeterangan: ' + fields.description : ''));
  }
  return events;
}

function canUserAppendTaskFiles_(user, task, enriched) {
  return String(task && (task.Status || task.status) || '') === 'selesai' &&
    canUserSeeTask_(user, enriched || enrichTask_(task, new Date(), {}));
}

function apiAddTaskAttachments(token, taskId, files) {
  try {
    const user = requireUser_(token);
    const id = String(taskId || '').trim();
    const task = readObjects_('tasks').find(function(row) { return row.Id === id; });
    if (!task || !canUserAppendTaskFiles_(user, task)) {
      throw new Error('Tugas selesai tidak ditemukan atau Anda tidak berhak menambah file.');
    }
    if (!Array.isArray(files) || !files.length || files.length > 10) {
      throw new Error('Pilih 1 sampai 10 file tambahan.');
    }
    limitFileGroupSize_(files, 10, 'Total file tambahan maksimal 10 MB.');
    files.forEach(function(file) {
      const mime = String(file && file.mimeType || '').toLowerCase();
      if (['image/jpeg', 'image/png', 'image/webp', 'application/pdf'].indexOf(mime) === -1) {
        throw new Error('File tambahan harus berupa JPG, PNG, WebP, atau PDF.');
      }
      if (mime === 'application/pdf' && !String(file.data || '').split(',').pop().startsWith('JVBERi0')) {
        throw new Error('File PDF tambahan tidak valid.');
      }
    });
    const added = saveUploadedFiles_(files, 'task-additional/' + id);
    updateObjectById_('tasks', id, function(row) {
      if (!canUserAppendTaskFiles_(user, row)) {
        throw new Error('Tugas sudah berubah atau Anda tidak berhak menambah file.');
      }
      const attachments = parseJsonSafe_(row.AttachmentUrlsJson, {});
      attachments.additionalFiles = (Array.isArray(attachments.additionalFiles) ? attachments.additionalFiles : []).concat(added);
      row.AttachmentUrlsJson = JSON.stringify(attachments);
      const now = new Date();
      const payload = parseJsonSafe_(row.PayloadJson, {});
      const history = submissionHistoryForTask_(row, indexAuditSourceReports_(readObjects_('reports')));
      history.push({ reportId: '', submittedAt: toIso_(now), reporter: user.Name,
        changeType: 'file_tambahan', fields: {}, attachments: attachmentMetadataGroups_({ additionalFiles: added }) });
      payload.submissionHistory = history;
      row.PayloadJson = JSON.stringify(payload);
      row.UpdatedAt = now;
      return row;
    });
    touchDataVersion_();
    return ok_({ message: added.length + ' file tambahan tersimpan.', addedCount: added.length });
  } catch (error) {
    return fail_(error);
  }
}

function apiGetUploadedFile(token, fileId) {
  try {
    const user = requireUser_(token);
    setupSpreadsheet_();

    const id = String(fileId || '').trim();
    if (!id) {
      throw new Error('File tidak valid.');
    }

    if (isOwnerOnlyUploadedFile_(id) && user.Role !== 'owner') {
      throw new Error('afwan fitur ini khusus owner');
    }

    if (!canUserAccessUploadedFile_(user, id)) {
      throw new Error('Anda tidak memiliki akses ke file ini.');
    }

    const driveFile = DriveApp.getFileById(id);
    const blob = driveFile.getBlob();
    const bytes = blob.getBytes();

    return ok_({
      file: {
        id: id,
        name: driveFile.getName(),
        mimeType: blob.getContentType() || driveFile.getMimeType() || 'application/octet-stream',
        size: bytes.length,
        data: Utilities.base64Encode(bytes)
      }
    });
  } catch (error) {
    return fail_(error);
  }
}

function validateManagerActionFiles_(files, imageOnly, required) {
  const list = files == null ? [] : files;
  if (!Array.isArray(list) || list.length > 5 || (required && !list.length))
    throw new Error(required ? 'Lampirkan screenshot bukti kesalahan sistem (maksimal 5 gambar).' : 'Lampiran maksimal 5 file.');
  let total = 0;
  list.forEach(function(file) {
    const mime = String(file && file.mimeType || '').toLowerCase();
    const data = String(file && file.data || '');
    const encoded = data.includes(',') ? data.slice(data.lastIndexOf(',') + 1) : data;
    if (!encoded || encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded))
      throw new Error('Data lampiran tidak valid.');
    if (imageOnly && !mime.startsWith('image/')) throw new Error('Bukti perubahan status harus berupa gambar screenshot.');
    const size = Math.floor(encoded.length * 3 / 4) - (encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0);
    if (size < 1) throw new Error('Lampiran kosong.');
    total += size;
  });
  if (total > 10 * 1024 * 1024) throw new Error('Total lampiran maksimal 10 MB.');
  return list;
}

function apiUpdateTaskStatus(token, taskId, kpiStatus, note, files) {
  try {
    const user = requireUser_(token);
    if (user.Role !== 'owner' && user.Role !== 'auditor' && user.Role !== 'manager') {
      throw new Error('Hanya Owner, Auditor, dan Manager yang dapat mengubah status KPI.');
    }

    const normalizedStatus = normalizeKpiStatus_(kpiStatus);
    if (normalizedStatus === 'pause') {
      throw new Error('Status Pause dihitung otomatis dari absen, bukan diubah manual.');
    }
    const now = new Date();

    updateObjectById_('tasks', String(taskId || ''), function(row) {
      const previous = normalizeKpiStatus_(row.KpiStatus || 'berjalan');
      const reason = String(note || '').trim();
      if (user.Role === 'manager' && previous !== normalizedStatus && (!reason || reason.length > 1000))
        throw new Error('Isi alasan perubahan status (maksimal 1000 karakter).');
      const payload = parseJsonSafe_(row.PayloadJson, {});
      if (user.Role === 'manager' && previous !== normalizedStatus) {
        const proofFiles = validateManagerActionFiles_(files, true, true);
        const savedProof = saveUploadedFileGroups_({ statusProof: proofFiles }, 'manager/status/' + row.Id);
        row.AttachmentUrlsJson = JSON.stringify(mergedAttachmentGroups_(parseJsonSafe_(row.AttachmentUrlsJson, {}), savedProof));
        const history = Array.isArray(payload.statusChangeHistory) ? payload.statusChangeHistory : [];
        history.push({ at: now.toISOString(), by: user.Name, from: previous, to: normalizedStatus, reason,
          attachments: attachmentMetadataGroups_(savedProof).statusProof || [] });
        payload.statusChangeHistory = history;
        payload.statusChangeReason = reason;
        row.PayloadJson = JSON.stringify(payload);
      }
      row.KpiStatus = normalizedStatus;
      row.Status = normalizedStatus === 'berjalan' ? 'berjalan' : 'selesai';
      row.UpdatedAt = now;
      row.Notes = user.Role === 'manager' ? String(row.Notes || '') :
        String(note || row.Notes || ('Status diubah ' + user.Name + ' menjadi ' + (KPI_LABELS[normalizedStatus] || normalizedStatus)));

      if (normalizedStatus === 'berjalan') {
        row.CompletedAt = '';
        row.CompletedBy = '';
      } else {
        row.CompletedAt = row.CompletedAt || now;
        row.CompletedBy = user.Name;
      }

      return row;
    });

    touchDataVersion_();
    return ok_({ message: 'Status KPI diperbarui.' });
  } catch (error) {
    return fail_(error);
  }
}

function apiExtendTaskDeadline(token, taskId, seconds, reason, files) {
  try {
    const user = requireUser_(token);
    if (user.Role !== 'manager' && user.Role !== 'owner')
      throw new Error('Hanya manager dan owner yang dapat menambah waktu tugas.');
    const addedSeconds = Number(seconds);
    if (!Number.isSafeInteger(addedSeconds) || addedSeconds < 1 || addedSeconds > 365 * 86400)
      throw new Error('Tambahan waktu harus 1 detik sampai 365 hari.');
    const now = new Date();
    const task = readObjects_('tasks').find(function(row) { return row.Id === String(taskId || ''); });
    if (!task) throw new Error('Tugas tidak ditemukan.');
    if (String(task.Status || 'berjalan') !== 'berjalan') throw new Error('Timer tugas selesai tidak dapat ditambah.');
    const oldDeadline = buildTaskTimer_(task, now, getAttendanceMap_()).deadlineAt;
    if (!oldDeadline) throw new Error('Tugas ini tidak mempunyai tenggat waktu.');
    const proofFiles = validateManagerActionFiles_(files, false, false);
    updateObjectById_('tasks', task.Id, function(row) {
      const savedProof = proofFiles.length ? saveUploadedFileGroups_({ timerProof: proofFiles }, 'manager/timer/' + row.Id) : {};
      if (proofFiles.length)
        row.AttachmentUrlsJson = JSON.stringify(mergedAttachmentGroups_(parseJsonSafe_(row.AttachmentUrlsJson, {}), savedProof));
      const payload = parseJsonSafe_(row.PayloadJson, {});
      const history = Array.isArray(payload.manualTimeExtensions) ? payload.manualTimeExtensions : [];
      history.push({ at: now.toISOString(), by: user.Name, addedMs: addedSeconds * 1000,
        previousDeadlineAt: oldDeadline, reason: String(reason || '').trim().slice(0, 500),
        attachments: attachmentMetadataGroups_(savedProof).timerProof || [] });
      payload.manualTimeExtensions = history;
      row.PayloadJson = JSON.stringify(payload);
      row.UpdatedAt = now;
      return row;
    });
    touchDataVersion_();
    return ok_({ message: 'Tenggat waktu ditambah.' });
  } catch (error) { return fail_(error); }
}

const FORGET_CORRECTION_LIMIT = 7;
const FORGET_CORRECTION_MS = 24 * 60 * 60 * 1000;

function canUserCorrectForgottenTask_(user, assignee) {
  return Boolean(user && assignee &&
    (user.Role === 'manager' || user.Role === 'owner' || user.Id === assignee.Id));
}

function forgetCorrectionTarget_(taskId, now) {
  const task = readObjects_('tasks').find(function(row) { return row.Id === String(taskId || ''); });
  if (!task || String(task.Status || 'berjalan') !== 'berjalan')
    throw new Error('Tugas berjalan tidak ditemukan.');
  const hours = Number(task.TimeLimitHours);
  if (!Number.isFinite(hours) || hours <= 0 || hours > 24)
    throw new Error('Koreksi lupa hanya untuk tugas dengan tempo paling lama 1 hari.');
  const timer = buildTaskTimer_(task, now, getAttendanceMap_());
  if (timer.noDeadline || timer.isPaused || timer.remainingMs >= 0)
    throw new Error('Koreksi lupa hanya untuk tugas yang sedang meleset.');
  const assignee = notificationRecipientForTask_(task);
  if (!assignee) throw new Error('Penanggung jawab tugas tidak ditemukan.');
  return { task: task, assignee: assignee, timer: timer };
}

function forgetCorrectionQuota_(assignee, now) {
  const month = dateKey_(now).slice(0, 7);
  const entries = parseJsonSafe_(assignee.ForgetCorrectionHistoryJson, []);
  const used = (Array.isArray(entries) ? entries : []).filter(function(entry) {
    return entry && entry.month === month;
  }).length;
  return { month: month, used: used, remaining: Math.max(0, FORGET_CORRECTION_LIMIT - used),
    limit: FORGET_CORRECTION_LIMIT };
}

function apiGetForgetCorrectionQuota(token, taskId) {
  try {
    const actor = requireUser_(token);
    const now = new Date();
    const target = forgetCorrectionTarget_(taskId, now);
    if (!canUserCorrectForgottenTask_(actor, target.assignee))
      throw new Error('Koreksi lupa hanya untuk penanggung jawab tugas, manager, atau owner.');
    return ok_(Object.assign({ taskId: target.task.Id, assigneeName: target.assignee.Name },
      forgetCorrectionQuota_(target.assignee, now)));
  } catch (error) { return fail_(error); }
}

function apiApplyForgetCorrection(token, taskId, reason) {
  try {
    const actor = requireUser_(token);
    const explanation = String(reason || '').trim();
    if (!explanation || explanation.length > 500)
      throw new Error('Isi keterangan lupa maksimal 500 karakter.');
    const now = new Date();
    const target = forgetCorrectionTarget_(taskId, now);
    if (!canUserCorrectForgottenTask_(actor, target.assignee))
      throw new Error('Koreksi lupa hanya untuk penanggung jawab tugas, manager, atau owner.');
    const quota = forgetCorrectionQuota_(target.assignee, now);
    if (!quota.remaining) throw new Error('Kesempatan koreksi lupa bulan ini sudah habis (7/7).');
    const correctionNumber = quota.used + 1;
    updateObjectById_('users', target.assignee.Id, function(row) {
      const prior = parseJsonSafe_(row.ForgetCorrectionHistoryJson, []);
      const history = Array.isArray(prior) ? prior : [];
      history.push({ at: now.toISOString(), month: quota.month, taskId: target.task.Id,
        by: actor.Name, reason: explanation });
      row.ForgetCorrectionHistoryJson = JSON.stringify(history.slice(-500));
      row.UpdatedAt = now;
      return row;
    });
    updateObjectById_('tasks', target.task.Id, function(row) {
      const payload = parseJsonSafe_(row.PayloadJson, {});
      const history = Array.isArray(payload.manualTimeExtensions) ? payload.manualTimeExtensions : [];
      history.push({ kind: 'forget_correction', at: now.toISOString(), by: actor.Name,
        addedMs: FORGET_CORRECTION_MS, previousDeadlineAt: target.timer.deadlineAt,
        reason: explanation, correctionNumber: correctionNumber, correctionMonth: quota.month,
        assigneeUserId: target.assignee.Id });
      payload.manualTimeExtensions = history;
      row.PayloadJson = JSON.stringify(payload);
      row.UpdatedAt = now;
      return row;
    });
    touchDataVersion_();
    return ok_({ message: 'Koreksi lupa ke-' + correctionNumber + '/7 tersimpan. Tenggat bertambah 1 hari.',
      used: correctionNumber, remaining: quota.remaining - 1, month: quota.month });
  } catch (error) { return fail_(error); }
}

function managerUser_(token) {
  const user = requireUser_(token);
  if (user.Role !== 'manager') throw new Error('Menu Task Manager hanya untuk manager.');
  return user;
}

function apiSaveKpiCardOrder(token, keys) {
  try {
    const manager = managerUser_(token);
    const available = getVisibleCards_(manager, getActiveUsers_()).map(function(card) { return card.key; });
    if (!Array.isArray(keys) || keys.length !== available.length || keys.length > 100 ||
        new Set(keys).size !== keys.length ||
        !keys.every(function(key) { return typeof key === 'string' && available.indexOf(key) !== -1; }))
      throw new Error('Urutan kartu KPI tidak valid. Muat ulang halaman dan coba lagi.');
    updateObjectById_('users', manager.Id, function(row) {
      row.KpiCardOrder = keys.slice();
      row.UpdatedAt = new Date();
      return row;
    });
    return ok_({ message: 'Urutan kartu Info KPI disimpan.', cardOrder: keys.slice() });
  } catch (error) { return fail_(error); }
}

function taskAssignmentKeys_() {
  return Object.keys(REPORT_TYPES).filter(function(type) {
    return ['note_tugas', 'revisi_audit', 'audit_revisi'].indexOf(type) === -1;
  }).reduce(function(keys, type) {
    const roles = REPORT_TYPES[type].roles;
    const locations = roles.indexOf('admin_kendari') !== -1 && roles.indexOf('admin_raha') !== -1
      ? ['kendari', 'raha'] : roles.indexOf('admin_kendari') !== -1 ? ['kendari']
      : roles.indexOf('admin_raha') !== -1 ? ['raha'] : ['all'];
    locations.forEach(function(location) { keys.push({ key: type + '|' + location, type,
      location, label: REPORT_TYPES[type].label + (location === 'all' ? '' : ' · ' + titleCaseLocation_(location)) }); });
    return keys;
  }, []);
}

function assignmentKeyForTask_(type, location) {
  const keys = taskAssignmentKeys_().map(function(item) { return item.key; });
  const branchKey = type + '|' + (normalizeLocation_(location) || 'all');
  return keys.indexOf(branchKey) !== -1 ? branchKey : type + '|all';
}

function managedAssignmentConfig_() {
  const manager = readObjects_('users').find(function(row) {
    return normalizeRole_(row.Role) === 'manager' && String(row.Active).toLowerCase() !== 'false';
  });
  return manager && manager.ManagedAssignments && typeof manager.ManagedAssignments === 'object'
    ? manager.ManagedAssignments : {};
}

function assigneesForType_(type, location) {
  const users = getActiveUsers_();
  const key = assignmentKeyForTask_(type, location);
  const configured = managedAssignmentConfig_()[key];
  if (Array.isArray(configured)) return configured.map(function(id) {
    return users.find(function(user) { return user.Id === id; });
  }).filter(Boolean);
  const report = REPORT_TYPES[type];
  if (!report) return [];
  return users.filter(function(user) {
    const role = normalizeRole_(user.Role);
    const functionalRole = role === 'manager' ? 'auditor' : role;
    return report.roles.indexOf(functionalRole) !== -1 &&
      (functionalRole !== 'admin_kendari' && functionalRole !== 'admin_raha' ||
        getUserLocation_(user) === normalizeLocation_(location));
  });
}

function isAssignableUserForType_(user, type, location) {
  if (!user) return true;
  if (type === 'laporan_keadaan_kas_bank')
    return normalizeRole_(user.Role) === 'admin_kendari' && getUserLocation_(user) === 'kendari';
  const key = assignmentKeyForTask_(type, location);
  const branch = key.split('|')[1];
  return branch === 'all' || getUserLocation_(user) === branch;
}

function apiGetTaskManager(token) {
  try {
    managerUser_(token);
    const users = getActiveUsers_();
    const config = managedAssignmentConfig_();
    const types = taskAssignmentKeys_().map(function(item) {
      const responsible = assigneesForType_(item.type, item.location).map(function(user) {
        return { id: user.Id, name: user.Name, position: user.Position || ROLE_LABELS[normalizeRole_(user.Role)] || user.Role };
      });
      return Object.assign({}, item, { userIds: Array.isArray(config[item.key]) ? config[item.key] : responsible.map(function(user) { return user.id; }), responsible });
    });
    const tasks = readObjects_('tasks').filter(function(task) { return String(task.Status || 'berjalan') === 'berjalan'; })
      .map(function(task) { const payload = parseJsonSafe_(task.PayloadJson, {}); return {
        id: task.Id, referenceNumber: Number(task.ReferenceNumber || task.__Sequence || 0),
        title: task.Title, type: task.TaskType,
        typeLabel: REPORT_TYPES[task.TaskType]?.label || task.TaskType || 'Tugas lain',
        assigneeName: task.AssigneeName || '',
        assigneeUserId: payload.assigneeUserId || '', location: task.AssigneeLocation || '',
        startedAt: toIso_(task.StartedAt || task.CreatedAt)
      }; }).sort(function(a, b) { return b.referenceNumber - a.referenceNumber; });
    return ok_({ users: users.map(function(user) { return sanitizeUser_(user); }), types, tasks });
  } catch (error) { return fail_(error); }
}

function apiSaveTaskAssignments(token, key, userIds) {
  try {
    const manager = managerUser_(token);
    if (!taskAssignmentKeys_().some(function(item) { return item.key === key; })) throw new Error('Jenis tugas tidak dikenal.');
    if (!Array.isArray(userIds) || userIds.length > 30) throw new Error('Daftar penanggung jawab tidak valid.');
    const unique = Array.from(new Set(userIds.map(String)));
    const users = getActiveUsers_();
    if (!unique.every(function(id) { return users.some(function(user) { return user.Id === id; }); }))
      throw new Error('Pengguna penanggung jawab tidak ditemukan.');
    const type = key.split('|')[0];
    const location = key.split('|')[1];
    if (!unique.every(function(id) { return isAssignableUserForType_(users.find(function(user) { return user.Id === id; }), type, location); }))
      throw new Error('Pilih pengguna dengan lokasi yang sesuai. Laporan kas bank hanya untuk Admin Kendari.');
    updateObjectById_('users', manager.Id, function(row) {
      const config = Object.assign({}, row.ManagedAssignments || {});
      config[key] = unique;
      row.ManagedAssignments = config;
      row.UpdatedAt = new Date();
      return row;
    });
    return ok_({ message: 'Penugasan berikutnya diperbarui. Tugas yang sudah berjalan dapat dipindah di daftar bawah.' });
  } catch (error) { return fail_(error); }
}

function apiAssignExistingTask(token, taskId, assigneeUserId) {
  return apiAssignExistingTasks(token, [taskId], assigneeUserId);
}

function apiAssignExistingTasks(token, taskIds, assigneeUserId) {
  try {
    const manager = managerUser_(token);
    const target = assigneeUserId ? getActiveUsers_().find(function(user) { return user.Id === String(assigneeUserId); }) : null;
    if (assigneeUserId && !target) throw new Error('Pengguna tujuan tidak ditemukan.');
    if (!Array.isArray(taskIds) || !taskIds.length || taskIds.length > 1000)
      throw new Error('Pilih 1 sampai 1000 tugas berjalan.');
    const ids = taskIds.map(function(id) { return String(id || '').trim(); });
    if (ids.some(function(id) { return !id; }) || new Set(ids).size !== ids.length)
      throw new Error('Pilihan tugas tidak valid atau berulang.');
    const tasksById = Object.fromEntries(readObjects_('tasks').map(function(row) { return [row.Id, row]; }));
    const tasks = ids.map(function(id) { return tasksById[id]; });
    if (tasks.some(function(task) { return !task || String(task.Status || 'berjalan') !== 'berjalan'; }))
      throw new Error('Sebagian tugas sudah tidak berjalan. Muat ulang daftar tugas.');
    const incompatible = tasks.find(function(task) {
      return !isAssignableUserForType_(target, task.TaskType, task.AssigneeLocation);
    });
    if (incompatible)
      throw new Error('Tugas No. ' + Number(incompatible.ReferenceNumber || incompatible.__Sequence || 0) +
        ' memerlukan pengguna pada lokasi yang sesuai. Laporan kas bank hanya untuk Admin Kendari.');
    const now = new Date();
    const attendanceMap = getAttendanceMap_();
    let changed = 0;
    tasks.forEach(function(task) {
      const currentPayload = parseJsonSafe_(task.PayloadJson, {});
      if (Object.prototype.hasOwnProperty.call(currentPayload, 'assigneeUserId') &&
          String(currentPayload.assigneeUserId || '') === (target ? target.Id : '') &&
          String(task.AssigneeName || '') === (target ? target.Name : '')) return;
      const previousDeadline = buildTaskTimer_(task, now, attendanceMap).deadlineAt;
      updateObjectById_('tasks', task.Id, function(row) {
        const payload = parseJsonSafe_(row.PayloadJson, {});
        const history = Array.isArray(payload.assignmentHistory) ? payload.assignmentHistory : [];
        history.push({ at: now.toISOString(), by: manager.Name, from: row.AssigneeName || '', to: target ? target.Name : '' });
        payload.assignmentHistory = history;
        payload.assigneeUserId = target ? target.Id : '';
        payload.manuallyAssigned = true;
        if (previousDeadline) {
          const manual = Array.isArray(payload.manualTimeExtensions) ? payload.manualTimeExtensions : [];
          payload.assignmentDeadlineAt = new Date(Date.parse(previousDeadline) - manual.reduce(function(sum, entry) {
            return sum + Math.max(0, Number(entry.addedMs || 0));
          }, 0)).toISOString();
          payload.assignmentTransferAt = now.toISOString();
        }
        row.AssigneeRole = target ? normalizeRole_(target.Role) : '';
        row.AssigneeLocation = target && getUserLocation_(target) !== 'all'
          ? getUserLocation_(target) : normalizeLocation_(row.AssigneeLocation || 'all');
        row.AssigneeName = target ? target.Name : '';
        row.PayloadJson = JSON.stringify(payload);
        row.UpdatedAt = now;
        return row;
      });
      changed += 1;
    });
    return ok_({ count: changed, message: changed + ' tugas ' +
      (target ? 'dipindahkan ke ' + target.Name : 'dikosongkan penanggung jawabnya') + '.' });
  } catch (error) { return fail_(error); }
}

function apiCreateManagedUser(token, input) {
  try {
    const manager = managerUser_(token);
    const data = input || {};
    const login = String(data.slaLogin || '').trim().toLowerCase();
    const name = String(data.name || '').trim();
    const position = String(data.position || '').trim();
    const role = normalizeRole_(data.role || 'user');
    const location = normalizeLocation_(data.location || 'all');
    if (!/^[a-z0-9._-]{2,80}$/.test(login) || !name || name.length > 100 || !position || position.length > 100)
      throw new Error('Isi login SLA, nama, dan jabatan yang valid.');
    if (['user', 'supervisor', 'auditor', 'admin_kendari', 'admin_raha', 'sales_director'].indexOf(role) === -1)
      throw new Error('Peran baru tidak diizinkan.');
    if (!ctx.validatedNewLogin || ctx.validatedNewLogin !== login)
      throw new Error('Login tersebut belum terdaftar di Lobby SLA.');
    if (readObjects_('users').some(function(user) { return String(user.SlaLogin || '').toLowerCase() === login; }))
      throw new Error('Login SLA sudah mempunyai profil KPI.');
    const id = makeId_('USR');
    const menus = Array.isArray(data.menus) ? data.menus.filter(function(menu) {
      return ['dashboard', 'laporan', 'profil'].indexOf(menu) !== -1;
    }) : ['dashboard', 'laporan', 'profil'];
    appendObject_('users', { Id: id, Username: login, SlaLogin: login, Name: name,
      Position: position, Role: role, Location: location, Menus: menus, Active: true,
      CreatedAt: new Date(), UpdatedAt: new Date(), CreatedById: manager.Id });
    const selected = Array.isArray(data.assignmentKeys) ? data.assignmentKeys : [];
    const allowed = taskAssignmentKeys_().map(function(item) { return item.key; });
    if (selected.length > allowed.length || !selected.every(function(key) { return allowed.indexOf(key) !== -1; }))
      throw new Error('Pilihan tugas tidak valid.');
    if (!selected.every(function(key) { return isAssignableUserForType_({ Role: role, Location: location }, key.split('|')[0], key.split('|')[1]); }))
      throw new Error('Pilihan tugas harus sesuai dengan lokasi pengguna. Laporan kas bank hanya untuk Admin Kendari.');
    updateObjectById_('users', manager.Id, function(row) {
      const config = Object.assign({}, row.ManagedAssignments || {});
      selected.forEach(function(key) {
        const type = key.split('|')[0];
        const branch = key.split('|')[1];
        const current = Array.isArray(config[key]) ? config[key].slice() : assigneesForType_(type, branch).map(function(user) { return user.Id; });
        config[key] = Array.from(new Set(current.concat(id)));
      });
      row.ManagedAssignments = config;
      return row;
    });
    return ok_({ message: 'Profil KPI ' + name + ' dibuat. Pengguna dapat masuk dengan akun Lobby SLA.', userId: id });
  } catch (error) { return fail_(error); }
}


function normalizeHiddenTaskColumns_(input) {
  const allowed = ['no', 'tugas', 'penanggung', 'status', 'timer', 'dibuat', 'selesai', 'file', 'catatan'];
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const normalized = {};
  allowed.forEach(function(key) { if (source[key] === true) normalized[key] = true; });
  return normalized;
}

function apiUpdateTaskColumnPreferences(token, hiddenColumns) {
  try {
    const user = requireUser_(token);
    const normalized = normalizeHiddenTaskColumns_(hiddenColumns);
    updateObjectById_('users', user.Id, function(row) {
      row.HiddenTaskColumns = normalized;
      row.UpdatedAt = new Date();
      return row;
    });
    return ok_({ hiddenTaskColumns: normalized });
  } catch (error) {
    return fail_(error);
  }
}

function apiUpdateProfile(token, payload) {
  try {
    const sessionUser = requireUser_(token);
    const input = payload || {};
    if (String(input.newPassword || '').trim())
      throw new Error('Password dikelola di akun SLA. Ubah password melalui aplikasi SLA.');
    const name = String(input.name || '').trim();
    if (!name) throw new Error('Nama wajib diisi.');
    let refreshedUser;
    updateObjectById_('users', sessionUser.Id, function(row) {
      row.Name = name;
      row.Email = String(input.email || '').trim();
      row.Phone = String(input.phone || '').trim();
      row.UpdatedAt = new Date();
      refreshedUser = sanitizeUser_(row);
      return row;
    });
    const cache = CacheService.getScriptCache();
    const previous = JSON.parse(cache.get(sessionKey_(token)) || '{}');
    simpanSesiSlaKpi_(token, Object.assign({}, previous, refreshedUser));
    return ok_({ message: 'Profil diperbarui.', user: refreshedUser, menus: menusForUser_(refreshedUser) });
  } catch (error) { return fail_(error); }
}


function setupSpreadsheet_() {
  // Kept as a compatibility entry point. It never creates or reads Sheets.
  supabaseKpiRequest_('get', 'kpi_users', 'select=id&limit=1');
}

function ensureKpiTasksAndStatus_(force) {
  const cache = CacheService.getScriptCache();
  const maintenanceKey = 'kpi:maintenance:' + KPI_APP.version + ':' + dateKey_(new Date());
  if (!force && cache.get(maintenanceKey)) {
    return false;
  }

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(2000)) {
    return false;
  }
  try {
    createPeriodicTasks_();
    refreshTaskKpiStatuses_();
    cache.put(maintenanceKey, '1', 60);
    return true;
  } finally {
    lock.releaseLock();
  }
}


function kpiTable_(sheetKey) {
  const names = {
    users: 'kpi_users', notes: 'kpi_notes', reports: 'kpi_reports',
    tasks: 'kpi_tasks', activityLogs: 'kpi_activity_logs'
  };
  if (!names[sheetKey]) throw new Error('Tabel KPI tidak dikenal: ' + sheetKey);
  return names[sheetKey];
}

function supabaseKpiRequest_(method, table, query, data, prefer) {
  const key = PropertiesService.getScriptProperties().getProperty('KPI_SUPABASE_SECRET_KEY');
  if (!key || !/^sb_secret_[A-Za-z0-9_-]+$/.test(key))
    throw new Error('KPI_SUPABASE_SECRET_KEY belum disetel pada Script Properties.');
  const url = SLA_SUPABASE_URL + '/rest/v1/' + table + (query ? '?' + query : '');
  const headers = { apikey: key };
  if (prefer) headers.Prefer = prefer;
  const options = { method: method, headers: headers, muteHttpExceptions: true };
  if (data !== undefined) {
    options.contentType = 'application/json';
    options.payload = JSON.stringify(data);
  }
  const response = UrlFetchApp.fetch(url, options);
  const code = response.getResponseCode();
  if (code < 200 || code >= 300)
    throw new Error('Supabase KPI ' + table + ' gagal (HTTP ' + code + ').');
  const body = response.getContentText();
  return body ? JSON.parse(body) : null;
}

function kpiQueryRows_(table, extraQuery) {
  const rows = [];
  let offset = 0;
  while (true) {
    const query = 'select=record,revision&order=seq.asc&limit=1000&offset=' + offset +
      (extraQuery ? '&' + extraQuery : '');
    const page = supabaseKpiRequest_('get', table, query) || [];
    rows.push.apply(rows, page);
    if (page.length < 1000) break;
    offset += page.length;
  }
  return rows;
}


function readObjects_(sheetKey) {
  const version = getDataVersion_();
  const cacheKey = ['supabase', sheetKey, version].join(':');
  const cache = CacheService.getScriptCache();
  const cached = getCachedJson_(cache, cacheKey);
  if (cached) return cached;
  const records = kpiQueryRows_(kpiTable_(sheetKey)).map(function(row) { return row.record; });
  try { putCachedJson_(cache, cacheKey, records, KPI_APP.cacheSeconds); } catch (error) {}
  return records;
}

function readRecentObjects_(sheetKey, maxRows) {
  const limit = Math.max(1, Math.min(1000, Number(maxRows || 200)));
  const table = kpiTable_(sheetKey);
  const rows = supabaseKpiRequest_('get', table,
    'select=record&order=seq.desc&limit=' + limit) || [];
  return rows.reverse().map(function(row) { return row.record; });
}

function getCachedJson_(cache, key) {
  const cached = cache.get(key);
  if (!cached) {
    return null;
  }

  try {
    const meta = JSON.parse(cached);
    if (!meta || meta.__chunked !== true) {
      return meta;
    }

    const keys = [];
    for (let index = 0; index < meta.chunks; index += 1) {
      keys.push(key + ':part:' + index);
    }

    const parts = cache.getAll(keys);
    let json = '';
    for (let index = 0; index < keys.length; index += 1) {
      if (!parts[keys[index]]) {
        return null;
      }
      json += parts[keys[index]];
    }

    return JSON.parse(json);
  } catch (error) {
    return null;
  }
}

function putCachedJson_(cache, key, value, seconds) {
  const json = JSON.stringify(value);
  const chunkSize = 85000;

  if (json.length <= chunkSize) {
    cache.put(key, json, seconds);
    return;
  }

  const entries = {};
  const chunks = Math.ceil(json.length / chunkSize);
  entries[key] = JSON.stringify({ __chunked: true, chunks: chunks });

  for (let index = 0; index < chunks; index += 1) {
    entries[key + ':part:' + index] = json.slice(index * chunkSize, (index + 1) * chunkSize);
  }

  cache.putAll(entries, seconds);
}


function appendObject_(sheetKey, object, skipTouch) {
  const id = String(object && object.Id || '');
  if (!id) throw new Error('ID data KPI wajib diisi.');
  supabaseKpiRequest_('post', kpiTable_(sheetKey), '', { id: id, record: object }, 'return=minimal');
  if (!skipTouch) touchDataVersion_();
}

function updateObjectById_(sheetKey, id, updater) {
  if (!id) throw new Error('ID data tidak valid.');
  const table = kpiTable_(sheetKey);
  const filter = 'id=eq.' + encodeURIComponent(String(id));
  const rows = supabaseKpiRequest_('get', table, 'select=record,revision&' + filter + '&limit=2') || [];
  if (rows.length !== 1) throw new Error('Data dengan ID ' + id + ' tidak ditemukan atau ambigu.');
  const updated = updater(rows[0].record);
  if (!updated || String(updated.Id) !== String(id)) throw new Error('ID data tidak boleh berubah.');
  const result = supabaseKpiRequest_('patch', table,
    filter + '&revision=eq.' + rows[0].revision,
    { record: updated, revision: rows[0].revision + 1 }, 'return=representation') || [];
  if (result.length !== 1) throw new Error('Data KPI berubah saat disimpan. Muat ulang dan ulangi.');
  touchDataVersion_();
  return updated;
}

function deleteObjectById_(sheetKey, id) {
  if (!id) throw new Error('ID data tidak valid.');
  const table = kpiTable_(sheetKey);
  const filter = 'id=eq.' + encodeURIComponent(String(id));
  const rows = supabaseKpiRequest_('get', table, 'select=revision&' + filter + '&limit=2') || [];
  if (rows.length !== 1) throw new Error('Data tidak ditemukan atau ambigu.');
  const deleted = supabaseKpiRequest_('delete', table,
    filter + '&revision=eq.' + rows[0].revision, undefined, 'return=representation') || [];
  if (deleted.length !== 1) throw new Error('Data KPI berubah saat dihapus. Muat ulang dan ulangi.');
  touchDataVersion_();
}


function requireUser_(token) {
  const raw = token && CacheService.getScriptCache().get(sessionKey_(token));
  if (!raw) throw new Error('Sesi KPI berakhir. Buka KPI melalui Lobby SLA.');
  const session = JSON.parse(raw);
  if (session.authSource !== 'sla-v1' ||
      !isFinite(session.slaExpiresAt) || session.slaExpiresAt <= Date.now())
    throw new Error('Sesi KPI harus berasal dari Lobby SLA.');
  const identity = verifikasiIdentitasSlaKpi_(session.slaAccessToken);
  if (identity.username !== session.slaUsername || identity.role !== session.slaRole ||
      identity.location !== session.slaLocation)
    throw new Error('Hak akses SLA berubah. Buka kembali KPI dari Lobby SLA.');
  const latest = readObjects_('users').find(function(row) { return row.Id === session.Id; });
  if (!latest || String(latest.Active).toLowerCase() === 'false' ||
      normalizeRole_(latest.Role) !== identity.role || getUserLocation_(latest) !== identity.location)
    throw new Error('Akun KPI tidak aktif atau perannya tidak sesuai.');
  return sanitizeUser_(latest);
}

function sanitizeUser_(user) {
  return {
    Id: String(user.Id || ''),
    Username: String(user.Username || ''),
    Name: String(user.Name || ''),
    Role: normalizeRole_(user.Role),
    RoleLabel: ROLE_LABELS[normalizeRole_(user.Role)] || String(user.Role || ''),
    Position: String(user.Position || ROLE_LABELS[normalizeRole_(user.Role)] || ''),
    SlaLogin: String(user.SlaLogin || ''),
    Location: getUserLocation_(user),
    Email: String(user.Email || ''),
    Phone: String(user.Phone || ''),
    HiddenTaskColumns: typeof user.HiddenTaskColumns === 'undefined' ? null : normalizeHiddenTaskColumns_(user.HiddenTaskColumns)
  };
}

function menusForUser_(user) {
  const allowed = ['dashboard', 'laporan', 'profil'];
  const requested = Array.isArray(user.Menus) ? user.Menus.filter(function(menu) { return allowed.indexOf(menu) !== -1; }) : allowed;
  if (normalizeRole_(user.Role) === 'manager') return ['dashboard', 'laporan', 'task_manager', 'profil'];
  return requested.indexOf('profil') === -1 ? requested.concat('profil') : requested;
}

function getNotesForDashboard_(creatorId, sourceNotes, sourceUsers, currentUserId) {
  const filter = normalizeNoteCreatorFilter_(creatorId);
  if (!filter) {
    return [];
  }

  const roleByUserId = {};
  (sourceUsers || getActiveUsers_()).forEach(function(user) {
    if (user.Id) {
      roleByUserId[user.Id] = normalizeRole_(user.Role);
    }
  });

  const taskTypeById = {};
  readObjects_('tasks').forEach(function(task) {
    if (task.Id) taskTypeById[task.Id] = String(task.TaskType || '');
  });

  return (sourceNotes || readObjects_('notes'))
    .filter(function(note) {
      if (note.AssignedTaskId && taskTypeById[note.AssignedTaskId] === 'sales_penawaran') return false;

      if (filter === '__all') {
        return true;
      }

      if (filter === '__unassigned') {
        return !note.AssignedToId;
      }

      if (filter.indexOf('assignee:') === 0) {
        return note.AssignedToId === filter.slice(9);
      }

      if (filter.indexOf('role:') === 0) {
        return roleByUserId[note.CreatedById] === normalizeRole_(filter.slice(5));
      }

      return note.CreatedById === filter;
    })
    .map(function(note) {
      return {
        id: note.Id,
        noteType: String(note.NoteType || ''),
        text: note.Text,
        mentionedUserIds: parseJsonSafe_(note.MentionsJson, []),
        reactions: noteReactionSummary_(note.ReactionsJson),
        myReaction: parseJsonSafe_(note.ReactionsJson, {})[currentUserId] || '',
        done: String(note.Done).toLowerCase() === 'true',
        createdById: note.CreatedById,
        createdByName: note.CreatedByName,
        assignedToId: note.AssignedToId || '',
        assignedToName: note.AssignedToName || '',
        assignedTaskId: note.AssignedTaskId || '',
        attachments: attachmentMetadataGroups_(parseJsonSafe_(note.AttachmentUrlsJson, {})),
        comments: (function() {
          const comments = parseJsonSafe_(note.CommentsJson, []);
          return (Array.isArray(comments) ? comments : []).map(function(comment) {
            return {
              id: String(comment.id || ''), text: String(comment.text || ''),
              mentionedUserIds: Array.isArray(comment.mentionedUserIds) ? comment.mentionedUserIds : [],
              createdById: String(comment.createdById || ''),
              createdByName: String(comment.createdByName || ''),
              createdAt: String(comment.createdAt || ''),
              editedAt: String(comment.editedAt || '')
            };
          });
        })(),
        createdAt: toIso_(note.CreatedAt),
        updatedAt: toIso_(note.UpdatedAt)
      };
    })
    .sort(function(a, b) {
      return new Date(b.updatedAt || b.createdAt) - new Date(a.updatedAt || a.createdAt);
    })
    .slice(0, 80);
}

function noteReactionSummary_(value) {
  const reactions = parseJsonSafe_(value, {});
  const totals = {};
  Object.keys(reactions).forEach(function(userId) {
    const emoji = reactions[userId];
    if (NOTE_REACTIONS.indexOf(emoji) !== -1) totals[emoji] = (totals[emoji] || 0) + 1;
  });
  return totals;
}

function noteContainsMention_(text, name) {
  const content = String(text || '').toLowerCase();
  const target = '@' + String(name || '').trim().toLowerCase();
  if (target.length < 2) return false;
  let cursor = 0;
  while ((cursor = content.indexOf(target, cursor)) !== -1) {
    const before = cursor ? content.charAt(cursor - 1) : '';
    const after = content.charAt(cursor + target.length);
    if ((!before || /[\s([{]/.test(before)) && (!after || /[\s.,!?;:)\]}]/.test(after))) return true;
    cursor += target.length;
  }
  return false;
}

function noteMentionIds_(text, selectedIds, sourceUsers) {
  const users = (sourceUsers || getActiveUsers_()).filter(function(user) { return user.Id && user.Name; });
  const selected = Array.isArray(selectedIds) ? selectedIds : [];
  const nameCounts = {};
  users.forEach(function(user) {
    const key = String(user.Name).trim().toLowerCase();
    nameCounts[key] = (nameCounts[key] || 0) + 1;
  });
  return users.filter(function(user) {
    if (!noteContainsMention_(text, user.Name)) return false;
    return selected.indexOf(user.Id) !== -1 || nameCounts[String(user.Name).trim().toLowerCase()] === 1;
  }).map(function(user) { return user.Id; }).slice(0, 20);
}

function notificationEvent_(recipientId, kind, taskId, actorName, heading, detail, sourceId) {
  return {
    eventId: makeId_('NTF'), recipientId: String(recipientId || ''), kind: String(kind || ''),
    taskId: String(taskId || ''), sourceId: String(sourceId || ''),
    message: [String(heading || ''), 'Dari: ' + String(actorName || 'Pengguna KPI'),
      'Rincian: ' + truncateText_(detail, 900)].join('\n')
  };
}

function noteNotificationEvents_(creator, text, noteId, assignee, mentionedUserIds, taskId) {
  const recipients = new Set();
  const events = [];
  if (assignee) {
    recipients.add(assignee.Id);
    events.push(notificationEvent_(assignee.Id, 'note_assignment', taskId, creator.Name,
      'Tugas Notes baru untuk Anda.', text, noteId));
  }
  (mentionedUserIds || []).forEach(function(id) {
    if (recipients.has(id)) return;
    recipients.add(id);
    events.push(notificationEvent_(id, 'note_tag', '', creator.Name,
      'Anda ditandai di Notes KPI.', text, noteId));
  });
  return events;
}

function getNoteMentionsForUser_(sourceNotes, userId, seenIds, limit) {
  const taskTypes = {};
  readObjects_('tasks').forEach(function(task) { if (task.Id) taskTypes[task.Id] = task.TaskType; });
  const mentions = [];
  const seen = new Set(Array.isArray(seenIds) ? seenIds : []);
  (sourceNotes || []).forEach(function(note) {
    if (note.AssignedTaskId && taskTypes[note.AssignedTaskId] === 'sales_penawaran') return;
    if (parseJsonSafe_(note.MentionsJson, []).indexOf(userId) !== -1) {
      const id = 'note:' + note.Id + ':' + (note.MentionUpdatedAt || toIso_(note.CreatedAt));
      if (!seen.has(id)) mentions.push({ id: id, noteId: note.Id, commentId: '', author: note.CreatedByName || '',
        text: String(note.Text || '').slice(0, 100), createdAt: toIso_(note.MentionUpdatedAt || note.CreatedAt) });
    }
    const comments = parseJsonSafe_(note.CommentsJson, []);
    (Array.isArray(comments) ? comments : []).forEach(function(comment) {
      if (Array.isArray(comment.mentionedUserIds) && comment.mentionedUserIds.indexOf(userId) !== -1) {
        const id = 'comment:' + String(comment.id || '') + ':' + String(comment.editedAt || comment.createdAt || '');
        if (!seen.has(id)) mentions.push({ id: id, noteId: note.Id, commentId: String(comment.id || ''),
          author: String(comment.createdByName || ''), text: String(comment.text || '').slice(0, 100),
          createdAt: String(comment.editedAt || comment.createdAt || '') });
      }
    });
  });
  return mentions.sort(function(a, b) { return new Date(b.createdAt) - new Date(a.createdAt); }).slice(0, limit === Infinity ? undefined : 50);
}

function getNoteCreators_(sourceUsers) {
  const users = sourceUsers || getActiveUsers_();
  const roleOrder = { owner: 0, auditor: 1, admin_kendari: 2, admin_raha: 3, sales_director: 4 };
  const assignees = users.map(function(user) {
    const role = normalizeRole_(user.Role);
    return {
      id: 'assignee:' + user.Id,
      name: ROLE_LABELS[role] || user.Name || user.Username || user.Id,
      order: Object.prototype.hasOwnProperty.call(roleOrder, role) ? roleOrder[role] : 5
    };
  }).sort(function(a, b) {
    return a.order - b.order || a.name.localeCompare(b.name);
  }).map(function(user) {
    return { id: user.id, name: user.name };
  });
  return [{ id: '__all', name: 'Semua pembuat' }, { id: '__unassigned', name: 'Umum' }].concat(assignees);
}

function getActiveUsers_() {
  return readObjects_('users').filter(function(user) {
    return String(user.Active).toLowerCase() !== 'false';
  });
}

function isAuditReviewer_(role) {
  return ['auditor', 'manager', 'supervisor'].indexOf(normalizeRole_(role)) !== -1;
}

function getAssignableNoteUsers_(sourceUsers) {
  const users = sourceUsers || getActiveUsers_();
  const options = users.map(function(user) {
    return {
      id: user.Id,
      name: noteAssigneeDisplayName_(user),
      role: normalizeRole_(user.Role),
      roleLabel: ROLE_LABELS[normalizeRole_(user.Role)] || String(user.Role || ''),
      location: getUserLocation_(user)
    };
  });
  const salesDirector = users.find(function(user) {
    return normalizeRole_(user.Role) === 'sales_director' && String(user.Active).toLowerCase() !== 'false';
  });

  if (salesDirector) {
    options.push({
      id: '__sales_director_penawaran__',
      name: 'Sales Director Penawaran (Tugas Wajib)',
      role: 'sales_director',
      roleLabel: ROLE_LABELS.sales_director,
      location: getUserLocation_(salesDirector)
    });
  }

  return options.sort(function(a, b) {
    return a.name.localeCompare(b.name);
  });
}

function noteAssigneeDisplayName_(user) {
  if (normalizeRole_(user.Role) === 'sales_director') {
    return 'Sales Director (Tugas Tambahan)';
  }
  return normalizeRole_(user.Role) === 'auditor'
    ? ROLE_LABELS.auditor
    : (user.Name || user.Username || user.Id);
}

function getVisibleCards_(user, activeUsers) {
  const cards = [
    { key: 'owner', label: 'Owner', role: 'owner', location: 'all' },
    { key: 'kendari', label: 'Admin Kendari', role: 'admin', location: 'kendari' },
    { key: 'raha', label: 'Admin Raha', role: 'admin', location: 'raha' },
    { key: 'sales_director', label: 'Sales Director', role: 'sales_director', location: 'sales' }
  ];
  if ((activeUsers || []).some(function(row) { return normalizeRole_(row.Role) === 'auditor'; }))
    cards.splice(1, 0, { key: 'auditor', label: 'Auditor', role: 'auditor', location: 'all' });

  (activeUsers || []).filter(function(row) {
    return Boolean(row.SlaLogin) || ['manager', 'supervisor', 'user'].indexOf(normalizeRole_(row.Role)) !== -1;
  }).forEach(function(row) {
    cards.push({ key: 'user:' + row.Id, userId: row.Id,
      label: ['manager', 'supervisor'].indexOf(normalizeRole_(row.Role)) !== -1
        ? ROLE_LABELS[normalizeRole_(row.Role)]
        : (row.Position || ROLE_LABELS[normalizeRole_(row.Role)] || 'User') + ' · ' + row.Name,
      role: normalizeRole_(row.Role), location: getUserLocation_(row) });
  });
  if ((activeUsers || []).some(function(row) { return normalizeRole_(row.Role) === 'user' && !row.SlaLogin; }))
    cards.push({ key: 'user', label: 'User', role: 'user', location: 'all' });

  const manager = (activeUsers || []).find(function(row) {
    return normalizeRole_(row.Role) === 'manager';
  });
  const saved = manager && Array.isArray(manager.KpiCardOrder) ? manager.KpiCardOrder : [];
  if (saved.length) {
    const position = new Map(saved.map(function(key, index) { return [key, index]; }));
    cards.sort(function(a, b) {
      const aPosition = position.has(a.key) ? position.get(a.key) : saved.length;
      const bPosition = position.has(b.key) ? position.get(b.key) : saved.length;
      return aPosition - bPosition;
    });
  }
  return cards;
}

function defaultCardKeyForUser_(user, cards) {
  const individual = (cards || []).find(function(card) { return card.userId === user.Id; });
  if (individual) return individual.key;
  const preferredKey = user.Role === 'owner'
    ? 'owner'
    : user.Role === 'auditor'
      ? 'auditor'
      : user.Role === 'sales_director'
        ? 'sales_director'
        : getUserLocation_(user) === 'kendari'
          ? 'kendari'
          : getUserLocation_(user) === 'raha'
            ? 'raha'
            : 'user';

  const preferred = (cards || []).find(function(card) {
    return card.key === preferredKey;
  });

  return (preferred || (cards && cards[0]) || {}).key || '';
}

function buildCardMetric_(card, allTasks) {
  const tasks = tasksForCard_(allTasks, card);
  const mainTasks = tasks.filter(function(task) {
    return !isNoteTask_(task);
  });
  const noteTasks = tasks.filter(isNoteTask_);
  const mainMetric = countTaskMetric_(mainTasks);
  const noteMetric = countTaskMetric_(noteTasks);

  return {
    key: card.key,
    userId: card.userId || '',
    label: card.label,
    role: card.role,
    location: card.location,
    total: mainMetric.total,
    tepatWaktu: mainMetric.tepatWaktu,
    meleset: mainMetric.meleset,
    performance: mainMetric.performance,
    noteMetrics: noteMetric
  };
}

function countTaskMetric_(tasks) {
  const includedTasks = tasks.filter(function(task) {
    return !task.excludedFromKpi;
  });
  const total = includedTasks.length;
  const tepatWaktu = includedTasks.filter(function(task) {
    return (task.displayKpiStatus || task.kpiStatus) === 'tepat_waktu';
  }).length;
  const meleset = includedTasks.filter(function(task) {
    const status = task.displayKpiStatus || task.kpiStatus;
    return status === 'meleset' || status === 'meleset_done';
  }).length;
  const counted = tepatWaktu + meleset;
  const performance = counted ? Math.round((tepatWaktu / counted) * 100) : 0;

  return {
    total: total,
    tepatWaktu: tepatWaktu,
    meleset: meleset,
    performance: performance
  };
}

function addSalesMonthlyFileCumulative_(tasks, period) {
  const submitted = (tasks || []).filter(function(task) {
    const taskPeriod = taskDashboardPeriod_(task);
    return task.taskType === 'sales_upload_harian_1_10' && task.status === 'selesai' &&
      task.kpiStatus === 'tepat_waktu' &&
      taskPeriod && period && taskPeriod.key === period.key;
  });
  const filesByDate = {};
  submitted.forEach(function(task) {
    const date = dateKey_(task.startedAt || task.createdAt || task.completedAt);
    const fileIds = new Set();
    Object.keys(task.attachments || {}).forEach(function(field) {
      (task.attachments[field] || []).forEach(function(file) {
        if (file && file.id) fileIds.add(String(file.id));
      });
    });
    filesByDate[date] = (filesByDate[date] || 0) + fileIds.size;
  });
  let cumulative = 0;
  const totalByDate = {};
  Object.keys(filesByDate).sort().forEach(function(date) {
    cumulative += filesByDate[date];
    totalByDate[date] = cumulative;
  });
  submitted.forEach(function(task) {
    task.salesFileCumulative = totalByDate[dateKey_(task.startedAt || task.createdAt || task.completedAt)] || 0;
  });
}

function isNoteTask_(task) {
  return String(task.taskType || task.TaskType || '') === 'note_tugas';
}

function canUserSeeDashboardTask_(task) {
  return !isDeprecatedTaskForKpi_(task);
}

function normalizeDashboardPeriod_(filters) {
  const now = new Date();
  const fallbackYear = Number(Utilities.formatDate(now, getScriptTimeZone_(), 'yyyy'));
  const fallbackMonth = Number(Utilities.formatDate(now, getScriptTimeZone_(), 'M'));
  const requestedYear = Number(filters.year || filters.dashboardYear || fallbackYear);
  const requestedMonth = Number(filters.month || filters.dashboardMonth || fallbackMonth);
  const year = requestedYear >= 2020 && requestedYear <= 2100 ? requestedYear : fallbackYear;
  const month = requestedMonth >= 1 && requestedMonth <= 12 ? requestedMonth : fallbackMonth;
  return {
    year: year,
    month: month,
    key: dashboardPeriodKey_(year, month),
    label: MONTH_LABELS[month - 1] + ' ' + year
  };
}

function dashboardPeriodOptions_(tasks, selectedPeriod, taskRowsById) {
  const seen = {};
  const options = [];

  function addPeriod(period) {
    if (!period || seen[period.key]) {
      return;
    }
    seen[period.key] = true;
    options.push(period);
  }

  addPeriod(selectedPeriod);
  (tasks || []).forEach(function(task) {
    addPeriod(taskDashboardPeriod_(task));
    const payload = task.payload || parseJsonSafe_(task.PayloadJson, {});
    const revisionDate = payload.revision && payload.revision.pending && parseDate_(payload.revision.startedAt);
    if (revisionDate) addPeriod(dashboardPeriodForDate_(revisionDate));
    const revisionAnswer = sourceRevisionAnswerForAudit_(task, taskRowsById);
    if (revisionAnswer) addPeriod(dashboardPeriodForDate_(parseDate_(revisionAnswer.submittedAt)));
    if (String(task.taskType || task.TaskType || '') === 'follow_up_nota_tagihan') {
      addPeriod(followUpDeadlinePeriod_(task));
    }
  });

  return options.sort(function(a, b) {
    return b.key.localeCompare(a.key);
  });
}

function isTaskInDashboardPeriod_(task, period, taskRowsById) {
  const taskPeriod = taskDashboardPeriod_(task);
  const payload = task.payload || parseJsonSafe_(task.PayloadJson, {});
  const revisionDate = payload.revision && payload.revision.pending && parseDate_(payload.revision.startedAt);
  const revisionPeriod = revisionDate ? dashboardPeriodForDate_(revisionDate) : null;
  const revisionAnswer = sourceRevisionAnswerForAudit_(task, taskRowsById);
  const answerPeriod = revisionAnswer ? dashboardPeriodForDate_(parseDate_(revisionAnswer.submittedAt)) : null;
  const deadlinePeriod = String(task.taskType || task.TaskType || '') === 'follow_up_nota_tagihan'
    ? followUpDeadlinePeriod_(task) : null;
  return Boolean(period && ((taskPeriod && taskPeriod.key === period.key) ||
    (revisionPeriod && revisionPeriod.key === period.key) ||
    (answerPeriod && answerPeriod.key === period.key) ||
    (deadlinePeriod && deadlinePeriod.key === period.key)));
}

function followUpDeadlinePeriod_(task) {
  const payload = task.payload || parseJsonSafe_(task.PayloadJson, {});
  const deadline = parseDate_(payload.deadlineAt);
  return deadline ? dashboardPeriodForDate_(deadline) : null;
}

function taskDashboardPeriod_(task) {
  const date = parseDate_(task.startedAt || task.StartedAt || task.createdAt || task.CreatedAt || task.completedAt || task.CompletedAt);
  if (!date) {
    return null;
  }

  return dashboardPeriodForDate_(date);
}

function dashboardPeriodForDate_(date) {
  const key = Utilities.formatDate(date, getScriptTimeZone_(), 'yyyy-MM');
  const parts = key.split('-');
  const year = Number(parts[0]);
  const month = Number(parts[1]);
  return {
    year: year,
    month: month,
    key: key,
    label: MONTH_LABELS[month - 1] + ' ' + year
  };
}

function dashboardPeriodKey_(year, month) {
  return String(year) + '-' + String(month).padStart(2, '0');
}

function tasksForCard_(allTasks, card) {
  return allTasks.filter(function(task) {
    if (isDeprecatedTaskForKpi_(task)) {
      return false;
    }

    const assignedId = String(task.payload && task.payload.assigneeUserId || '');
    if (card.userId) {
      if (assignedId) return assignedId === card.userId;
      const member = getActiveUsers_().find(function(user) { return user.Id === card.userId; });
      return Boolean(member && normalizeName_(task.assigneeName) === normalizeName_(member.Name));
    }
    if (assignedId) {
      const assigned = getActiveUsers_().find(function(user) { return user.Id === assignedId; });
      if (assigned && (assigned.SlaLogin || ['manager', 'supervisor', 'user'].indexOf(normalizeRole_(assigned.Role)) !== -1)) return false;
    }
    if (card.key === 'auditor') {
      const manager = getActiveUsers_().find(function(user) {
        return normalizeRole_(user.Role) === 'manager' && normalizeName_(user.Name) === normalizeName_(task.assigneeName);
      });
      return task.assigneeRole === 'auditor' && !manager;
    }

    if (card.key === 'owner') {
      return task.assigneeRole === 'owner';
    }

    if (card.key === 'user') {
      return task.assigneeRole === 'user';
    }

    if (card.key === 'sales_director') {
      return task.assigneeRole === 'sales_director';
    }

    if (card.key === 'kendari' || card.key === 'raha') {
      return task.assigneeRole === 'admin_' + card.location && task.assigneeLocation === card.location;
    }

    return task.assigneeRole === card.role || task.assigneeLocation === card.location;
  });
}

function isDeprecatedTaskForKpi_(task) {
  if (isSundayScheduledTask_(task)) return true;

  const taskType = task.taskType || task.TaskType;
  const location = task.assigneeLocation || normalizeLocation_(task.AssigneeLocation);
  const periodKey = String(task.periodKey || task.PeriodKey || '');

  if (taskType === 'follow_up_nota_tagihan' &&
      String(task.status || task.Status || 'berjalan') === 'berjalan' &&
      /^follow_up_nota_tagihan:raha:\d{4}-\d{2}-\d{2}$/.test(periodKey)) return true;

  if (taskType === 'kasbon_di_atas_limit' &&
      ['admin_kendari', 'admin_raha'].indexOf(normalizeRole_(task.assigneeRole || task.AssigneeRole)) === -1) return true;

  if (['audit_nota_ipos', 'audit_piutang', 'audit_hutang'].indexOf(taskType) !== -1 &&
      location === 'all' && String(task.status || task.Status || 'berjalan') === 'berjalan') return true;

  if (taskType !== 'rekap_storan_setengah_bulan') {
    return taskType === 'bukti_storan_bank' && location === 'kendari';
  }

  return location === 'kendari' || /:p[12]$/.test(periodKey);
}

function isSundayScheduledTask_(task) {
  const type = String(task.taskType || task.TaskType || '');
  const dailyTypes = ['pendapatan_harian', 'laporan_keadaan_kas_bank', 'sales_upload_harian_10', 'sales_upload_harian_1_10', 'audit_harian'];
  if (dailyTypes.indexOf(type) === -1) return false;
  const startedAt = parseDate_(task.startedAt || task.StartedAt || task.createdAt || task.CreatedAt);
  return Boolean(startedAt && startedAt.getDay() === 0);
}

function uniqueTaskTypes_(tasks) {
  const seen = {};
  tasks.forEach(function(task) {
    if (!seen[task.taskType]) {
      seen[task.taskType] = {
        value: task.taskType,
        label: task.taskLabel
      };
    }
  });

  return Object.keys(seen).map(function(key) {
    return seen[key];
  }).sort(function(a, b) {
    return a.label.localeCompare(b.label);
  });
}

function enrichTask_(task, now, attendanceMap) {
  now = now || new Date();
  const type = String(task.TaskType || '');
  let kpiStatus = normalizeKpiStatus_(task.KpiStatus || 'berjalan');
  const status = String(task.Status || 'berjalan');
  const payload = parseJsonSafe_(task.PayloadJson, {});
  const displayPayload = Object.assign({}, payload);
  delete displayPayload.submissionHistory;
  const forgetCorrections = (Array.isArray(payload.manualTimeExtensions) ? payload.manualTimeExtensions : [])
    .filter(function(entry) { return entry && entry.kind === 'forget_correction'; });
  const latestForgetCorrection = forgetCorrections[forgetCorrections.length - 1];
  const excludedFromKpi = !activeRevision_(payload) && Boolean(payload.excludeFromKpi || (REPORT_TYPES[type] && REPORT_TYPES[type].excludeFromKpi));
  const timer = buildTaskTimer_(task, now, attendanceMap);
  if (!excludedFromKpi && status === 'berjalan') {
    kpiStatus = timer.remainingMs < 0 ? 'meleset' : 'berjalan';
  }
  const displayKpiStatus = excludedFromKpi ? 'data' : (status === 'berjalan' && timer.isPaused ? 'pause' : kpiStatus);
  let taskTitle = String(task.Title || '').replace(/^Audit Nota IPOS/i, REPORT_TYPES.audit_nota_ipos.label);
  if (type === 'laporan_investor') taskTitle = REPORT_TYPES.laporan_investor.label;
  const sourceLocation = normalizeLocation_(payload.location || '');
  if (type === 'audit_harian' && (sourceLocation === 'kendari' || sourceLocation === 'raha') &&
      taskTitle.toLowerCase().indexOf(sourceLocation) === -1) {
    taskTitle += ' (' + titleCaseLocation_(sourceLocation) + ')';
  }
  if (payload.revision && payload.revision.pending && status === 'berjalan') {
    taskTitle += ' (Revisi ' + payload.revision.count + '/3)';
  }

  return {
    id: String(task.Id || ''),
    referenceNumber: Number(task.ReferenceNumber || task.__Sequence || 0),
    taskType: type,
    taskLabel: REPORT_TYPES[type] ? REPORT_TYPES[type].label : type,
    title: taskTitle,
    assigneeRole: normalizeRole_(task.AssigneeRole),
    assigneeLocation: normalizeLocation_(task.AssigneeLocation),
    assigneeName: String(task.AssigneeName || ''),
    relatedReportId: String(task.RelatedReportId || ''),
    timeLimitHours: Number(task.TimeLimitHours || 0),
    startedAt: toIso_(task.StartedAt),
    status: status,
    kpiStatus: kpiStatus,
    kpiLabel: KPI_LABELS[kpiStatus] || kpiStatus,
    displayKpiStatus: displayKpiStatus,
    displayKpiLabel: excludedFromKpi ? 'Data' : (displayKpiStatus === 'pause' ? 'Pause' : (KPI_LABELS[kpiStatus] || kpiStatus)),
    excludedFromKpi: excludedFromKpi,
    createdByName: String(task.CreatedByName || ''),
    createdAt: toIso_(task.CreatedAt),
    updatedAt: toIso_(task.UpdatedAt),
    completedAt: toIso_(task.CompletedAt),
    completedBy: String(task.CompletedBy || ''),
    notes: String(task.Notes || ''),
    statusChangeReason: String(payload.statusChangeReason || ''),
    forgetCorrection: latestForgetCorrection ? {
      number: Number(latestForgetCorrection.correctionNumber || 0),
      month: String(latestForgetCorrection.correctionMonth || ''),
      countOnTask: forgetCorrections.length
    } : null,
    statusChangeProof: (function() {
      const entries = Array.isArray(payload.statusChangeHistory) ? payload.statusChangeHistory : [];
      const latest = entries[entries.length - 1];
      return latest && Array.isArray(latest.attachments) ? latest.attachments : [];
    })(),
    periodKey: String(task.PeriodKey || ''),
    detailText: buildTaskDetailText_(task, payload),
    timer: timer,
    payload: displayPayload,
    attachments: attachmentMetadataGroups_(parseJsonSafe_(task.AttachmentUrlsJson, {}))
  };
}

function cashBankTaskForViewer_(task, user) {
  if (task.taskType !== 'laporan_keadaan_kas_bank' ||
      (user.Role === 'admin_kendari' && getUserLocation_(user) === 'kendari')) return task;
  const payload = Object.assign({}, task.payload);
  delete payload.bankCashEntries;
  delete payload.bankCashTotal;
  return Object.assign({}, task, { payload: payload });
}

function buildTaskDetailText_(task, payload) {
  const detail = payload || {};
  const parts = [];

  if (String(task.TaskType || '') === 'note_tugas') {
    if (detail.noteText) {
      parts.push('Note: ' + detail.noteText);
    }
    if (detail.assignedByName) {
      parts.push('Dibuat oleh: ' + detail.assignedByName);
    }
  }

  if (detail.source || detail.destination) {
    parts.push('Rute: ' + [detail.source, detail.destination].filter(Boolean).join(' ke '));
  }
  const shipmentItems = parseShipmentItems_(detail.shipmentItems);
  if (shipmentItems.length) {
    parts.push('Rincian kiriman:\n' + formatShipmentItemSummary_(shipmentItems));
  } else if (detail.itemSummary) {
    parts.push('Rincian kiriman: ' + detail.itemSummary);
  }
  const shipmentSummary = shipmentItems.length ? formatShipmentItemSummary_(shipmentItems) : String(detail.itemSummary || '');
  if (detail.arrivedSummary && String(detail.arrivedSummary).replace(/\s+/g, ' ').trim() !== shipmentSummary.replace(/\s+/g, ' ').trim()) {
    parts.push('Rincian tiba: ' + detail.arrivedSummary);
  }
  if (detail.iposNotaNumber) {
    parts.push('Nomor nota IPOS: ' + detail.iposNotaNumber);
  }
  if (detail.description) {
    parts.push('Keterangan: ' + detail.description);
  }
  if (detail.totalNominal) parts.push('Jumlah nominal barang: Rp' + Number(detail.totalNominal).toLocaleString('id-ID'));
  (detail.stockItems || []).forEach(function(item, index) {
    parts.push('Barang ' + (index + 1) + ': ' + item.name + (item.description ? ' — ' + item.description : ''));
  });
  (detail.technicianItems || []).forEach(function(item, index) {
    parts.push('Barang teknisi ' + (index + 1) + ': ' + item.name + (item.description ? ' — ' + item.description : ''));
  });
  if (detail.auditStatus) {
    parts.push('Status audit: ' + detail.auditStatus);
  }
  if (detail.revision && detail.revision.pending) {
    parts.push('Revisi ' + detail.revision.count + '/3: upload ulang tugas setelah audit berkendala.');
    if (detail.revision.reason) parts.push('Kendala: ' + detail.revision.reason);
    if (Array.isArray(detail.revision.bankNames) && detail.revision.bankNames.length) {
      parts.push('Bank yang perlu direvisi: ' + detail.revision.bankNames.map(function(key) { return BANK_ACCOUNT_BANKS[key] || key; }).join(', '));
    }
  }
  if (detail.revision && detail.revision.limitReached) {
    parts.push('Batas 3 revisi tercapai; hasil akhir: meleset.');
  }
  if (detail.rootAuditTaskId) parts.push('Audit asal: ' + detail.rootAuditTaskId);
  if (detail.revisionCount) parts.push('Putaran revisi: ' + detail.revisionCount + '/3');
  if (detail.revisionReason) parts.push('Kendala: ' + detail.revisionReason);
  if (detail.revisionRecipientName) parts.push('Penerima revisi: ' + detail.revisionRecipientName);
  if (String(task.TaskType || '') === 'audit_pekanan' && /audit laporan akun bank pekanan/i.test(String(task.Title || ''))) {
    const audited = detail.auditBankReports || {};
    const requiredBanks = Object.keys(BANK_ACCOUNT_BANKS);
    const completedBanks = requiredBanks.filter(function(key) { return Boolean(audited[key]); });
    parts.push('Bank diperiksa: ' + (completedBanks.length
      ? completedBanks.map(function(key) { return BANK_ACCOUNT_BANKS[key]; }).join(', ')
      : 'belum ada') + ' (' + completedBanks.length + '/' + requiredBanks.length + ')');
  }
  if (String(task.TaskType || '') === 'laporan_akun_bank') {
    const bankReports = detail.bankReports || {};
    const requiredBanks = bankAccountReportKeys_(task, detail);
    const completedBanks = requiredBanks.filter(function(key) {
      return Boolean(bankReports[key]);
    });
    const bankLabels = completedBanks.map(function(key) {
      return key === 'bri' ? 'BRI (laporan lama)' : BANK_ACCOUNT_BANKS[key];
    });
    parts.push('Bank dilaporkan: ' + (bankLabels.length ? bankLabels.join(', ') : 'belum ada') + ' (' + completedBanks.length + '/' + requiredBanks.length + ')');
    if (bankReports.bri && requiredBanks.indexOf('bri') === -1) {
      parts.push('BRI (laporan lama) tersimpan; laporkan BRI Kendari dan BRI Raha secara terpisah.');
    }
  }
  if (String(task.TaskType || '') === 'laporan_investor') {
    const checks = detail.investorChecks || {};
    const ids = Object.keys(INVESTOR_CHECK_LABELS);
    const completed = ids.filter(function(id) { return Boolean(checks[id]); });
    const legacyCompleted = String(task.Status || '') === 'selesai' &&
      completed.length === ids.length - 1 && !checks.penjualan_kredit_bersih;
    if (String(task.Status || 'berjalan') === 'berjalan' || completed.length) {
      parts.push('Tugas investor disetor: ' + completed.length + '/' +
        (legacyCompleted ? ids.length - 1 : ids.length) + (legacyCompleted ? ' (format sebelumnya)' : ''));
    }
    completed.forEach(function(id) {
      parts.push('- ' + INVESTOR_CHECK_LABELS[id] + ': ' + String(checks[id].auditStatus || '-'));
    });
  }
  if (detail.deadlineAt && !(detail.revision && detail.revision.pending)) {
    parts.push('Deadline: ' + Utilities.formatDate(parseDate_(detail.deadlineAt), getScriptTimeZone_(), 'dd/MM/yyyy HH:mm'));
  }
  if (detail.amount) {
    const taskType = String(task.TaskType || '');
    const amountLabel = taskType === 'rekap_storan_setengah_bulan'
      ? 'Speedometer'
      : (taskType === 'kasbon_di_atas_limit' ? 'Nominal kasbon' : 'Nominal');
    parts.push(amountLabel + ': ' + detail.amount);
  }

  return parts.join('\n');
}

function sortReportTasksByDeadline_(a, b) {
  const timerValue = function(task) {
    const timer = task && task.timer || {};
    const value = Number(timer.calendarRemainingMs ?? timer.remainingMs);
    return timer.noDeadline || !Number.isFinite(value) ? Number.POSITIVE_INFINITY : value;
  };
  const rank = function(task) {
    const remaining = timerValue(task);
    return task.kpiStatus === 'meleset' || remaining < 0 ? 2 :
      remaining === Number.POSITIVE_INFINITY ? 1 : 0;
  };
  const rankDifference = rank(a) - rank(b);
  if (rankDifference) return rankDifference;
  const aRemaining = timerValue(a);
  const bRemaining = timerValue(b);
  return aRemaining === bRemaining ? sortTasks_(a, b) : (aRemaining < bRemaining ? -1 : 1);
}

function sortManagerDashboardTasks_(a, b) {
  const aDone = a.status !== 'berjalan';
  const bDone = b.status !== 'berjalan';
  if (aDone !== bDone) return aDone ? 1 : -1;
  return aDone ? sortTasks_(a, b) : sortReportTasksByDeadline_(a, b);
}

function sortTasks_(a, b) {
  const newestFirst = new Date(b.createdAt || b.startedAt || b.completedAt || 0) -
    new Date(a.createdAt || a.startedAt || a.completedAt || 0);
  if (newestFirst !== 0) {
    return newestFirst;
  }
  return String(b.id || '').localeCompare(String(a.id || ''));
}

function canUserSeeTask_(user, task) {
  if (isDeprecatedTaskForKpi_(task)) {
    return false;
  }

  const payload = task.payload || parseJsonSafe_(task.PayloadJson, {});
  if (String(task.taskType || task.TaskType || '') === 'revisi_audit' && payload.assigneeUserId &&
      payload.assigneeUserId !== user.Id && user.Role !== 'owner') return false;
  if (payload.ownerOnly) {
    if (user.Role === 'owner' || user.Role === 'manager') return true;
    return String(task.taskType || task.TaskType || '') === 'laporan_keadaan_kas_bank' &&
      normalizeRole_(task.assigneeRole || task.AssigneeRole) === user.Role &&
      normalizeLocation_(task.assigneeLocation || task.AssigneeLocation) === getUserLocation_(user);
  }
  if (user.Role === 'manager') return true;
  if (Object.prototype.hasOwnProperty.call(payload, 'assigneeUserId'))
    return payload.assigneeUserId === user.Id || user.Role === 'owner' || user.Role === 'auditor';

  if (user.Role === 'owner' || user.Role === 'auditor') {
    return true;
  }
  if (isAdminRole_(user.Role)) {
    return task.assigneeLocation === getUserLocation_(user);
  }
  return task.assigneeName === user.Name;
}

function isReportTaskAssignedToUser_(user, task) {
  if (task.payload && Object.prototype.hasOwnProperty.call(task.payload, 'assigneeUserId'))
    return Boolean(task.payload.assigneeUserId) && task.payload.assigneeUserId === user.Id;
  if (!canUserSeeTask_(user, task) || normalizeRole_(task.assigneeRole) !== normalizeRole_(user.Role)) {
    if (!(user.Role === 'manager' && normalizeRole_(task.assigneeRole) === 'auditor' &&
      normalizeName_(task.assigneeName) === normalizeName_(user.Name))) return false;
  }
  if (isAdminRole_(user.Role) && task.assigneeLocation !== getUserLocation_(user)) {
    return false;
  }
  if (task.payload && task.payload.assigneeUserId && task.payload.assigneeUserId !== user.Id) return false;
  const assignedName = normalizeName_(task.assigneeName);
  return !assignedName || assignedName === normalizeName_(user.Name) ||
    assignedName === normalizeName_(ROLE_LABELS[normalizeRole_(user.Role)]);
}

function getReportTypesForUser_(user, openTasks) {
  const assignedTypes = new Set((openTasks || []).map(function(task) { return task.taskType; }));
  return Object.keys(REPORT_TYPES)
    .filter(function(type) {
      return (assignedTypes.has(type) ||
        SELF_INITIATED_REPORT_TYPES.has(type) && REPORT_TYPES[type].roles.indexOf(user.Role) !== -1) &&
        (type !== 'stok_opname_raha' || getUserLocation_(user) === 'raha');
    })
    .map(function(type) {
      return {
        value: type,
        label: REPORT_TYPES[type].label
      };
    });
}

function ensureReportPermission_(user, type) {
  const assigned = readObjects_('tasks').some(function(task) {
    return task.TaskType === type && String(task.Status || 'berjalan') === 'berjalan' &&
      isReportTaskAssignedToUser_(user, enrichTask_(task));
  });
  if (!(REPORT_TYPES[type].roles.indexOf(user.Role) !== -1 ||
      (user.Role === 'manager' && REPORT_TYPES[type].roles.indexOf('auditor') !== -1) || assigned) ||
      (type === 'stok_opname_raha' && getUserLocation_(user) !== 'raha')) {
    throw new Error('Role Anda tidak memiliki akses untuk laporan ini.');
  }
}

function openReportTask_(user, taskId, taskType) {
  const task = readObjects_('tasks').find(function(row) { return row.Id === String(taskId || ''); });
  if (!task || task.TaskType !== taskType || String(task.Status || 'berjalan') !== 'berjalan' ||
      !isReportTaskAssignedToUser_(user, enrichTask_(task))) {
    throw new Error('Nomor tugas terkait tidak ditemukan, sudah selesai, atau bukan tugas Anda.');
  }
  return task;
}

function auditRevisionRecipient_(recipientId) {
  const recipient = getActiveUsers_().find(function(candidate) {
    return candidate.Id === String(recipientId || '') &&
      ['admin_kendari', 'admin_raha', 'auditor', 'manager', 'supervisor'].indexOf(normalizeRole_(candidate.Role)) !== -1;
  });
  if (!recipient) throw new Error('Pilih penerima revisi: Admin Kendari, Admin Raha, atau Auditor.');
  return recipient;
}

const AUDIT_REVISION_FIELDS = {
  pendapatan_harian: ['amount', 'physicalCash', 'cashierState', 'notaAttachments', 'bankProof', 'description'],
  kasbon_di_atas_limit: ['amount', 'approvalProof', 'description'],
  rincian_barang_tiba: ['arrivedSummary', 'iposNotaNumber', 'arrivalProof', 'description'],
  laporan_akun_bank: ['reportStartDate', 'reportEndDate', 'bankAccountProof', 'bankStatement', 'description']
};

function checkedRevisionFields_(values, sourceType) {
  if (!Array.isArray(values) || !values.length || values.length > AUDIT_REVISION_FIELDS[sourceType].length ||
      values.some(function(value) { return !AUDIT_REVISION_FIELDS[sourceType].includes(value); }) ||
      new Set(values).size !== values.length) {
    throw new Error('Pilih setidaknya satu bagian form yang perlu direvisi.');
  }
  return values;
}

function requiredRevisionFields_(user, type, fields) {
  if (!AUDIT_REVISION_FIELDS[type] || !fields.relatedTaskId) return null;
  const task = readObjects_('tasks').find(function(row) { return row.Id === fields.relatedTaskId; });
  if (!task || task.TaskType !== type || String(task.Status || '') !== 'berjalan' ||
      !isReportTaskAssignedToUser_(user, enrichTask_(task))) return null;
  const revision = parseJsonSafe_(task.PayloadJson, {}).revision;
  if (!revision || !revision.pending) return null;
  if (type === 'laporan_akun_bank') {
    const bank = String(fields.bankName || '').trim().toLowerCase();
    return Array.isArray(revision.fieldsByBank && revision.fieldsByBank[bank])
      ? new Set(revision.fieldsByBank[bank]) : null;
  }
  return Array.isArray(revision.requiredFields) ? new Set(revision.requiredFields) : null;
}

function validateReportPayload_(user, type, fields, files) {
  const revisionFields = requiredRevisionFields_(user, type, fields);
  const needs = function(field) { return !revisionFields || revisionFields.has(field); };
  if (PERIOD_REPORT_TASK_TYPES.has(type)) {
    const relatedTaskId = String(fields.relatedTaskId || '').trim();
    if (relatedTaskId) {
      const related = readObjects_('tasks').find(function(task) { return task.Id === relatedTaskId; });
      if (!related || related.TaskType !== type || String(related.Status || 'berjalan') !== 'berjalan' ||
          !isReportTaskAssignedToUser_(user, enrichTask_(related))) {
        throw new Error('Nomor tugas terkait tidak ditemukan, sudah selesai, atau bukan tugas Anda.');
      }
      if (type !== 'audit_bank_jago' || !fields.reportDate)
        fields.reportDate = dateKey_(parseDate_(related.StartedAt || related.CreatedAt));
    } else if (!fields.reportDate) {
      throw new Error('Pilih nomor tugas terkait.');
    }
  }
  if (type === 'kasbon_di_atas_limit') {
    if (fields.relatedTaskId) {
      const revisionTask = readObjects_('tasks').find(function(task) { return task.Id === fields.relatedTaskId; });
      const revision = revisionTask && parseJsonSafe_(revisionTask.PayloadJson, {}).revision;
      if (!revisionTask || revisionTask.TaskType !== type || String(revisionTask.Status || '') !== 'berjalan' ||
          !revision || !revision.pending || !isReportTaskAssignedToUser_(user, enrichTask_(revisionTask))) {
        throw new Error('Nomor tugas revisi kasbon tidak ditemukan atau bukan tugas Anda.');
      }
    }
    if (needs('amount')) requireNumber_(fields.amount, 'Nominal kasbon wajib diisi.');
    if (needs('approvalProof')) requireFile_(files, 'approvalProof', 'Bukti persetujuan pengambilan kasbon di atas limit wajib diupload.');
    if (revisionFields?.has('description')) requireText_(fields.description, 'Keterangan revisi wajib diisi.');
    return;
  }

  if (type === 'stok_opname_raha' || type === 'stok_opname_auditor') {
    if (type === 'stok_opname_raha' && getUserLocation_(user) !== 'raha')
      throw new Error('Stok opname Admin Raha hanya untuk lokasi Raha.');
    if (type === 'stok_opname_auditor') openReportTask_(user, fields.relatedTaskId, type);
    const totalNominal = Number(fields.totalNominal);
    if (!Number.isSafeInteger(totalNominal) || totalNominal <= 0)
      throw new Error('Jumlah nominal barang wajib diisi dalam rupiah yang valid.');
    fields.totalNominal = totalNominal;
    requireFile_(files, 'stockListPhoto', 'Foto daftar barang wajib diupload.');
    requireFile_(files, 'iposStockProof', 'Bukti stok opname di IPOS wajib diupload.');
    validateRepeatedPhotoItems_(fields, files, 'stockItems', 'stockItemPhoto_', 'Nama barang', false);
    return;
  }

  if (type === 'audit_alat_teknisi') {
    openReportTask_(user, fields.relatedTaskId, type);
    requireFile_(files, 'technicianTablePhoto', 'Foto tabel barang teknisi wajib diupload.');
    validateRepeatedPhotoItems_(fields, files, 'technicianItems', 'technicianItemPhoto_', 'Nama barang', true);
    return;
  }

  if (type === 'pendapatan_harian') {
    if (needs('amount')) requireNumber_(fields.amount, 'Total setoran harian wajib diisi.');
    if (needs('physicalCash')) requireFile_(files, 'physicalCash', 'Foto uang fisik wajib diupload.');
    if (needs('cashierState')) requireFile_(files, 'cashierState', 'Foto keadaan kas di aplikasi kasir wajib diupload.');
    limitFiles_(files, 'notaAttachments', 10, 'Foto nota maksimal 10 lampiran.');
    if (revisionFields?.has('notaAttachments')) requireFile_(files, 'notaAttachments', 'Foto nota revisi wajib diupload.');
    if (revisionFields?.has('bankProof')) requireFile_(files, 'bankProof', 'Bukti storan bank revisi wajib diupload.');
    if (revisionFields?.has('description')) requireText_(fields.description, 'Keterangan revisi wajib diisi.');
    return;
  }

  if (type === 'bukti_storan_bank') {
    if (getUserLocation_(user) !== 'raha') {
      throw new Error('Bukti storan bank hanya untuk Raha.');
    }
    requireText_(fields.relatedTaskId, 'Pilih tugas bukti storan bank yang akan diselesaikan.');
    requireFile_(files, 'bankProof', 'Bukti storan bank wajib diupload.');
    return;
  }

  if (type === 'laporan_akun_bank') {
    if (getUserLocation_(user) !== 'kendari') {
      throw new Error('Laporan akun bank pekanan hanya untuk Kendari.');
    }
    const startDate = String(fields.reportStartDate || '').trim();
    const endDate = String(fields.reportEndDate || '').trim();
    const validDate = function(value) {
      const date = /^\d{4}-\d{2}-\d{2}$/.test(value) ? parseDate_(value + 'T00:00:00Z') : null;
      return date && date.toISOString().slice(0, 10) === value;
    };
    if ((needs('reportStartDate') && !validDate(startDate)) || (needs('reportEndDate') && !validDate(endDate))) {
      throw new Error('Isi tanggal mulai dan tanggal akhir rentang laporan bank.');
    }
    const bankTaskRows = readObjects_('tasks');
    const relatedBankTask = bankTaskRows.find(function(task) {
      return fields.relatedTaskId ? task.Id === fields.relatedTaskId :
        task.TaskType === 'laporan_akun_bank' && task.PeriodKey === periodKeyForWeek_(parseDate_(fields.reportDate || new Date()));
    });
    const priorBank = relatedBankTask && parseJsonSafe_(relatedBankTask.PayloadJson, {}).bankReports?.[String(fields.bankName || '').trim().toLowerCase()];
    const effectiveStart = startDate || String(priorBank && priorBank.reportStartDate || '');
    const effectiveEnd = endDate || String(priorBank && priorBank.reportEndDate || '');
    if (effectiveStart && effectiveEnd && effectiveStart > effectiveEnd) throw new Error('Tanggal akhir laporan bank harus sama atau setelah tanggal mulai.');
    if (startDate) fields.reportStartDate = startDate;
    if (endDate) fields.reportEndDate = endDate;
    const bankName = String(fields.bankName || '').trim().toLowerCase();
    if (!Object.prototype.hasOwnProperty.call(BANK_ACCOUNT_BANKS, bankName)) {
      throw new Error('Pilih bank yang dilaporkan: BRI Kendari, BRI Raha, Mandiri, Bank Sultra, atau Bank Aladin Syariah. Muat ulang KPI bila pilihan bank belum diperbarui.');
    }
    const overlap = bankReportedRanges_(bankTaskRows, readObjects_('reports')).find(function(range) {
      return range.bankName === bankName && !(relatedBankTask && range.taskId === relatedBankTask.Id) &&
        effectiveStart <= range.end && effectiveEnd >= range.start;
    });
    if (overlap) throw new Error('Rentang tanggal ' + BANK_ACCOUNT_BANKS[bankName] +
      ' sudah pernah dilaporkan (' + overlap.start + ' sampai ' + overlap.end + '). Pilih tanggal yang belum dilaporkan.');
    if (needs('bankAccountProof')) requireFile_(files, 'bankAccountProof', 'Bukti akun bank wajib diupload.');
    if (revisionFields?.has('bankStatement')) requireFile_(files, 'bankStatement', 'Statement bank revisi wajib diupload.');
    if (revisionFields?.has('description')) requireText_(fields.description, 'Keterangan revisi wajib diisi.');
    if (fields.relatedTaskId) {
      const related = readObjects_('tasks').find(function(task) { return task.Id === fields.relatedTaskId; });
      const relatedPayload = parseJsonSafe_(related.PayloadJson, {});
      const revision = relatedPayload.revision;
      const revisionBank = revision && revision.pending &&
        Array.isArray(revision.remainingBankNames) && revision.remainingBankNames.indexOf(bankName) !== -1;
      if (relatedPayload.bankReports?.[bankName] && !revisionBank) {
        throw new Error('Laporan bank ini untuk nomor tugas tersebut sudah dikirim.');
      }
    }
    return;
  }

  if (type === 'laporan_keadaan_kas_bank') {
    if (getUserLocation_(user) !== 'kendari') {
      throw new Error('Laporan keadaan kas bank hanya untuk Kendari.');
    }
    requireFile_(files, 'bankCashStateProof', 'Bukti keadaan kas bank wajib diupload.');
    const entries = fields.bankCashEntries == null ? [] : fields.bankCashEntries;
    if (!Array.isArray(entries) || entries.length > 20) {
      throw new Error('Kalkulator kas bank maksimal 20 bank.');
    }
    const seenBanks = new Set();
    let total = 0;
    fields.bankCashEntries = entries.map(function(entry) {
      const bankName = String(entry && entry.bankName || '').trim();
      const amountText = String(entry && entry.amount != null ? entry.amount : '').trim();
      if (!bankName || bankName.length > 60 || !/^(0|[1-9]\d*)$/.test(amountText)) {
        throw new Error('Isi nama bank dan nominal rupiah yang valid pada kalkulator kas bank.');
      }
      const key = bankName.toLocaleLowerCase('id-ID');
      if (seenBanks.has(key)) throw new Error('Nama bank pada kalkulator tidak boleh sama.');
      seenBanks.add(key);
      const amount = Number(amountText);
      if (!Number.isSafeInteger(amount) || !Number.isSafeInteger(total + amount)) {
        throw new Error('Total kas bank terlalu besar.');
      }
      total += amount;
      return { bankName: bankName, amount: amount };
    });
    if (fields.bankCashEntries.length) fields.bankCashTotal = total;
    else delete fields.bankCashTotal;
    return;
  }

  if (type === 'follow_up_nota_tagihan') {
    if (getUserLocation_(user) !== 'raha') {
      throw new Error('Follow up nota tagihan hanya untuk Admin Raha.');
    }
    if (fields.relatedTaskId) {
      const revisionTask = readObjects_('tasks').find(function(task) { return task.Id === fields.relatedTaskId; });
      const revision = revisionTask && parseJsonSafe_(revisionTask.PayloadJson, {}).revision;
      if (!revisionTask || revisionTask.TaskType !== type || String(revisionTask.Status || '') !== 'berjalan' ||
          !revision || !revision.pending || !isReportTaskAssignedToUser_(user, enrichTask_(revisionTask))) {
        throw new Error('Nomor tugas revisi follow up nota tagihan tidak ditemukan atau bukan tugas Anda.');
      }
    }
    requireFile_(files, 'followUpProof', 'Foto bukti chat atau serah terima nota wajib diupload.');
    return;
  }

  if (type === 'laporan_saldo_bank_jago') {
    if (getUserLocation_(user) !== 'kendari') {
      throw new Error('Laporan isi saldo Bank Jago hanya untuk Kendari.');
    }
    requireNumber_(fields.amount, 'Nominal isi saldo Bank Jago wajib diisi.');
    requireFile_(files, 'saldoProof', 'Bukti isi saldo Bank Jago wajib diupload.');
    return;
  }

  if (type === 'rekap_storan_setengah_bulan') {
    if (getUserLocation_(user) !== 'raha') {
      throw new Error('Laporan ganti oli hanya untuk Raha.');
    }
    requireNumber_(fields.amount, 'Angka yang tercantum pada speedometer wajib diisi.');
    requireFile_(files, 'storanProof', 'Bukti laporan ganti oli wajib diupload.');
    return;
  }

  if (type === 'sales_upload_harian_10') {
    requireMinFiles_(files, 'salesFiles', 10, 'Tugas Sales Director ini minimal upload 10 file.');
    return;
  }

  if (type === 'sales_upload_harian_1_10') {
    requireFile_(files, 'salesFiles', 'Tugas Sales Director ini minimal upload 1 file.');
    limitFiles_(files, 'salesFiles', 10, 'Tugas Sales Director ini maksimal 10 file sekali upload.');
    return;
  }

  if (type === 'sales_penawaran') {
    requireText_(fields.relatedTaskId, 'Pilih tugas penawaran Sales Director yang akan diselesaikan.');
    requireFile_(files, 'proposalProof', 'Bukti penawaran wajib diupload.');
    limitFiles_(files, 'proposalProof', 10, 'Bukti penawaran maksimal 10 file sekali upload.');
    return;
  }

  if (type === 'input_pengiriman') {
    requireText_(fields.destination, 'Tujuan pengiriman wajib dipilih.');
    const shipmentItems = parseShipmentItems_(fields.shipmentItems);
    if (!shipmentItems.length) {
      throw new Error('Minimal 1 detail barang pengiriman wajib diisi.');
    }
    shipmentItems.forEach(function(item, index) {
      requireText_(item.supplierName, 'Nama supplier item ' + (index + 1) + ' wajib diisi.');
      requireText_(item.itemName, 'Nama barang item ' + (index + 1) + ' wajib diisi.');
      if (!Number.isSafeInteger(item.itemQuantity) || item.itemQuantity < 1)
        throw new Error('Jumlah item ' + (index + 1) + ' harus bilangan bulat lebih dari 0.');
      if (!Number.isSafeInteger(item.itemPrice) || item.itemPrice < 1 ||
          !Number.isSafeInteger(item.totalPrice))
        throw new Error('Harga satuan atau total harga item ' + (index + 1) + ' tidak valid.');
    });
    fields.shipmentItems = shipmentItems;
    fields.itemSummary = formatShipmentItemSummary_(shipmentItems);
    return;
  }

  if (type === 'rincian_barang_tiba') {
    requireText_(fields.relatedTaskId, 'Pilih tugas barang tiba yang akan diselesaikan.');
    if (needs('arrivedSummary')) requireText_(fields.arrivedSummary, 'Rincian barang tiba wajib diisi.');
    if (needs('iposNotaNumber')) {
      fields.iposNotaNumber = String(fields.iposNotaNumber || '').trim();
      requireText_(fields.iposNotaNumber, 'Nomor nota IPOS wajib diisi.');
    }
    if (needs('arrivalProof')) requireFile_(files, 'arrivalProof', 'Bukti barang tiba wajib diupload.');
    if (revisionFields?.has('description')) requireText_(fields.description, 'Keterangan revisi wajib diisi.');
    return;
  }

  if (type === 'revisi_audit') {
    const task = openReportTask_(user, fields.relatedTaskId, type);
    const revision = parseJsonSafe_(task.PayloadJson, {});
    if (!revision.rootAuditTaskId || Number(revision.revisionCount) < 1 || Number(revision.revisionCount) > 3) {
      throw new Error('Tugas revisi tidak valid.');
    }
    requireFile_(files, 'revisionProof', 'Bukti revisi wajib diupload.');
    return;
  }

  if (type.indexOf('audit_') === 0 && type !== 'audit_alat_teknisi') {
    if (type === 'audit_revisi') {
      const reviewTask = openReportTask_(user, fields.relatedTaskId, type);
      const reviewPayload = parseJsonSafe_(reviewTask.PayloadJson, {});
      if (['aman', 'kendala'].indexOf(String(fields.auditStatus || '')) === -1)
        throw new Error('Pilih status audit Aman atau Kendala.');
      if (fields.auditStatus === 'kendala' && Number(reviewPayload.revisionCount) < 3)
        auditRevisionRecipient_(fields.revisionRecipientId);
      requireFile_(files, 'auditProof', 'Bukti pemeriksaan revisi wajib diupload.');
      return;
    }
    if (type === 'audit_pekanan') {
      requireText_(fields.relatedTaskId, 'Pilih tugas audit laporan akun bank pekanan.');
      const legacyBankName = String(fields.bankName || '').trim().toLowerCase();
      if (!Array.isArray(fields.auditBanks) && Array.isArray(files.auditProof) &&
          Object.prototype.hasOwnProperty.call(BANK_ACCOUNT_BANKS, legacyBankName)) {
        files['auditProof_' + legacyBankName] = files.auditProof;
        delete files.auditProof;
      }
      const auditBanks = Array.isArray(fields.auditBanks) ? fields.auditBanks :
        [{ bankName: fields.bankName, auditStatus: fields.auditStatus, description: fields.description }];
      if (!auditBanks.length || auditBanks.length > 5) throw new Error('Pilih 1 sampai 5 bank yang diperiksa.');
      const selected = new Set();
      auditBanks.forEach(function(entry) {
        const bankName = String(entry && entry.bankName || '').trim().toLowerCase();
        if (!Object.prototype.hasOwnProperty.call(BANK_ACCOUNT_BANKS, bankName)) {
          throw new Error('Pilih bank yang diperiksa: BRI Kendari, BRI Raha, Mandiri, Bank Sultra, atau Bank Aladin Syariah.');
        }
        if (selected.has(bankName)) throw new Error('Bank ' + BANK_ACCOUNT_BANKS[bankName] + ' dipilih lebih dari sekali.');
        selected.add(bankName);
        if (['aman', 'kendala'].indexOf(String(entry.auditStatus || '')) === -1)
          throw new Error('Pilih status audit untuk ' + BANK_ACCOUNT_BANKS[bankName] + '.');
        requireFile_(files, 'auditProof_' + bankName, 'Bukti pemeriksaan ' + BANK_ACCOUNT_BANKS[bankName] + ' wajib diupload.');
        entry.bankName = bankName;
        entry.description = String(entry.description || '').trim().slice(0, 2000);
        if (entry.auditStatus === 'kendala') entry.revisionFields = checkedRevisionFields_(entry.revisionFields, 'laporan_akun_bank');
        else delete entry.revisionFields;
      });
      const related = readObjects_('tasks').find(function(task) { return task.Id === fields.relatedTaskId; });
      if (!related || related.TaskType !== 'audit_pekanan' ||
          !/audit laporan akun bank pekanan/i.test(String(related.Title || '')) ||
          String(related.Status || 'berjalan') !== 'berjalan' ||
          !isReportTaskAssignedToUser_(user, enrichTask_(related))) {
        throw new Error('Tugas audit laporan akun bank pekanan tidak ditemukan atau sudah selesai.');
      }
      const taskRowsById = Object.fromEntries(readObjects_('tasks').map(function(row) { return [row.Id, row]; }));
      const audited = auditBankReportsForCurrentRevision_(related, taskRowsById);
      auditBanks.forEach(function(entry) {
        if (audited[entry.bankName])
          throw new Error('Pemeriksaan ' + BANK_ACCOUNT_BANKS[entry.bankName] + ' untuk tugas ini sudah dikirim.');
      });
      fields.auditBanks = auditBanks;
      return;
    }
    if (type === 'audit_harian' || type === 'audit_kasbon' || type === 'audit_barang_tiba') {
      requireText_(fields.relatedTaskId, 'Pilih tugas yang akan diperiksa.');
      const auditTask = openReportTask_(user, fields.relatedTaskId, type);
      if (fields.auditStatus === 'kendala') {
        const sourceType = { audit_harian: 'pendapatan_harian', audit_kasbon: 'kasbon_di_atas_limit',
          audit_barang_tiba: 'rincian_barang_tiba' }[type];
        fields.revisionFields = checkedRevisionFields_(fields.revisionFields, sourceType);
        if (type === 'audit_harian' && fields.revisionFields.includes('bankProof') &&
            parseJsonSafe_(auditTask.PayloadJson, {}).location !== 'raha')
          throw new Error('Bukti storan bank hanya bisa direvisi untuk Admin Raha.');
      } else delete fields.revisionFields;
    }
    if (['audit_nota_ipos', 'audit_piutang', 'audit_hutang'].indexOf(type) !== -1) {
      const location = normalizeLocation_(fields.auditLocation);
      if (location !== 'kendari' && location !== 'raha') throw new Error('Pilih pekerjaan Kendari atau Raha.');
      const periodKey = periodKeyForSemiMonth_(new Date(), type, location);
      if (readObjects_('tasks').some(function(task) {
        return task.TaskType === type && task.PeriodKey === periodKey && String(task.Status || '') === 'selesai';
      })) throw new Error('Pemeriksaan ' + titleCaseLocation_(location) + ' untuk periode ini sudah selesai.');
    }
    if (type === 'audit_bank_jago') {
      const day = String(fields.reportDate || '').trim();
      const date = /^\d{4}-\d{2}-\d{2}$/.test(day) ? parseDate_(day + 'T00:00:00Z') : null;
      if (!date || date.toISOString().slice(0, 10) !== day)
        throw new Error('Pilih tanggal laporan audit Bank Jago dari kalender.');
      if (auditBankJagoReportedDates_(readObjects_('reports')).includes(day))
        throw new Error('Tanggal audit Bank Jago ' + day + ' sudah pernah dilaporkan. Pilih tanggal lain.');
      fields.reportDate = day;
      openReportTask_(user, fields.relatedTaskId, type);
    }
    if (['aman', 'kendala'].indexOf(String(fields.auditStatus || '')) === -1)
      throw new Error('Pilih status audit Aman atau Kendala.');
    if (fields.auditStatus === 'kendala' &&
        ['audit_bank_jago', 'audit_nota_ipos', 'audit_piutang', 'audit_hutang'].indexOf(type) !== -1) {
      auditRevisionRecipient_(fields.revisionRecipientId);
    }
    if (type !== 'audit_barang_tiba') requireFile_(files, 'auditProof', 'Bukti foto audit wajib diupload.');
    return;
  }

  if (type === 'laporan_investor') {
    requireText_(fields.relatedTaskId, 'Pilih nomor tugas Stor Laporan Investor.');
    const task = openReportTask_(user, fields.relatedTaskId, type);
    const submissions = fields.investorSubmissions;
    if (!Array.isArray(submissions) || !submissions.length || submissions.length > 5) {
      throw new Error('Pilih 1 sampai 5 tugas investor yang akan disetor.');
    }
    const existing = parseJsonSafe_(task.PayloadJson, {}).investorChecks || {};
    const selected = new Set();
    fields.investorSubmissions = submissions.map(function(entry) {
      const checkId = String(entry && entry.checkId || '').trim();
      if (!Object.prototype.hasOwnProperty.call(INVESTOR_CHECK_LABELS, checkId)) {
        throw new Error('Tugas investor tidak dikenal.');
      }
      if (selected.has(checkId) || existing[checkId]) {
        throw new Error('Tugas investor ' + INVESTOR_CHECK_LABELS[checkId] + ' sudah dipilih atau disetor.');
      }
      const auditStatus = String(entry.auditStatus || '').trim();
      if (auditStatus !== 'aman' && auditStatus !== 'kendala') {
        throw new Error('Pilih status untuk ' + INVESTOR_CHECK_LABELS[checkId] + '.');
      }
      selected.add(checkId);
      return { checkId: checkId, auditStatus: auditStatus,
        description: String(entry.description || '').trim().slice(0, 2000) };
    });
    Object.keys(files || {}).forEach(function(field) {
      if ((files[field] || []).length && /^investorProof_/.test(field) && !selected.has(field.slice('investorProof_'.length))) {
        throw new Error('Bukti pemeriksaan tidak sesuai dengan tugas investor yang dipilih.');
      }
    });
    return;
  }

  if (type === 'laporan_raport_fee_freelance') {
    requireText_(fields.auditStatus, 'Status wajib dipilih.');
    requireFile_(files, 'reportProof', 'Bukti laporan wajib diupload.');
  }
}

function validateRepeatedPhotoItems_(fields, files, key, prefix, nameLabel, descriptionRequired) {
  const items = fields[key];
  if (!Array.isArray(items) || !items.length || items.length > 30)
    throw new Error('Isi 1 sampai 30 barang.');
  const seen = new Set();
  fields[key] = items.map(function(item, index) {
    const name = String(item && item.name || '').trim().slice(0, 200);
    const description = String(item && item.description || '').trim().slice(0, 2000);
    const fileField = String(item && item.fileField || '');
    requireText_(name, nameLabel + ' nomor ' + (index + 1) + ' wajib diisi.');
    if (descriptionRequired) requireText_(description, 'Keterangan barang nomor ' + (index + 1) + ' wajib diisi.');
    if (!new RegExp('^' + prefix + '[1-9]\\d*$').test(fileField) || seen.has(fileField))
      throw new Error('Kolom foto barang tidak valid atau berulang.');
    requireFile_(files, fileField, 'Foto barang nomor ' + (index + 1) + ' wajib diupload.');
    seen.add(fileField);
    return { name: name, description: description, fileField: fileField };
  });
  Object.keys(files || {}).forEach(function(field) {
    if (field.startsWith(prefix) && (files[field] || []).length && !seen.has(field))
      throw new Error('Foto barang tidak sesuai dengan rincian barang.');
  });
}

function processReportTasks_(user, report, fields, savedFiles) {
  const type = report.TaskType;
  const results = [];
  const now = parseDate_(report.CreatedAt);

  if (type === 'stok_opname_raha') {
    results.push(createTask_({
      taskType: type, title: REPORT_TYPES[type].label,
      assigneeRole: user.Role, assigneeLocation: 'raha', assigneeName: user.Name,
      relatedReportId: report.Id, timeLimitHours: 0, startedAt: now, createdBy: user,
      payload: Object.assign({}, fields, { excludeFromKpi: true, noDeadline: true }),
      attachments: savedFiles, completeNow: true
    }));
  }

  if (type === 'stok_opname_auditor' || type === 'audit_alat_teknisi') {
    results.push(completeTaskFromReport_(fields.relatedTaskId, user, report, savedFiles));
  }

  if (type === 'kasbon_di_atas_limit') {
    const selectedRevisionTaskId = String(fields.relatedTaskId || '');
    const kasbonSource = selectedRevisionTaskId
      ? completeTaskFromReport_(selectedRevisionTaskId, user, report, savedFiles)
      : createTask_({
      taskType: type,
      title: REPORT_TYPES[type].label,
      assigneeRole: user.Role,
      assigneeLocation: getUserLocation_(user),
      assigneeName: user.Name,
      relatedReportId: report.Id,
      timeLimitHours: 0,
      startedAt: now,
      createdBy: user,
      payload: Object.assign({}, fields, { excludeFromKpi: true, noDeadline: true }),
      attachments: savedFiles,
      completeNow: true
    });
    results.push(kasbonSource);
    results.push(createSourceAuditTask_('audit_kasbon', user, report, savedFiles, now, kasbonSource.id));
  }

  if (type === 'pendapatan_harian') {
    const startedAt = startOfDay_(parseDate_(fields.reportDate || report.ReportDate || now));
    const dailyKey = periodKeyForDay_(startedAt, 'pendapatan_harian', getUserLocation_(user));
    const completedTask = completeOpenTaskByTypePeriod_('pendapatan_harian', dailyKey, user, report, savedFiles, {
      title: 'Laporan pendapatan harian ' + user.Name,
      assigneeRole: user.Role,
      assigneeLocation: getUserLocation_(user),
      assigneeName: user.Name,
      timeLimitHours: REPORT_TYPES.pendapatan_harian.timeLimitHours,
      startedAt: startedAt,
      payload: fields
    });
    results.push(completedTask);

    const amount = Number(fields.amount || 0);
    const bankProofFiles = savedFiles.bankProof || [];
    const sourceForBankProof = readObjects_('tasks').find(function(task) { return task.Id === fields.relatedTaskId; });
    const isAuditRevision = Boolean(sourceForBankProof && parseJsonSafe_(sourceForBankProof.PayloadJson, {}).revision?.count);
    if (amount > 1000000 && getUserLocation_(user) === 'raha' && !isAuditRevision) {
      if (bankProofFiles.length) {
        results.push(createTask_({
          taskType: 'bukti_storan_bank',
          title: 'Bukti storan bank lebih dari 1 juta',
          assigneeRole: user.Role,
          assigneeLocation: getUserLocation_(user),
          assigneeName: user.Name,
          relatedReportId: report.Id,
          timeLimitHours: REPORT_TYPES.bukti_storan_bank.timeLimitHours,
          startedAt: now,
          createdBy: user,
          payload: fields,
          attachments: { bankProof: bankProofFiles },
          completeNow: true
        }));
      } else {
        results.push(createTask_({
          taskType: 'bukti_storan_bank',
          title: 'Upload bukti storan bank lebih dari 1 juta',
          assigneeRole: user.Role,
          assigneeLocation: getUserLocation_(user),
          assigneeName: user.Name,
          relatedReportId: report.Id,
          timeLimitHours: REPORT_TYPES.bukti_storan_bank.timeLimitHours,
          startedAt: now,
          createdBy: user,
          payload: { amount: amount },
          attachments: {}
        }));
      }
    }

    results.push(createSourceAuditTask_('audit_harian', user, report, savedFiles, now, completedTask.id,
      'Audit pendapatan harian ' + user.Name + ' (' + titleCaseLocation_(getUserLocation_(user)) + ')'));
  }

  if (type === 'bukti_storan_bank') {
    results.push(completeTaskFromReport_(fields.relatedTaskId, user, report, savedFiles));
  }

  if (type === 'laporan_akun_bank') {
    const weekKey = periodKeyForWeek_(parseDate_(fields.reportDate || now));
    const bankResult = recordBankAccountReport_(weekKey, user, report, fields, savedFiles);
    results.push(bankResult);

    if (bankResult.completed) {
      results.push(queueBankAuditAfterReport_(bankResult, user, report, now, savedFiles));
    }
  }

  if (type === 'follow_up_nota_tagihan') {
    results.push(fields.relatedTaskId
      ? completeTaskFromReport_(fields.relatedTaskId, user, report, savedFiles)
      : createTask_({
          taskType: type,
          title: REPORT_TYPES[type].label,
          assigneeRole: user.Role,
          assigneeLocation: getUserLocation_(user),
          assigneeName: user.Name,
          relatedReportId: report.Id,
          timeLimitHours: 0,
          startedAt: now,
          createdBy: user,
          payload: Object.assign({}, fields, { excludeFromKpi: true, noDeadline: true }),
          attachments: savedFiles,
          completeNow: true
        }));
  }

  if (type === 'laporan_keadaan_kas_bank') {
    const reportDate = parseDate_(fields.reportDate || report.ReportDate || now);
    const periodKey = periodKeyForDay_(reportDate, type, 'kendari');
    results.push(completeOpenTaskByTypePeriod_(type, periodKey, user, report, savedFiles, {
      title: 'Laporan keadaan kas bank Kendari ' + dateKey_(reportDate),
      assigneeRole: user.Role,
      assigneeLocation: 'kendari',
      assigneeName: user.Name,
      timeLimitHours: REPORT_TYPES[type].timeLimitHours,
      startedAt: startOfDay_(reportDate),
      deadlineAt: deadlineDateForTime_(reportDate, REPORT_TYPES[type].deadlineHour, 0),
      payload: Object.assign({}, fields, { ownerOnly: true })
    }));
  }

  if (type === 'laporan_saldo_bank_jago') {
    const periodDate = parseDate_(fields.reportDate || now);
    const weekStart = weekStart_(periodDate);
    results.push(completeOpenTaskByTypePeriod_(type, periodKeyForWeekType_(weekStart, type, 'kendari'), user, report, savedFiles, {
      title: 'Laporan isi saldo Bank Jago',
      assigneeRole: user.Role,
      assigneeLocation: 'kendari',
      assigneeName: user.Name,
      timeLimitHours: REPORT_TYPES[type].timeLimitHours,
      startedAt: weekStart,
      deadlineAt: deadlineDateForWeekday_(weekStart, REPORT_TYPES[type].deadlineWeekday),
      payload: fields
    }));
  }

  if (type === 'rekap_storan_setengah_bulan') {
    const periodDate = parseDate_(fields.reportDate || now);
    const periodKey = periodKeyForMonth_(periodDate, type, getUserLocation_(user));
    results.push(completeOpenTaskByTypePeriod_(type, periodKey, user, report, savedFiles, {
      title: 'Laporan ganti oli ' + user.Name,
      assigneeRole: user.Role,
      assigneeLocation: getUserLocation_(user),
      assigneeName: user.Name,
      timeLimitHours: REPORT_TYPES[type].timeLimitHours,
      startedAt: monthStart_(periodDate),
      deadlineAt: deadlineDateForMonth_(periodDate, REPORT_TYPES[type].deadlineDay),
      payload: fields
    }));
  }

  if (type === 'sales_upload_harian_10' || type === 'sales_upload_harian_1_10') {
    const reportDate = parseDate_(fields.reportDate || report.ReportDate || now);
    const periodKey = periodKeyForDay_(reportDate, type, getUserLocation_(user));
    results.push(completeOpenTaskByTypePeriod_(type, periodKey, user, report, savedFiles, {
      title: REPORT_TYPES[type].label + ' ' + dateKey_(reportDate),
      assigneeRole: 'sales_director',
      assigneeLocation: getUserLocation_(user),
      assigneeName: user.Name,
      timeLimitHours: REPORT_TYPES[type].timeLimitHours,
      startedAt: startOfDay_(reportDate),
      deadlineAt: deadlineDateForTime_(reportDate, REPORT_TYPES[type].deadlineHour, REPORT_TYPES[type].deadlineMinute),
      payload: fields
    }));
  }

  if (type === 'sales_penawaran') {
    results.push(completeTaskFromReport_(fields.relatedTaskId, user, report, savedFiles));
  }

  if (type === 'input_pengiriman') {
    const destination = normalizeLocation_(fields.destination);
    const source = getUserLocation_(user);
    const shipmentItems = parseShipmentItems_(fields.shipmentItems);
    const itemSummary = formatShipmentItemSummary_(shipmentItems);
    if (destination !== 'kendari' && destination !== 'raha') {
      throw new Error('Tujuan pengiriman harus Kendari atau Raha.');
    }
    if (destination === source) {
      throw new Error('Tujuan pengiriman tidak boleh sama dengan lokasi pengirim.');
    }

    results.push(createTask_({
      taskType: 'input_pengiriman',
      title: 'Input pengiriman barang ' + source + ' ke ' + destination,
      assigneeRole: user.Role,
      assigneeLocation: source,
      assigneeName: user.Name,
      relatedReportId: report.Id,
      timeLimitHours: REPORT_TYPES.input_pengiriman.timeLimitHours,
      startedAt: now,
      createdBy: user,
      payload: Object.assign({}, fields, { shipmentItems: shipmentItems, itemSummary: itemSummary }),
      attachments: savedFiles,
      completeNow: true
    }));

    results.push(createTask_({
      taskType: 'rincian_barang_tiba',
      title: 'Upload rincian barang tiba dari ' + source,
      assigneeRole: destination === 'kendari' ? 'admin_kendari' : 'admin_raha',
      assigneeLocation: destination,
      assigneeName: findPrimaryAssigneeName_(destination === 'kendari' ? 'admin_kendari' : 'admin_raha', destination),
      relatedReportId: report.Id,
      timeLimitHours: REPORT_TYPES.rincian_barang_tiba.timeLimitHours,
      startedAt: now,
      createdBy: user,
      payload: { source: source, destination: destination, shipmentItems: shipmentItems, itemSummary: itemSummary },
      attachments: savedFiles
    }));
  }

  if (type === 'rincian_barang_tiba') {
    const sourceTask = completeTaskFromReport_(fields.relatedTaskId, user, report, savedFiles);
    results.push(sourceTask);
    results.push(createSourceAuditTask_('audit_barang_tiba', user, report, savedFiles, now, sourceTask.id));
  }

  if (type === 'revisi_audit') {
    const revisionTask = openReportTask_(user, fields.relatedTaskId, 'revisi_audit');
    const revision = parseJsonSafe_(revisionTask.PayloadJson, {});
    results.push(completeTaskFromReport_(revisionTask.Id, user, report, savedFiles));
    const reviewTitle = 'Periksa revisi ' + revision.sourceAuditLabel + ' (' + revision.revisionCount + '/3)';
    const reviewPayload = { rootAuditTaskId: revision.rootAuditTaskId, revisionTaskId: revisionTask.Id,
      revisionCount: revision.revisionCount, sourceAuditLabel: revision.sourceAuditLabel,
      auditorName: revision.auditorName, revisionRecipientName: user.Name,
      revisionReason: revision.revisionReason, sourceReportId: report.Id };
    const previousReview = readObjects_('tasks').filter(function(row) {
      return row.TaskType === 'audit_revisi' &&
        parseJsonSafe_(row.PayloadJson, {}).rootAuditTaskId === revision.rootAuditTaskId;
    }).sort(function(a, b) {
      return Number(parseJsonSafe_(b.PayloadJson, {}).revisionCount || 0) -
        Number(parseJsonSafe_(a.PayloadJson, {}).revisionCount || 0);
    })[0];
    if (previousReview) {
      updateObjectById_('tasks', previousReview.Id, function(row) {
        if (String(row.Status || '') !== 'selesai') throw new Error('Pemeriksaan revisi sebelumnya masih berjalan.');
        row.Title = reviewTitle;
        row.AssigneeName = revision.auditorName || findPrimaryAssigneeName_('auditor', 'all');
        row.RelatedReportId = report.Id;
        row.StartedAt = now;
        row.Status = 'berjalan';
        row.KpiStatus = 'berjalan';
        row.PayloadJson = JSON.stringify(Object.assign({}, reviewPayload, {
          submissionHistory: submissionHistoryForTask_(row, indexAuditSourceReports_(readObjects_('reports')))
        }));
        row.AttachmentUrlsJson = JSON.stringify(mergedAttachmentGroups_(parseJsonSafe_(row.AttachmentUrlsJson, {}), savedFiles));
        row.CompletedAt = '';
        row.CompletedBy = '';
        row.UpdatedAt = now;
        row.Notes = 'Periksa ulang revisi ' + revision.revisionCount + '/3.';
        return row;
      });
      results.push({ id: previousReview.Id, taskType: 'audit_revisi', title: reviewTitle, kpiStatus: 'berjalan' });
    } else {
      results.push(createTask_({
        taskType: 'audit_revisi', title: reviewTitle,
        assigneeRole: 'auditor', assigneeLocation: 'all',
        assigneeName: revision.auditorName || findPrimaryAssigneeName_('auditor', 'all'),
        relatedReportId: report.Id, timeLimitHours: REPORT_TYPES.audit_revisi.timeLimitHours,
        startedAt: now, createdBy: user, payload: reviewPayload, attachments: savedFiles
      }));
    }
  }

  if (type.indexOf('audit_') === 0 && type !== 'audit_alat_teknisi') {
    if (type === 'audit_revisi') {
      const reviewTask = openReportTask_(user, fields.relatedTaskId, 'audit_revisi');
      const review = parseJsonSafe_(reviewTask.PayloadJson, {});
      results.push(completeTaskFromReport_(reviewTask.Id, user, report, savedFiles));
      if (fields.auditStatus === 'kendala') {
        if (Number(review.revisionCount) >= 3) {
          finishStandaloneAuditRevisionLimit_(review, report);
        } else {
          results.push(queueStandaloneAuditRevision_(review.rootAuditTaskId, user, report, fields,
            Number(review.revisionCount) + 1, review.sourceAuditLabel));
        }
      } else {
        closeStandaloneAuditRevision_(review.rootAuditTaskId, report, false);
      }
    } else if (type === 'audit_pekanan') {
      results.push(recordBankAuditReports_(fields.relatedTaskId, user, report, fields, savedFiles));
    } else if (['audit_nota_ipos', 'audit_piutang', 'audit_hutang'].indexOf(type) !== -1) {
      const location = normalizeLocation_(fields.auditLocation);
      const periodStart = semiMonthStart_(now);
      const periodKey = periodKeyForSemiMonth_(periodStart, type, location);
      results.push(completeOpenTaskByTypePeriod_(type, periodKey, user, report, savedFiles, {
        title: REPORT_TYPES[type].label + ' ' + titleCaseLocation_(location),
        assigneeRole: 'auditor',
        assigneeLocation: location,
        assigneeName: user.Name,
        timeLimitHours: REPORT_TYPES[type].timeLimitHours,
        startedAt: periodStart,
        payload: fields
      }));
    } else if (fields.relatedTaskId) {
      results.push(completeTaskFromReport_(fields.relatedTaskId, user, report, savedFiles));
    } else {
      const reportDate = parseDate_(fields.reportDate || now);
      const periodStart = type === 'audit_bank_jago' ? threeDayPeriodStart_(reportDate) : semiMonthStart_(reportDate);
      const periodKey = type === 'audit_bank_jago'
        ? periodKeyForThreeDay_(periodStart, type)
        : periodKeyForSemiMonth_(periodStart, type);
      const deadlineAt = type === 'audit_bank_jago'
        ? deadlineDateForDays_(periodStart, REPORT_TYPES.audit_bank_jago.periodDays)
        : null;
      results.push(completeOpenTaskByTypePeriod_(type, periodKey, user, report, savedFiles, {
        title: REPORT_TYPES[type].label,
        assigneeRole: 'auditor',
        assigneeLocation: 'all',
        assigneeName: user.Name,
        timeLimitHours: REPORT_TYPES[type].timeLimitHours,
        startedAt: periodStart,
        deadlineAt: deadlineAt,
        payload: fields
      }));
    }
    if (['audit_harian', 'audit_kasbon', 'audit_barang_tiba'].indexOf(type) !== -1 && fields.auditStatus === 'kendala') {
      applyAuditKendalaToSource_(results[results.length - 1].id, report, [], fields.description, fields.revisionFields);
    }
    if (['audit_bank_jago', 'audit_nota_ipos', 'audit_piutang', 'audit_hutang'].indexOf(type) !== -1 &&
        fields.auditStatus === 'kendala') {
      results.push(queueStandaloneAuditRevision_(results[0].id, user, report, fields, 1,
        REPORT_TYPES[type].label + (fields.auditLocation ? ' ' + titleCaseLocation_(fields.auditLocation) : '')));
    }
  }

  if (type === 'laporan_investor') {
    results.push(recordInvestorChecks_(fields.relatedTaskId, user, report, fields, savedFiles));
  }

  if (type === 'laporan_raport_fee_freelance') {
    const periodDate = parseDate_(fields.reportDate || now);
    const deadlineAt = deadlineDateForMonth_(periodDate, REPORT_TYPES[type].deadlineDay);
    results.push(completeOpenTaskByTypePeriod_(type, periodKeyForMonth_(periodDate, type), user, report, savedFiles, {
      title: REPORT_TYPES[type].label,
      assigneeRole: 'auditor',
      assigneeLocation: 'all',
      assigneeName: user.Name,
      timeLimitHours: REPORT_TYPES[type].timeLimitHours,
      startedAt: monthStart_(periodDate),
      deadlineAt: deadlineAt,
      payload: fields
    }));
  }

  return results;
}

function createSourceAuditTask_(taskType, user, report, sourceFiles, startedAt, sourceTaskId, title) {
  const location = getUserLocation_(user);
  const taskTitle = title || REPORT_TYPES[taskType].label + ' ' + user.Name +
    (location && location !== 'all' ? ' (' + titleCaseLocation_(location) + ')' : '');
  const payload = { sourceReportId: report.Id, sourceTaskId: sourceTaskId || '', reporter: user.Name, location: location };
  const sourceTask = readObjects_('tasks').find(function(row) { return row.Id === sourceTaskId; });
  const sourcePayload = sourceTask && parseJsonSafe_(sourceTask.PayloadJson, {}) || {};
  const previousAuditId = String(sourcePayload.revision && sourcePayload.revision.auditTaskId || '');
  const previousAudit = previousAuditId && readObjects_('tasks').find(function(row) {
    return row.Id === previousAuditId && row.TaskType === taskType &&
      parseJsonSafe_(row.PayloadJson, {}).sourceTaskId === sourceTaskId;
  });
  if (previousAudit) {
    updateObjectById_('tasks', previousAudit.Id, function(row) {
      if (String(row.Status || '') !== 'selesai') throw new Error('Pemeriksaan sebelumnya masih berjalan.');
      const previousHistory = submissionHistoryForTask_(row, indexAuditSourceReports_(readObjects_('reports')));
      row.Title = taskTitle;
      row.RelatedReportId = report.Id;
      row.StartedAt = startedAt;
      row.Status = 'berjalan';
      row.KpiStatus = 'berjalan';
      row.PayloadJson = JSON.stringify(Object.assign({}, payload, { submissionHistory: previousHistory }));
      row.AttachmentUrlsJson = JSON.stringify(mergedAttachmentGroups_(parseJsonSafe_(row.AttachmentUrlsJson, {}), sourceFiles));
      row.CompletedAt = '';
      row.CompletedBy = '';
      row.UpdatedAt = startedAt;
      row.Notes = 'Periksa ulang laporan revisi.';
      return row;
    });
    return { id: previousAudit.Id, taskType: taskType, title: taskTitle, kpiStatus: 'berjalan' };
  }
  return createTask_({
    taskType: taskType,
    title: taskTitle,
    assigneeRole: 'auditor',
    assigneeLocation: 'all',
    assigneeName: findPrimaryAssigneeName_('auditor', 'all'),
    relatedReportId: report.Id,
    timeLimitHours: REPORT_TYPES[taskType].timeLimitHours,
    startedAt: startedAt,
    createdBy: user,
    payload: payload,
    attachments: sourceFiles
  });
}

function createTask_(options) {
  const now = new Date();
  const payload = Object.assign({}, options.payload || {});
  if (options.deadlineAt) {
    payload.deadlineAt = toIso_(options.deadlineAt);
  }

  const task = {
    Id: makeId_('TSK'),
    TaskType: options.taskType,
    Title: options.title || (REPORT_TYPES[options.taskType] && REPORT_TYPES[options.taskType].label) || options.taskType,
    AssigneeRole: options.assigneeRole || '',
    AssigneeLocation: normalizeLocation_(options.assigneeLocation || ''),
    AssigneeName: options.assigneeName || findPrimaryAssigneeName_(options.assigneeRole, options.assigneeLocation),
    RelatedReportId: options.relatedReportId || '',
    TimeLimitHours: Number(options.timeLimitHours == null ? 24 : options.timeLimitHours),
    StartedAt: options.startedAt || now,
    Status: 'berjalan',
    KpiStatus: 'berjalan',
    PayloadJson: JSON.stringify(payload),
    AttachmentUrlsJson: JSON.stringify(options.attachments || {}),
    CreatedById: options.createdBy && options.createdBy.Id || '',
    CreatedByName: options.createdBy && options.createdBy.Name || '',
    CreatedAt: now,
    UpdatedAt: now,
    CompletedAt: '',
    CompletedBy: '',
    Notes: '',
    PeriodKey: options.periodKey || ''
  };

  if (options.completeNow) {
    if (options.relatedReportId) {
      const reportIndex = indexAuditSourceReports_(readObjects_('reports'));
      payload.submissionHistory = submissionHistoryForTask_(task, reportIndex);
      task.PayloadJson = JSON.stringify(payload);
    }
    const status = payload.excludeFromKpi ? 'tepat_waktu' : calculateKpiStatus_(task, now);
    task.Status = 'selesai';
    task.KpiStatus = status;
    task.CompletedAt = now;
    task.CompletedBy = options.createdBy && options.createdBy.Name || '';
  }

  const managedType = !options.completeNow && !['note_tugas', 'revisi_audit', 'audit_revisi'].includes(options.taskType);
  const policyKey = assignmentKeyForTask_(options.taskType, options.assigneeLocation);
  const policyConfigured = Object.prototype.hasOwnProperty.call(managedAssignmentConfig_(), policyKey);
  const responsible = managedType ? assigneesForType_(options.taskType, options.assigneeLocation) : [];
  if (managedType && (policyConfigured || responsible.length)) {
    const targets = responsible.length ? responsible : [null];
    targets.forEach(function(user, index) {
      const assigned = index === 0 ? task : Object.assign({}, task);
      if (index > 0) {
        assigned.Id = makeId_('TSK');
        assigned.PeriodKey = task.PeriodKey ? task.PeriodKey + '|user:' + user.Id : '';
      }
      assigned.AssigneeRole = user ? normalizeRole_(user.Role) : '';
      assigned.AssigneeLocation = user ? (getUserLocation_(user) === 'all'
        ? normalizeLocation_(options.assigneeLocation || 'all') : getUserLocation_(user)) : '';
      assigned.AssigneeName = user ? user.Name : '';
      const assignmentPayload = parseJsonSafe_(assigned.PayloadJson, {});
      assignmentPayload.assigneeUserId = user ? user.Id : '';
      assigned.PayloadJson = JSON.stringify(assignmentPayload);
      appendObject_('tasks', assigned);
    });
  } else {
    appendObject_('tasks', task);
  }
  return {
    id: task.Id,
    taskType: task.TaskType,
    title: task.Title,
    kpiStatus: task.KpiStatus
  };
}

function completeTaskFromReport_(taskId, user, report, savedFiles) {
  const id = String(taskId || '');
  const task = readObjects_('tasks').find(function(row) {
    return row.Id === id;
  });

  if (!task) {
    throw new Error('Tugas terkait tidak ditemukan.');
  }

  if (!canUserCompleteTask_(user, task)) {
    throw new Error('Tugas ini tidak sesuai dengan role atau lokasi Anda.');
  }

  const now = new Date();
  let result;
  updateObjectById_('tasks', id, function(row) {
    const previousAttachments = parseJsonSafe_(row.AttachmentUrlsJson, {});
    const nextAttachments = mergedAttachmentGroups_(previousAttachments, savedFiles || {});
    const previousPayload = parseJsonSafe_(row.PayloadJson, {});
    const reportPayload = parseJsonSafe_(report.PayloadJson, {});
    const submissionHistory = submissionHistoryForTask_(row, indexAuditSourceReports_(readObjects_('reports')));
    row.Status = 'selesai';
    row.KpiStatus = calculateKpiStatus_(row, now);
    row.RelatedReportId = report.Id || row.RelatedReportId;
    const revision = activeRevision_(previousPayload);
    row.PayloadJson = JSON.stringify(Object.assign({}, previousPayload, reportPayload, {
      completingReportId: report.Id || '',
      submissionHistory: submissionHistory,
      revision: revision && revision.pending ? Object.assign({}, revision, { pending: false, submittedAt: toIso_(now) }) : previousPayload.revision
    }));
    row.AttachmentUrlsJson = JSON.stringify(nextAttachments);
    row.CompletedAt = now;
    row.CompletedBy = user.Name;
    row.UpdatedAt = now;
    row.Notes = report.Id ? 'Diselesaikan lewat laporan ' + report.Id : row.Notes;

    result = {
      id: row.Id,
      taskType: row.TaskType,
      title: row.Title,
      kpiStatus: row.KpiStatus
    };
    return row;
  });

  return result;
}

function completeOpenTaskByTypePeriod_(taskType, periodKey, user, report, savedFiles, fallbackOptions) {
  const relatedTaskId = String(parseJsonSafe_(report.PayloadJson, {}).relatedTaskId || '');
  if (relatedTaskId && PERIOD_REPORT_TASK_TYPES.has(taskType)) {
    return completeTaskFromReport_(relatedTaskId, user, report, savedFiles);
  }
  const candidates = readObjects_('tasks').filter(function(row) {
    return row.TaskType === taskType &&
      (row.PeriodKey === periodKey || String(row.PeriodKey || '').indexOf(periodKey + '|user:') === 0) &&
      String(row.Status || 'berjalan') === 'berjalan';
  });
  const existing = candidates.find(function(row) { return canUserCompleteTask_(user, row); });

  if (existing) {
    return completeTaskFromReport_(existing.Id, user, report, savedFiles);
  }
  if (candidates.length) throw new Error('Tugas periode ini tidak ditugaskan kepada Anda.');

  const options = Object.assign({}, fallbackOptions || {}, {
    taskType: taskType,
    relatedReportId: report.Id,
    createdBy: user,
    attachments: savedFiles,
    completeNow: true,
    periodKey: periodKey
  });

  return createTask_(options);
}

function bankAccountReportKeys_(task, payload) {
  const currentKeys = Object.keys(BANK_ACCOUNT_BANKS);
  const detail = payload || {};
  const savedKeys = detail.requiredBankKeys;
  if (Array.isArray(savedKeys) && savedKeys.length === currentKeys.length && currentKeys.every(function(key) { return savedKeys.indexOf(key) !== -1; })) {
    return currentKeys;
  }
  const reports = detail.bankReports || {};
  // Closed records predating the split keep their original completion/history.
  if (String(task && task.Status || 'berjalan') !== 'berjalan' && !reports.bri_kendari && !reports.bri_raha && !reports.aladin_syariah) {
    return ['bri', 'mandiri', 'bank_sultra'];
  }
  return currentKeys;
}

function recordBankAccountReport_(periodKey, user, report, fields, savedFiles) {
  const requiredBanks = Object.keys(BANK_ACCOUNT_BANKS);
  const bankName = String(fields.bankName || '').trim().toLowerCase();
  const bankLabel = BANK_ACCOUNT_BANKS[bankName];
  if (!bankLabel) {
    throw new Error('Bank laporan tidak valid.');
  }

  const existing = readObjects_('tasks').find(function(row) {
    return fields.relatedTaskId ? row.Id === fields.relatedTaskId :
      row.TaskType === 'laporan_akun_bank' && row.PeriodKey === periodKey;
  });
  const taskAttachments = {};
  taskAttachments['bankAccountProof_' + bankName] = savedFiles.bankAccountProof || [];
  taskAttachments['bankStatement_' + bankName] = savedFiles.bankStatement || [];

  if (!existing) {
    const bankReports = {};
    bankReports[bankName] = {
      label: bankLabel,
      reportId: report.Id,
      reportStartDate: fields.reportStartDate || (bankReports[bankName] && bankReports[bankName].reportStartDate) || '',
      reportEndDate: fields.reportEndDate || (bankReports[bankName] && bankReports[bankName].reportEndDate) || '',
      reportedAt: toIso_(report.CreatedAt),
      reporter: user.Name
    };
    const created = createTask_({
      taskType: 'laporan_akun_bank',
      title: 'Laporan akun bank pekanan Kendari',
      assigneeRole: user.Role,
      assigneeLocation: 'kendari',
      assigneeName: user.Name,
      relatedReportId: report.Id,
      timeLimitHours: REPORT_TYPES.laporan_akun_bank.timeLimitHours,
      startedAt: weekStart_(parseDate_(fields.reportDate || report.ReportDate || report.CreatedAt)),
      createdBy: user,
      periodKey: periodKey,
      payload: Object.assign({}, fields, { bankReports: bankReports, requiredBankKeys: requiredBanks }),
      attachments: taskAttachments
    });
    return Object.assign({}, created, { completed: false, banksReported: 1, banksRequired: requiredBanks.length });
  }

  const existingPayload = parseJsonSafe_(existing.PayloadJson, {});
  const existingBankReports = existingPayload.bankReports || {};
  const existingRequiredBanks = bankAccountReportKeys_(existing, existingPayload);
  const existingCompletedCount = existingRequiredBanks.filter(function(key) {
    return Boolean(existingBankReports[key]);
  }).length;
  if (String(existing.Status || 'berjalan') !== 'berjalan' && (existingRequiredBanks.indexOf('bri') !== -1 || existingCompletedCount === existingRequiredBanks.length)) {
    throw new Error('Laporan bank untuk pekan ini sudah lengkap atau ditutup.');
  }
  if (!canUserCompleteTask_(user, existing)) {
    throw new Error('Tugas laporan akun bank ini tidak sesuai dengan akun Anda.');
  }

  let result;
  updateObjectById_('tasks', existing.Id, function(row) {
    const previousPayload = parseJsonSafe_(row.PayloadJson, {});
    const bankReports = Object.assign({}, previousPayload.bankReports || {});
    const revision = activeRevision_(previousPayload);
    const revisionBank = Boolean(revision && revision.pending &&
      Array.isArray(revision.remainingBankNames) && revision.remainingBankNames.indexOf(bankName) !== -1);
    if (bankReports[bankName] && !revisionBank) {
      throw new Error('Laporan ' + bankLabel + ' untuk pekan ini sudah dikirim.');
    }
    bankReports[bankName] = {
      label: bankLabel,
      reportId: report.Id,
      reportStartDate: fields.reportStartDate || (bankReports[bankName] && bankReports[bankName].reportStartDate) || '',
      reportEndDate: fields.reportEndDate || (bankReports[bankName] && bankReports[bankName].reportEndDate) || '',
      reportedAt: toIso_(report.CreatedAt),
      reporter: user.Name
    };
    const completedCount = requiredBanks.filter(function(key) {
      return Boolean(bankReports[key]);
    }).length;
    const remainingRevisionBanks = revisionBank ? revision.remainingBankNames.filter(function(key) { return key !== bankName; }) : [];
    const completed = completedCount === requiredBanks.length && (!revision || !revision.pending || remainingRevisionBanks.length === 0);
    const completionKpi = completed ? calculateKpiStatus_(row, parseDate_(report.CreatedAt)) : '';
    const previousAttachments = parseJsonSafe_(row.AttachmentUrlsJson, {});

    row.RelatedReportId = report.Id;
    row.PayloadJson = JSON.stringify(Object.assign({}, previousPayload, fields, {
      bankReports: bankReports, requiredBankKeys: requiredBanks,
      submissionHistory: submissionHistoryForTask_(row, indexAuditSourceReports_(readObjects_('reports'))),
      revision: revisionBank ? Object.assign({}, revision, { remainingBankNames: remainingRevisionBanks,
        pending: remainingRevisionBanks.length > 0, submittedAt: remainingRevisionBanks.length ? '' : toIso_(report.CreatedAt) }) : previousPayload.revision
    }));
    row.AttachmentUrlsJson = JSON.stringify(mergedAttachmentGroups_(previousAttachments, taskAttachments));
    row.UpdatedAt = parseDate_(report.CreatedAt);
    row.Notes = completedCount + '/' + requiredBanks.length + ' bank telah dilaporkan.';
    if (completed) {
      row.Status = 'selesai';
      row.KpiStatus = completionKpi;
      row.CompletedAt = parseDate_(report.CreatedAt);
      row.CompletedBy = user.Name;
    } else {
      const timer = buildTaskTimer_(row, parseDate_(report.CreatedAt), getAttendanceMap_());
      row.Status = 'berjalan';
      row.KpiStatus = timer.remainingMs < 0 ? 'meleset' : 'berjalan';
      row.CompletedAt = '';
      row.CompletedBy = '';
    }

    result = {
      id: row.Id,
      taskType: row.TaskType,
      title: row.Title,
      kpiStatus: row.KpiStatus,
      completed: completed,
      banksReported: completedCount,
      banksRequired: requiredBanks.length,
      revisionBanks: revision ? Array.from(new Set([].concat(revision.bankNames || [], revisionBank ? [bankName] : []))) : [],
      priorAuditTaskId: revision && revision.auditTaskId || ''
    };
    return row;
  });

  return result;
}

function queueBankAuditAfterReport_(bankResult, user, report, now, savedFiles) {
  const bankTask = readObjects_('tasks').find(function(task) { return task.Id === bankResult.id; });
  const sourceAttachments = bankTask ? parseJsonSafe_(bankTask.AttachmentUrlsJson, {}) : savedFiles;
  const revisedBanks = bankResult.revisionBanks || [];
  const priorAudit = bankResult.priorAuditTaskId && readObjects_('tasks').find(function(task) { return task.Id === bankResult.priorAuditTaskId; });
  if (priorAudit && String(priorAudit.Status || 'berjalan') === 'berjalan') {
    let result;
    updateObjectById_('tasks', priorAudit.Id, function(row) {
      const payload = parseJsonSafe_(row.PayloadJson, {});
      const checked = Object.assign({}, payload.auditBankReports || {});
      revisedBanks.forEach(function(key) { delete checked[key]; });
      row.PayloadJson = JSON.stringify(Object.assign({}, payload, { sourceReportId: report.Id, sourceTaskId: bankResult.id,
        auditBankReports: checked, auditStatus: Object.keys(checked).some(function(key) { return checked[key].auditStatus === 'kendala'; }) ? 'kendala' : 'aman' }));
      row.RelatedReportId = report.Id;
      row.AttachmentUrlsJson = JSON.stringify(mergedAttachmentGroups_(parseJsonSafe_(row.AttachmentUrlsJson, {}), sourceAttachments));
      row.Notes = Object.keys(checked).length + '/5 bank telah diperiksa; bank revisi perlu diperiksa ulang.';
      row.UpdatedAt = now;
      result = { id: row.Id, taskType: row.TaskType, title: row.Title, kpiStatus: row.KpiStatus };
      return row;
    });
    return result;
  }
  const previousAuditPayload = priorAudit ? parseJsonSafe_(priorAudit.PayloadJson, {}) : {};
  const retainedAudits = {};
  const retainedProofs = {};
  const priorAttachments = priorAudit ? parseJsonSafe_(priorAudit.AttachmentUrlsJson, {}) : {};
  Object.keys(previousAuditPayload.auditBankReports || {}).forEach(function(key) {
    if (revisedBanks.indexOf(key) !== -1) return;
    retainedAudits[key] = previousAuditPayload.auditBankReports[key];
    if (priorAttachments['auditProof_' + key]) retainedProofs['auditProof_' + key] = priorAttachments['auditProof_' + key];
  });
  const nextPayload = { sourceReportId: report.Id, sourceTaskId: bankResult.id, location: 'kendari',
    banksComplete: true, requiredBankKeys: Object.keys(BANK_ACCOUNT_BANKS), auditBankReports: retainedAudits };
  const nextAttachments = mergedAttachmentGroups_(sourceAttachments, retainedProofs);
  if (priorAudit) {
    updateObjectById_('tasks', priorAudit.Id, function(row) {
      nextPayload.submissionHistory = submissionHistoryForTask_(row, indexAuditSourceReports_(readObjects_('reports')));
      row.RelatedReportId = report.Id;
      row.StartedAt = now;
      row.Status = 'berjalan';
      row.KpiStatus = 'berjalan';
      row.PayloadJson = JSON.stringify(nextPayload);
      row.AttachmentUrlsJson = JSON.stringify(mergedAttachmentGroups_(priorAttachments, nextAttachments));
      row.CompletedAt = '';
      row.CompletedBy = '';
      row.UpdatedAt = now;
      row.Notes = Object.keys(retainedAudits).length + '/5 bank telah diperiksa; periksa ulang bank revisi.';
      return row;
    });
    return { id: priorAudit.Id, taskType: 'audit_pekanan', title: priorAudit.Title, kpiStatus: 'berjalan' };
  }
  return createTask_({
    taskType: 'audit_pekanan',
    title: 'Audit laporan akun bank pekanan Kendari',
    assigneeRole: 'auditor',
    assigneeLocation: 'all',
    assigneeName: findPrimaryAssigneeName_('auditor', 'all'),
    relatedReportId: report.Id,
    timeLimitHours: REPORT_TYPES.audit_pekanan.timeLimitHours,
    startedAt: now,
    createdBy: user,
    payload: nextPayload,
    attachments: nextAttachments
  });
}

function recordBankAuditReports_(taskId, user, report, fields, savedFiles) {
  const auditBanks = fields.auditBanks || [];
  const requiredBanks = Object.keys(BANK_ACCOUNT_BANKS);
  let result;
  updateObjectById_('tasks', String(taskId), function(row) {
    if (row.TaskType !== 'audit_pekanan' || String(row.Status || 'berjalan') !== 'berjalan' || !canUserCompleteTask_(user, row)) {
      throw new Error('Tugas audit laporan akun bank pekanan tidak ditemukan atau sudah selesai.');
    }
    const previousPayload = parseJsonSafe_(row.PayloadJson, {});
    const taskRowsById = Object.fromEntries(readObjects_('tasks').map(function(task) { return [task.Id, task]; }));
    const auditBankReports = auditBankReportsForCurrentRevision_(row, taskRowsById);
    const attachments = parseJsonSafe_(row.AttachmentUrlsJson, {});
    auditBanks.forEach(function(entry) {
      const bankName = entry.bankName;
      if (auditBankReports[bankName])
        throw new Error('Pemeriksaan ' + BANK_ACCOUNT_BANKS[bankName] + ' untuk tugas ini sudah dikirim.');
      auditBankReports[bankName] = {
        label: BANK_ACCOUNT_BANKS[bankName], reportId: report.Id,
        auditedAt: toIso_(report.CreatedAt), auditor: user.Name,
        auditStatus: entry.auditStatus, description: entry.description || ''
      };
      attachments['auditProof_' + bankName] = savedFiles['auditProof_' + bankName] || [];
      if ((savedFiles['kendalaProof_' + bankName] || []).length)
        attachments['kendalaProof_' + bankName] = savedFiles['kendalaProof_' + bankName];
    });
    const completedCount = requiredBanks.filter(function(key) { return Boolean(auditBankReports[key]); }).length;
    const completed = completedCount === requiredBanks.length;
    row.RelatedReportId = report.Id;
    row.PayloadJson = JSON.stringify(Object.assign({}, previousPayload, {
      auditBankReports: auditBankReports, requiredBankKeys: requiredBanks,
      submissionHistory: submissionHistoryForTask_(row, indexAuditSourceReports_(readObjects_('reports'))),
      auditStatus: requiredBanks.some(function(key) { return auditBankReports[key] && auditBankReports[key].auditStatus === 'kendala'; })
        ? 'kendala' : 'aman'
    }));
    row.AttachmentUrlsJson = JSON.stringify(attachments);
    row.UpdatedAt = parseDate_(report.CreatedAt);
    row.Notes = completedCount + '/' + requiredBanks.length + ' bank telah diperiksa.';
    if (completed) {
      row.Status = 'selesai';
      row.KpiStatus = calculateKpiStatus_(row, parseDate_(report.CreatedAt));
      row.CompletedAt = parseDate_(report.CreatedAt);
      row.CompletedBy = user.Name;
    } else {
      const timer = buildTaskTimer_(row, parseDate_(report.CreatedAt), getAttendanceMap_());
      row.Status = 'berjalan';
      row.KpiStatus = timer.remainingMs < 0 ? 'meleset' : 'berjalan';
    }
    result = {
      id: row.Id, taskType: row.TaskType, title: row.Title, kpiStatus: row.KpiStatus,
      completed: completed, banksAudited: completedCount, banksRequired: requiredBanks.length
    };
    return row;
  });
  const failedBanks = auditBanks.filter(function(entry) { return entry.auditStatus === 'kendala'; });
  if (failedBanks.length) {
    applyAuditKendalaToSource_(String(taskId), report, failedBanks.map(function(entry) { return entry.bankName; }),
      failedBanks.map(function(entry) { return BANK_ACCOUNT_BANKS[entry.bankName] + ': ' + (entry.description || 'Kendala'); }).join('; '),
      Object.fromEntries(failedBanks.map(function(entry) { return [entry.bankName, entry.revisionFields]; })));
  }
  return result;
}

function recordInvestorChecks_(taskId, user, report, fields, savedFiles) {
  const submissions = fields.investorSubmissions || [];
  const ids = Object.keys(INVESTOR_CHECK_LABELS);
  let result;
  updateObjectById_('tasks', String(taskId), function(row) {
    if (row.TaskType !== 'laporan_investor' || String(row.Status || 'berjalan') !== 'berjalan' || !canUserCompleteTask_(user, row)) {
      throw new Error('Tugas Stor Laporan Investor tidak ditemukan atau sudah selesai.');
    }
    const previousPayload = parseJsonSafe_(row.PayloadJson, {});
    const checks = Object.assign({}, previousPayload.investorChecks || {});
    const attachments = parseJsonSafe_(row.AttachmentUrlsJson, {});
    submissions.forEach(function(entry) {
      if (checks[entry.checkId]) throw new Error('Tugas investor ini sudah disetor.');
      checks[entry.checkId] = {
        label: INVESTOR_CHECK_LABELS[entry.checkId], reportId: report.Id,
        submittedAt: toIso_(report.CreatedAt), auditor: user.Name,
        auditStatus: entry.auditStatus, description: entry.description || ''
      };
      const proofField = 'investorProof_' + entry.checkId;
      if (savedFiles[proofField] && savedFiles[proofField].length) attachments[proofField] = savedFiles[proofField];
    });
    const completedCount = ids.filter(function(id) { return Boolean(checks[id]); }).length;
    const completed = completedCount === ids.length;
    row.RelatedReportId = report.Id;
    row.PayloadJson = JSON.stringify(Object.assign({}, previousPayload, {
      investorChecks: checks,
      submissionHistory: submissionHistoryForTask_(row, indexAuditSourceReports_(readObjects_('reports'))),
      auditStatus: ids.some(function(id) { return checks[id] && checks[id].auditStatus === 'kendala'; }) ? 'kendala' : 'aman'
    }));
    row.AttachmentUrlsJson = JSON.stringify(attachments);
    row.UpdatedAt = parseDate_(report.CreatedAt);
    row.Notes = completedCount + '/' + ids.length + ' tugas investor telah disetor.';
    if (completed) {
      row.Status = 'selesai';
      row.KpiStatus = calculateKpiStatus_(row, parseDate_(report.CreatedAt));
      row.CompletedAt = parseDate_(report.CreatedAt);
      row.CompletedBy = user.Name;
    } else {
      const timer = buildTaskTimer_(row, parseDate_(report.CreatedAt), getAttendanceMap_());
      row.Status = 'berjalan';
      row.KpiStatus = timer.remainingMs < 0 ? 'meleset' : 'berjalan';
    }
    result = { id: row.Id, taskType: row.TaskType, title: REPORT_TYPES.laporan_investor.label,
      kpiStatus: row.KpiStatus, completed: completed, checksSubmitted: completedCount, checksRequired: ids.length };
    return row;
  });
  return result;
}

function auditedSourceTask_(auditTask) {
  if (!auditTask) return null;
  const types = { audit_harian: 'pendapatan_harian', audit_pekanan: 'laporan_akun_bank',
    audit_barang_tiba: 'rincian_barang_tiba', audit_kasbon: 'kasbon_di_atas_limit' };
  const sourceType = types[String(auditTask.TaskType || '')];
  if (!sourceType) return null;
  const payload = parseJsonSafe_(auditTask.PayloadJson, {});
  const tasks = readObjects_('tasks');
  if (payload.sourceTaskId) {
    const direct = tasks.find(function(task) { return task.Id === payload.sourceTaskId && task.TaskType === sourceType; });
    if (direct) return direct;
  }
  const sourceReportId = String(payload.sourceReportId || auditTask.RelatedReportId || '');
  if (!sourceReportId) return null;
  return tasks.find(function(task) {
    if (task.TaskType !== sourceType) return false;
    if (String(task.RelatedReportId || '') === sourceReportId) return true;
    if (sourceType !== 'laporan_akun_bank') return false;
    const reports = parseJsonSafe_(task.PayloadJson, {}).bankReports || {};
    return Object.keys(reports).some(function(key) { return reports[key] && reports[key].reportId === sourceReportId; });
  }) || null;
}

function applyAuditKendalaToSource_(auditTaskId, auditReport, bankNames, reason, revisionFields) {
  const auditTask = readObjects_('tasks').find(function(task) { return task.Id === auditTaskId; });
  const source = auditedSourceTask_(auditTask);
  if (!source) return null;
  const now = parseDate_(auditReport.CreatedAt);
  const affectedBanks = (bankNames || []).filter(function(key) { return Boolean(BANK_ACCOUNT_BANKS[key]); });
  const explanation = String(reason || '').trim().slice(0, 2000);
  const auditFiles = parseJsonSafe_(auditReport.AttachmentUrlsJson, {});
  let outcome;
  updateObjectById_('tasks', source.Id, function(row) {
    const payload = parseJsonSafe_(row.PayloadJson, {});
    const previous = activeRevision_(payload);
    const stillPending = Boolean(previous && previous.pending && String(row.Status || '') === 'berjalan');
    const count = stillPending ? Number(previous.count) : Number(previous && previous.count || 0) + 1;
    const mergedBanks = Array.from(new Set([].concat(stillPending && previous.bankNames || [], affectedBanks)));
    if (count > 3) {
      payload.revision = Object.assign({}, previous || {}, { count: 4, pending: false, limitReached: true,
        finalAuditAt: toIso_(now), reason: explanation, auditTaskId: auditTaskId, bankNames: mergedBanks });
      row.Status = 'selesai';
      row.KpiStatus = 'meleset';
      row.CompletedAt = row.CompletedAt || now;
      row.Notes = 'Pemeriksaan ke-4 masih berkendala. Batas 3 revisi tercapai; hasil akhir meleset.';
      outcome = { sourceTaskId: row.Id, revisionCount: 4, limitReached: true };
    } else {
      if (!stillPending) {
        payload.timerResetHistory = (Array.isArray(payload.timerResetHistory) ? payload.timerResetHistory : [])
          .concat([{ at: toIso_(now), count: count, bankNames: affectedBanks }]);
      }
      const fieldsByBank = Object.assign({}, stillPending && previous.fieldsByBank || {},
        revisionFields && !Array.isArray(revisionFields) ? revisionFields : {});
      payload.revision = { count: count, pending: true, limitReached: false, startedAt: toIso_(now),
        auditTaskId: auditTaskId, reason: explanation || String(stillPending && previous.reason || ''),
        requiredFields: Array.isArray(revisionFields) ? revisionFields : stillPending && previous.requiredFields || [],
        fieldsByBank: fieldsByBank,
        bankNames: mergedBanks, remainingBankNames: Array.from(new Set([].concat(stillPending && previous.remainingBankNames || [], affectedBanks))) };
      row.Status = 'berjalan';
      row.KpiStatus = 'berjalan';
      row.CompletedAt = '';
      row.CompletedBy = '';
      row.Notes = 'Revisi ' + count + '/3: upload ulang dalam 1x24 jam kerja setelah kendala audit.';
      outcome = { sourceTaskId: row.Id, revisionCount: count, limitReached: false };
    }
    row.PayloadJson = JSON.stringify(payload);
    const kendalaFiles = {};
    if (Array.isArray(auditFiles.kendalaProof)) kendalaFiles.kendalaProof = auditFiles.kendalaProof;
    affectedBanks.forEach(function(bank) {
      const field = 'kendalaProof_' + bank;
      if (Array.isArray(auditFiles[field])) kendalaFiles[field] = auditFiles[field];
    });
    row.AttachmentUrlsJson = JSON.stringify(mergedAttachmentGroups_(
      parseJsonSafe_(row.AttachmentUrlsJson, {}), kendalaFiles));
    row.UpdatedAt = now;
    return row;
  });
  return outcome;
}

function queueStandaloneAuditRevision_(rootAuditTaskId, auditor, report, fields, count, sourceAuditLabel) {
  const root = readObjects_('tasks').find(function(task) { return task.Id === String(rootAuditTaskId || ''); });
  if (!root || !['audit_bank_jago', 'audit_nota_ipos', 'audit_piutang', 'audit_hutang'].includes(root.TaskType)) {
    throw new Error('Tugas audit asal tidak ditemukan.');
  }
  if (count < 1 || count > 3) throw new Error('Batas revisi audit tercapai.');
  const recipient = auditRevisionRecipient_(fields.revisionRecipientId);
  const reason = String(fields.description || '').trim().slice(0, 2000);
  const kendalaFiles = parseJsonSafe_(report.AttachmentUrlsJson, {}).kendalaProof || [];
  const label = sourceAuditLabel || REPORT_TYPES[root.TaskType].label;
  const startedAt = parseDate_(report.CreatedAt);
  const title = 'Revisi ' + label + ' (' + count + '/3)';
  const revisionPayload = { rootAuditTaskId: root.Id, sourceAuditLabel: label,
    revisionCount: count, revisionReason: reason, revisionRecipientName: recipient.Name,
    assigneeUserId: recipient.Id, auditorName: auditor.Name, auditReportId: report.Id };
  const rootPayload = parseJsonSafe_(root.PayloadJson, {});
  const previousRevisionId = String(rootPayload.auditRevision && rootPayload.auditRevision.revisionTaskId || '');
  const previousRevision = previousRevisionId && readObjects_('tasks').find(function(row) {
    return row.Id === previousRevisionId && row.TaskType === 'revisi_audit' &&
      parseJsonSafe_(row.PayloadJson, {}).rootAuditTaskId === root.Id;
  });
  let revision;
  if (previousRevision) {
    updateObjectById_('tasks', previousRevision.Id, function(row) {
      if (String(row.Status || '') !== 'selesai') throw new Error('Tugas revisi sebelumnya masih berjalan.');
      const previousHistory = submissionHistoryForTask_(row, indexAuditSourceReports_(readObjects_('reports')));
      row.Title = title;
      row.AssigneeRole = normalizeRole_(recipient.Role);
      row.AssigneeLocation = getUserLocation_(recipient);
      row.AssigneeName = recipient.Name;
      row.RelatedReportId = report.Id;
      row.AttachmentUrlsJson = JSON.stringify(mergedAttachmentGroups_(
        parseJsonSafe_(row.AttachmentUrlsJson, {}), { kendalaProof: kendalaFiles }));
      row.StartedAt = startedAt;
      row.Status = 'berjalan';
      row.KpiStatus = 'berjalan';
      row.PayloadJson = JSON.stringify(Object.assign({}, revisionPayload, { submissionHistory: previousHistory }));
      row.CompletedAt = '';
      row.CompletedBy = '';
      row.UpdatedAt = startedAt;
      row.Notes = 'Revisi ' + count + '/3: setor ulang dalam 1x24 jam kerja.';
      return row;
    });
    revision = { id: previousRevision.Id, taskType: 'revisi_audit', title: title, kpiStatus: 'berjalan' };
  } else {
    revision = createTask_({
      taskType: 'revisi_audit', title: title,
      assigneeRole: normalizeRole_(recipient.Role), assigneeLocation: getUserLocation_(recipient),
      assigneeName: recipient.Name, relatedReportId: report.Id,
      timeLimitHours: 24, startedAt: startedAt, createdBy: auditor,
      payload: revisionPayload, attachments: { kendalaProof: kendalaFiles }
    });
  }
  updateObjectById_('tasks', root.Id, function(row) {
    const payload = parseJsonSafe_(row.PayloadJson, {});
    payload.auditRevision = { count: count, pending: true, recipientId: recipient.Id,
      recipientName: recipient.Name, revisionTaskId: revision.id, reason: reason,
      startedAt: toIso_(report.CreatedAt), limitReached: false };
    row.PayloadJson = JSON.stringify(payload);
    row.UpdatedAt = parseDate_(report.CreatedAt);
    return row;
  });
  return revision;
}

function closeStandaloneAuditRevision_(rootAuditTaskId, report, limitReached) {
  updateObjectById_('tasks', String(rootAuditTaskId || ''), function(row) {
    const payload = parseJsonSafe_(row.PayloadJson, {});
    payload.auditRevision = Object.assign({}, payload.auditRevision || {}, {
      pending: false, limitReached: Boolean(limitReached), completedAt: toIso_(report.CreatedAt)
    });
    row.PayloadJson = JSON.stringify(payload);
    row.UpdatedAt = parseDate_(report.CreatedAt);
    if (limitReached) row.Notes = 'Pemeriksaan ke-4 masih berkendala; batas 3 revisi tercapai.';
    return row;
  });
}

function finishStandaloneAuditRevisionLimit_(review, report) {
  const revisionTaskId = String(review.revisionTaskId || '');
  if (!revisionTaskId) throw new Error('Tugas revisi yang diperiksa tidak ditemukan.');
  updateObjectById_('tasks', revisionTaskId, function(row) {
    if (row.TaskType !== 'revisi_audit' || String(row.Status || '') !== 'selesai')
      throw new Error('Tugas revisi yang diperiksa tidak valid.');
    const payload = parseJsonSafe_(row.PayloadJson, {});
    payload.auditRevisionFinal = { status: 'meleset', auditReportId: report.Id,
      auditedAt: toIso_(report.CreatedAt) };
    row.PayloadJson = JSON.stringify(payload);
    const kendalaFiles = parseJsonSafe_(report.AttachmentUrlsJson, {}).kendalaProof || [];
    row.AttachmentUrlsJson = JSON.stringify(mergedAttachmentGroups_(
      parseJsonSafe_(row.AttachmentUrlsJson, {}), { kendalaProof: kendalaFiles }));
    row.KpiStatus = 'meleset';
    row.Notes = 'Tiga kali revisi masih berkendala; hasil akhir meleset.';
    row.UpdatedAt = parseDate_(report.CreatedAt);
    return row;
  });
  closeStandaloneAuditRevision_(review.rootAuditTaskId, report, true);
}

function canUserCompleteTask_(user, task) {
  const payload = parseJsonSafe_(task.PayloadJson, {});
  if (Object.prototype.hasOwnProperty.call(payload, 'assigneeUserId'))
    return Boolean(payload.assigneeUserId) && payload.assigneeUserId === user.Id;
  if (user.Role === 'owner') {
    return true;
  }

  const role = normalizeRole_(task.AssigneeRole);
  const location = normalizeLocation_(task.AssigneeLocation);

  if (role === 'auditor') {
    return user.Role === 'auditor' || user.Role === 'manager' && normalizeName_(task.AssigneeName) === normalizeName_(user.Name);
  }

  if (isAdminRole_(role)) {
    return user.Role === role || getUserLocation_(user) === location;
  }

  return task.AssigneeName === user.Name;
}


function refreshTaskKpiStatuses_() {
  const tasks = readObjects_('tasks');
  if (!tasks.length) return false;
  const now = new Date();
  const attendanceMap = getAttendanceMap_();
  let changed = false;
  tasks.forEach(function(task) {
    if (String(task.Status || 'berjalan') !== 'berjalan') return;
    const timer = buildTaskTimer_(task, now, attendanceMap);
    const nextStatus = timer.remainingMs < 0 ? 'meleset' : 'berjalan';
    if (normalizeKpiStatus_(task.KpiStatus || 'berjalan') === nextStatus) return;
    updateObjectById_('tasks', task.Id, function(row) {
      row.KpiStatus = nextStatus; row.UpdatedAt = now; return row;
    });
    changed = true;
  });
  return changed;
}

function buildTaskTimer_(task, now, attendanceMap) {
  const payload = parseJsonSafe_(task.PayloadJson, {});
  const revision = activeRevision_(payload);
  const startedAt = parseDate_(revision ? revision.startedAt : task.StartedAt || task.CreatedAt || now);
  const completedAt = task.CompletedAt ? parseDate_(task.CompletedAt) : null;
  const endAt = completedAt || now;
  const nextDay = startOfDay_(now);
  nextDay.setDate(nextDay.getDate() + 1);
  if (!revision && (payload.noDeadline || payload.excludeFromKpi || (REPORT_TYPES[task.TaskType] && REPORT_TYPES[task.TaskType].excludeFromKpi))) {
    return { limitMs: 0, workedMs: 0, remainingMs: 0, overdueMs: 0, deadlineAt: '', isPaused: false, pauseReason: '', noDeadline: true, serverNow: now.toISOString(), refreshAt: nextDay.toISOString() };
  }
  const activeAttendanceMap = attendanceMap || getAttendanceMap_();
  const pausePolicy = taskPausePolicy_();
  const effectiveDeadline = taskEffectiveDeadline_(task, startedAt, activeAttendanceMap, pausePolicy);
  if (!effectiveDeadline) {
    return { limitMs: 0, workedMs: 0, remainingMs: 0, overdueMs: 0, deadlineAt: '', isPaused: false, pauseReason: '', noDeadline: true, serverNow: now.toISOString(), refreshAt: nextDay.toISOString() };
  }
  const isRunning = String(task.Status || 'berjalan') === 'berjalan';
  const pauseState = isRunning ? currentPauseState_(now, task.AssigneeName, activeAttendanceMap, pausePolicy) : { paused: false, reason: '' };
  const deadlineEnd = new Date(effectiveDeadline.getTime() + 1);
  const limitMs = effectiveWorkedMs_(startedAt, deadlineEnd, task.AssigneeName, activeAttendanceMap, pausePolicy);
  const workedMs = effectiveWorkedMs_(startedAt, endAt, task.AssigneeName, activeAttendanceMap, pausePolicy);
  const remainingMs = endAt <= effectiveDeadline
    ? effectiveWorkedMs_(endAt > startedAt ? endAt : startedAt, deadlineEnd, task.AssigneeName, activeAttendanceMap, pausePolicy)
    : -Math.max(1, effectiveWorkedMs_(deadlineEnd, endAt, task.AssigneeName, activeAttendanceMap, pausePolicy));

  return {
    limitMs: limitMs,
    workedMs: workedMs,
    remainingMs: remainingMs,
    calendarRemainingMs: effectiveDeadline.getTime() - endAt.getTime(),
    overdueMs: remainingMs < 0 ? Math.abs(remainingMs) : 0,
    deadlineAt: effectiveDeadline.toISOString(),
    isPaused: pauseState.paused,
    pauseReason: pauseState.reason,
    serverNow: now.toISOString(),
    refreshAt: nextDay.toISOString()
  };
}

function buildTaskTimeHistory_(task, now, attendanceMap, timer) {
  const payload = parseJsonSafe_(task.PayloadJson, {});
  const revision = activeRevision_(payload);
  const startedAt = parseDate_(task.StartedAt || task.CreatedAt);
  const completedAt = parseDate_(task.CompletedAt);
  const endAt = completedAt && completedAt < now ? completedAt : now;
  const activeTimer = timer || buildTaskTimer_(task, now, attendanceMap);
  if (!startedAt) return { events: [], deadlineAt: activeTimer.deadlineAt || '' };

  const events = [{ kind: 'start', at: startedAt.toISOString() }];
  const cycleStart = revision ? parseDate_(revision.startedAt) : startedAt;
  const activePolicy = taskPausePolicy_();
  const policy = Object.assign({}, activePolicy, { pauseSundayUntil: '0000-00-00' });
  const knownAttendance = attendanceMap || getAttendanceMap_();
  const countedAttendance = {};
  const assigneeKey = normalizeName_(task.AssigneeName);
  let previousDeadline = activeTimer.noDeadline ? null : taskEffectiveDeadline_(task, cycleStart, countedAttendance, policy);
  let pauseBegan = null;

  if (!activeTimer.noDeadline && endAt >= startedAt) {
    const day = startOfDay_(startedAt);
    let guard = 0;
    while (day <= endAt && guard < 4000) {
      const at = day > startedAt ? day : startedAt;
      const pause = currentPauseState_(day, task.AssigneeName, knownAttendance, activePolicy);
      if (pause.paused) {
        if (!pauseBegan) pauseBegan = new Date(at);
        events.push({ kind: 'pause', at: at.toISOString(), reason: pause.reason });
        const status = attendanceStatusFor_(task.AssigneeName, day, knownAttendance);
        if (day.getDay() === 0) policy.pauseSundayUntil = dateKey_(day);
        else if (isPauseStatus_(status)) countedAttendance[assigneeKey + '|' + dateKey_(day)] = status;
        if (day >= startOfDay_(cycleStart) && (day.getDay() === 0 || isPauseStatus_(status))) {
          const nextDeadline = taskEffectiveDeadline_(task, cycleStart, countedAttendance, policy);
          const addedMs = previousDeadline && nextDeadline ? Math.max(0, nextDeadline.getTime() - previousDeadline.getTime()) : 0;
          if (addedMs) events.push({ kind: 'added', at: at.toISOString(), addedMs: addedMs,
            previousDeadlineAt: previousDeadline.toISOString(), deadlineAt: nextDeadline.toISOString(), reason: pause.reason });
          previousDeadline = nextDeadline;
        }
      } else if (pauseBegan) {
        events.push({ kind: 'resume', at: day.toISOString(), pausedMs: day.getTime() - pauseBegan.getTime() });
        pauseBegan = null;
      }
      day.setDate(day.getDate() + 1);
      guard += 1;
    }
  }

  const manual = Array.isArray(payload.manualTimeExtensions) ? payload.manualTimeExtensions : [];
  manual.forEach(function(entry) {
    const at = parseDate_(entry && entry.at);
    if (at && at <= endAt) events.push({ kind: 'manual_added', at: at.toISOString(),
      addedMs: Number(entry.addedMs || 0), previousDeadlineAt: entry.previousDeadlineAt || '',
      deadlineAt: entry.previousDeadlineAt ? new Date(Date.parse(entry.previousDeadlineAt) + Number(entry.addedMs || 0)).toISOString() : '',
      by: String(entry.by || ''), reason: String(entry.reason || ''),
      correctionNumber: Number(entry.correctionNumber || 0),
      correctionMonth: String(entry.correctionMonth || ''),
      correctionKind: String(entry.kind || ''),
      attachments: Array.isArray(entry.attachments) ? entry.attachments : [] });
  });
  const assignments = Array.isArray(payload.assignmentHistory) ? payload.assignmentHistory : [];
  assignments.forEach(function(entry) {
    const at = parseDate_(entry && entry.at);
    if (at && at <= endAt) events.push({ kind: 'reassign', at: at.toISOString(),
      by: String(entry.by || ''), from: String(entry.from || ''), to: String(entry.to || '') });
  });
  const resets = Array.isArray(payload.timerResetHistory) ? payload.timerResetHistory : [];
  resets.forEach(function(entry) {
    const at = parseDate_(entry && entry.at);
    if (at && at <= endAt) events.push({ kind: 'reset', at: at.toISOString(), count: Number(entry.count || 0) });
  });
  if (revision && revision.startedAt && Number(revision.count) <= 3 && !revision.limitReached && !resets.some(function(entry) {
    return String(entry && entry.at || '') === String(revision.startedAt);
  })) {
    const at = parseDate_(revision.startedAt);
    if (at && at <= endAt) events.push({ kind: 'reset', at: at.toISOString(), count: Number(revision.count || 0) });
  }
  if (completedAt && completedAt <= now) events.push({ kind: 'complete', at: completedAt.toISOString() });

  const order = { start: 0, resume: 1, reset: 2, pause: 3, added: 4, manual_added: 4, reassign: 4, complete: 5 };
  events.sort(function(a, b) {
    return Date.parse(a.at) - Date.parse(b.at) || order[a.kind] - order[b.kind];
  });
  return { events: events, deadlineAt: activeTimer.deadlineAt || '',
    totalAddedMs: events.filter(function(event) { return event.kind === 'added' || event.kind === 'manual_added'; })
      .reduce(function(total, event) { return total + event.addedMs; }, 0) };
}

function calculateKpiStatus_(task, endAt, attendanceMap) {
  const payload = parseJsonSafe_(task.PayloadJson, {});
  const revision = activeRevision_(payload);
  if (!revision && (payload.noDeadline || payload.excludeFromKpi || (REPORT_TYPES[task.TaskType] && REPORT_TYPES[task.TaskType].excludeFromKpi))) return 'tepat_waktu';
  const startedAt = parseDate_(revision ? revision.startedAt : task.StartedAt || task.CreatedAt || endAt);
  const effectiveDeadline = taskEffectiveDeadline_(task, startedAt, attendanceMap || getAttendanceMap_(), taskPausePolicy_());
  return !effectiveDeadline || parseDate_(endAt) <= effectiveDeadline ? 'tepat_waktu' : 'meleset';
}

function taskPausePolicy_() {
  return { pauseSunday: true, useFullDay: true };
}

function activeRevision_(payload) {
  const revision = payload && payload.revision;
  return revision && Number(revision.count) > 0 && parseDate_(revision.startedAt) ? revision : null;
}

function taskEffectiveDeadline_(task, startedAt, attendanceMap, pausePolicy) {
  const base = baseTaskEffectiveDeadline_(task, startedAt, attendanceMap, pausePolicy);
  if (!base) return null;
  const dueDayEnd = new Date(base);
  dueDayEnd.setHours(23, 59, 59, 999);
  const payload = parseJsonSafe_(task.PayloadJson, {});
  const extensions = Array.isArray(payload.manualTimeExtensions) ? payload.manualTimeExtensions : [];
  const added = extensions.reduce(function(sum, entry) { return sum + Math.max(0, Number(entry.addedMs || 0)); }, 0);
  return new Date(dueDayEnd.getTime() + added);
}

function baseTaskEffectiveDeadline_(task, startedAt, attendanceMap, pausePolicy) {
  const start = parseDate_(startedAt || task.StartedAt || task.CreatedAt);
  if (!start) return null;
  const payload = parseJsonSafe_(task.PayloadJson, {});
  if (payload.assignmentDeadlineAt && payload.assignmentTransferAt) {
    const transfer = parseDate_(payload.assignmentTransferAt);
    const deadline = parseDate_(payload.assignmentDeadlineAt);
    if (transfer && deadline) return calendarDeadlineWithPauses_(transfer, deadline,
      task.AssigneeName, attendanceMap, pausePolicy);
  }
  if (activeRevision_(payload)) {
    return effectiveDeadlineAt_(start, 24 * 60 * 60 * 1000, task.AssigneeName, attendanceMap, pausePolicy);
  }
  let nominalDeadline = parseDate_(payload.deadlineAt);
  if (!nominalDeadline && ['audit_nota_ipos', 'audit_piutang', 'audit_hutang'].indexOf(task.TaskType) !== -1) {
    nominalDeadline = startOfDay_(start);
    nominalDeadline.setDate(nominalDeadline.getDate() + 13);
    nominalDeadline.setHours(23, 59, 59, 999);
  }
  if (nominalDeadline) {
    return calendarDeadlineWithPauses_(start, nominalDeadline, task.AssigneeName, attendanceMap, pausePolicy);
  }
  const hours = Number(task.TimeLimitHours || 0);
  if (!isFinite(hours) || hours <= 0) return null;
  if ((hours >= 48 && hours % 24 === 0) || (task.TaskType === 'pendapatan_harian' && hours === 24)) {
    return workingDayDeadline_(start, hours / 24, task.AssigneeName, attendanceMap, pausePolicy);
  }
  return effectiveDeadlineAt_(start, hours * 60 * 60 * 1000, task.AssigneeName, attendanceMap, pausePolicy);
}

function calendarDeadlineWithPauses_(startedAt, nominalDeadline, assigneeName, attendanceMap, pausePolicy) {
  const deadline = new Date(nominalDeadline);
  const cursor = startOfDay_(startedAt);
  let guard = 0;
  while (cursor <= startOfDay_(deadline) && guard < 4000) {
    if (cursor.getDay() !== 0 && isPauseStatus_(attendanceStatusFor_(assigneeName, cursor, attendanceMap))) {
      deadline.setDate(deadline.getDate() + 1);
    }
    cursor.setDate(cursor.getDate() + 1);
    guard += 1;
  }
  while ((isSundayPausedFor_(deadline, pausePolicy) || isPauseStatus_(attendanceStatusFor_(assigneeName, deadline, attendanceMap))) && guard < 4000) {
    deadline.setDate(deadline.getDate() + 1);
    guard += 1;
  }
  return deadline;
}

function workingDayDeadline_(startedAt, workDays, assigneeName, attendanceMap, pausePolicy) {
  const cursor = startOfDay_(startedAt);
  let counted = 0;
  let guard = 0;
  while (guard < 4000) {
    if (isCountingDay_(cursor, assigneeName, attendanceMap, pausePolicy)) {
      counted += 1;
      if (counted >= workDays) {
        cursor.setHours(23, 59, 59, 999);
        return cursor;
      }
    }
    cursor.setDate(cursor.getDate() + 1);
    guard += 1;
  }
  return null;
}

function effectiveDeadlineAt_(startAt, limitMs, assigneeName, attendanceMap, pausePolicy) {
  const start = parseDate_(startAt);
  let remaining = Math.max(0, Number(limitMs || 0));
  if (!start || !remaining) return null;

  let cursor = new Date(start);
  let guard = 0;
  while (remaining > 0 && guard < 4000) {
    const day = startOfDay_(cursor);
    if (isCountingDay_(day, assigneeName, attendanceMap, pausePolicy)) {
      const window = workWindowForDate_(day, pausePolicy);
      const segmentStart = cursor > window.start ? cursor : window.start;
      const available = Math.max(0, window.end.getTime() - segmentStart.getTime());
      if (remaining <= available) {
        const deadline = segmentStart.getTime() + remaining;
        return new Date(deadline === window.end.getTime() ? deadline - 1 : deadline);
      }
      remaining -= available;
    }
    cursor = startOfDay_(day);
    cursor.setDate(cursor.getDate() + 1);
    guard += 1;
  }
  return null;
}

function effectiveWorkedMs_(startAt, endAt, assigneeName, attendanceMap, pausePolicy) {
  const start = parseDate_(startAt);
  const end = parseDate_(endAt);
  if (!start || !end || end <= start) {
    return 0;
  }

  let cursor = startOfDay_(start);
  let total = 0;

  while (cursor < end) {
    if (isCountingDay_(cursor, assigneeName, attendanceMap, pausePolicy)) {
      const window = workWindowForDate_(cursor, pausePolicy);
      const segmentStart = start > window.start ? start : window.start;
      const segmentEnd = end < window.end ? end : window.end;
      if (segmentEnd > segmentStart) {
        total += segmentEnd.getTime() - segmentStart.getTime();
      }
    }

    cursor.setDate(cursor.getDate() + 1);
    cursor.setHours(0, 0, 0, 0);
  }

  return total;
}

function currentPauseState_(date, assigneeName, attendanceMap, pausePolicy) {
  const policy = pausePolicy || { pauseSunday: true };
  if (isSundayPausedFor_(date, policy)) {
    return { paused: true, reason: 'Minggu' };
  }

  const status = attendanceStatusFor_(assigneeName, date, attendanceMap);
  if (isPauseStatus_(status)) {
    return { paused: true, reason: status };
  }

  return { paused: false, reason: '' };
}

function isCountingDay_(date, assigneeName, attendanceMap, pausePolicy) {
  const policy = pausePolicy || { pauseSunday: true };
  if (isSundayPausedFor_(date, policy)) {
    return false;
  }

  const status = attendanceStatusFor_(assigneeName, date, attendanceMap);
  return !isPauseStatus_(status);
}

function isSundayPausedFor_(date, policy) {
  return Boolean(policy && policy.pauseSunday && date.getDay() === 0 &&
    (!policy.pauseSundayUntil || dateKey_(date) <= policy.pauseSundayUntil));
}

function workWindowForDate_(date, pausePolicy) {
  const policy = pausePolicy || {};
  const start = startOfDay_(date);
  start.setHours(policy.useFullDay ? 0 : KPI_APP.workdayStartHour, 0, 0, 0);

  const end = startOfDay_(date);
  end.setHours(policy.useFullDay ? 24 : KPI_APP.workdayEndHour, 0, 0, 0);

  return { start: start, end: end };
}

function attendanceStatusFor_(assigneeName, date, attendanceMap) {
  if (!assigneeName) {
    return 'masuk';
  }

  const key = normalizeName_(assigneeName) + '|' + dateKey_(date);
  return attendanceMap[key] || 'masuk';
}


function getAttendanceMap_() {
  const cache = CacheService.getScriptCache();
  const cacheKey = 'sla-attendance:' + Math.floor(Date.now() / 60000);
  const cached = cache.get(cacheKey);
  if (cached) return JSON.parse(cached);
  const map = {};
  let offset = 0;
  while (true) {
    const filter = 'waktu_absen=gte.' + encodeURIComponent('2026-01-01T00:00:00+08:00');
    const query = 'select=waktu_absen,nama_pegawai,role,tipe_absen,cabang' +
      '&' + filter + '&order=waktu_absen.asc&limit=1000&offset=' + offset;
    const rows = supabaseKpiRequest_('get', 'absensi', query) || [];
    rows.forEach(function(row) {
      const date = parseDate_(row.waktu_absen);
      const status = String(row.tipe_absen || '').trim().toLowerCase();
      if (!date || !status || status.indexOf('diabaikan') !== -1) return;
      const value = status === 'sakit' || status === 'izin' || status === 'libur'
        ? status : 'masuk';
      const name = normalizeName_(row.nama_pegawai);
      const role = String(row.role || '').trim().toLowerCase();
      const aliases = [name].concat(kpiAttendanceAliases_(name, role, row.cabang));
      aliases.forEach(function(alias) {
        if (!alias) return;
        const key = alias + '|' + dateKey_(date);
        if (value !== 'masuk' || !isPauseStatus_(map[key])) map[key] = value;
      });
    });
    if (rows.length < 1000) break;
    offset += rows.length;
  }
  const leaveRequests = supabaseKpiRequest_('get', 'pengajuan_cuti', 'select=*') || [];
  applyLeaveRequestsToAttendanceMap_(map, leaveRequests);

  try { cache.put(cacheKey, JSON.stringify(map), 60); } catch (error) {}
  return map;
}

function firstDefinedValue_(row, keys) {
  for (let index = 0; index < keys.length; index += 1) {
    const value = row && row[keys[index]];
    if (value !== null && typeof value !== 'undefined' && String(value).trim()) return value;
  }
  return '';
}

function isApprovedLeaveRequest_(row) {
  const approval = String(firstDefinedValue_(row, ['status_pengajuan', 'status_persetujuan', 'approval_status', 'status_approval', 'status']) || '').trim().toLowerCase();
  if (!approval) return true;
  if (/tolak|reject|batal|cancel|pending|menunggu|proses/.test(approval)) return false;
  return /setuju|approve|terima|selesai|aktif|izin|sakit|libur|cuti/.test(approval);
}

function leaveTypeForRow_(row) {
  const raw = String(firstDefinedValue_(row, ['jenis', 'jenis_cuti', 'jenis_pengajuan', 'jenis_izin', 'tipe_cuti', 'tipe_absen', 'status_kehadiran', 'kategori', 'alasan', 'status']) || '').trim().toLowerCase();
  if (raw.indexOf('sakit') !== -1) return 'sakit';
  if (raw.indexOf('libur') !== -1) return 'libur';
  if (raw.indexOf('izin') !== -1 || raw.indexOf('cuti') !== -1) return 'izin';
  return '';
}

function leaveAliasesForRow_(row) {
  const aliases = [];
  ['nama_pegawai', 'nama_karyawan', 'nama', 'employee_name', 'pemohon', 'username', 'username_login', 'user_name'].forEach(function(key) {
    const alias = normalizeName_(row && row[key]);
    if (alias && aliases.indexOf(alias) === -1) aliases.push(alias);
  });
  const role = String(firstDefinedValue_(row, ['role', 'jabatan']) || '').trim().toLowerCase();
  const branch = String(firstDefinedValue_(row, ['cabang', 'hak_akses_cabang', 'lokasi']) || '').trim().toLowerCase();
  aliases.slice().forEach(function(name) {
    Array.prototype.push.apply(aliases, kpiAttendanceAliases_(name, role, branch));
  });
  if (role === 'admin' && branch === 'kendari') aliases.push('admin kendari');
  if (role === 'admin_raha' || (role === 'admin' && branch === 'raha')) aliases.push('admin raha');
  if (role === 'manager' || role === 'auditor') aliases.push('auditor');
  if (role === 'sales' || role === 'sales_director') aliases.push('sales director');
  if (role === 'direktur' || role === 'owner') aliases.push('owner');
  return aliases.filter(function(alias, index, list) { return alias && list.indexOf(alias) === index; });
}

function kpiAttendanceAliases_(name, role, branch) {
  const employee = normalizeName_(name);
  const employeeRole = String(role || '').trim().toLowerCase();
  const location = normalizeLocation_(branch);
  const aliases = [];
  if (['abu abdi', 'abu abid'].includes(employee) &&
      (!employeeRole || employeeRole === 'admin') && (!location || location === 'kendari')) aliases.push('admin kendari');
  if (employee === 'alif' && (!employeeRole || employeeRole === 'teknisi')) aliases.push('admin raha');
  if (employee === 'abu naura' && (!employeeRole || employeeRole === 'admin' || employeeRole === 'admin_raha') &&
      (!location || location === 'raha')) aliases.push('admin raha');
  if (employee === 'abu abdillah' && (!employeeRole || employeeRole === 'manager' || employeeRole === 'auditor')) aliases.push('auditor');
  if (employee === 'juna' && (!employeeRole || employeeRole === 'sales' || employeeRole === 'sales_director') &&
      (!location || location === 'kendari')) aliases.push('sales director');
  return aliases;
}

function applyLeaveRequestsToAttendanceMap_(map, rows) {
  (rows || []).forEach(function(row) {
    if (!isApprovedLeaveRequest_(row)) return;
    const leaveType = leaveTypeForRow_(row);
    if (!leaveType) return;
    const start = parseDate_(firstDefinedValue_(row, ['tanggal_mulai', 'tgl_mulai', 'mulai', 'start_date', 'date_from', 'tanggal', 'tanggal_cuti']));
    const end = parseDate_(firstDefinedValue_(row, ['tanggal_selesai_disetujui', 'tanggal_selesai', 'tgl_selesai', 'selesai', 'end_date', 'date_to', 'sampai'])) || start;
    const aliases = leaveAliasesForRow_(row);
    if (!start || !end || !aliases.length || end < start) return;

    const cursor = startOfDay_(start);
    const finish = startOfDay_(end);
    let guard = 0;
    while (cursor <= finish && guard < 367) {
      aliases.forEach(function(alias) { map[alias + '|' + dateKey_(cursor)] = leaveType; });
      cursor.setDate(cursor.getDate() + 1);
      guard += 1;
    }
  });
}

function createPeriodicTasks_(atDate) {
  const now = atDate ? parseDate_(atDate) : new Date();
  const tasks = readObjects_('tasks');
  const users = readObjects_('users');
  const attendanceMap = getAttendanceMap_();
  const owner = {
    Id: 'system',
    Name: 'System'
  };

  ['admin_kendari', 'admin_raha'].forEach(function(role) {
    const admin = users.find(function(user) {
      return normalizeRole_(user.Role) === role && String(user.Active).toLowerCase() !== 'false';
    });

    if (!admin) {
      return;
    }

    const location = getUserLocation_(admin);
    dailyBackfillDates_(now).forEach(function(date) {
      ensurePeriodicTask_(tasks, {
        taskType: 'pendapatan_harian',
        periodKey: periodKeyForDay_(date, 'pendapatan_harian', location),
        title: 'Laporan pendapatan harian ' + admin.Name + ' ' + dateKey_(date),
        assigneeRole: role,
        assigneeLocation: location,
        assigneeName: admin.Name,
        timeLimitHours: REPORT_TYPES.pendapatan_harian.timeLimitHours,
        startedAt: startOfDay_(date),
        createdBy: owner
      });

      if (role === 'admin_kendari') {
        ensurePeriodicTask_(tasks, {
          taskType: 'laporan_keadaan_kas_bank',
          periodKey: periodKeyForDay_(date, 'laporan_keadaan_kas_bank', location),
          title: 'Laporan keadaan kas bank Kendari ' + dateKey_(date),
          assigneeRole: role,
          assigneeLocation: location,
          assigneeName: admin.Name,
          timeLimitHours: REPORT_TYPES.laporan_keadaan_kas_bank.timeLimitHours,
          startedAt: startOfDay_(date),
          deadlineAt: deadlineDateForTime_(date, REPORT_TYPES.laporan_keadaan_kas_bank.deadlineHour, 0),
          createdBy: owner,
          payload: { ownerOnly: true }
        });
      }
    });

    if (role === 'admin_raha') {
      ensurePeriodicTask_(tasks, {
        taskType: 'rekap_storan_setengah_bulan',
        periodKey: periodKeyForMonth_(now, 'rekap_storan_setengah_bulan', location),
        title: 'Laporan ganti oli ' + admin.Name,
        assigneeRole: role,
        assigneeLocation: location,
        assigneeName: admin.Name,
        timeLimitHours: REPORT_TYPES.rekap_storan_setengah_bulan.timeLimitHours,
        startedAt: monthStart_(now),
        deadlineAt: deadlineDateForMonth_(now, REPORT_TYPES.rekap_storan_setengah_bulan.deadlineDay),
        createdBy: owner
      });
    }

    if (role === 'admin_kendari') {
      weeklyDeadlineStartsThisMonth_(now, REPORT_TYPES.laporan_saldo_bank_jago.deadlineWeekday).forEach(function(weekStart) {
        ensurePeriodicTask_(tasks, {
          taskType: 'laporan_saldo_bank_jago',
          periodKey: periodKeyForWeekType_(weekStart, 'laporan_saldo_bank_jago', location),
          title: 'Laporan isi saldo Bank Jago ' + dateKey_(weekStart),
          assigneeRole: role,
          assigneeLocation: location,
          assigneeName: admin.Name,
          timeLimitHours: REPORT_TYPES.laporan_saldo_bank_jago.timeLimitHours,
          startedAt: weekStart,
          deadlineAt: deadlineDateForWeekday_(weekStart, REPORT_TYPES.laporan_saldo_bank_jago.deadlineWeekday),
          createdBy: owner
        });
      });
    }
  });

  const salesDirector = users.find(function(user) {
    return normalizeRole_(user.Role) === 'sales_director' && String(user.Active).toLowerCase() !== 'false';
  });

  if (salesDirector) {
    const salesLocation = getUserLocation_(salesDirector);
    dailyBackfillDates_(now).forEach(function(date) {
      ['sales_upload_harian_10', 'sales_upload_harian_1_10'].forEach(function(type) {
        ensurePeriodicTask_(tasks, {
          taskType: type,
          periodKey: periodKeyForDay_(date, type, salesLocation),
          title: REPORT_TYPES[type].label + ' ' + dateKey_(date),
          assigneeRole: 'sales_director',
          assigneeLocation: salesLocation,
          assigneeName: salesDirector.Name,
          timeLimitHours: REPORT_TYPES[type].timeLimitHours,
          startedAt: startOfDay_(date),
          deadlineAt: deadlineDateForTime_(date, REPORT_TYPES[type].deadlineHour, REPORT_TYPES[type].deadlineMinute),
          createdBy: owner
        });
      });
    });
  }

  const kendariUser = users.find(function(user) {
    return normalizeRole_(user.Role) === 'admin_kendari';
  });

  if (kendariUser) {
    const weekKey = periodKeyForWeek_(now);
    ensurePeriodicTask_(tasks, {
      taskType: 'laporan_akun_bank',
      periodKey: weekKey,
      title: 'Laporan akun bank pekanan Kendari',
      assigneeRole: 'admin_kendari',
      assigneeLocation: 'kendari',
      assigneeName: kendariUser.Name,
      timeLimitHours: REPORT_TYPES.laporan_akun_bank.timeLimitHours,
      startedAt: weekStart_(now),
      payload: { requiredBankKeys: Object.keys(BANK_ACCOUNT_BANKS) },
      createdBy: owner
    });
  }

  ensureAuditorInventoryTasks_(now, tasks, users, owner);

  ensureCurrentLocationAudits_(now, tasks, owner);

  threeDayPeriodStartsThisMonth_(now).forEach(function(periodStart) {
    ensurePeriodicTask_(tasks, {
      taskType: 'audit_bank_jago',
      periodKey: periodKeyForThreeDay_(periodStart, 'audit_bank_jago'),
      title: REPORT_TYPES.audit_bank_jago.label + ' ' + dateKey_(periodStart),
      assigneeRole: 'auditor',
      assigneeLocation: 'all',
      assigneeName: findPrimaryAssigneeName_('auditor', 'all'),
      timeLimitHours: REPORT_TYPES.audit_bank_jago.timeLimitHours,
      startedAt: periodStart,
      deadlineAt: deadlineDateForDays_(periodStart, REPORT_TYPES.audit_bank_jago.periodDays),
      createdBy: owner
    });
  });

  ['laporan_investor', 'laporan_raport_fee_freelance'].forEach(function(type) {
    ensurePeriodicTask_(tasks, {
      taskType: type,
      periodKey: periodKeyForMonth_(now, type),
      title: REPORT_TYPES[type].label,
      assigneeRole: 'auditor',
      assigneeLocation: 'all',
      assigneeName: findPrimaryAssigneeName_('auditor', 'all'),
      timeLimitHours: REPORT_TYPES[type].timeLimitHours,
      startedAt: monthStart_(now),
      deadlineAt: deadlineDateForMonth_(now, REPORT_TYPES[type].deadlineDay),
      createdBy: owner
    });
  });
}

function ensureAuditorInventoryTasks_(now, tasks, users, owner) {
  const auditor = users.find(function(user) {
    return ['auditor', 'manager'].indexOf(normalizeRole_(user.Role)) !== -1 && String(user.Active).toLowerCase() !== 'false';
  });
  if (auditor) {
    const launchDate = new Date(2026, 10, 3);
    dailyBackfillDates_(now).forEach(function(date) {
      if (date < launchDate) return;
      ensurePeriodicTask_(tasks, {
        taskType: 'stok_opname_auditor',
        periodKey: periodKeyForDay_(date, 'stok_opname_auditor', 'all'),
        title: 'Stok Opname ' + dateKey_(date),
        assigneeRole: 'auditor', assigneeLocation: 'all', assigneeName: auditor.Name,
        timeLimitHours: REPORT_TYPES.stok_opname_auditor.timeLimitHours,
        startedAt: startOfDay_(date),
        deadlineAt: deadlineDateForTime_(date, 23, 59), createdBy: owner
      });
    });
    weeklyDeadlineStartsThisMonth_(now, 1).forEach(function(weekStart) {
      if (weekStart < weekStart_(launchDate)) return;
      ensurePeriodicTask_(tasks, {
        taskType: 'audit_alat_teknisi',
        periodKey: periodKeyForWeekType_(weekStart, 'audit_alat_teknisi', 'all'),
        title: 'Audit Alat-Alat Teknisi ' + dateKey_(weekStart),
        assigneeRole: 'auditor', assigneeLocation: 'all', assigneeName: auditor.Name,
        timeLimitHours: REPORT_TYPES.audit_alat_teknisi.timeLimitHours,
        startedAt: startOfDay_(weekStart),
        deadlineAt: deadlineDateForTime_(weekStart, 23, 59), createdBy: owner
      });
    });
  }

}

function ensureCurrentLocationAudits_(now, tasks, owner) {
  ['audit_nota_ipos', 'audit_piutang', 'audit_hutang'].forEach(function(type) {
    ['kendari', 'raha'].forEach(function(location) {
      ensurePeriodicTask_(tasks, {
        taskType: type,
        periodKey: periodKeyForSemiMonth_(now, type, location),
        title: REPORT_TYPES[type].label + ' ' + titleCaseLocation_(location),
        assigneeRole: 'auditor',
        assigneeLocation: location,
        assigneeName: findPrimaryAssigneeName_('auditor', 'all'),
        timeLimitHours: REPORT_TYPES[type].timeLimitHours,
        startedAt: semiMonthStart_(now),
        payload: { auditLocation: location },
        createdBy: owner
      });
    });
  });
}

function titleCaseLocation_(location) {
  const value = normalizeLocation_(location);
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function ensurePeriodicTask_(existingTasks, options) {
  const exists = existingTasks.some(function(task) {
    return task.TaskType === options.taskType && task.PeriodKey === options.periodKey;
  });

  if (!exists) {
    createTask_(options);
  }
}

function dailyBackfillDates_(now) {
  const today = startOfDay_(now);
  const cursor = startOfDay_(new Date(today.getFullYear(), today.getMonth(), 1));
  const previousWeek = startOfDay_(today);
  previousWeek.setDate(previousWeek.getDate() - 7);
  if (previousWeek < cursor) cursor.setTime(previousWeek.getTime());
  const dates = [];

  while (cursor.getTime() <= today.getTime()) {
    if (cursor.getDay() !== 0) dates.push(new Date(cursor));
    cursor.setDate(cursor.getDate() + 1);
  }

  return dates;
}

function weeklyDeadlineStartsThisMonth_(now, weekday) {
  const today = startOfDay_(now);
  const cursor = weekStart_(monthStart_(today));
  const starts = [];

  while (cursor.getTime() <= today.getTime()) {
    const deadline = deadlineDateForWeekday_(cursor, weekday);
    if (deadline.getMonth() === today.getMonth() && deadline.getFullYear() === today.getFullYear()) {
      starts.push(new Date(cursor));
    }
    cursor.setDate(cursor.getDate() + 7);
  }

  return starts;
}

function threeDayPeriodStartsThisMonth_(now) {
  const today = startOfDay_(now);
  const cursor = monthStart_(today);
  const starts = [];
  const days = REPORT_TYPES.audit_bank_jago.periodDays;

  while (cursor.getTime() <= today.getTime()) {
    starts.push(new Date(cursor));
    cursor.setDate(cursor.getDate() + days);
  }

  return starts;
}

function saveUploadedFileGroups_(files, type) {
  const saved = {};

  Object.keys(files || {}).forEach(function(field) {
    const fileList = files[field] || [];
    if (!fileList.length) {
      return;
    }
    saved[field] = saveUploadedFiles_(fileList, type + '/' + field);
  });

  return saved;
}

function canUserAccessUploadedFile_(user, fileId) {
  const id = String(fileId || '').trim();
  const now = new Date();
  const attendanceMap = getAttendanceMap_();

  if (!id) {
    return false;
  }

  if (readObjects_('tasks').some(function(task) {
    if (!attachmentContainsFile_(task.AttachmentUrlsJson, id)) {
      return false;
    }
    return canUserSeeTask_(user, enrichTask_(task, now, attendanceMap));
  })) {
    return true;
  }

  if (readObjects_('notes').some(function(note) {
    return attachmentContainsFile_(note.AttachmentUrlsJson, id);
  })) {
    return true;
  }

  return readObjects_('reports').some(function(report) {
    return attachmentContainsFile_(report.AttachmentUrlsJson, id) && canUserSeeReport_(user, report);
  });
}

function isOwnerOnlyUploadedFile_(fileId) {
  const id = String(fileId || '').trim();
  if (!id) {
    return false;
  }

  if (readObjects_('tasks').some(function(task) {
    const payload = parseJsonSafe_(task.PayloadJson, {});
    return attachmentContainsFile_(task.AttachmentUrlsJson, id) &&
      (String(task.TaskType || '') === 'laporan_keadaan_kas_bank' || payload.ownerOnly);
  })) {
    return true;
  }

  return readObjects_('reports').some(function(report) {
    return String(report.TaskType || '') === 'laporan_keadaan_kas_bank' &&
      attachmentContainsFile_(report.AttachmentUrlsJson, id);
  });
}

function canUserSeeReport_(user, report) {
  if (String(report.TaskType || '') === 'laporan_keadaan_kas_bank') {
    return user.Role === 'owner';
  }

  if (user.Role === 'owner' || isAuditReviewer_(user.Role)) {
    return true;
  }

  if (report.ReporterId && report.ReporterId === user.Id) {
    return true;
  }

  if (isAdminRole_(user.Role)) {
    return normalizeLocation_(report.Location) === getUserLocation_(user);
  }

  return false;
}

function attachmentContainsFile_(source, fileId) {
  const groups = typeof source === 'string' ? parseJsonSafe_(source, {}) : (source || {});
  return Object.keys(groups).some(function(field) {
    const list = Array.isArray(groups[field]) ? groups[field] : [groups[field]];
    return list.some(function(file) {
      return file && String(file.id || '') === String(fileId || '');
    });
  });
}

function attachmentMetadataGroups_(groups) {
  const metadata = {};

  Object.keys(groups || {}).forEach(function(field) {
    const list = Array.isArray(groups[field]) ? groups[field] : [];
    const files = list
      .map(function(file) {
        return {
          id: String(file.id || ''),
          name: String(file.name || 'File'),
          mimeType: String(file.mimeType || ''),
          size: Number(file.size || 0)
        };
      })
      .filter(function(file) {
        return Boolean(file.id);
      });

    if (files.length) {
      metadata[field] = files;
    }
  });

  return metadata;
}

function saveUploadedFiles_(files, folderName) {
  const root = getUploadRootFolder_();
  const folder = getOrCreateFolder_(root, safeFolderName_(folderName));
  const nowPrefix = Utilities.formatDate(new Date(), getScriptTimeZone_(), 'yyyyMMdd_HHmmss');

  return files.map(function(file, index) {
    const data = String(file.data || '');
    const base64 = data.indexOf(',') !== -1 ? data.split(',').pop() : data;
    const bytes = Utilities.base64Decode(base64);
    const mimeType = file.mimeType || MimeType.PLAIN_TEXT;
    const safeName = nowPrefix + '_' + (index + 1) + '_' + safeFileName_(file.name || 'upload');
    const blob = Utilities.newBlob(bytes, mimeType, safeName);
    const driveFile = folder.createFile(blob);

    return {
      id: driveFile.getId(),
      name: driveFile.getName(),
      url: driveFile.getUrl(),
      mimeType: mimeType,
      size: bytes.length
    };
  });
}

function getUploadRootFolder_() {
  const props = PropertiesService.getScriptProperties();
  const existingId = props.getProperty(KPI_APP.uploadRootProperty);
  if (existingId) {
    try {
      return DriveApp.getFolderById(existingId);
    } catch (error) {
      props.deleteProperty(KPI_APP.uploadRootProperty);
    }
  }

  const folder = DriveApp.createFolder(KPI_APP.name + ' Uploads');
  props.setProperty(KPI_APP.uploadRootProperty, folder.getId());
  return folder;
}

function getOrCreateFolder_(parent, name) {
  const parts = String(name || 'uploads').split('/').filter(Boolean);
  let current = parent;

  parts.forEach(function(part) {
    const folders = current.getFoldersByName(part);
    current = folders.hasNext() ? folders.next() : current.createFolder(part);
  });

  return current;
}

function requireText_(value, message) {
  if (!String(value || '').trim()) {
    throw new Error(message);
  }
}

function requireNumber_(value, message) {
  const numberValue = Number(value || 0);
  if (!numberValue || numberValue <= 0) {
    throw new Error(message);
  }
}

function requireFile_(files, field, message) {
  if (!files || !files[field] || !files[field].length) {
    throw new Error(message);
  }
}

function parseShipmentItems_(value) {
  const rawItems = Array.isArray(value) ? value : parseJsonSafe_(value, []);
  if (!Array.isArray(rawItems)) {
    return [];
  }
  return rawItems.map(function(item) {
    const source = item || {};
    const parsed = {
      supplierName: String(source.supplierName || '').trim(),
      itemName: String(source.itemName || '').trim(),
      itemQuantity: Number(source.itemQuantity == null ? 1 : source.itemQuantity),
      itemPrice: Number(source.itemPrice || 0),
      description: String(source.description || '').trim()
    };
    parsed.totalPrice = parsed.itemQuantity * parsed.itemPrice;
    // Keep the flat item contract for older clients and records; stable keys
    // connect new supplier groups and their attachments even after a row is removed.
    if (/^\d+$/.test(String(source.supplierKey || ''))) parsed.supplierKey = String(source.supplierKey);
    if (/^shipmentSupplierFiles_\d+$/.test(String(source.supplierFileField || ''))) parsed.supplierFileField = String(source.supplierFileField);
    if (/^shipmentItemFiles_\d+$/.test(String(source.itemFileField || ''))) parsed.itemFileField = String(source.itemFileField);
    return parsed;
  }).filter(function(item) {
    return item.supplierName || item.itemName || item.itemQuantity || item.itemPrice || item.description;
  });
}

function formatShipmentItemSummary_(items) {
  const groups = [];
  (items || []).forEach(function(item) {
    const key = item.supplierKey ? 'key:' + item.supplierKey : 'name:' + item.supplierName.toLowerCase();
    let group = groups.find(function(entry) { return entry.key === key; });
    if (!group) {
      group = { key: key, name: item.supplierName, description: item.supplierKey ? item.description : '', items: [] };
      groups.push(group);
    }
    group.items.push(item);
  });
  return groups.map(function(group, index) {
    const parts = [(index + 1) + '. Supplier: ' + group.name];
    if (group.description) parts.push('   Keterangan: ' + group.description);
    group.items.forEach(function(item, itemIndex) {
      const quantity = Number(item.itemQuantity == null ? 1 : item.itemQuantity);
      const unitPrice = Number(item.itemPrice || 0);
      let line = '   ' + (itemIndex + 1) + ') Barang: ' + item.itemName +
        ' | Jumlah: ' + quantity + ' | Harga satuan: Rp ' + unitPrice.toLocaleString('id-ID') +
        ' | Total harga: Rp ' + (quantity * unitPrice).toLocaleString('id-ID');
      if (!item.supplierKey && item.description) line += ' | Keterangan: ' + item.description;
      parts.push(line);
    });
    return parts.join('\n');
  }).join('\n\n');
}

function requireMinFiles_(files, field, min, message) {
  if (!files || !files[field] || files[field].length < Number(min || 1)) {
    throw new Error(message);
  }
}

function limitFiles_(files, field, max, message) {
  if (files && files[field] && files[field].length > max) {
    throw new Error(message);
  }
}

function validateReportFileLimits_(type, files) {
  if (type === 'pendapatan_harian') {
    const combined = [];
    const limits = REPORT_FILE_LIMITS.pendapatan_harian;
    Object.keys(files || {}).forEach(function(field) {
      if (!Object.prototype.hasOwnProperty.call(limits, field) || !Array.isArray(files[field]))
        throw new Error('Lampiran pendapatan harian tidak dikenal atau tidak valid.');
      if (files[field].length > limits[field][0])
        throw new Error('Lampiran ' + field + ' maksimal ' + limits[field][0] + ' file.');
      files[field].forEach(function(file) {
        const mime = String(file && file.mimeType || '').toLowerCase();
        const data = String(file && file.data || '');
        const encoded = data.includes(',') ? data.slice(data.lastIndexOf(',') + 1) : data;
        if (!file.staged && (!encoded || encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)))
          throw new Error('Data lampiran pendapatan harian tidak valid.');
        const pdfAllowed = field === 'notaAttachments' || field === 'bankProof';
        if (!mime.startsWith('image/') && !(pdfAllowed && mime === 'application/pdf'))
          throw new Error('Jenis lampiran ' + field + ' tidak sesuai.');
        if (mime === 'application/pdf' && !file.staged && !encoded.startsWith('JVBERi0'))
          throw new Error('Lampiran PDF harus berupa PDF yang valid.');
        const size = file.staged ? Number(file.size) :
          Math.floor(encoded.length * 3 / 4) - (encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0);
        if (!Number.isSafeInteger(size) || size < 1 || size > 10 * 1024 * 1024)
          throw new Error('Ukuran lampiran pendapatan harian tidak valid.');
        combined.push({ size: size });
      });
    });
    if (combined.length > 50) throw new Error('Lampiran maksimal 50 file per laporan.');
    if (combined.reduce(function(sum, file) { return sum + file.size; }, 0) > 10 * 1024 * 1024)
      throw new Error('Total lampiran maksimal 10 MB per laporan.');
    return;
  }
  if (type === 'laporan_akun_bank') {
    const combined = [];
    Object.keys(files || {}).forEach(function(field) {
      if (!['bankAccountProof', 'bankStatement'].includes(field) || !Array.isArray(files[field]))
        throw new Error('Lampiran bank tidak dikenal atau tidak valid.');
      files[field].forEach(function(file) {
        const mime = String(file && file.mimeType || '').toLowerCase();
        const data = String(file && file.data || '');
        const encoded = data.includes(',') ? data.slice(data.lastIndexOf(',') + 1) : data;
        if (!encoded || encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded))
          throw new Error('Data lampiran bank tidak valid.');
        if ((field === 'bankStatement' && mime !== 'application/pdf') || (mime === 'application/pdf' && !encoded.startsWith('JVBERi0')))
          throw new Error('Statement bank harus berupa PDF yang valid.');
        if (field === 'bankAccountProof' && !mime.startsWith('image/') && mime !== 'application/pdf')
          throw new Error('Bukti akun bank harus berupa gambar atau PDF.');
        const size = Math.floor(encoded.length * 3 / 4) - (encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0);
        if (size < 1) throw new Error('Lampiran bank kosong.');
        combined.push({ size: size });
      });
    });
    if (combined.length > 50) throw new Error('Bukti dan statement bank maksimal 50 file per laporan.');
    if (combined.reduce(function(sum, file) { return sum + file.size; }, 0) > 10 * 1024 * 1024)
      throw new Error('Total bukti dan statement bank maksimal 10 MB per laporan.');
    return;
  }
  const limits = REPORT_FILE_LIMITS[type] || {};
  Object.keys(files || {}).forEach(function(field) {
    const list = Array.isArray(files[field]) ? files[field] : [];
    if (!list.length) {
      return;
    }
    const limit = type === 'input_pengiriman' && /^shipment(Item|Supplier)Files_\d+$/.test(field)
      ? [1, 8]
      : ['stok_opname_raha', 'stok_opname_auditor'].includes(type) && /^stockItemPhoto_[1-9]\d*$/.test(field)
        ? [10, 10]
      : type === 'audit_alat_teknisi' && /^technicianItemPhoto_[1-9]\d*$/.test(field)
        ? [10, 10]
      : type === 'audit_pekanan' && /^(auditProof|kendalaProof)_(bri_kendari|bri_raha|mandiri|bank_sultra|aladin_syariah)$/.test(field)
        ? [10, 10]
      : (type.startsWith('audit_') || type === 'laporan_raport_fee_freelance') && field === 'kendalaProof'
        ? [10, 10]
        : type === 'laporan_investor' && /^investorProof_(analisa_laba_jual|pegangan_karyawan|validasi_sales|laporan_bank_jago|penjualan_kredit_bersih)$/.test(field)
          ? [10, 10] : limits[field];
    if (!limit) {
      throw new Error('Lampiran ' + field + ' tidak dikenal untuk laporan ini.');
    }
    if (list.length > Number(limit[0])) {
      throw new Error('Lampiran ' + field + ' maksimal ' + Number(limit[0]) + ' file.');
    }
    limitFileGroupSize_(list, Number(limit[1]), 'Total ukuran lampiran ' + field + ' maksimal ' + Number(limit[1]) + ' MB.');
  });
  if (type === 'follow_up_nota_tagihan') {
    (files.followUpProof || []).forEach(function(file) {
      if (!['image/jpeg', 'image/png', 'image/webp'].includes(String(file && file.mimeType || '').toLowerCase()))
        throw new Error('Bukti follow up harus berupa foto JPG, PNG, atau WebP.');
    });
  }
  if (type === 'audit_pekanan' || type === 'laporan_investor') {
    const entries = Object.keys(files || {}).flatMap(function(field) {
      return (files[field] || []).map(function(file) { return { field: field, file: file }; });
    });
    entries.forEach(function(entry) {
      const file = entry.file;
      const mime = String(file && file.mimeType || '').toLowerCase();
      const kendalaProof = entry.field.startsWith('kendalaProof_');
      if (['image/jpeg', 'image/png', 'image/webp', 'application/pdf'].indexOf(mime) === -1 &&
          !(kendalaProof && ['audio/webm', 'audio/mp4', 'audio/ogg', 'audio/mpeg', 'audio/wav'].includes(mime)))
        throw new Error('Bukti audit harus berupa JPG, PNG, WebP, PDF, atau rekaman suara pada lampiran kendala.');
      if (mime === 'application/pdf' && !String(file.data || '').split(',').pop().startsWith('JVBERi0'))
        throw new Error('Bukti PDF audit tidak valid.');
    });
    limitFileGroupSize_(entries.map(function(entry) { return entry.file; }), 10,
      'Total seluruh bukti pemeriksaan maksimal 10 MB per kiriman.');
  }
  if (['stok_opname_raha', 'stok_opname_auditor', 'audit_alat_teknisi'].includes(type)) {
    const allFiles = Object.keys(files || {}).flatMap(function(field) { return files[field] || []; });
    if (allFiles.length > 50) throw new Error('Maksimal 50 foto per laporan.');
    allFiles.forEach(function(file) {
      if (!['image/jpeg', 'image/png', 'image/webp'].includes(String(file && file.mimeType || '').toLowerCase()))
        throw new Error('Lampiran stok opname dan audit alat teknisi harus berupa foto JPG, PNG, atau WebP.');
    });
    limitFileGroupSize_(allFiles, 10, 'Total seluruh foto maksimal 10 MB per laporan.');
  }
}

function validateKendalaProof_(type, fields, files) {
  const direct = files && files.kendalaProof || [];
  if (direct.length && (fields.auditStatus !== 'kendala' ||
      !(type.startsWith('audit_') || type === 'laporan_raport_fee_freelance')))
    throw new Error('Lampiran kendala hanya dapat dikirim saat status Kendala.');
  const banks = Array.isArray(fields.auditBanks) ? fields.auditBanks : [];
  Object.keys(files || {}).forEach(function(field) {
    if (!field.startsWith('kendalaProof_')) return;
    const bank = field.slice('kendalaProof_'.length);
    if (type !== 'audit_pekanan' || !banks.some(function(entry) {
      return entry.bankName === bank && entry.auditStatus === 'kendala';
    })) throw new Error('Lampiran kendala bank harus sesuai dengan bank berstatus Kendala.');
  });
  Object.keys(files || {}).filter(function(field) { return field === 'kendalaProof' || field.startsWith('kendalaProof_'); })
    .forEach(function(field) {
      (files[field] || []).forEach(function(file) {
        const mime = String(file && file.mimeType || '').toLowerCase();
        if (!['image/jpeg', 'image/png', 'image/webp', 'application/pdf',
          'audio/webm', 'audio/mp4', 'audio/ogg', 'audio/mpeg', 'audio/wav'].includes(mime))
          throw new Error('Lampiran kendala harus berupa gambar, PDF, atau rekaman suara.');
        if (mime === 'application/pdf' && !String(file.data || '').split(',').pop().startsWith('JVBERi0'))
          throw new Error('PDF lampiran kendala tidak valid.');
      });
    });
  if (direct.length || Object.keys(files || {}).some(function(field) {
    return field.startsWith('kendalaProof_') && (files[field] || []).length;
  })) limitFileGroupSize_(Object.keys(files || {}).flatMap(function(field) { return files[field] || []; }),
    10, 'Total lampiran audit dan bukti kendala maksimal 10 MB per kiriman.');
}

function limitFileGroupSize_(files, maxMb, message) {
  const maxBytes = Number(maxMb || 1) * 1024 * 1024;
  const totalBytes = (files || []).reduce(function(total, file) {
    const declared = Number(file && file.size || 0);
    const encoded = String(file && file.data || '').split(',').pop().replace(/\s+/g, '');
    const estimated = encoded ? Math.floor(encoded.length * 3 / 4) : 0;
    return total + Math.max(declared, estimated);
  }, 0);
  if (totalBytes > maxBytes) {
    throw new Error(message);
  }
}

function normalizeKpiStatus_(status) {
  const value = String(status || 'berjalan').trim().toLowerCase().replace(/\s+/g, '_');
  if (value === 'tepat_waktu' || value === 'meleset' || value === 'berjalan' || value === 'pause') {
    return value;
  }
  if (value === 'tepat') {
    return 'tepat_waktu';
  }
  return 'berjalan';
}

function normalizeNoteCreatorFilter_(value) {
  const text = String(value || '').trim();
  if (!text || text === '__none') {
    return '';
  }
  if (text === '__all') {
    return text;
  }
  if (text.indexOf('role:') === 0) {
    const role = normalizeRole_(text.slice(5));
    return ROLE_LABELS[role] ? 'role:' + role : '';
  }
  return text;
}

function normalizeRole_(role) {
  return String(role || '').trim().toLowerCase().replace(/\s+/g, '_');
}

function normalizeLocation_(location) {
  const value = String(location || '').trim().toLowerCase();
  if (value.indexOf('kendari') !== -1) {
    return 'kendari';
  }
  if (value.indexOf('raha') !== -1) {
    return 'raha';
  }
  if (value === 'all' || value === 'semua') {
    return 'all';
  }
  return value;
}

function normalizeName_(name) {
  return String(name || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function getUserLocation_(user) {
  const explicit = normalizeLocation_(user.Location || '');
  if (explicit) {
    return explicit;
  }
  const role = normalizeRole_(user.Role);
  if (role.indexOf('kendari') !== -1) {
    return 'kendari';
  }
  if (role.indexOf('raha') !== -1) {
    return 'raha';
  }
  return 'all';
}

function isAdminRole_(role) {
  const normalized = normalizeRole_(role);
  return normalized === 'admin_kendari' || normalized === 'admin_raha';
}

function isPauseStatus_(status) {
  const value = String(status || '').trim().toLowerCase();
  return value === 'sakit' || value === 'izin' || value === 'libur';
}

function findPrimaryAssigneeName_(role, location) {
  const normalizedRole = normalizeRole_(role);
  const normalizedLocation = normalizeLocation_(location);
  const users = readObjects_('users');

  const user = users.find(function(row) {
    const active = String(row.Active).toLowerCase() !== 'false';
    const rowRole = normalizeRole_(row.Role);
    const rowLocation = getUserLocation_(row);

    if (!active) {
      return false;
    }

    if (normalizedRole === 'auditor') {
      return rowRole === 'auditor' || rowRole === 'manager';
    }

    if (isAdminRole_(normalizedRole)) {
      return rowRole === normalizedRole || rowLocation === normalizedLocation;
    }

    return rowRole === normalizedRole;
  });

  return user ? user.Name : (ROLE_LABELS[normalizedRole] || normalizedRole || '');
}

function parseDate_(value) {
  if (!value) {
    return null;
  }
  if (Object.prototype.toString.call(value) === '[object Date]') {
    return value;
  }
  const parsed = new Date(value);
  if (isNaN(parsed.getTime())) {
    return null;
  }
  return parsed;
}

function toIso_(value) {
  const date = parseDate_(value);
  return date ? date.toISOString() : '';
}

function dateKey_(date) {
  return Utilities.formatDate(parseDate_(date), getScriptTimeZone_(), 'yyyy-MM-dd');
}

function startOfDay_(date) {
  const next = new Date(parseDate_(date));
  next.setHours(0, 0, 0, 0);
  return next;
}

function weekStart_(date) {
  const next = startOfDay_(date);
  const day = next.getDay() || 7;
  next.setDate(next.getDate() - day + 1);
  return next;
}

function monthStart_(date) {
  const parsed = parseDate_(date);
  return startOfDay_(new Date(parsed.getFullYear(), parsed.getMonth(), 1));
}

function semiMonthStart_(date) {
  const next = startOfDay_(date);
  next.setDate(next.getDate() <= 15 ? 1 : 16);
  return next;
}

function threeDayPeriodStart_(date) {
  const parsed = startOfDay_(date);
  const start = monthStart_(parsed);
  const offset = Math.floor((parsed.getDate() - 1) / REPORT_TYPES.audit_bank_jago.periodDays) * REPORT_TYPES.audit_bank_jago.periodDays;
  start.setDate(1 + offset);
  return start;
}

function deadlineDateForMonth_(date, dayOfMonth) {
  const parsed = parseDate_(date);
  const deadline = new Date(parsed.getFullYear(), parsed.getMonth(), Number(dayOfMonth || 1));
  deadline.setHours(23, 59, 59, 999);
  return deadline;
}

function deadlineDateForDays_(date, days) {
  const deadline = startOfDay_(date);
  deadline.setDate(deadline.getDate() + Math.max(1, Number(days || 1)) - 1);
  deadline.setHours(23, 59, 59, 999);
  return deadline;
}

function deadlineDateForWeekday_(weekStart, weekday) {
  const start = weekStart_(weekStart);
  const normalizedWeekday = Number(weekday || 1);
  const offset = normalizedWeekday === 0 ? 6 : normalizedWeekday - 1;
  const deadline = new Date(start);
  deadline.setDate(start.getDate() + offset);
  deadline.setHours(23, 59, 59, 999);
  return deadline;
}

function deadlineDateForTime_(date, hour, minute) {
  const deadline = startOfDay_(date);
  const dueHour = Number(hour || 0);
  const dueMinute = Number(minute || 0);
  deadline.setHours(dueHour, dueMinute, dueHour === 23 && dueMinute === 59 ? 59 : 0, dueHour === 23 && dueMinute === 59 ? 999 : 0);
  return deadline;
}

function periodKeyForWeek_(date) {
  const start = weekStart_(date);
  return 'week:' + dateKey_(start);
}

function periodKeyForWeekType_(date, type, location) {
  const parts = [type];
  if (location) {
    parts.push(normalizeLocation_(location));
  }
  parts.push(dateKey_(weekStart_(date)));
  return parts.join(':');
}

function periodKeyForMonth_(date, type, location) {
  const parsed = parseDate_(date);
  const parts = [type];
  if (location) {
    parts.push(normalizeLocation_(location));
  }
  parts.push(Utilities.formatDate(parsed, getScriptTimeZone_(), 'yyyy-MM'));
  return parts.join(':');
}

function periodKeyForDay_(date, type, location) {
  return [type, normalizeLocation_(location), dateKey_(date)].join(':');
}

function periodKeyForSemiMonth_(date, type, location) {
  const parsed = parseDate_(date);
  const part = parsed.getDate() <= 15 ? 'p1' : 'p2';
  const parts = [type];
  if (location) {
    parts.push(normalizeLocation_(location));
  }
  parts.push(Utilities.formatDate(parsed, getScriptTimeZone_(), 'yyyy-MM'), part);
  return parts.join(':');
}

function periodKeyForThreeDay_(date, type, location) {
  const start = threeDayPeriodStart_(date);
  const parts = [type];
  if (location) {
    parts.push(normalizeLocation_(location));
  }
  parts.push(Utilities.formatDate(start, getScriptTimeZone_(), 'yyyy-MM'), 'd' + start.getDate());
  return parts.join(':');
}

function getScriptTimeZone_() {
  return Session.getScriptTimeZone() || KPI_APP.timezone;
}

function hashPassword_(password, salt) {
  const bytes = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    String(salt || '') + '::' + String(password || ''),
    Utilities.Charset.UTF_8
  );

  return bytes.map(function(byte) {
    const value = byte < 0 ? byte + 256 : byte;
    return ('0' + value.toString(16)).slice(-2);
  }).join('');
}

function makeId_(prefix) {
  return prefix + '-' + Utilities.getUuid().split('-')[0].toUpperCase() + '-' + Date.now();
}

function sessionKey_(token) {
  return 'session:' + token;
}

function getDataVersion_() {
  const props = PropertiesService.getScriptProperties();
  let version = props.getProperty(KPI_APP.cacheVersionProperty);
  if (!version) {
    version = String(Date.now());
    props.setProperty(KPI_APP.cacheVersionProperty, version);
  }
  return version;
}

function touchDataVersion_() {
  PropertiesService.getScriptProperties().setProperty(KPI_APP.cacheVersionProperty, String(Date.now()) + ':' + Utilities.getUuid());
}

function normalizeCell_(value) {
  if (Object.prototype.toString.call(value) === '[object Date]') {
    return value.toISOString();
  }
  return value;
}

function parseJsonSafe_(value, fallback) {
  if (!value) {
    return fallback;
  }
  try {
    return JSON.parse(value);
  } catch (error) {
    return fallback;
  }
}

function safeFileName_(name) {
  const clean = String(name || 'upload').normalize('NFKD')
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/^[_\.]+|[_\.]+$/g, '')
    .slice(0, 120);
  return clean || 'upload';
}

function safeFolderName_(name) {
  return String(name || 'uploads')
    .replace(/[\\:*?"<>|#%{}]/g, '_')
    .slice(0, 180);
}

function ok_(data) {
  return Object.assign({ ok: true }, data || {});
}

function fail_(error) {
  return {
    ok: false,
    message: error && error.message ? error.message : String(error || 'Terjadi kesalahan.')
  };
}


  // These declarations intentionally replace the GAS environment adapters above.
  function setupSpreadsheet_() {}
  // Dashboard computes the live timer in enrichTask_. Persisting each overdue
  // status on every read causes avoidable write conflicts between viewers.
  function refreshTaskKpiStatuses_() { return false; }
  function getDataVersion_() { return String(ctx.version || 0); }
  function touchDataVersion_() { ctx.version = (ctx.version || 0) + 1; }
  function requireUser_(token) {
    if (String(token || '') !== ctx.jwt) throw new Error('Sesi SLA tidak sesuai. Buka KPI melalui Lobby SLA.');
    const row = ctx.tables.users.find(item => item.record.Id === ctx.userRecord.Id);
    if (!row || String(row.record.Active).toLowerCase() === 'false')
      throw new Error('Akun KPI tidak aktif.');
    return sanitizeUser_(row.record);
  }
  function readObjects_(sheetKey) {
    if (!ctx.tables[sheetKey]) throw new Error('Tabel KPI tidak dikenal: ' + sheetKey);
    return ctx.tables[sheetKey].map(item => Object.assign({}, item.record, { __Sequence: Number(item.seq || 0) }));
  }
  function readRecentObjects_(sheetKey, maxRows) {
    const limit = Math.max(1, Number(maxRows || 200));
    return readObjects_(sheetKey).slice(-limit);
  }
  function appendObject_(sheetKey, object) {
    const id = String(object && object.Id || '');
    if (!id || !ctx.tables[sheetKey] || ctx.tables[sheetKey].some(item => item.id === id))
      throw new Error('ID KPI tidak valid atau sudah ada.');
    ctx.tables[sheetKey].push({ id: id, record: object, revision: 0, seq: ++ctx.maxSeq });
    touchDataVersion_();
  }
  function updateObjectById_(sheetKey, id, updater) {
    const item = (ctx.tables[sheetKey] || []).find(row => row.id === String(id));
    if (!item) throw new Error('Data dengan ID ' + id + ' tidak ditemukan.');
    const updated = updater(structuredClone(item.record));
    if (!updated || String(updated.Id) !== String(id)) throw new Error('ID KPI tidak boleh berubah.');
    item.record = updated;
    touchDataVersion_();
    return updated;
  }
  function deleteObjectById_(sheetKey, id) {
    const rows = ctx.tables[sheetKey] || [];
    const index = rows.findIndex(item => item.id === String(id));
    if (index < 0) throw new Error('Data tidak ditemukan.');
    rows.splice(index, 1);
    touchDataVersion_();
  }
  function supabaseKpiRequest_(method, table, query) {
    if (method !== 'get' || (table !== 'absensi' && table !== 'pengajuan_cuti')) throw new Error('Operasi database sinkron tidak diizinkan.');
    const params = new URLSearchParams(query || '');
    const offset = Number(params.get('offset') || 0);
    const limit = Number(params.get('limit') || 1000);
    const source = table === 'pengajuan_cuti' ? (ctx.leaveRequests || []) : (ctx.absensi || []);
    return source.slice(offset, offset + limit);
  }
  function saveUploadedFiles_(files) {
    const stamp = Utilities.formatDate(new Date(), 'Asia/Makassar', 'yyyyMMdd_HHmmss');
    return files.map((file, index) => {
      if (file && file.staged === true) {
        const id = String(file.id || '');
        if (!ctx.allowedStagedFileIds || !ctx.allowedStagedFileIds.has(id))
          throw new Error('Lampiran sementara tidak valid. Pilih ulang file lalu kirim kembali.');
        return { id, name: String(file.name || 'upload'), url: '',
          mimeType: String(file.mimeType || 'application/octet-stream'), size: Number(file.size) };
      }
      const data = String(file.data || '');
      const base64 = data.includes(',') ? data.slice(data.lastIndexOf(',') + 1) : data;
      const size = Math.floor(base64.length * 3 / 4) - (base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0);
      if (!base64 || size < 1 || size > 10 * 1024 * 1024)
        throw new Error('File kosong atau melebihi batas 10 MB.');
      const name = stamp + '_' + (index + 1) + '_' + safeFileName_(file.name || 'upload');
      const id = crypto.randomUUID() + '/' + name;
      const mimeType = String(file.mimeType || 'application/octet-stream');
      ctx.uploads.push({ id, base64, mimeType });
      return { id, name, url: '', mimeType, size };
    });
  }

  const actions = {
    apiLogout, apiLogActivity, apiGetSession, apiGetDashboard, apiSaveKpiCardOrder, apiGetTaskTimeHistory, apiFindTaskByNumber,
    apiCreateNote, apiUpdateNote, apiDeleteNote, apiAddNoteComment, apiEditNoteComment, apiReactNote, apiMarkNoteMentionsSeen, apiUpdateTaskStatus,
    apiExtendTaskDeadline, apiGetTaskManager, apiSaveTaskAssignments, apiAssignExistingTask, apiAssignExistingTasks, apiCreateManagedUser,
    apiGetForgetCorrectionQuota, apiApplyForgetCorrection,
    apiGetReportMeta, apiSubmitReport, apiAddTaskAttachments, apiUpdateProfile, apiUpdateTaskColumnPreferences
  };
  const tableNames = {
    users: 'kpi_users', notes: 'kpi_notes', reports: 'kpi_reports',
    tasks: 'kpi_tasks', activityLogs: 'kpi_activity_logs'
  };
  return {
    dateKeyForTest(value) { return dateKey_(value); },
    timerForTest(task, atDate, attendanceMap) { return buildTaskTimer_(task, new Date(atDate), attendanceMap || {}); },
    timeHistoryForTest(task, atDate, attendanceMap) { return buildTaskTimeHistory_(task, new Date(atDate), attendanceMap || {}); },
    enrichedTaskForTest(task, atDate, attendanceMap) { return enrichTask_(task, new Date(atDate), attendanceMap || {}); },
    attendanceMapForTest() { return getAttendanceMap_(); },
    statusForTest(task, atDate, attendanceMap) { return calculateKpiStatus_(task, new Date(atDate), attendanceMap || {}); },
    generateTasksForTest(atDate) { createPeriodicTasks_(new Date(atDate)); },
    runDailyMaintenance() {
      ensureKpiTasksAndStatus_(true);
    },
    execute(action, args) {
      if (!Object.prototype.hasOwnProperty.call(actions, action))
        return { ok: false, message: 'Aksi KPI tidak diizinkan.' };
      if (!Array.isArray(args) || String(args[0] || '') !== ctx.jwt)
        return { ok: false, message: 'Sesi SLA tidak sesuai.' };
      return actions[action].apply(null, args);
    },
    uploads() { return ctx.uploads; },
    user() { return sanitizeUser_(ctx.userRecord); },
    authorizeFile(id) {
      const user = requireUser_(ctx.jwt);
      if (isOwnerOnlyUploadedFile_(id) && user.Role !== 'owner')
        throw new Error('afwan fitur ini khusus owner');
      if (!canUserAccessUploadedFile_(user, id))
        throw new Error('Anda tidak memiliki akses ke file ini.');
      for (const key of ['reports', 'tasks', 'notes']) {
        for (const item of ctx.tables[key]) {
          const groups = parseJsonSafe_(item.record.AttachmentUrlsJson, {});
          for (const group of Object.values(groups)) {
            for (const file of Array.isArray(group) ? group : [group]) {
              if (file && String(file.id) === String(id)) return file;
            }
          }
        }
      }
      throw new Error('File KPI tidak ditemukan.');
    },
    changes() {
      const changes = [];
      for (const [key, table] of Object.entries(tableNames)) {
        const oldRows = new Map((ctx.original[key] || []).map(item => [item.id, item]));
        const newRows = new Map((ctx.tables[key] || []).map(item => [item.id, item]));
        for (const [id, current] of newRows) {
          const prior = oldRows.get(id);
          if (!prior) changes.push({ table, id, operation: 'insert', record: current.record });
          else if (JSON.stringify(prior.record) !== JSON.stringify(current.record))
            changes.push({ table, id, operation: 'update', revision: prior.revision, record: current.record });
        }
        for (const [id, prior] of oldRows) {
          if (!newRows.has(id)) changes.push({ table, id, operation: 'delete', revision: prior.revision });
        }
      }
      return changes;
    }
  };
}


const PROJECT_URL = Deno.env.get('SUPABASE_URL') || 'https://oozkqjgllubhjctnkxwl.supabase.co';
const SECRET_KEYS = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') || '{}');
const PUBLISHABLE_KEYS = JSON.parse(Deno.env.get('SUPABASE_PUBLISHABLE_KEYS') || '{}');
const SECRET_KEY = SECRET_KEYS.default || Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
const PUBLIC_KEY = PUBLISHABLE_KEYS.default || Deno.env.get('SUPABASE_ANON_KEY');
const ALLOWED_ORIGINS = new Set(['https://alfacomapp.github.io', 'https://aplikasisla.vercel.app']);
const KPI_TABLES = {
  users: 'kpi_users', notes: 'kpi_notes', reports: 'kpi_reports',
  tasks: 'kpi_tasks', activityLogs: 'kpi_activity_logs'
};

function sameSecret(actual, expected) {
  if (!actual || !expected || actual.length !== expected.length) return false;
  let difference = 0;
  for (let i = 0; i < actual.length; i++) difference |= actual.charCodeAt(i) ^ expected.charCodeAt(i);
  return difference === 0;
}

function corsHeaders(origin) {
  return {
    'Access-Control-Allow-Origin': ALLOWED_ORIGINS.has(origin) ? origin : 'https://alfacomapp.github.io',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'authorization,apikey,content-type,x-client-info',
    'Cache-Control': 'no-store',
    'Vary': 'Origin'
  };
}
function jsonResponse(data, status, origin) {
  return Response.json(data, { status, headers: corsHeaders(origin) });
}
function serviceHeaders(contentType) {
  const headers = { apikey: SECRET_KEY };
  if (!String(SECRET_KEY).startsWith('sb_secret_')) headers.Authorization = 'Bearer ' + SECRET_KEY;
  if (contentType) headers['Content-Type'] = contentType;
  return headers;
}
async function restRows(table, query) {
  const rows = [];
  let offset = 0;
  while (true) {
    const separator = query ? '&' : '';
    const url = PROJECT_URL + '/rest/v1/' + table + '?' + query + separator +
      'limit=1000&offset=' + offset;
    let response;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        response = await fetch(url, { headers: serviceHeaders() });
      } catch (error) {
        if (attempt === 2) throw error;
      }
      if (response && (response.ok || ![502, 503, 504].includes(response.status))) break;
      if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 600 * (attempt + 1)));
    }
    if (!response.ok) throw new Error('Supabase read failed: ' + table + ' ' + response.status);
    const page = await response.json();
    if (!Array.isArray(page)) throw new Error('Supabase read returned invalid data.');
    rows.push(...page);
    if (page.length < 1000) break;
    offset += page.length;
    if (offset > 50000) throw new Error('KPI data exceeds safe read limit.');
  }
  return rows;
}
async function verifyIdentity(jwt) {
  if (!jwt || jwt.length > 12000 || jwt.split('.').length !== 3)
    throw new Error('Sesi SLA tidak valid.');
  const auth = await fetch(PROJECT_URL + '/auth/v1/user', {
    headers: { apikey: PUBLIC_KEY, Authorization: 'Bearer ' + jwt }
  });
  if (!auth.ok) throw new Error('Sesi SLA berakhir. Buka KPI dari Lobby SLA.');
  const authUser = await auth.json();
  const email = String(authUser.email || '').trim().toLowerCase();
  if (!authUser.id || !/^[a-z0-9._-]{1,80}@alfacom\.local$/.test(email))
    throw new Error('Identitas SLA tidak valid.');
  const login = email.slice(0, -'@alfacom.local'.length);
  const profiles = await restRows('users', 'select=username,username_login,role,hak_akses_cabang&username_login=eq.' + encodeURIComponent(login));
  if (profiles.length !== 1 || String(profiles[0].username_login || '').trim().toLowerCase() !== login)
    throw new Error('Profil SLA tidak sesuai.');
  const role = String(profiles[0].role || '').trim().toLowerCase();
  const branch = String(profiles[0].hak_akses_cabang || '').trim().toLowerCase();
  const linkedProfiles = await restRows('kpi_users', 'select=record&record->>SlaLogin=eq.' + encodeURIComponent(login));
  const linkedProfile = linkedProfiles.length === 1 && linkedProfiles[0].record;
  let access;
  if (role === 'direktur') access = ['owner', 'all'];
  else if (role === 'manager') access = [login === 'abuanis' ? 'supervisor' : 'manager', 'all'];
  else if (linkedProfile && String(linkedProfile.Active).toLowerCase() !== 'false')
    access = [String(linkedProfile.Role || '').toLowerCase(), String(linkedProfile.Location || 'all').toLowerCase()];
  else if (role === 'teknisi' && login === 'alif') access = ['admin_raha', 'raha'];
  else if (role === 'admin_raha' || (role === 'admin' && branch === 'raha')) access = ['admin_raha', 'raha'];
  else if (role === 'admin' && ['', 'semua', 'kendari'].includes(branch)) access = ['admin_kendari', 'kendari'];
  else if (role === 'sales' && login === 'juna' && branch === 'kendari') access = ['sales_director', 'sales'];
  else {
    const linked = await restRows('kpi_users', 'select=record&record->>SlaLogin=eq.' + encodeURIComponent(login));
    if (linked.length !== 1 || String(linked[0].record.Active).toLowerCase() === 'false')
      throw new Error('Akun SLA ini tidak memiliki akses KPI.');
    access = [String(linked[0].record.Role || '').toLowerCase(),
      String(linked[0].record.Location || 'all').toLowerCase()];
  }
  const claims = JSON.parse(atob(jwt.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
  const expiresAt = Number(claims.exp) * 1000;
  if (claims.sub !== authUser.id || !Number.isFinite(expiresAt) || expiresAt <= Date.now())
    throw new Error('Sesi SLA berakhir.');
  return { login, displayName: String(profiles[0].username || ''), role: access[0], location: access[1], expiresAt, authUserId: authUser.id };
}
async function verifyNotePassword(identity, password) {
  const value = String(password || '');
  if (!value || value.length > 256) throw new Error('Masukkan password login akun Anda.');
  const response = await fetch(PROJECT_URL + '/auth/v1/token?grant_type=password', {
    method: 'POST',
    headers: { apikey: PUBLIC_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: identity.login + '@alfacom.local', password: value })
  });
  if (response.status === 429) throw new Error('Terlalu banyak percobaan password. Coba lagi nanti.');
  if (!response.ok) throw new Error('Password login salah. Ceklis note belum diubah.');
  const result = await response.json();
  if (!result.user || result.user.id !== identity.authUserId ||
      String(result.user.email || '').toLowerCase() !== identity.login + '@alfacom.local') {
    throw new Error('Password tidak sesuai dengan akun yang sedang login.');
  }
}
const KPI_IDLE_MS = 7 * 60 * 60 * 1000;
async function tokenHash(token) {
  const bytes = new TextEncoder().encode(token);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}
async function createKpiSession(identity) {
  const token = 'kpi_' + Array.from(crypto.getRandomValues(new Uint8Array(32)),
    byte => byte.toString(16).padStart(2, '0')).join('');
  const expiresAt = new Date(Date.now() + KPI_IDLE_MS).toISOString();
  const response = await fetch(PROJECT_URL + '/rest/v1/kpi_sessions', {
    method: 'POST', headers: serviceHeaders('application/json'),
    body: JSON.stringify({ token_hash: await tokenHash(token), auth_user_id: identity.authUserId,
      login: identity.login, role: identity.role, location: identity.location, expires_at: expiresAt })
  });
  if (!response.ok) throw new Error('Sesi KPI gagal dibuat. Coba lagi dari Lobby SLA.');
  return { token, expiresAt };
}
async function verifyKpiSession(token) {
  if (!/^kpi_[0-9a-f]{64}$/.test(token)) return verifyIdentity(token);
  const rows = await restRows('kpi_sessions', 'select=auth_user_id,login,role,location,expires_at&token_hash=eq.' + await tokenHash(token));
  if (rows.length !== 1 || Date.parse(rows[0].expires_at) <= Date.now())
    throw new Error('Sesi KPI berakhir setelah 7 jam tanpa aktivitas. Buka kembali dari Lobby SLA.');
  const profiles = await restRows('users', 'select=username,username_login,role,hak_akses_cabang&username_login=eq.' + encodeURIComponent(rows[0].login));
  const linkedProfiles = profiles.length === 1 ? await restRows('kpi_users',
    'select=record&record->>SlaLogin=eq.' + encodeURIComponent(rows[0].login)) : [];
  const linkedProfile = linkedProfiles.length === 1 && linkedProfiles[0].record;
  let access = profiles.length === 1 && kpiAccessForNotification(profiles[0]);
  if (access && !['manager', 'owner'].includes(access[0]) && linkedProfile &&
      String(linkedProfile.Active).toLowerCase() !== 'false')
    access = [String(linkedProfile.Role || '').toLowerCase(), String(linkedProfile.Location || 'all').toLowerCase()];
  if (!access && profiles.length === 1) {
    const linked = await restRows('kpi_users', 'select=record&record->>SlaLogin=eq.' + encodeURIComponent(rows[0].login));
    if (linked.length === 1 && String(linked[0].record.Active).toLowerCase() !== 'false')
      access = [String(linked[0].record.Role || '').toLowerCase(), String(linked[0].record.Location || 'all').toLowerCase()];
  }
  if (!access || access[0] !== rows[0].role || access[1] !== rows[0].location)
    throw new Error('Akses KPI akun ini telah berubah. Buka kembali dari Lobby SLA.');
  return { authUserId: rows[0].auth_user_id, login: rows[0].login,
    displayName: String(profiles[0].username || ''), role: rows[0].role, location: rows[0].location, expiresAt: Date.parse(rows[0].expires_at) };
}
async function touchKpiSession(token) {
  if (!/^kpi_[0-9a-f]{64}$/.test(token)) throw new Error('Sesi KPI belum aktif. Buka kembali dari Lobby SLA.');
  const hash = await tokenHash(token);
  const expiresAt = new Date(Date.now() + KPI_IDLE_MS).toISOString();
  const response = await fetch(PROJECT_URL + '/rest/v1/kpi_sessions?token_hash=eq.' + hash +
    '&expires_at=gt.' + encodeURIComponent(new Date().toISOString()), {
    method: 'PATCH', headers: { ...serviceHeaders('application/json'), Prefer: 'return=representation' },
    body: JSON.stringify({ expires_at: expiresAt })
  });
  if (!response.ok || (await response.json()).length !== 1)
    throw new Error('Sesi KPI berakhir setelah 7 jam tanpa aktivitas. Buka kembali dari Lobby SLA.');
  return expiresAt;
}
async function deleteKpiSession(token) {
  if (!/^kpi_[0-9a-f]{64}$/.test(token)) return;
  await fetch(PROJECT_URL + '/rest/v1/kpi_sessions?token_hash=eq.' + await tokenHash(token), {
    method: 'DELETE', headers: serviceHeaders()
  });
}
async function deleteExpiredKpiSessions() {
  await fetch(PROJECT_URL + '/rest/v1/kpi_sessions?expires_at=lt.' + encodeURIComponent(new Date().toISOString()), {
    method: 'DELETE', headers: serviceHeaders()
  }).catch(function() {});
}
function findKpiUser(rows, identity) {
  const linked = rows.filter(item => String(item.record.SlaLogin || '').toLowerCase() === identity.login &&
    String(item.record.Active).toLowerCase() !== 'false');
  if (linked.length === 1 && String(linked[0].record.Role).toLowerCase() === identity.role) return linked[0].record;
  const matches = rows.filter(item => {
    const row = item.record;
    return !row.SlaLogin && String(row.Active).toLowerCase() !== 'false' &&
      String(row.Role || '').trim().toLowerCase().replace(/\s+/g, '_') === identity.role &&
      String(row.Location || '').trim().toLowerCase() === identity.location;
  });
  if (matches.length !== 1) throw new Error('Akun KPI untuk peran ini belum tersedia atau ambigu.');
  return matches[0].record;
}
function prepareKpiIdentity(rows, identity) {
  const linked = rows.filter(item => String(item.record.SlaLogin || '').toLowerCase() === identity.login);
  if (linked.length === 1) {
    if (String(linked[0].record.Active).toLowerCase() === 'false' ||
        String(linked[0].record.Role || '').toLowerCase() !== identity.role)
      throw new Error('Profil KPI tidak sesuai dengan login SLA.');
    return linked[0].record;
  }
  if (identity.role === 'supervisor' && identity.login === 'abuanis') {
    const record = { Id: 'KPI-SLA-abuanis', Username: 'abuanis', SlaLogin: 'abuanis',
      Name: 'Abu Anis', Position: 'Supervisor', Role: 'supervisor', Location: 'all',
      Active: true, Menus: ['dashboard', 'laporan', 'profil'], CreatedAt: new Date().toISOString() };
    rows.push({ id: record.Id, record, revision: 0, seq: 0 });
    return record;
  }
  if (identity.role === 'manager' && (identity.login === 'manager' ||
      normalizeName_(identity.displayName + ' ' + identity.login).includes('abdillah'))) {
    const legacy = rows.filter(item => !item.record.SlaLogin &&
      String(item.record.Role || '').toLowerCase() === 'auditor' &&
      String(item.record.Name || '').toLowerCase().includes('abdillah'));
    if (legacy.length === 1) {
      Object.assign(legacy[0].record, { Role: 'manager', SlaLogin: identity.login, Position: 'Manager' });
      return legacy[0].record;
    }
  }
  return findKpiUser(rows, identity);
}
async function applyChanges(changes) {
  if (!changes.length) return;
  const response = await fetch(PROJECT_URL + '/rest/v1/rpc/kpi_apply_changes', {
    method: 'POST', headers: serviceHeaders('application/json'),
    body: JSON.stringify({ changes })
  });
  if (!response.ok) {
    const body = await response.text();
    if (response.status === 409 || body.includes('40001'))
      throw new Error('Data KPI berubah bersamaan. Muat ulang dan coba lagi.');
    let detail = '';
    try {
      const payload = JSON.parse(body);
      detail = String(payload.message || '').slice(0, 180);
    } catch (_) { /* Keep the storage error concise. */ }
    throw new Error('Perubahan KPI gagal disimpan (' + response.status + ')' + (detail ? ': ' + detail : '.'));
  }
}
function decodeBase64(text) {
  const binary = atob(text);
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}
function encodeBase64(bytes) {
  let text = '';
  for (let i = 0; i < bytes.length; i += 32768)
    text += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(text);
}
function objectUrl(id) {
  return PROJECT_URL + '/storage/v1/object/kpi-uploads/' +
    String(id).split('/').map(encodeURIComponent).join('/');
}
const DAILY_REPORT_FILE_FIELDS = new Set(['physicalCash', 'cashierState', 'notaAttachments', 'bankProof']);
function safeStagedFileName(name) {
  return String(name || 'upload').normalize('NFKD').replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/^[_\.]+|[_\.]+$/g, '').slice(0, 120) || 'upload';
}
let stagedFileSigningKey;
async function signStagedFile(file, login) {
  stagedFileSigningKey ||= crypto.subtle.importKey('raw', new TextEncoder().encode(SECRET_KEY),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const key = await stagedFileSigningKey;
  const message = [login, file.id, file.name, file.mimeType, file.size, file.expiresAt].join('\n');
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message));
  return Array.from(new Uint8Array(signature), byte => byte.toString(16).padStart(2, '0')).join('');
}
async function stageDailyReportFile(request, identity, origin, url) {
  if (!['admin_kendari', 'admin_raha'].includes(identity.role))
    throw new Error('Unggah laporan pendapatan harian hanya untuk Admin Kendari dan Raha.');
  const field = String(url.searchParams.get('field') || '');
  const name = safeStagedFileName(url.searchParams.get('name') || 'upload');
  const mimeType = String(request.headers.get('content-type') || '').split(';')[0].toLowerCase();
  if (!DAILY_REPORT_FILE_FIELDS.has(field)) throw new Error('Bagian lampiran tidak dikenal.');
  if (!mimeType.startsWith('image/') && !(['notaAttachments', 'bankProof'].includes(field) && mimeType === 'application/pdf'))
    throw new Error('Jenis lampiran tidak sesuai.');
  const declaredSize = Number(request.headers.get('content-length') || 0);
  if (declaredSize > 10 * 1024 * 1024) throw new Error('Satu lampiran maksimal 10 MB.');
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (!bytes.length || bytes.length > 10 * 1024 * 1024) throw new Error('Lampiran kosong atau melebihi 10 MB.');
  if (mimeType === 'application/pdf' && String.fromCharCode(...bytes.subarray(0, 5)) !== '%PDF-')
    throw new Error('Lampiran PDF tidak valid.');
  const file = { id: 'report-staging/' + safeStagedFileName(identity.login) + '/' + crypto.randomUUID() + '/' + name,
    name, mimeType, size: bytes.length, staged: true, expiresAt: Date.now() + 7 * 86400000 };
  const response = await fetch(objectUrl(file.id), {
    method: 'POST', headers: { ...serviceHeaders(mimeType), 'x-upsert': 'false' }, body: bytes
  });
  if (!response.ok) throw new Error('Lampiran ' + name + ' gagal diunggah (' + response.status + ').');
  file.signature = await signStagedFile(file, identity.login);
  return jsonResponse({ ok: true, file }, 200, origin);
}
async function validateStagedDailyReportFiles(payload, identity) {
  const allowed = new Set();
  if (!payload || payload.type !== 'pendapatan_harian') return allowed;
  for (const [field, files] of Object.entries(payload.files || {})) {
    if (!DAILY_REPORT_FILE_FIELDS.has(field) || !Array.isArray(files)) continue;
    for (const file of files) {
      if (!file || file.staged !== true) continue;
      const id = String(file.id || '');
      const size = Number(file.size);
      const expiresAt = Number(file.expiresAt);
      if (!id.startsWith('report-staging/' + safeStagedFileName(identity.login) + '/') ||
          !/^report-staging\/[A-Za-z0-9._-]+\/[0-9a-f-]{36}\/[A-Za-z0-9._-]+$/.test(id) ||
          !Number.isSafeInteger(size) || size < 1 || size > 10 * 1024 * 1024 ||
          !Number.isSafeInteger(expiresAt) || expiresAt < Date.now() || expiresAt > Date.now() + 7 * 86400000 ||
          !sameSecret(String(file.signature || ''), await signStagedFile(file, identity.login)))
        throw new Error('Lampiran sementara tidak valid atau kedaluwarsa. Pilih ulang file lalu kirim kembali.');
      allowed.add(id);
    }
  }
  return allowed;
}
async function uploadFiles(files) {
  const uploaded = [];
  try {
    for (const file of files) {
      const response = await fetch(objectUrl(file.id), {
        method: 'POST',
        headers: { ...serviceHeaders(file.mimeType), 'x-upsert': 'false' },
        body: decodeBase64(file.base64)
      });
      if (!response.ok) {
        let detail = '';
        try {
          const payload = await response.json();
          detail = String(payload.message || payload.error || '').slice(0, 180);
        } catch (_) { /* The HTTP status still identifies the failure. */ }
        throw new Error('Lampiran ' + file.id.split('/').pop() + ' gagal diunggah (' + response.status + ')' + (detail ? ': ' + detail : '.'));
      }
      uploaded.push(file.id);
    }
  } catch (error) {
    await removeUploadedFiles(uploaded);
    throw error;
  }
  return uploaded;
}
async function removeUploadedFiles(ids) {
  if (!ids.length) return;
  await fetch(PROJECT_URL + '/storage/v1/object/kpi-uploads', {
    method: 'DELETE', headers: serviceHeaders('application/json'),
    body: JSON.stringify({ prefixes: ids })
  }).catch(() => {});
}
function kpiAccessForNotification(profile) {
  const role = String(profile.role || '').trim().toLowerCase();
  const branch = String(profile.hak_akses_cabang || '').trim().toLowerCase();
  const login = String(profile.username_login || '').trim().toLowerCase();
  if (role === 'direktur') return ['owner', 'all'];
  if (role === 'manager') return [login === 'abuanis' ? 'supervisor' : 'manager', 'all'];
  if (role === 'teknisi' && login === 'alif') return ['admin_raha', 'raha'];
  if (role === 'admin_raha' || (role === 'admin' && branch === 'raha')) return ['admin_raha', 'raha'];
  if (role === 'admin' && ['', 'semua', 'kendari'].includes(branch)) return ['admin_kendari', 'kendari'];
  if (role === 'sales' && login === 'juna' && branch === 'kendari') return ['sales_director', 'sales'];
  return null;
}
function normalizeKpiWhatsAppPhone(value) {
  let phone = String(value || '').trim().replace(/[\s()+.-]/g, '');
  if (phone.startsWith('0')) phone = '62' + phone.slice(1);
  else if (phone.startsWith('8')) phone = '62' + phone;
  if (!/^628[0-9]{7,12}$/.test(phone)) throw new Error('Nomor WA penerima belum valid.');
  return phone;
}
async function kpiNotificationRpc(name, args) {
  const response = await fetch(PROJECT_URL + '/rest/v1/rpc/' + name, {
    method: 'POST', headers: serviceHeaders('application/json'), body: JSON.stringify(args)
  });
  if (!response.ok) throw new Error('Antrean WA KPI belum dapat diproses (' + response.status + ').');
  return response.json();
}
async function sendKpiNoteNotification(noteId) {
  let job;
  let accepted = false;
  try {
    const rows = await kpiNotificationRpc('kpi_claim_note_notification', { p_note_id: noteId || null });
    job = rows[0];
    if (!job) return { status: 'none' };
    const users = await restRows('kpi_users', 'select=id,record&id=eq.' + encodeURIComponent(job.assignee_id));
    const recipient = users.length === 1 && users[0].record;
    if (!recipient || String(recipient.Active).toLowerCase() === 'false') throw new Error('Penerima tugas KPI tidak aktif.');
    const profiles = await restRows('users', 'select=username_login,role,hak_akses_cabang,no_wa' +
      (recipient.SlaLogin ? '' : '&role=in.(direktur,manager,admin,admin_raha,sales)'));
    const matches = profiles.filter(profile => {
      if (recipient.SlaLogin) return String(profile.username_login || '').toLowerCase() === String(recipient.SlaLogin).toLowerCase();
      const access = kpiAccessForNotification(profile);
      return access && (access[0] === String(recipient.Role || '').trim().toLowerCase() ||
        access[0] === 'manager' && String(recipient.Role || '').trim().toLowerCase() === 'auditor') &&
        access[1] === String(recipient.Location || '').trim().toLowerCase();
    });
    if (matches.length !== 1) throw new Error('Profil SLA penerima tugas tidak ditemukan atau ambigu.');
    const phone = normalizeKpiWhatsAppPhone(matches[0].no_wa);
    const token = Deno.env.get('FONNTE_TOKEN') || Deno.env.get('FONNTE_TOKEN_CADANGAN');
    if (!token) throw new Error('Konfigurasi WA KPI belum tersedia.');
    const message = ['Tugas baru di Aplikasi KPI', 'Untuk: ' + recipient.Name,
      'Dari: ' + job.creator_name, 'Tugas: ' + job.task_id, '',
      String(job.note_text || '').slice(0, 10000), '',
      'Buka KPI melalui Lobby SLA untuk melihat rincian dan lampiran:', 'https://aplikasisla.vercel.app/'].join('\n');
    const response = await fetch('https://api.fonnte.com/send', {
      method: 'POST', headers: { Authorization: token, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ target: phone, message: message, countryCode: '0', connectOnly: 'false' }),
      signal: AbortSignal.timeout(10000)
    });
    const result = await response.json();
    if (!response.ok || result.status !== true) throw new Error('Provider WA belum menerima notifikasi tugas.');
    accepted = true;
    const finished = await kpiNotificationRpc('kpi_finish_note_notification', {
      p_note_id: job.note_id, p_lease_token: job.lease_token, p_accepted: true,
      p_provider_id: Array.isArray(result.id) ? result.id.join(',') : String(result.id || ''), p_error: ''
    });
    if (!finished) throw new Error('Status pengiriman WA belum dapat dicatat.');
    return { status: 'accepted' };
  } catch (error) {
    // Notification failures must never turn a successfully saved note into a retry
    // of note creation. Leave accepted-but-unrecorded sends under their lease.
    console.error('KPI note notification:', error.message || 'Gagal memproses antrean.');
    if (job && !accepted) {
      await kpiNotificationRpc('kpi_finish_note_notification', {
        p_note_id: job.note_id, p_lease_token: job.lease_token, p_accepted: false,
        p_provider_id: '', p_error: String(error.message || 'Pengiriman belum berhasil.').slice(0, 300)
      }).catch(() => {});
    }
    return { status: 'pending' };
  }
}
async function retryKpiNoteNotifications() {
  let accepted = 0;
  for (let i = 0; i < 5; i++) {
    const result = await sendKpiNoteNotification(null);
    if (result.status === 'none') break;
    if (result.status === 'accepted') accepted += 1;
    else break;
  }
  return accepted;
}

async function sendKpiEventNotification(eventId) {
  let job;
  let providerAccepted = false;
  try {
    const rows = await kpiNotificationRpc('kpi_claim_event_notification', { p_event_id: eventId || null });
    job = rows[0];
    if (!job) return { status: 'none' };
    const users = await restRows('kpi_users', 'select=id,record&id=eq.' + encodeURIComponent(job.recipient_id));
    const recipient = users.length === 1 && users[0].record;
    if (!recipient || String(recipient.Active).toLowerCase() === 'false')
      throw new Error('Penerima notifikasi KPI tidak aktif.');
    const phone = normalizeKpiWhatsAppPhone(recipient.Phone);
    const token = Deno.env.get('FONNTE_TOKEN') || Deno.env.get('FONNTE_TOKEN_CADANGAN');
    if (!token) throw new Error('Konfigurasi WA KPI belum tersedia.');
    const message = [String(job.message || ''), '',
      'Untuk: ' + String(recipient.Name || 'Pengguna KPI'),
      'Buka KPI melalui Lobby SLA untuk melihat rincian:',
      'https://aplikasisla.vercel.app/'].join('\n');
    const response = await fetch('https://api.fonnte.com/send', {
      method: 'POST', headers: { Authorization: token, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ target: phone, message, countryCode: '0', connectOnly: 'false' }),
      signal: AbortSignal.timeout(10000)
    });
    const result = await response.json();
    if (!response.ok || result.status !== true)
      throw new Error('Provider WA belum menerima notifikasi KPI.');
    providerAccepted = true;
    const finished = await kpiNotificationRpc('kpi_finish_event_notification', {
      p_event_id: job.event_id, p_lease_token: job.lease_token, p_accepted: true,
      p_provider_id: Array.isArray(result.id) ? result.id.join(',') : String(result.id || ''), p_error: ''
    });
    if (!finished) throw new Error('Status pengiriman WA belum dapat dicatat.');
    return { status: 'accepted' };
  } catch (error) {
    console.error('KPI event notification:', error.message || 'Gagal memproses antrean.');
    // Keep an accepted send leased if recording its result failed, as with the older Notes queue.
    if (job && !providerAccepted) await kpiNotificationRpc('kpi_finish_event_notification', {
      p_event_id: job.event_id, p_lease_token: job.lease_token, p_accepted: false,
      p_provider_id: '', p_error: String(error.message || 'Pengiriman belum berhasil.').slice(0, 300)
    }).catch(() => {});
    return { status: 'pending' };
  }
}
async function retryKpiEventNotifications() {
  let accepted = 0;
  for (let i = 0; i < 20; i++) {
    const result = await sendKpiEventNotification(null);
    if (result.status === 'none') break;
    if (result.status === 'accepted') accepted += 1;
  }
  return accepted;
}

async function downloadFile(id, meta) {
  const response = await fetch(objectUrl(id), { headers: serviceHeaders() });
  if (!response.ok) throw new Error('Lampiran KPI belum tersedia di Supabase.');
  const bytes = new Uint8Array(await response.arrayBuffer());
  return { id, name: meta.name || 'File', mimeType: meta.mimeType || response.headers.get('content-type') || 'application/octet-stream',
    size: bytes.length, data: encodeBase64(bytes) };
}

Deno.serve(async request => {
  const origin = request.headers.get('origin') || '';
  if (request.method === 'OPTIONS')
    return new Response(null, { status: ALLOWED_ORIGINS.has(origin) ? 204 : 403, headers: corsHeaders(origin) });
  if (request.method !== 'POST') return jsonResponse({ ok: false, message: 'Method Not Allowed' }, 405, origin);
  if (origin && !ALLOWED_ORIGINS.has(origin))
    return jsonResponse({ ok: false, message: 'Origin tidak diizinkan.' }, 403, origin);
  try {
    if (!SECRET_KEY || !PUBLIC_KEY) throw new Error('Konfigurasi Supabase belum siap.');
    const requestUrl = new URL(request.url);
    if (requestUrl.searchParams.get('upload') === 'daily-report-file') {
      const uploadJwt = /^Bearer (.+)$/i.exec(request.headers.get('authorization') || '')?.[1] || '';
      const uploadIdentity = await verifyKpiSession(uploadJwt);
      return await stageDailyReportFile(request, uploadIdentity, origin, requestUrl);
    }
    const body = await request.json();
    const action = String(body.action || '');
    const args = Array.isArray(body.args) ? body.args : [];
    if (JSON.stringify(body).length > 14 * 1024 * 1024)
      throw new Error('Ukuran permintaan KPI terlalu besar.');

    if (action === 'apiRunDailyMaintenance') {
      if (origin || !sameSecret(request.headers.get('apikey') || '', SECRET_KEY))
        return jsonResponse({ ok: false, message: 'Akses penjadwal KPI ditolak.' }, 403, origin);
      const fetched = await Promise.all(['users', 'tasks'].map(async key => [key,
        await restRows(KPI_TABLES[key], 'select=id,record,revision,seq&order=seq.asc')]));
      const tables = Object.fromEntries(fetched);
      for (const key of Object.keys(KPI_TABLES)) tables[key] ||= [];
      const start = Math.min(...tables.tasks.map(item => +new Date(item.record.StartedAt || item.record.CreatedAt)).filter(Number.isFinite), Date.now());
      const from = new Date(Math.max(Date.UTC(2026, 0, 1), start - 45 * 86400000)).toISOString();
      const [absensi, leaveRequests] = await Promise.all([
        restRows('absensi', 'select=waktu_absen,nama_pegawai,role,tipe_absen,cabang&waktu_absen=gte.' + encodeURIComponent(from) + '&order=waktu_absen.asc'),
        restRows('pengajuan_cuti', 'select=*')
      ]);
      const ctx = { jwt: '', expiresAt: 0, userRecord: { Id: 'system', Name: 'System' },
        tables, original: structuredClone(tables), absensi, leaveRequests, uploads: [], maxSeq: 0, version: 0 };
      const engine = createKpiEngine(ctx);
      engine.runDailyMaintenance();
      const changes = engine.changes();
      await applyChanges(changes);
      await deleteExpiredKpiSessions();
      await retryKpiNoteNotifications();
      await retryKpiEventNotifications();
      return jsonResponse({ ok: true, createdTasks: changes.filter(change =>
        change.table === 'kpi_tasks' && change.operation === 'insert').length }, 200, origin);
    }

    const authHeader = request.headers.get('authorization') || '';
    const jwt = /^Bearer (.+)$/i.exec(authHeader)?.[1] || '';
    if (args[0] !== jwt) throw new Error('Sesi SLA tidak sesuai.');
    if (action === 'apiStartSession') {
      const identity = await verifyIdentity(jwt);
      return jsonResponse({ ok: true, ...await createKpiSession(identity) }, 200, origin);
    }
    const identity = await verifyKpiSession(jwt);
    if (action === 'apiTouchSession')
      return jsonResponse({ ok: true, expiresAt: await touchKpiSession(jwt) }, 200, origin);
    if (action === 'apiLogout') {
      await deleteKpiSession(jwt);
      return jsonResponse({ ok: true, message: 'Logout berhasil.' }, 200, origin);
    }
    const notePatch = action === 'apiUpdateNote' && args[2] && typeof args[2] === 'object' ? args[2] : null;
    const notePasswordVerified = Boolean(notePatch && Object.prototype.hasOwnProperty.call(notePatch, 'done'));
    if (notePasswordVerified) await verifyNotePassword(identity, notePatch.password);

    const tableKeys = action === 'apiGetSession' ? ['users', 'notes'] : action === 'apiSubmitReport'
      ? ['users', 'reports', 'tasks'] : action === 'apiLogout'
      ? ['users'] : action === 'apiMarkNoteMentionsSeen'
        ? ['users', 'notes', 'tasks'] : action === 'apiLogActivity'
        ? ['users', 'activityLogs'] : ['apiUpdateProfile', 'apiUpdateTaskColumnPreferences', 'apiSaveKpiCardOrder'].includes(action)
          ? ['users'] : Object.keys(KPI_TABLES);
    const fetched = await Promise.all(tableKeys.map(async key => [key,
      await restRows(KPI_TABLES[key], 'select=id,record,revision,seq&order=seq.asc')]));
    const tables = Object.fromEntries(fetched);
    for (const key of Object.keys(KPI_TABLES)) tables[key] ||= [];
    const originalTables = structuredClone(tables);
    const userRecord = prepareKpiIdentity(tables.users, identity);
    let validatedNewLogin = '';
    if (action === 'apiCreateManagedUser') {
      const login = String(args[1] && args[1].slaLogin || '').trim().toLowerCase();
      if (/^[a-z0-9._-]{2,80}$/.test(login)) {
        const profiles = await restRows('users', 'select=username_login,role&username_login=eq.' + encodeURIComponent(login));
        if (profiles.length === 1 && !['direktur', 'manager'].includes(String(profiles[0].role || '').toLowerCase()))
          validatedNewLogin = login;
      }
    }
    const needsAttendance = !['apiGetSession', 'apiLogout', 'apiLogActivity', 'apiUpdateProfile', 'apiUpdateTaskColumnPreferences', 'apiSaveKpiCardOrder', 'apiAddTaskAttachments'].includes(action);
    let absensi = [];
    let leaveRequests = [];
    if (needsAttendance) {
      const start = Math.min(...tables.tasks.map(item => +new Date(item.record.StartedAt || item.record.CreatedAt)).filter(Number.isFinite), Date.now());
      const from = new Date(Math.max(Date.UTC(2026, 0, 1), start - 45 * 86400000)).toISOString();
      [absensi, leaveRequests] = await Promise.all([
        restRows('absensi', 'select=waktu_absen,nama_pegawai,role,tipe_absen,cabang&waktu_absen=gte.' + encodeURIComponent(from) + '&order=waktu_absen.asc'),
        restRows('pengajuan_cuti', 'select=*')
      ]);
    }
    const ctx = { jwt, expiresAt: identity.expiresAt, userRecord, notePasswordVerified, tables,
      validatedNewLogin,
      allowedStagedFileIds: action === 'apiSubmitReport' ? await validateStagedDailyReportFiles(args[1], identity) : new Set(),
      recoverScheduledTasks: action === 'apiGetDashboard' || action === 'apiGetReportMeta',
      original: originalTables, absensi, leaveRequests, uploads: [], maxSeq: 0, version: 0 };
    const engine = createKpiEngine(ctx);
    if (action === 'apiGetUploadedFile') {
      const id = String(args[1] || '');
      const meta = engine.authorizeFile(id);
      return jsonResponse({ ok: true, file: await downloadFile(id, meta) }, 200, origin);
    }
    const result = engine.execute(action, args);
    if (!result || !result.ok) return jsonResponse(result || { ok: false, message: 'Aksi KPI gagal.' }, 200, origin);
    if (action === 'apiGetSession') result.sessionExpiresAt = new Date(identity.expiresAt).toISOString();
    let uploaded = [];
    try {
      uploaded = await uploadFiles(engine.uploads());
      const changes = engine.changes();
      await applyChanges(changes);
      if (ctx.recoverScheduledTasks && changes.some(change =>
        change.table === 'kpi_tasks' && change.operation === 'insert')) {
        // The database may have kept an already-inserted period from another viewer.
        // Reload so task links always contain the committed ID.
        const latest = await Promise.all(tableKeys.map(async key => [key,
          await restRows(KPI_TABLES[key], 'select=id,record,revision,seq&order=seq.asc')]));
        const latestTables = Object.fromEntries(latest);
        const readCtx = { ...ctx, recoverScheduledTasks: false, tables: latestTables,
          original: structuredClone(latestTables), uploads: [], maxSeq: 0, version: 0 };
        const readResult = createKpiEngine(readCtx).execute(action, args);
        return jsonResponse(readResult || { ok: false, message: 'Aksi KPI gagal.' }, 200, origin);
      }
    } catch (error) {
      await removeUploadedFiles(uploaded);
      if (ctx.recoverScheduledTasks && /Data KPI berubah bersamaan/.test(String(error && error.message || ''))) {
        // Another viewer may have created the same period while this request was loading.
        // Read the committed rows and answer with their real task IDs.
        const latest = await Promise.all(tableKeys.map(async key => [key,
          await restRows(KPI_TABLES[key], 'select=id,record,revision,seq&order=seq.asc')]));
        const latestTables = Object.fromEntries(latest);
        const retryCtx = { ...ctx, tables: latestTables, original: structuredClone(latestTables),
          uploads: [], maxSeq: 0, version: 0 };
        const retryEngine = createKpiEngine(retryCtx);
        const retryResult = retryEngine.execute(action, args);
        if (!retryResult || !retryResult.ok)
          return jsonResponse(retryResult || { ok: false, message: 'Aksi KPI gagal.' }, 200, origin);
        await applyChanges(retryEngine.changes());
        return jsonResponse(retryResult, 200, origin);
      }
      throw error;
    }
    if (Array.isArray(result.notificationEventIds) && result.notificationEventIds.length) {
      const statuses = await Promise.all(result.notificationEventIds.map(sendKpiEventNotification));
      result.notification = {
        status: statuses.every(item => item.status === 'accepted') ? 'accepted' : 'pending',
        accepted: statuses.filter(item => item.status === 'accepted').length,
        total: statuses.length
      };
      if (action === 'apiCreateNote' && result.assigned)
        result.message = result.notification.status === 'accepted'
          ? 'Note tersimpan, tugas dibuat, dan notifikasi WA diterima untuk dikirim.'
          : 'Note dan tugas tersimpan. Notifikasi WA masuk antrean untuk dicoba kembali.';
    }
    return jsonResponse(result, 200, origin);
  } catch (error) {
    console.error('KPI Edge request failed:', error && error.message ? error.message : String(error));
    const message = error && error.message ? error.message : 'Permintaan KPI gagal.';
    const unauthorized = /Sesi SLA|Identitas SLA|Profil SLA|akses KPI|Origin/.test(message);
    const passwordRejected = /Password login|Password tidak sesuai|Masukkan password|percobaan password/.test(message);
    return jsonResponse({ ok: false, message }, unauthorized ? 401 : (passwordRejected ? 403 : 500), origin);
  }
});

