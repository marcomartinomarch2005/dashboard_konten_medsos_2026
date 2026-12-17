/**
 * KONTEN KALENDER — Google Sheets Backend (pengganti Airtable + Apps Script proxy lama)
 *
 * Meniru bentuk respons Airtable REST API ({records:[{id, fields:{...}}]}) supaya
 * index.html butuh perubahan minimal. Sheet ini adalah sumber kebenaran tunggal —
 * tidak ada lagi Airtable maupun Agen Hermes yang menulis di jalur terpisah.
 *
 * SETUP: lihat google_apps_script/SETUP.md di repo untuk langkah lengkap.
 */

// --- CONFIG (diisi lewat Script Properties, lihat SETUP.md) ---
function cfg_(key) {
  return PropertiesService.getScriptProperties().getProperty(key);
}
function SHEET_ID_()   { return cfg_('SHEET_ID'); }
function SHEET_TAB_()  { return cfg_('SHEET_TAB') || 'konten_kalender'; }
// ----------------------------------------------------------------

// --- AKSES (Google Sign-In, lihat SETUP.md bagian 6) ---
/**
 * Verifikasi ID token Google Sign-In dari frontend lewat endpoint tokeninfo
 * Google (tidak butuh library crypto). Mengembalikan email kalau valid &
 * untuk Client ID yang benar, atau null kalau tidak valid/kedaluwarsa.
 */
function verifyIdToken_(idToken) {
  if (!idToken) return null;
  try {
    var res = UrlFetchApp.fetch(
      'https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(idToken),
      { muteHttpExceptions: true }
    );
    if (res.getResponseCode() !== 200) return null;
    var info = JSON.parse(res.getContentText());
    var clientId = cfg_('GOOGLE_CLIENT_ID');
    if (!clientId || info.aud !== clientId) return null;
    if (info.email_verified !== 'true' && info.email_verified !== true) return null;
    return info.email;
  } catch (err) {
    return null;
  }
}

function emailList_(key) {
  return String(cfg_(key) || '').split(',').map(function (s) { return s.trim().toLowerCase(); }).filter(Boolean);
}

// Akses (lihat SETUP.md §10–§11):
//   pemilik script  = admin tetap (tidak bisa dihapus/diturunkan, mencegah terkunci)
//   ADMIN_EMAILS       = admin: akses penuh + kelola pengguna di dashboard
//   ALLOWED_EMAILS     = editor: akses penuh (edit, review, statistik)
//   VIEWER_EMAILS      = viewer: hanya melihat semua isi dashboard (kalender, statistik), tidak bisa mengubah apa pun
//   KONTRIBUTOR_EMAILS = kontributor: hanya mengajukan & melihat pengajuannya sendiri
// Ketiga daftar bisa diubah lewat panel "👥 Pengguna" (khusus admin) atau langsung di Script Properties.
function ownerEmail_() {
  try { return String(Session.getEffectiveUser().getEmail() || '').toLowerCase(); } catch (err) { return ''; }
}
function isAdmin_(email) {
  var e = String(email || '').toLowerCase();
  return !!e && (e === ownerEmail_() || emailList_('ADMIN_EMAILS').indexOf(e) !== -1);
}
function isEmailAllowed_(email) {
  if (!email) return false;
  var e = email.toLowerCase();
  return isAdmin_(e) || emailList_('ALLOWED_EMAILS').indexOf(e) !== -1
    || emailList_('VIEWER_EMAILS').indexOf(e) !== -1 || emailList_('KONTRIBUTOR_EMAILS').indexOf(e) !== -1;
}

/** 'penuh' (admin & editor), 'viewer' (baca saja), 'kontributor', atau 'penuh' sebagai default lama. */
function roleOf_(email) {
  var e = String(email || '').toLowerCase();
  if (isAdmin_(e) || emailList_('ALLOWED_EMAILS').indexOf(e) !== -1) return 'penuh';
  if (emailList_('VIEWER_EMAILS').indexOf(e) !== -1) return 'viewer';
  return emailList_('KONTRIBUTOR_EMAILS').indexOf(e) !== -1 ? 'kontributor' : 'penuh';
}
function isKontributor_(email) { return roleOf_(email) === 'kontributor'; }

// --- MANAJEMEN PENGGUNA (khusus admin, SETUP.md §11) ---
var PERAN_LIST_ = { admin: 'ADMIN_EMAILS', editor: 'ALLOWED_EMAILS', viewer: 'VIEWER_EMAILS', kontributor: 'KONTRIBUTOR_EMAILS' };
var PERAN_LABEL_ = { admin: 'Admin', editor: 'Editor', viewer: 'Viewer', kontributor: 'Kontributor' };

/** Peran tampilan: admin / editor / kontributor, atau '' kalau tidak terdaftar. */
function peranOf_(email) {
  var e = String(email || '').toLowerCase();
  if (isAdmin_(e)) return 'admin';
  if (emailList_('ALLOWED_EMAILS').indexOf(e) !== -1) return 'editor';
  if (emailList_('VIEWER_EMAILS').indexOf(e) !== -1) return 'viewer';
  if (emailList_('KONTRIBUTOR_EMAILS').indexOf(e) !== -1) return 'kontributor';
  return '';
}

function daftarPengguna_() {
  var pemilik = ownerEmail_(), seen = {}, out = [], tg = {};
  try {
    var sh = SpreadsheetApp.openById(SHEET_ID_()).getSheetByName(TG_USERS_TAB);
    if (sh && sh.getLastRow() >= 2) sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues()
      .forEach(function (r) { tg[String(r[0]).toLowerCase()] = true; });
  } catch (err) { Logger.log('daftarPengguna_ telegram: ' + err); }
  var tambah = function (e) {
    if (!e || seen[e]) return;
    seen[e] = true;
    out.push({ email: e, peran: peranOf_(e), pemilik: e === pemilik, telegram: !!tg[e] });
  };
  tambah(pemilik);
  ['ADMIN_EMAILS', 'ALLOWED_EMAILS', 'VIEWER_EMAILS', 'KONTRIBUTOR_EMAILS'].forEach(function (k) { emailList_(k).forEach(tambah); });
  var urut = { admin: 0, editor: 1, viewer: 2, kontributor: 3 };
  out.sort(function (a, b) { return (urut[a.peran] - urut[b.peran]) || a.email.localeCompare(b.email); });
  return { users: out };
}

function setDaftar_(key, list) {
  var props = PropertiesService.getScriptProperties();
  if (list.length) props.setProperty(key, list.join(','));
  else props.deleteProperty(key);
}

/**
 * Tambah / ubah peran / hapus pengguna. Dipanggil doPost {_method:'USER', op, email, peran}.
 * Pengaman: hanya admin; pemilik script tidak bisa diubah; admin tidak bisa menurunkan/menghapus dirinya sendiri.
 */
function kelolaPengguna_(oleh, payload) {
  if (!isAdmin_(oleh)) throw aksesDitolak_('hanya admin yang bisa mengelola pengguna.');
  var op = String(payload.op || ''), target = String(payload.email || '').trim().toLowerCase();
  var peran = String(payload.peran || '');
  if (!/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(target)) throw new Error('Email tidak valid: ' + (target || '(kosong)'));
  if (op !== 'simpan' && op !== 'hapus') throw new Error('Operasi tidak dikenal: ' + op);
  if (op === 'simpan' && !PERAN_LIST_[peran]) throw new Error('Peran tidak dikenal: ' + peran);
  if (target === ownerEmail_()) throw aksesDitolak_('pemilik script selalu admin dan tidak bisa diubah atau dihapus.');
  if (target === String(oleh).toLowerCase()) throw aksesDitolak_('kamu tidak bisa mengubah atau menghapus akunmu sendiri. Minta admin lain.');

  var lama = peranOf_(target);
  if (op === 'hapus' && !lama) throw new Error(target + ' tidak terdaftar.');
  if (op === 'simpan' && lama === peran) return daftarPengguna_();

  // keluarkan dari semua daftar, lalu masukkan ke daftar peran baru
  Object.keys(PERAN_LIST_).forEach(function (p) {
    var key = PERAN_LIST_[p], list = emailList_(key), i = list.indexOf(target);
    if (i !== -1) { list.splice(i, 1); setDaftar_(key, list); }
  });
  if (op === 'simpan') {
    var key = PERAN_LIST_[peran], list = emailList_(key);
    list.push(target);
    setDaftar_(key, list);
  } else {
    hapusTautan_(target);
  }

  var aksi = op === 'hapus' ? 'hapus pengguna' : lama ? 'ubah peran' : 'tambah pengguna';
  var ket = op === 'hapus' ? 'peran: ' + PERAN_LABEL_[lama] + ' → (dihapus)'
          : 'peran: ' + (lama ? PERAN_LABEL_[lama] : '(baru)') + ' → ' + PERAN_LABEL_[peran];
  writeLog_(oleh, aksi, '', target, ket, {
    force: true,   // perubahan akses selalu dikabarkan, termasuk yang dilakukan pemilik
    head: { 'tambah pengguna': '👥 Pengguna ditambah', 'ubah peran': '👥 Peran pengguna diubah', 'hapus pengguna': '👥 Pengguna dihapus' }[aksi],
    lines: [ket]
  });
  return daftarPengguna_();
}

function hapusTautan_(email) {
  try {
    var sh = SpreadsheetApp.openById(SHEET_ID_()).getSheetByName(TG_USERS_TAB);
    if (!sh || sh.getLastRow() < 2) return;
    var vals = sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues();
    for (var i = vals.length - 1; i >= 0; i--) if (String(vals[i][0]).toLowerCase() === email) sh.deleteRow(i + 2);
  } catch (err) { Logger.log('hapusTautan_ gagal: ' + err); }
}

/**
 * Cek akses dari request (id_token dikirim sebagai query param oleh index.html).
 * Return email kalau boleh akses, atau null kalau ditolak.
 */
function authorizeRequest_(e) {
  var idToken = e && e.parameter && e.parameter.id_token;
  var email = verifyIdToken_(idToken);
  if (!email || !isEmailAllowed_(email)) return null;
  return email;
}
// ----------------------------------------------------------------

// link_publikasi: link manual per platform, satu baris per platform ("Instagram: https://...").
// Link otomatis tetap dari tab statistik (syncRepliz); yang manual menang di dashboard.
// catatan_review: catatan owner saat meminta revisi pengajuan kontributor.
var COLUMNS = ['id', 'judul', 'tanggal', 'format', 'platform', 'status', 'catatan', 'tanggal_asal', 'drive_folder_url', 'link_publikasi', 'catatan_review'];

// --- ALUR PENGAJUAN KONTRIBUTOR ---
var ST_DIAJUKAN = 'Diajukan', ST_REVISI = 'Perlu revisi';
// field yang boleh diisi/diubah kontributor; status & catatan_review diatur server/owner
var KONTRIB_FIELDS = ['judul', 'tanggal', 'format', 'platform', 'catatan', 'drive_folder_url'];
function aksesDitolak_(pesan) { var e = new Error('Akses ditolak: ' + pesan); e.forbidden = true; return e; }

// --- AUDIT (siapa membuat/mengubah) ---
// Kolom audit diisi SERVER dari email hasil verifikasi id_token, tidak pernah dari isian browser.
// Sengaja dipisah dari COLUMNS supaya tidak bisa ditimpa lewat PATCH.
var AUDIT_COLS = ['dibuat_oleh', 'dibuat_pada', 'diubah_oleh', 'diubah_pada'];
var ALL_COLS = COLUMNS.concat(AUDIT_COLS);
// Tab log: satu baris per aksi (tambah/ubah/hapus), hanya ditambah, tidak pernah diubah oleh script.
function LOG_TAB_() { return cfg_('LOG_TAB') || 'log_aktivitas'; }
var LOG_COLS = ['waktu', 'email', 'aksi', 'id', 'judul', 'perubahan'];
var LOG_MAX_CELL = 45000; // batas sel Sheets 50.000 karakter

function nowStr_() {
  return Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm:ss');
}

/**
 * Sel tanggal → teks. Menerima Date, angka serial Sheets (sel tanpa format tanggal,
 * mis. hasil tulis lewat API), atau teks. Tanpa ini satu sel bertipe angka membuat
 * pengurutan doGet gagal ("localeCompare is not a function") dan seluruh dashboard tidak memuat.
 * withTime: true untuk kolom audit (*_pada).
 */
function cellDateStr_(v, withTime) {
  var fmt = withTime ? 'yyyy-MM-dd HH:mm:ss' : 'yyyy-MM-dd';
  if (v === null || v === undefined || v === '') return '';
  if (v instanceof Date) return Utilities.formatDate(v, Session.getScriptTimeZone(), fmt);
  if (typeof v === 'number' && isFinite(v) && v > 20000 && v < 80000) {
    // serial Sheets: hari sejak 1899-12-30; dibaca sebagai waktu lokal Sheet → format di UTC agar tidak bergeser
    return Utilities.formatDate(new Date(Math.round((v - 25569) * 864e5)), 'UTC', fmt);
  }
  return String(v).trim();
}

var DATE_COLS = ['tanggal', 'tanggal_asal'];

/** Nilai sel → teks untuk dibandingkan/dicatat (tanggal jadi yyyy-MM-dd seperti di dashboard). */
function normVal_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, Session.getScriptTimeZone(), 'yyyy-MM-dd');
  return v === null || v === undefined ? '' : String(v);
}

function logSheet_() {
  var ss = SpreadsheetApp.openById(SHEET_ID_());
  var sh = ss.getSheetByName(LOG_TAB_());
  if (!sh) {
    sh = ss.insertSheet(LOG_TAB_());
    sh.getRange(1, 1, 1, LOG_COLS.length).setValues([LOG_COLS]).setFontWeight('bold');
    sh.setFrozenRows(1);
    sh.getRange('A:F').setNumberFormat('@');   // simpan sebagai teks (waktu tidak dikonversi)
    sh.setColumnWidth(6, 480);
  }
  return sh;
}

/**
 * Catat satu aksi, lalu kirim notifikasi Telegram. Gagal mencatat/mengirim tidak boleh
 * menggagalkan aksi utamanya. notif = { tanggal, lines } untuk isi pesan Telegram.
 */
function writeLog_(email, aksi, id, judul, perubahan, notif) {
  var waktu = nowStr_();
  try {
    var teks = String(perubahan || '');
    if (teks.length > LOG_MAX_CELL) teks = teks.slice(0, LOG_MAX_CELL) + '\n…(dipotong)';
    logSheet_().appendRow([waktu, email || '', aksi, String(id || ''), String(judul || ''), teks]);
  } catch (err) {
    Logger.log('writeLog_ gagal: ' + err);
  }
  try {
    notifyChange_(email, aksi, judul, notif || {}, waktu);
  } catch (err) {
    Logger.log('notifyChange_ gagal: ' + err);
  }
}

/**
 * Baca tab log_aktivitas untuk fitur Audit Konten (GET ?action=audit[&id=<recId>]).
 * Tanpa id → maksimal 500 entri terbaru lintas konten. Dengan id → seluruh riwayat 1 konten.
 */
function readAudit_(idFilter) {
  var sh = SpreadsheetApp.openById(SHEET_ID_()).getSheetByName(LOG_TAB_());
  var targetId = String(idFilter || '').trim();
  var roles = {};
  try {
    var pemilik = ownerEmail_();
    if (pemilik) roles[pemilik] = 'admin';
    Object.keys(PERAN_LIST_).forEach(function (p) {
      emailList_(PERAN_LIST_[p]).forEach(function (e) { if (!roles[e]) roles[e] = p; });
    });
  } catch (err) { Logger.log('readAudit_ roles: ' + err); }
  if (!sh || sh.getLastRow() < 2) return { logs: [], roles: roles, total: 0 };

  var vals = sh.getRange(2, 1, sh.getLastRow() - 1, LOG_COLS.length).getValues();
  var out = [];
  for (var i = 0; i < vals.length; i++) {
    var r = vals[i];
    var rid = String(r[3] || '');
    if (targetId && rid !== targetId) continue;
    var w = r[0] instanceof Date
      ? Utilities.formatDate(r[0], Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm:ss')
      : String(r[0] || '');
    out.push({
      waktu: w,
      email: String(r[1] || ''),
      aksi: String(r[2] || ''),
      id: rid,
      judul: String(r[4] || ''),
      perubahan: String(r[5] || '')
    });
  }
  var total = out.length;
  // Terbaru di atas untuk global; kronologis untuk 1 konten.
  if (!targetId) {
    out.reverse();
    if (out.length > 500) out = out.slice(0, 500);
  }
  return { logs: out, roles: roles, total: total };
}

// --- NOTIFIKASI TELEGRAM PER PERUBAHAN ---
// Script Properties (semua opsional):
//   NOTIFY_CHANGES       'off' untuk mematikan notifikasi perubahan
//   NOTIFY_SKIP_EMAILS   email yang perubahannya TIDAK dikirim (pisah koma).
//                        Kosong = pemilik script (akun yang men-deploy) dilewati.
//   TELEGRAM_CHAT_ID_LOG chat tujuan khusus log; kosong = TELEGRAM_CHAT_ID (sama dengan reminder)
var TG_MAX = 3800; // batas pesan Telegram 4096 karakter
var BULAN_ = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];

function skipEmails_() {
  var raw = cfg_('NOTIFY_SKIP_EMAILS');
  if (!raw) {
    try { raw = Session.getEffectiveUser().getEmail() || ''; } catch (err) { raw = ''; }
  }
  return String(raw).split(',').map(function (s) { return s.trim().toLowerCase(); }).filter(Boolean);
}

/** "2026-12-20" → "20 Des 2026"; "2026-12-12 10:12:09" → "12 Des 2026, 10.12" */
function fmtTgl_(s) {
  var m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?/);
  if (!m) return String(s || '');
  var out = (+m[3]) + ' ' + BULAN_[+m[2] - 1] + ' ' + m[1];
  return m[4] ? out + ', ' + m[4] + '.' + m[5] : out;
}

function notifyChange_(email, aksi, judul, notif, waktu) {
  if (notif && notif.silent) return;
  if (String(cfg_('NOTIFY_CHANGES') || '').toLowerCase() === 'off') return;
  if (!notif.force && email && skipEmails_().indexOf(String(email).toLowerCase()) !== -1) return;

  var head = notif.head || { tambah: '➕ Konten ditambah', ubah: '✏️ Konten diubah', hapus: '🗑️ Konten dihapus' }[aksi] || aksi;
  var msg = [head, '👤 ' + (email || '(tanpa email)'),
             '📌 ' + (judul || '(tanpa judul)') + (notif.tanggal ? ' (' + fmtTgl_(notif.tanggal) + ')' : '')];
  (notif.lines || []).forEach(function (l) {
    l = String(l);
    msg.push('• ' + (l.length > 300 ? l.slice(0, 300) + '…' : l));
  });
  msg.push('🕐 ' + fmtTgl_(waktu) + ' WIT');

  var text = msg.join('\n');
  if (text.length > TG_MAX) text = text.slice(0, TG_MAX) + '\n…(dipotong, lihat tab log_aktivitas)';
  sendTelegram_(text, cfg_('TELEGRAM_CHAT_ID_LOG') || '');
}

// --- NOTIFIKASI KE KONTRIBUTOR + TAUTAN TELEGRAM (SETUP.md §10) ---
var TG_USERS_TAB = 'telegram_users';
var TG_USERS_COLS = ['email', 'chat_id', 'nama', 'ditautkan_pada'];
var LABEL_STATUS_ = {
  'Diajukan': 'Diajukan (menunggu review)', 'Perlu revisi': 'Perlu revisi', 'Draft': 'Belum dikerjakan',
  'Naskah selesai': 'Disetujui — Naskah selesai', 'Desain selesai': 'Disetujui — Desain selesai',
  'Siap posting': 'Disetujui — Siap tayang', 'Terjadwal': 'Terjadwal', 'Posted': 'Sudah tayang'
};
function labelStatus_(s) { return LABEL_STATUS_[s] || s; }
function botUsername_() { return cfg_('TELEGRAM_BOT_USERNAME') || 'bbpomjpr_dash_bot'; }
function dashboardUrl_() { return cfg_('DASHBOARD_URL') || 'https://marcomartinomarch2005.github.io/dashboard_konten_medsos_2026/'; }

function tgUsersSheet_() {
  var ss = SpreadsheetApp.openById(SHEET_ID_());
  var sh = ss.getSheetByName(TG_USERS_TAB);
  if (!sh) {
    sh = ss.insertSheet(TG_USERS_TAB);
    sh.getRange(1, 1, 1, TG_USERS_COLS.length).setValues([TG_USERS_COLS]).setFontWeight('bold');
    sh.setFrozenRows(1);
    sh.getRange('A:D').setNumberFormat('@');
  }
  return sh;
}

/** chat ID Telegram yang tertaut ke email, atau '' kalau belum. */
function chatIdFor_(email) {
  try {
    var e = String(email || '').toLowerCase();
    var sh = SpreadsheetApp.openById(SHEET_ID_()).getSheetByName(TG_USERS_TAB);
    if (!sh || sh.getLastRow() < 2) return '';
    var vals = sh.getRange(2, 1, sh.getLastRow() - 1, 2).getValues();
    for (var i = vals.length - 1; i >= 0; i--) if (String(vals[i][0]).toLowerCase() === e) return String(vals[i][1]);
  } catch (err) { Logger.log('chatIdFor_ gagal: ' + err); }
  return '';
}

function simpanTautan_(email, chatId, nama) {
  var sh = tgUsersSheet_(), e = String(email).toLowerCase();
  var row = [e, String(chatId), String(nama || ''), nowStr_()];
  if (sh.getLastRow() >= 2) {
    var vals = sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues();
    for (var i = 0; i < vals.length; i++) {
      if (String(vals[i][0]).toLowerCase() === e) { sh.getRange(i + 2, 1, 1, 4).setValues([row]); return; }
    }
  }
  sh.appendRow(row);
}

/** Kabari kontributor bahwa status/catatan review pengajuannya berubah. */
function notifyPengaju_(pengaju, judul, tanggal, statusLama, statusBaru, catatanReview) {
  try {
    var chatId = chatIdFor_(pengaju);
    if (!chatId) { Logger.log('notifyPengaju_: ' + pengaju + ' belum menautkan Telegram'); return; }
    var head = statusBaru === ST_REVISI ? '🔁 Konten kamu perlu revisi'
             : statusBaru === '(dihapus)' ? '🗑️ Pengajuan kamu dihapus owner'
             : (statusLama === ST_DIAJUKAN || statusLama === ST_REVISI) && statusBaru !== ST_DIAJUKAN ? '✅ Pengajuan kamu disetujui'
             : '📣 Status konten kamu berubah';
    var msg = [head, '📌 ' + (judul || '(tanpa judul)') + (tanggal ? ' (' + fmtTgl_(tanggal) + ')' : '')];
    if (statusBaru !== '(dihapus)') msg.push('Status: ' + labelStatus_(statusLama) + ' → ' + labelStatus_(statusBaru));
    if (catatanReview && statusBaru === ST_REVISI) {
      msg.push('', '✍️ Catatan reviewer:', String(catatanReview).slice(0, 1500));
      msg.push('', 'Perbaiki di dashboard lalu klik "Ajukan ulang":');
    } else {
      msg.push('', 'Lihat di dashboard:');
    }
    msg.push(dashboardUrl_());
    sendTelegram_(msg.join('\n').slice(0, TG_MAX), chatId);
  } catch (err) {
    Logger.log('notifyPengaju_ gagal: ' + err);
  }
}

/**
 * Buat kode tautan sekali-pakai (berlaku 30 menit) untuk email yang login.
 * Kontributor membuka t.me/<bot>?start=<kode>; Telegram mengirim "/start <kode>" ke bot.
 */
function buatKodeTelegram_(email) {
  var abjad = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', kode = '';
  for (var i = 0; i < 6; i++) kode += abjad.charAt(Math.floor(Math.random() * abjad.length));
  CacheService.getScriptCache().put('tg:' + kode, String(email).toLowerCase(), 1800);
  var bot = botUsername_();
  return { code: kode, bot: bot, link: 'https://t.me/' + bot + '?start=' + kode, telegram: !!chatIdFor_(email) };
}

/**
 * Proses pesan baru ke bot (getUpdates): tautkan "/start KODE" atau "KODE" ke email pemilik kode.
 * Dipanggil dari tombol "Cek tautan" di dashboard; tidak butuh trigger.
 */
function prosesPesanTelegram_() {
  var token = cfg_('TELEGRAM_BOT_TOKEN');
  if (!token) return 0;
  var props = PropertiesService.getScriptProperties();
  var offset = Number(props.getProperty('TG_UPDATE_OFFSET') || 0);
  var res = UrlFetchApp.fetch('https://api.telegram.org/bot' + token + '/getUpdates?timeout=0&allowed_updates=%5B%22message%22%5D'
    + (offset ? '&offset=' + offset : ''), { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) { Logger.log('getUpdates gagal: ' + res.getContentText()); return 0; }
  var updates = (JSON.parse(res.getContentText()).result) || [], cache = CacheService.getScriptCache(), n = 0;
  updates.forEach(function (u) {
    offset = Math.max(offset, u.update_id + 1);
    var m = u.message;
    if (!m || !m.chat || m.chat.type !== 'private' || !m.text) return;
    var t = String(m.text).trim(), cocok = t.match(/^\/start(?:\s+([A-Za-z0-9]{6}))?$/) || t.match(/^([A-Za-z0-9]{6})$/);
    if (!cocok) return;
    var kode = (cocok[1] || '').toUpperCase();
    var nama = [m.from && m.from.first_name, m.from && m.from.last_name].filter(Boolean).join(' ');
    if (!kode) {
      sendTelegram_('Halo! Untuk menerima notifikasi status konten, buka dashboard → "🔔 Hubungkan Telegram", lalu klik link yang muncul.\n' + dashboardUrl_(), String(m.chat.id));
      return;
    }
    var email = cache.get('tg:' + kode);
    if (!email) {
      sendTelegram_('Kode ' + kode + ' tidak valid atau sudah kedaluwarsa (30 menit). Buat kode baru di dashboard → "🔔 Hubungkan Telegram".', String(m.chat.id));
      return;
    }
    simpanTautan_(email, m.chat.id, nama);
    cache.remove('tg:' + kode);
    sendTelegram_('✅ Telegram tertaut dengan ' + email + '.\nKamu akan menerima notifikasi setiap status konten yang kamu ajukan berubah.', String(m.chat.id));
    n++;
  });
  props.setProperty('TG_UPDATE_OFFSET', String(offset));
  return n;
}

function cekTautanTelegram_(email) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { prosesPesanTelegram_(); } finally { lock.releaseLock(); }
  return { telegram: !!chatIdFor_(email), bot: botUsername_() };
}
// ----------------------------------------------------------------

var headerChecked_ = false;
function getSheet_() {
  var ss = SpreadsheetApp.openById(SHEET_ID_());
  var sheet = ss.getSheetByName(SHEET_TAB_());
  if (!sheet) throw new Error('Sheet tab "' + SHEET_TAB_() + '" tidak ditemukan.');
  if (!headerChecked_) { ensureColumns_(sheet); headerChecked_ = true; }
  return sheet;
}

/** Tambahkan header kolom yang belum ada (mis. link_publikasi) di ujung kanan, tanpa menggeser kolom lama. */
function ensureColumns_(sheet) {
  var lastCol = Math.max(sheet.getLastColumn(), 1);
  var header = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(String);
  var missing = ALL_COLS.filter(function (c) { return header.indexOf(c) === -1; });
  if (missing.length) sheet.getRange(1, lastCol + 1, 1, missing.length).setValues([missing]);
}

function headerIndex_(sheet) {
  var header = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  var colIdx = {}, width = 0;
  header.forEach(function (h, i) { colIdx[h] = i; });
  // lebar = sampai kolom COLUMNS/AUDIT_COLS paling kanan, supaya kolom lain di kanannya (mis. rumus) tidak ikut ditimpa
  ALL_COLS.forEach(function (c) { if (colIdx[c] !== undefined) width = Math.max(width, colIdx[c] + 1); });
  return { width: width, colIdx: colIdx };
}

function readAllRows_() {
  var sheet = getSheet_();
  var values = sheet.getDataRange().getValues();
  if (values.length < 2) return [];
  var header = values[0];
  var colIdx = {};
  header.forEach(function (h, i) { colIdx[h] = i; });

  var rows = [];
  for (var r = 1; r < values.length; r++) {
    var row = values[r];
    if (!row[colIdx['id']]) continue; // skip baris kosong
    var fields = {};
    COLUMNS.forEach(function (c) {
      if (c === 'id') return;
      var v = row[colIdx[c]];
      if (DATE_COLS.indexOf(c) >= 0) {
        // tanggal/tanggal_asal selalu teks YYYY-MM-DD, apa pun tipe selnya (Date, angka serial, teks)
        v = cellDateStr_(v, false);
      } else if (v instanceof Date) {
        v = Utilities.formatDate(v, Session.getScriptTimeZone(), 'yyyy-MM-dd');
      }
      fields[c] = v === null || v === undefined ? '' : v;
    });
    // kolom audit (read-only bagi dashboard); *_pada ditampilkan lengkap dengan jam
    AUDIT_COLS.forEach(function (c) {
      if (colIdx[c] === undefined) return;
      var v = row[colIdx[c]];
      fields[c] = /_pada$/.test(c) ? cellDateStr_(v, true) : (v === null || v === undefined ? '' : String(v));
    });
    rows.push({ id: String(row[colIdx['id']]), fields: fields, _row: r + 1 });
  }
  return rows;
}

function findRowIndexById_(id) {
  var sheet = getSheet_();
  var ids = sheet.getRange(2, 1, Math.max(sheet.getLastRow() - 1, 0), 1).getValues();
  for (var i = 0; i < ids.length; i++) {
    if (String(ids[i][0]) === String(id)) return i + 2; // baris sheet (1-indexed, +header)
  }
  return -1;
}

/**
 * GET — list semua record, selalu urut tanggal ascending.
 * Query params (opsional, sisa dari kontrak lama, boleh diabaikan): sort[...], offset
 */
function doGet(e) {
  try {
    var email = authorizeRequest_(e);
    if (!email) return jsonOutput_({ error: 'unauthorized' });
    var role = roleOf_(email);
    var action = e.parameter && e.parameter.action;

    if (action === 'agenda') return jsonOutput_(readAgenda_(String(e.parameter.bulan || ''), role));
    if (action === 'stats') return jsonOutput_(readStats_(email));  // kontributor: hanya kontennya sendiri
    if (action === 'users') {
      if (!isAdmin_(email)) return jsonOutput_({ error: 'Akses ditolak: hanya admin yang bisa mengelola pengguna.' });
      return jsonOutput_(daftarPengguna_());
    }
    if (action === 'audit') {
      if (role === 'kontributor') return jsonOutput_({ error: 'Akses ditolak: audit log hanya untuk admin, editor, dan viewer.' });
      return jsonOutput_(readAudit_(e.parameter && e.parameter.id));
    }
    if (action === 'tg_code')  return jsonOutput_(buatKodeTelegram_(email));
    if (action === 'tg_check') return jsonOutput_(cekTautanTelegram_(email));
    if (action === 'feed' || action === 'thumb') {
      // Mode Feed di tab Kalender: baca-saja cover/slide 1/caption dari folder konten (lihat FEED PREVIEW di bawah).
      if (role === 'kontributor') return jsonOutput_({ error: 'Akses ditolak: mode Feed hanya untuk admin, editor, dan viewer.' });
      var bulan = String(e.parameter.bulan || '');
      if (action === 'feed') return jsonOutput_(readFeed_(bulan, e.parameter.refresh === '1'));
      return jsonOutput_(readThumb_(bulan, String(e.parameter.file || '')));
    }

    var rows = readAllRows_();
    if (role === 'kontributor') {
      // kontributor hanya menerima pengajuannya sendiri (difilter di server, bukan disembunyikan di browser)
      var me = email.toLowerCase();
      rows = rows.filter(function (r) { return String(r.fields.dibuat_oleh || '').toLowerCase() === me; });
    }
    rows.sort(function (a, b) {
      return String(a.fields.tanggal || '').localeCompare(String(b.fields.tanggal || ''));
    });
    var records = rows.map(function (r) { return { id: r.id, fields: r.fields }; });
    return jsonOutput_({
      records: records, offset: '',
      me: { email: email, role: role, admin: isAdmin_(email), peran: peranOf_(email), telegram: !!chatIdFor_(email), bot: botUsername_() }
    });
  } catch (err) {
    return jsonOutput_({ error: String(err.message || err) });
  }
}

/**
 * POST — create / update (PATCH) / delete, method dikirim via field "_method" di body.
 * id dikirim via query string (?id=...) untuk PATCH/DELETE, sesuai kontrak proxy lama.
 */
function doPost(e) {
  try {
    var email = authorizeRequest_(e);
    if (!email) return jsonOutput_({ error: 'unauthorized' });
    var payload = JSON.parse(e.postData.contents);
    var method = (payload._method || 'POST').toUpperCase();
    var id = (e.parameter && e.parameter.id) || payload.id || '';
    var fields = payload.fields || {};

    // Arsip Repliz mengunduh media cukup lama: jalan di luar kunci umum, mengunci sendiri bagian yang perlu.
    if (method === 'ARSIP') {
      if (roleOf_(email) !== 'penuh') throw aksesDitolak_('hanya admin dan editor yang bisa mengarsipkan konten.');
      if (!id) return jsonOutput_({ error: 'Missing id untuk arsip' });
      return jsonOutput_(arsipRepliz_(id, payload.links || {}, email));
    }

    // Kunci supaya dua editor yang menyimpan bersamaan tidak saling geser nomor baris / log.
    var lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try {
      var role = roleOf_(email);
      if (method === 'USER') return jsonOutput_(kelolaPengguna_(email, payload));
      if (role === 'viewer') throw aksesDitolak_('akun viewer hanya bisa melihat, tidak bisa mengubah data.');
      if (method === 'AGENDA') return jsonOutput_(writeAgenda_(payload, email, role));
      if (method === 'POST') {
        return jsonOutput_(createRecord_(fields, email, role));
      } else if (method === 'UPLOAD') {
        if (!id) return jsonOutput_({ error: 'Missing id untuk upload file' });
        return jsonOutput_(uploadFile_(id, payload, email, role));
      } else if (method === 'PATCH') {
        if (!id) return jsonOutput_({ error: 'Missing id untuk update' });
        return jsonOutput_(updateRecord_(id, fields, email, role));
      } else if (method === 'DELETE') {
        if (!id) return jsonOutput_({ error: 'Missing id untuk delete' });
        if (role === 'kontributor') throw aksesDitolak_('kontributor tidak bisa menghapus konten. Minta owner menghapusnya.');
        deleteRecord_(id, email);
        return jsonOutput_({ deleted: true, id: id });
      }
      return jsonOutput_({ error: 'Unknown method: ' + method });
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    return jsonOutput_({ error: String(err.message || err) });
  }
}

/** Isian kontributor: hanya field naskah yang diizinkan; status & catatan_review diatur server. */
function saringKontributor_(fields) {
  var out = {};
  KONTRIB_FIELDS.forEach(function (k) { if (fields[k] !== undefined) out[k] = fields[k]; });
  return out;
}

// --- UPLOAD FILE LANGSUNG KONTRIBUTOR (hybrid: upload maks 25 MB/file + link Drive cadangan) ---
var UPLOAD_MAX_BYTES_ = 25 * 1024 * 1024;
var UPLOAD_SUBFOLDERS_ = { konten: '01_KONTEN', narasi: '02_NARASI_LAPORAN' };

function uploadBaseFolder_() {
  var props = PropertiesService.getScriptProperties();
  var fid = String(props.getProperty('UPLOAD_FOLDER_ID') || '').trim();
  if (fid) {
    try { return DriveApp.getFolderById(fid); } catch (err) { Logger.log('UPLOAD_FOLDER_ID tidak valid: ' + err); }
  }
  var iter = DriveApp.getFoldersByName('Pengajuan Kontributor BBPOM');
  var folder = iter.hasNext() ? iter.next() : DriveApp.createFolder('Pengajuan Kontributor BBPOM');
  props.setProperty('UPLOAD_FOLDER_ID', folder.getId());
  return folder;
}

function driveFolderIdDari_(url) {
  var m = String(url || '').match(/\/folders\/([a-zA-Z0-9_-]{10,})/);
  return m ? m[1] : '';
}

function amanNama_(s, max) {
  var out = String(s || '').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim();
  return max ? out.slice(0, max) : out;
}

function subfolder_(parent, name) {
  var it = parent.getFoldersByName(name);
  return it.hasNext() ? it.next() : parent.createFolder(name);
}

/**
 * Terima 1 file base64 dari form kontributor, simpan ke Drive owner:
 *   <UPLOAD_FOLDER_ID>/<tanggal>_<judul>_<id8>/<01_KONTEN|02_NARASI_LAPORAN>/<nama_file>
 * lalu tautkan URL folder induk pengajuan ke kolom drive_folder_url.
 */
function uploadFile_(id, payload, email, role) {
  var sheet = getSheet_();
  var rowIdx = findRowIndexById_(id);
  if (rowIdx === -1) throw new Error('Record ' + id + ' tidak ditemukan');

  var h = headerIndex_(sheet), colIdx = h.colIdx;
  var current = sheet.getRange(rowIdx, 1, 1, h.width).getValues()[0];
  var statusLama = normVal_(current[colIdx['status']]);
  var pengaju = colIdx['dibuat_oleh'] !== undefined ? normVal_(current[colIdx['dibuat_oleh']]).toLowerCase() : '';
  var judul = normVal_(current[colIdx['judul']]) || 'Pengajuan tanpa judul';
  var tanggal = normVal_(current[colIdx['tanggal']]);
  var driveUrlLama = colIdx['drive_folder_url'] !== undefined ? normVal_(current[colIdx['drive_folder_url']]) : '';

  if (role === 'kontributor') {
    if (pengaju !== String(email).toLowerCase()) throw aksesDitolak_('konten ini bukan pengajuanmu.');
    if (statusLama !== ST_DIAJUKAN && statusLama !== ST_REVISI) {
      throw aksesDitolak_('konten sudah diproses owner (status "' + statusLama + '"), tidak bisa unggah file lagi.');
    }
  }

  var nama = amanNama_(payload.name || 'file', 140) || 'file';
  var mime = String(payload.mimeType || 'application/octet-stream');
  var b64 = String(payload.data || '');
  if (!b64) throw new Error('Data file kosong: ' + nama);
  var kat = UPLOAD_SUBFOLDERS_[payload.kategori] ? payload.kategori : 'konten';
  var subNama = UPLOAD_SUBFOLDERS_[kat];

  var bytes = Utilities.base64Decode(b64);
  if (bytes.length > UPLOAD_MAX_BYTES_) {
    throw new Error('Ukuran file "' + nama + '" melebihi batas 25 MB. Gunakan link Google Drive untuk file besar.');
  }

  var base = uploadBaseFolder_();
  var folder = null;
  var existingId = driveFolderIdDari_(driveUrlLama);
  if (existingId) {
    try { folder = DriveApp.getFolderById(existingId); } catch (err) { folder = null; }
  }
  if (!folder) {
    var tglLabel = tanggal || Utilities.formatDate(new Date(), TZ_WIT, 'yyyy-MM-dd');
    var namaFolder = amanNama_(tglLabel + '_' + judul, 60) + '_' + String(id).slice(0, 8);
    folder = subfolder_(base, namaFolder);
  }
  var target = subfolder_(folder, subNama);
  var file = target.createFile(Utilities.newBlob(bytes, mime, nama));
  var folderUrl = folder.getUrl();

  if (driveUrlLama !== folderUrl && colIdx['drive_folder_url'] !== undefined) {
    current[colIdx['drive_folder_url']] = folderUrl;
    if (colIdx['diubah_oleh'] !== undefined) current[colIdx['diubah_oleh']] = email || '';
    if (colIdx['diubah_pada'] !== undefined) current[colIdx['diubah_pada']] = nowStr_();
    sheet.getRange(rowIdx, 1, 1, h.width).setValues([current]);
  }

  writeLog_(email, 'unggah file', id, judul, subNama + '/' + nama + ' (' + Math.round(bytes.length / 1024) + ' KB)', {
    silent: true
  });
  return { id: id, drive_folder_url: folderUrl, file: { id: file.getId(), name: file.getName(), url: file.getUrl(), kategori: kat, size: bytes.length } };
}

function createRecord_(fields, email, role) {
  var kontrib = role === 'kontributor';
  if (kontrib) {
    fields = saringKontributor_(fields);
    fields.status = ST_DIAJUKAN;          // pengajuan kontributor selalu menunggu review owner
    // judul, tanggal, format, dan platform opsional untuk kontributor
    if (!normVal_(fields.judul)) fields.judul = 'Pengajuan tanpa judul';
  }
  var sheet = getSheet_();
  var id = Utilities.getUuid();
  var h = headerIndex_(sheet);   // ikuti urutan header di sheet, bukan urutan COLUMNS
  var waktu = nowStr_();
  var row = [];
  for (var i = 0; i < h.width; i++) row.push('');
  COLUMNS.forEach(function (c) {
    if (h.colIdx[c] === undefined) return;
    row[h.colIdx[c]] = c === 'id' ? id : (fields[c] !== undefined ? fields[c] : '');
  });
  var audit = { dibuat_oleh: email || '', dibuat_pada: waktu, diubah_oleh: email || '', diubah_pada: waktu };
  AUDIT_COLS.forEach(function (c) { if (h.colIdx[c] !== undefined) row[h.colIdx[c]] = audit[c]; });
  sheet.appendRow(row);

  var isi = COLUMNS.filter(function (c) { return c !== 'id' && normVal_(fields[c]) !== ''; })
    .map(function (c) { return c + ': ' + normVal_(fields[c]); });
  var ringkas = ['format', 'platform', 'status'].filter(function (c) { return normVal_(fields[c]) !== ''; })
    .map(function (c) { return c + ': ' + normVal_(fields[c]); });
  if (kontrib && normVal_(fields.drive_folder_url)) ringkas.push('link: ' + normVal_(fields.drive_folder_url));
  writeLog_(email, 'tambah', id, fields.judul, isi.join('\n'), {
    tanggal: normVal_(fields.tanggal), lines: ringkas,
    head: kontrib ? '📥 Pengajuan baru — menunggu review' : ''
  });

  var out = {};
  Object.keys(fields).forEach(function (k) { out[k] = fields[k]; });
  Object.keys(audit).forEach(function (k) { out[k] = audit[k]; });
  return { id: id, fields: out };
}

function updateRecord_(id, fields, email, role) {
  var sheet = getSheet_();
  var rowIdx = findRowIndexById_(id);
  if (rowIdx === -1) throw new Error('Record ' + id + ' tidak ditemukan');

  var h = headerIndex_(sheet), colIdx = h.colIdx;
  var current = sheet.getRange(rowIdx, 1, 1, h.width).getValues()[0];
  var judulLama = normVal_(current[colIdx['judul']]);
  var statusLama = normVal_(current[colIdx['status']]);
  var reviewLama = colIdx['catatan_review'] !== undefined ? normVal_(current[colIdx['catatan_review']]) : '';
  var pengaju = colIdx['dibuat_oleh'] !== undefined ? normVal_(current[colIdx['dibuat_oleh']]).toLowerCase() : '';
  var ajukanUlang = false;

  if (role === 'kontributor') {
    // hanya pengajuan milik sendiri, dan hanya selama menunggu review / perlu revisi
    if (pengaju !== String(email).toLowerCase()) throw aksesDitolak_('konten ini bukan pengajuanmu.');
    if (statusLama !== ST_DIAJUKAN && statusLama !== ST_REVISI) {
      throw aksesDitolak_('konten sudah diproses owner (status "' + statusLama + '"), tidak bisa diubah lagi.');
    }
    fields = saringKontributor_(fields);
    if (statusLama === ST_REVISI) { fields.status = ST_DIAJUKAN; ajukanUlang = true; }  // simpan = ajukan ulang
  }

  // Dashboard selalu mengirim semua isian form; catat hanya yang benar-benar berubah.
  var diff = [], diffMsg = [];
  Object.keys(fields).forEach(function (key) {
    if (key === 'id' || COLUMNS.indexOf(key) === -1 || colIdx[key] === undefined) return; // abaikan kolom tak dikenal (mis. field lama Airtable) & kolom audit
    var lama = normVal_(current[colIdx[key]]), baru = normVal_(fields[key]);
    if (lama === baru) return;
    diff.push(key + ': "' + lama + '" → "' + baru + '"');
    diffMsg.push(key + ': ' + (lama || '(kosong)') + ' → ' + (baru || '(kosong)'));
    current[colIdx[key]] = fields[key];
  });

  if (diff.length) {
    if (colIdx['diubah_oleh'] !== undefined) current[colIdx['diubah_oleh']] = email || '';
    if (colIdx['diubah_pada'] !== undefined) current[colIdx['diubah_pada']] = nowStr_();
    sheet.getRange(rowIdx, 1, 1, h.width).setValues([current]);
    var judulBaru = normVal_(current[colIdx['judul']]) || judulLama;
    var tglBaru = normVal_(current[colIdx['tanggal']]);
    writeLog_(email, 'ubah', id, judulBaru, diff.join('\n'),
              { tanggal: tglBaru, lines: diffMsg, head: ajukanUlang ? '🔁 Revisi diajukan ulang — menunggu review' : '' });

    // Kabari kontributor pengaju kalau status / catatan review kontennya diubah orang lain.
    var statusBaru = normVal_(current[colIdx['status']]);
    var reviewBaru = colIdx['catatan_review'] !== undefined ? normVal_(current[colIdx['catatan_review']]) : '';
    if (pengaju && pengaju !== String(email).toLowerCase() && isKontributor_(pengaju)
        && (statusBaru !== statusLama || reviewBaru !== reviewLama)) {
      notifyPengaju_(pengaju, judulBaru, tglBaru, statusLama, statusBaru, reviewBaru);
    }
  }

  var merged = {};
  ALL_COLS.forEach(function (c) { if (c !== 'id' && colIdx[c] !== undefined) merged[c] = current[colIdx[c]]; });
  AUDIT_COLS.forEach(function (c) { if (merged[c] instanceof Date) merged[c] = Utilities.formatDate(merged[c], Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm:ss'); });
  return { id: id, fields: merged, changed: diff.length };
}

function deleteRecord_(id, email) {
  var sheet = getSheet_();
  var rowIdx = findRowIndexById_(id);
  if (rowIdx === -1) throw new Error('Record ' + id + ' tidak ditemukan');

  // Simpan isi lengkap baris di log sebelum dihapus, supaya bisa dipulihkan manual.
  var h = headerIndex_(sheet), colIdx = h.colIdx;
  var current = sheet.getRange(rowIdx, 1, 1, h.width).getValues()[0];
  var snap = {};
  ALL_COLS.forEach(function (c) { if (colIdx[c] !== undefined) snap[c] = normVal_(current[colIdx[c]]); });

  sheet.deleteRow(rowIdx);
  writeLog_(email, 'hapus', id, snap.judul, 'isi sebelum dihapus: ' + JSON.stringify(snap), {
    tanggal: snap.tanggal,
    lines: ['format', 'platform', 'status'].filter(function (c) { return snap[c]; })
      .map(function (c) { return c + ': ' + snap[c]; })
      .concat(['Isi lengkap tersimpan di tab log_aktivitas.'])
  });
  var pengaju = String(snap.dibuat_oleh || '').toLowerCase();
  if (pengaju && pengaju !== String(email).toLowerCase() && isKontributor_(pengaju)) {
    notifyPengaju_(pengaju, snap.judul, snap.tanggal, snap.status, '(dihapus)', '');
  }
}

function jsonOutput_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

// ══════════════════════════════════════════════════════════════
// REMINDER TELEGRAM — pengganti cron Hermes (lihat SETUP.md untuk trigger)
// ══════════════════════════════════════════════════════════════

function sendTelegram_(text, chatIdOverride) {
  var token  = cfg_('TELEGRAM_BOT_TOKEN');
  var chatId = chatIdOverride || cfg_('TELEGRAM_CHAT_ID');
  if (!token || !chatId) {
    Logger.log('TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID belum diset di Script Properties.');
    return;
  }
  UrlFetchApp.fetch('https://api.telegram.org/bot' + token + '/sendMessage', {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify({ chat_id: chatId, text: text }),
    muteHttpExceptions: true
  });
}

function statusIcon_(status) {
  return { 'Diajukan': '📥', 'Perlu revisi': '🔁', 'Draft': '⚠️', 'Naskah selesai': '📝', 'Desain selesai': '🎨', 'Siap posting': '✅', 'Terjadwal': '📅', 'Posted': '✅' }[status] || '•';
}

/** Trigger mingguan: Minggu 20:00 — deadline minggu ini + yang belum dikerjakan */
function reminderMingguan() {
  var rows = readAllRows_();
  var today = new Date();
  var in7 = new Date(today.getTime() + 7 * 24 * 60 * 60 * 1000);
  var todayStr = Utilities.formatDate(today, Session.getScriptTimeZone(), 'yyyy-MM-dd');
  var in7Str = Utilities.formatDate(in7, Session.getScriptTimeZone(), 'yyyy-MM-dd');

  var counts = { Draft: 0, 'Naskah selesai': 0, 'Desain selesai': 0, 'Siap posting': 0, 'Terjadwal': 0, Posted: 0, overdue: 0 };
  var upcoming = [];
  rows.forEach(function (r) {
    var f = r.fields;
    if (counts[f.status] !== undefined) counts[f.status]++;
    if (f.status !== 'Posted' && f.tanggal && f.tanggal < todayStr) counts.overdue++;
    if (f.tanggal >= todayStr && f.tanggal <= in7Str && f.status !== 'Posted') {
      upcoming.push(f.tanggal + ' — ' + f.judul + ' (' + f.status + ')');
    }
  });

  var msg = '📋 STATUS KONTEN MINGGU INI @bpom.jayapura\n\n' +
    '✅ Sudah tayang: ' + counts.Posted + '\n' +
    '📝 Naskah selesai: ' + counts['Naskah selesai'] + '\n' +
    '📅 Terjadwal: ' + counts['Terjadwal'] + '\n' +
    '⚠️ Belum dikerjakan: ' + counts.Draft + '\n' +
    '🔴 Terlambat: ' + counts.overdue + '\n\n' +
    'Deadline minggu ini:\n' +
    (upcoming.length ? upcoming.map(function (u) { return '• ' + u; }).join('\n') : '• (tidak ada)');

  sendTelegram_(msg);
}

/** Trigger mingguan: Jumat 15:00 — ringkasan progres minggu berjalan */
function laporanMingguan() {
  var rows = readAllRows_();
  var counts = { Draft: 0, 'Naskah selesai': 0, 'Desain selesai': 0, 'Siap posting': 0, 'Terjadwal': 0, Posted: 0 };
  rows.forEach(function (r) {
    var s = r.fields.status;
    if (counts[s] !== undefined) counts[s]++;
  });

  var msg = '📊 WEEKLY REPORT KONTEN @bpom.jayapura\n\n' +
    'Total konten terjadwal: ' + rows.length + '\n' +
    '✅ Sudah tayang: ' + counts.Posted + '\n' +
    '📝 Naskah selesai: ' + counts['Naskah selesai'] + '\n' +
    '🎨 Desain selesai: ' + counts['Desain selesai'] + '\n' +
    '📦 Siap posting: ' + counts['Siap posting'] + '\n' +
    '📅 Terjadwal: ' + counts['Terjadwal'] + '\n' +
    '⚠️ Belum dikerjakan: ' + counts.Draft;

  sendTelegram_(msg);
}

// ══════════════════════════════════════════════════════════════
// STATISTIK REPLIZ — sinkron harian ke Sheets untuk tab "Statistik" dashboard
// Lihat SETUP.md bagian 7. Script Properties:
//   REPLIZ_ACCESS_KEY, REPLIZ_SECRET_KEY  (wajib; Repliz → Settings → Public API)
//   REPLIZ_ACCOUNT_IDS  (opsional, dipisah koma; default: akun bernama "POM di Jayapura")
//   STATS_DAYS          (opsional, default 45: rentang hari postingan yang diperbarui)
// Daftar & statistik konten Repliz butuh paket Gold; statistik akun cukup Standard.
// ══════════════════════════════════════════════════════════════

var REPLIZ_BASE = 'https://api.repliz.com/public';
var TZ_WIT = 'Asia/Jayapura';
var STAT_TAB = 'statistik', STAT_AKUN_TAB = 'statistik_akun', STAT_HARIAN_TAB = 'statistik_harian';
var STAT_COLS = ['content_id', 'platform', 'account_id', 'tanggal', 'waktu', 'url', 'teks', 'jenis',
  'views', 'reach', 'like', 'comment', 'share', 'saved', 'interaksi', 'avg_watch', 'skip_rate', 'full_watch',
  'retensi', 'kode', 'kode_manual', 'status_data', 'diperbarui'];
var AKUN_COLS = ['tanggal', 'platform', 'account_id', 'nama', 'pengikut', 'reach_30', 'views_30', 'interaksi_30', 'follow_bersih_30', 'catatan'];
var HARIAN_COLS = ['tanggal', 'platform', 'reach', 'views'];

function replizHeaders_() {
  var ak = cfg_('REPLIZ_ACCESS_KEY'), sk = cfg_('REPLIZ_SECRET_KEY');
  if (!ak || !sk) throw new Error('REPLIZ_ACCESS_KEY / REPLIZ_SECRET_KEY belum diisi di Script Properties.');
  return { Authorization: 'Basic ' + Utilities.base64Encode(ak + ':' + sk), Accept: 'application/json' };
}
function replizGet_(path) {
  var res = UrlFetchApp.fetch(REPLIZ_BASE + path, { headers: replizHeaders_(), muteHttpExceptions: true });
  var code = res.getResponseCode(), body = {};
  try { body = JSON.parse(res.getContentText() || '{}'); } catch (err) { body = {}; }
  return { code: code, body: body };
}
function num_(v) { var n = Number(v); return isFinite(n) ? n : 0; }
function witDate_(iso) { return Utilities.formatDate(new Date(iso), TZ_WIT, 'yyyy-MM-dd'); }

function statSheet_(name, cols) {
  var ss = SpreadsheetApp.openById(SHEET_ID_());
  var sh = ss.getSheetByName(name);
  if (!sh) { sh = ss.insertSheet(name); sh.getRange(1, 1, 1, cols.length).setValues([cols]); sh.setFrozenRows(1); }
  return sh;
}
function readTab_(name, cols) {
  var sh = statSheet_(name, cols), v = sh.getDataRange().getValues();
  if (v.length < 2) return [];
  var head = v[0];
  return v.slice(1).filter(function (r) { return r.join('') !== ''; }).map(function (r) {
    var o = {};
    head.forEach(function (h, i) {
      var x = r[i];
      if (x instanceof Date) x = Utilities.formatDate(x, TZ_WIT, (h === 'diperbarui' || h === 'waktu') ? "yyyy-MM-dd'T'HH:mm:ss" : 'yyyy-MM-dd');
      o[h] = x;
    });
    return o;
  });
}
function writeTab_(name, cols, objs) {
  var sh = statSheet_(name, cols);
  sh.getRange(1, 1, 1, cols.length).setValues([cols]);
  if (sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, Math.max(sh.getLastColumn(), cols.length)).clearContent();
  if (!objs.length) return;
  var rows = objs.map(function (o) { return cols.map(function (c) { return (o[c] === undefined || o[c] === null) ? '' : o[c]; }); });
  var rng = sh.getRange(2, 1, rows.length, cols.length);
  rng.setNumberFormat('@');                       // simpan apa adanya (tanggal tetap teks yyyy-MM-dd)
  rng.setValues(rows);
}

// --- Normalisasi respons Repliz per platform (bentuk respons dicek 1 Des 2026) ---
function normPost_(platform, s) {
  s = s || {};
  var ins = s.insight || {}, vid = ins.video || {};
  var o = {
    views: num_(s.views || ins.views), reach: num_(s.reach || ins.reach),
    like: num_(s.like), comment: num_(s.comment), share: num_(s.share),
    saved: num_(s.saved || s.favourite), jenis: s.mediaProductType || '',
    avg_watch: num_(s.averageWatchTime || s.averageWatched || vid.averageWatchTime || ins.averageViewDuration),
    skip_rate: num_(s.skipRate), full_watch: num_(s.fullWatchedRate), retensi: ''
  };
  if (platform === 'facebook' && !s.like && ins.reaction) o.like = num_(ins.reaction);
  var ret = s.retention || vid.retention;
  if (ret && ret.length) {
    var pts = ret.map(function (r) { return [num_(r.second), Math.round(num_(r.percentage) * 1000) / 1000]; })
      .sort(function (a, b) { return a[0] - b[0]; }).slice(0, 90);
    o.retensi = JSON.stringify(pts);
  }
  o.interaksi = o.like + o.comment + o.share + o.saved;
  return o;
}
function normAkun_(platform, s) {
  s = s || {};
  var sm = s.summary || {};
  var o = { pengikut: num_(s.followersCount || s.subscribersCount), reach_30: 0, views_30: 0, interaksi_30: 0, follow_bersih_30: '', catatan: '' };
  if (platform === 'instagram') {
    o.reach_30 = num_(s.reach); o.views_30 = num_(s.views); o.interaksi_30 = num_(s.totalInteractions);
    if (s.newFollows !== undefined) o.follow_bersih_30 = num_(s.newFollows) - num_(s.unfollows);
  } else if (platform === 'facebook') {
    o.reach_30 = num_(sm.reach); o.views_30 = num_(sm.views); o.interaksi_30 = num_(sm.engagement);
    if (sm.reach || sm.views) o.follow_bersih_30 = num_(sm.newFollows) - num_(sm.unfollows);
    else o.catatan = 'Insight Facebook kosong: sambung ulang Page di Repliz (izin read_insights).';
  } else if (platform === 'tiktok') {
    var ms = s.metrics || [];
    ms.forEach(function (m) { o.views_30 += num_(m.videoViews); o.interaksi_30 += num_(m.likes) + num_(m.comments) + num_(m.shares); });
    var urut = ms.filter(function (m) { return num_(m.followersCount) > 0; })   // hari tanpa data bernilai 0
      .sort(function (a, b) { return String(a.date).localeCompare(String(b.date)); });
    if (urut.length > 1) o.follow_bersih_30 = num_(urut[urut.length - 1].followersCount) - num_(urut[0].followersCount);
  } else if (platform === 'youtube') {
    o.views_30 = num_(sm.views); o.interaksi_30 = num_(sm.likes) + num_(sm.comments) + num_(sm.shares);
    if (sm.subscribersGained !== undefined) o.follow_bersih_30 = num_(sm.subscribersGained) - num_(sm.subscribersLost);
  }
  return o;
}
function harian_(platform, s) {
  return (s.metrics || []).map(function (m) {
    var d = String(m.date || '').slice(0, 10);
    if (/T\d{2}:/.test(String(m.date))) d = witDate_(String(m.date).replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
    return { tanggal: d, platform: platform, reach: num_(m.reach), views: num_(m.views || m.videoViews) };
  }).filter(function (r) { return /^\d{4}-\d{2}-\d{2}$/.test(r.tanggal); });
}

// --- Pencocokan postingan ↔ baris kalender (kode K-JPR) ---
// Urutan: (1) kode_manual di tab statistik selalu menang; (2) URL postingan sama dengan salah satu
// link di kolom link_publikasi baris kalender (tanpa syarat tanggal/caption); (3) tebakan caption:
// platform cocok, tayang di tanggal rencana atau H+1, dan judul kalender berbagi kata dengan caption.
var STOP_ = ' yang dan untuk dengan dari pada atau sudah belum kalau bukan dulu juga tidak tema kamu kita kitorang lebih saat ini itu ';
function kata_(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/)
    .filter(function (w) { return w.length >= 4 && STOP_.indexOf(' ' + w + ' ') === -1; });
}
function kodeDari_(row) {
  var re = /K-JPR-\d{4}-\d{2}-M?\d+/;
  var m = String(row.id).match(re) || String(row.fields.catatan || '').match(re);
  if (m) return m[0];
  // Pengajuan kontributor biasanya belum punya kode K-JPR: pakai kode cadangan dari id baris
  // supaya postingannya tetap tercocokkan dan muncul di statistik kontributor (SETUP.md §10.5).
  // index.html kodeOf() memakai rumus yang sama.
  var oleh = row.fields.dibuat_oleh;
  return oleh && isKontributor_(oleh) ? 'U-' + String(row.id).slice(0, 8) : '';
}
var PF_NAMA_ = { instagram: 'instagram', facebook: 'facebook', tiktok: 'tiktok', youtube: 'youtube' };
/** Link per platform dari kolom link_publikasi ("Instagram: https://..." satu baris per platform). */
function linkPublikasi_(f) {
  var links = {};
  String((f && f.link_publikasi) || '').split(/\r?\n/).forEach(function (line) {
    var j = line.indexOf(':'); if (j < 1) return;
    var k = PF_NAMA_[line.slice(0, j).trim().toLowerCase()], u = line.slice(j + 1).trim();
    if (k && /^https?:\/\//i.test(u)) links[k] = u;
  });
  return links;
}
function cocokkan_(posts, rows) {
  // (2) cocok pasti lewat URL: kunci URL (ig:/fb:/tt:/yt:) → kode baris kalender
  var lewatLink = {};
  rows.forEach(function (r) {
    var kode = kodeDari_(r);
    if (!kode) return;
    var links = linkPublikasi_(r.fields);
    Object.keys(links).forEach(function (pf) {
      var kunci = kunciUrl_(pf, links[pf]);
      if (kunci && !lewatLink[kunci]) lewatLink[kunci] = kode;
    });
  });
  var kandidat = [];
  rows.forEach(function (r) {
    var kode = kodeDari_(r), f = r.fields;
    if (!kode || !f.tanggal) return;
    var pfs = String(f.platform || '').toLowerCase();
    var kj = kata_(f.judul);
    posts.forEach(function (p, i) {
      if (pfs.indexOf(p.platform) === -1) return;
      var selisih = Math.round((new Date(p.tanggal + 'T00:00:00Z') - new Date(f.tanggal + 'T00:00:00Z')) / 864e5);
      if (selisih < 0 || selisih > 1) return;
      var kt = ' ' + kata_(p.teks).join(' ') + ' ';
      var skor = kj.filter(function (w) { return kt.indexOf(' ' + w + ' ') !== -1; }).length;
      var sehari = posts.filter(function (q) { return q.platform === p.platform && q.tanggal === f.tanggal; }).length;
      if (skor >= 2 || (skor >= 1 && selisih === 0 && sehari === 1)) kandidat.push({ i: i, kode: kode, skor: skor - selisih * 0.5 });
    });
  });
  kandidat.sort(function (a, b) { return b.skor - a.skor; });
  // Satu postingan hanya mendapat satu kode, dan satu slot (kode + platform) hanya boleh
  // diisi satu postingan terbaik (mencegah postingan lain di tanggal yang sama ikut tertelan).
  var pakai = {}, pakaiSlot = {};
  posts.forEach(function (p, i) {
    if (p.kode_manual) { pakai[i] = p.kode_manual; pakaiSlot[p.kode_manual + '|' + p.platform] = true; }
  });
  posts.forEach(function (p, i) {
    var kode = lewatLink[kunciUrl_(p.platform, p.url)];
    if (pakai[i] === undefined && kode && !pakaiSlot[kode + '|' + p.platform]) {
      pakai[i] = kode;
      pakaiSlot[kode + '|' + p.platform] = true;
    }
  });
  kandidat.forEach(function (k) {
    var slot = k.kode + '|' + posts[k.i].platform;
    if (pakai[k.i] === undefined && !pakaiSlot[slot]) {
      pakai[k.i] = k.kode;
      pakaiSlot[slot] = true;
    }
  });
  posts.forEach(function (p, i) { p.kode = p.kode_manual ? '' : (pakai[i] || ''); });
}

/** Jalankan harian (trigger) atau manual dari editor Apps Script. */
function syncRepliz() {
  var catatan = [], now = new Date();
  var hari = Number(cfg_('STATS_DAYS') || 45), batas = new Date(now.getTime() - hari * 864e5);
  var akunRes = replizGet_('/account?page=1&limit=100');
  if (akunRes.code !== 200) throw new Error('Repliz /account gagal (' + akunRes.code + '): ' + (akunRes.body.message || ''));
  var ids = String(cfg_('REPLIZ_ACCOUNT_IDS') || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean);
  var akun = (akunRes.body.docs || []).filter(function (a) {
    return a.isConnected && PF_NAMA_[a.type] && (ids.length ? ids.indexOf(a._id) !== -1 : /POM di Jayapura/i.test(a.name || ''));
  });

  var lama = {};
  readTab_(STAT_TAB, STAT_COLS).forEach(function (r) { lama[r.content_id] = r; });
  var posts = [], snap = [], harian = [], today = Utilities.formatDate(now, TZ_WIT, 'yyyy-MM-dd');
  var stamp = Utilities.formatDate(now, TZ_WIT, "yyyy-MM-dd'T'HH:mm:ss");

  akun.forEach(function (a) {
    var pf = a.type;
    // statistik akun
    var st = replizGet_('/account/' + a._id + '/statistic');
    if (st.code === 200) {
      var na = normAkun_(pf, st.body);
      snap.push(Object.assign({ tanggal: today, platform: pf, account_id: a._id, nama: a.name }, na));
      if (na.catatan) catatan.push(na.catatan);
      harian = harian.concat(harian_(pf, st.body));
    } else {
      catatan.push(pf + ': statistik akun gagal (' + st.code + ') ' + (st.body.message || ''));
    }

    // daftar konten yang sudah tayang (paket Gold)
    var token = '', halaman = 0, daftar = [];
    while (halaman < 6) {
      var q = '/content?accountId=' + a._id + (pf === 'instagram' ? '&type=media' : '') + (token ? '&nextToken=' + encodeURIComponent(token) : '');
      var cr = replizGet_(q);
      if (cr.code !== 200) {
        catatan.push(pf + ': daftar konten ditolak (' + cr.code + ') ' + (cr.body.message || '') + (cr.code === 403 ? ' — cek paket Repliz (butuh Gold).' : ''));
        break;
      }
      var docs = cr.body.docs || [], habis = false;
      docs.forEach(function (d) { if (new Date(d.createdAt) >= batas) daftar.push(d); else habis = true; });
      token = cr.body.nextToken || '';
      halaman++;
      if (habis || !token) break;
    }

    // statistik per konten, paralel per 15 permintaan
    for (var i = 0; i < daftar.length; i += 15) {
      var grup = daftar.slice(i, i + 15);
      var resps = UrlFetchApp.fetchAll(grup.map(function (d) {
        return { url: REPLIZ_BASE + '/content/' + encodeURIComponent(d.id) + '/statistic?accountId=' + a._id, headers: replizHeaders_(), muteHttpExceptions: true };
      }));
      grup.forEach(function (d, j) {
        var code = resps[j].getResponseCode(), body = {};
        try { body = JSON.parse(resps[j].getContentText() || '{}'); } catch (err) { body = {}; }
        var n = code === 200 ? normPost_(pf, body) : normPost_(pf, {});
        var status = code === 200 ? 'ok' : (/read_insights/.test(body.message || '') ? 'izin insight FB belum ada' : 'gagal ' + code);
        var prev = lama[d.id] || {};
        if (code !== 200 && String(prev.status_data).indexOf('ok') === 0) { n = prev; status = 'ok (data terakhir)'; }   // jangan timpa angka lama dengan nol
        if (/read_insights/.test(body.message || '')) catatan.push('facebook: insight postingan butuh izin read_insights — sambung ulang Page di Repliz.');
        posts.push(Object.assign({}, n, {
          content_id: d.id, platform: pf, account_id: a._id, tanggal: witDate_(d.createdAt),
          waktu: Utilities.formatDate(new Date(d.createdAt), TZ_WIT, "yyyy-MM-dd'T'HH:mm:ss"),
          url: d.url || '', teks: String(d.description || d.title || '').replace(/\s+/g, ' ').slice(0, 220),
          jenis: n.jenis || d.type || '', kode_manual: prev.kode_manual || '', status_data: status, diperbarui: stamp
        }));
      });
    }
  });

  // postingan di luar rentang tetap disimpan dengan angka terakhirnya
  var baru = {};
  posts.forEach(function (p) { baru[p.content_id] = true; });
  Object.keys(lama).forEach(function (id) { if (!baru[id]) posts.push(lama[id]); });

  cocokkan_(posts, readAllRows_());
  posts.sort(function (a, b) { return String(b.waktu).localeCompare(String(a.waktu)); });
  writeTab_(STAT_TAB, STAT_COLS, posts);

  // snapshot akun: satu baris per platform per hari (riwayat untuk tren pengikut)
  var riwayat = readTab_(STAT_AKUN_TAB, AKUN_COLS).filter(function (r) { return r.tanggal !== today; });
  writeTab_(STAT_AKUN_TAB, AKUN_COLS, riwayat.concat(snap));

  // metrik harian: digabung dengan kunci tanggal+platform
  var peta = {};
  readTab_(STAT_HARIAN_TAB, HARIAN_COLS).concat(harian).forEach(function (r) { peta[r.tanggal + '|' + r.platform] = r; });
  writeTab_(STAT_HARIAN_TAB, HARIAN_COLS, Object.keys(peta).sort().map(function (k) { return peta[k]; }));

  var unik = catatan.filter(function (c, i) { return catatan.indexOf(c) === i; });
  var props = PropertiesService.getScriptProperties();
  props.setProperty('STATS_LAST_SYNC', stamp);
  // Tanpa catatan → hapus property (bukan string kosong): property kosong ikut tersimpan sebagai
  // teks "Value" kalau Script Properties disimpan lewat UI, lalu tampil sebagai peringatan palsu.
  if (unik.length) props.setProperty('STATS_LAST_NOTE', unik.join(' | ').slice(0, 900));
  else props.deleteProperty('STATS_LAST_NOTE');
  Logger.log('syncRepliz: ' + akun.length + ' akun, ' + posts.length + ' postingan. ' + unik.join(' | '));
  return { akun: akun.length, postingan: posts.length, catatan: unik };
}

/** Data untuk tab Statistik dashboard (GET ?action=stats). */
function readStats_(email) {
  var posts = readTab_(STAT_TAB, STAT_COLS).map(function (p) {
    ['views', 'reach', 'like', 'comment', 'share', 'saved', 'interaksi', 'avg_watch', 'skip_rate', 'full_watch'].forEach(function (k) { p[k] = num_(p[k]); });
    p.kode = p.kode_manual || p.kode;
    return p;
  });
  if (email && isKontributor_(email)) {
    // Kontributor: hanya postingan dari konten yang dia ajukan. Statistik akun & tren harian
    // (angka seluruh akun BBPOM) tidak dikirim.
    var me = String(email).toLowerCase(), milik = {};
    readAllRows_().forEach(function (r) {
      if (String(r.fields.dibuat_oleh || '').toLowerCase() !== me) return;
      var k = kodeDari_(r);
      if (k) milik[k] = true;
    });
    return {
      posts: posts.filter(function (p) { return p.kode && milik[p.kode]; }),
      accounts: [], daily: [], scope: 'kontributor',
      sync: { time: cfg_('STATS_LAST_SYNC') || '', note: '' }
    };
  }
  var akun = readTab_(STAT_AKUN_TAB, AKUN_COLS);
  var terakhir = {};
  akun.forEach(function (r) { if (!terakhir[r.platform] || r.tanggal > terakhir[r.platform].tanggal) terakhir[r.platform] = r; });
  var accounts = Object.keys(terakhir).map(function (pf) {
    var r = terakhir[pf];
    var batas = Utilities.formatDate(new Date(new Date(r.tanggal + 'T00:00:00Z').getTime() - 30 * 864e5), 'UTC', 'yyyy-MM-dd');
    var dulu = akun.filter(function (x) { return x.platform === pf && x.tanggal >= batas; })
      .sort(function (a, b) { return String(a.tanggal).localeCompare(String(b.tanggal)); })[0];
    var o = {};
    AKUN_COLS.forEach(function (c) { o[c] = r[c]; });
    ['pengikut', 'reach_30', 'views_30', 'interaksi_30'].forEach(function (k) { o[k] = num_(o[k]); });
    o.follow_bersih_30 = (o.follow_bersih_30 === '' || o.follow_bersih_30 === undefined)
      ? (dulu && dulu.tanggal !== r.tanggal ? num_(r.pengikut) - num_(dulu.pengikut) : null)
      : num_(o.follow_bersih_30);
    return o;
  });
  var daily = readTab_(STAT_HARIAN_TAB, HARIAN_COLS).map(function (d) { return { tanggal: d.tanggal, platform: d.platform, reach: num_(d.reach), views: num_(d.views) }; });
  // riwayat pengikut per hari per platform, untuk pertumbuhan pengikut di Laporan Kinerja (SETUP.md §12)
  var followers = akun.map(function (r) { return { tanggal: String(r.tanggal), platform: r.platform, pengikut: num_(r.pengikut) }; })
    .filter(function (r) { return /^\d{4}-\d{2}-\d{2}$/.test(r.tanggal) && r.pengikut > 0; });
  return { posts: posts, accounts: accounts, daily: daily, followers: followers, sync: { time: cfg_('STATS_LAST_SYNC') || '', note: cfg_('STATS_LAST_NOTE') || '' } };
}

/**
 * Jalankan SEKALI dari editor Apps Script: pasang trigger harian syncRepliz (WIT)
 *   - pagi 06.00–07.00
 *   - sore 18.00–19.00 (±2 jam setelah jadwal posting 16.00, supaya statistik hari itu sudah masuk)
 * Aman dijalankan ulang: trigger syncRepliz lama dihapus dulu. syncRepliz aman jalan 2x sehari
 * (snapshot akun per hari ditimpa, metrik harian digabung per tanggal+platform).
 */
var SYNC_JAM_ = [6, 18];
function pasangTriggerStatistik() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'syncRepliz') ScriptApp.deleteTrigger(t); });
  SYNC_JAM_.forEach(function (jam) {
    ScriptApp.newTrigger('syncRepliz').timeBased().everyDays(1).atHour(jam).inTimezone(TZ_WIT).create();
  });
  var aktif = ScriptApp.getProjectTriggers().map(function (t) { return '• ' + t.getHandlerFunction(); });
  var teks = '📊 Trigger syncRepliz terpasang: tiap hari '
    + SYNC_JAM_.map(function (j) { return (j < 10 ? '0' : '') + j + '.00'; }).join(' dan ') + ' WIT'
    + '\n\nSemua trigger aktif di proyek:\n' + aktif.join('\n');
  Logger.log(teks);
  sendTelegram_(teks);
}

/**
 * Jalankan SEKALI dari editor Apps Script: pasang trigger mingguan (WIT)
 *   - reminderMingguan : tiap Minggu 20.00–21.00
 *   - laporanMingguan  : tiap Jumat 15.00–16.00
 * Aman dijalankan ulang: trigger lama untuk dua fungsi ini dihapus dulu (tidak dobel).
 * Setelah selesai, kirim konfirmasi ke Telegram berisi daftar trigger yang aktif.
 */
function pasangTriggerMingguan() {
  var jadwal = [
    { fn: 'reminderMingguan', hari: ScriptApp.WeekDay.SUNDAY, jam: 20, label: 'Minggu 20.00 WIT' },
    { fn: 'laporanMingguan',  hari: ScriptApp.WeekDay.FRIDAY, jam: 15, label: 'Jumat 15.00 WIT' }
  ];
  var nama = jadwal.map(function (j) { return j.fn; });
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (nama.indexOf(t.getHandlerFunction()) !== -1) ScriptApp.deleteTrigger(t);
  });
  jadwal.forEach(function (j) {
    ScriptApp.newTrigger(j.fn).timeBased().onWeekDay(j.hari).atHour(j.jam).inTimezone(TZ_WIT).create();
  });

  var aktif = ScriptApp.getProjectTriggers().map(function (t) { return '• ' + t.getHandlerFunction(); });
  var teks = '⏰ Trigger mingguan terpasang\n'
    + jadwal.map(function (j) { return '• ' + j.fn + ' — ' + j.label; }).join('\n')
    + '\n\nSemua trigger aktif di proyek:\n' + aktif.join('\n');
  Logger.log(teks);
  sendTelegram_(teks);
}

/**
 * Jalankan SEKALI dari editor Apps Script untuk meminta & menguji izin penuh
 * Google Drive (baca + tulis: https://www.googleapis.com/auth/drive) yang dipakai
 * upload file langsung kontributor. Folder tes langsung dipindah ke Trash.
 */
function tesIzinDrive() {
  var f = uploadBaseFolder_();
  var t = f.createFolder('_tes_izin_hapus_saya');
  t.setTrashed(true);
  Logger.log('Izin TULIS Drive OK! Folder: ' + f.getName() + ' | ID: ' + f.getId() + ' | URL: ' + f.getUrl());
}

// ══════════════════════════════════════════════════════════════
// FEED PREVIEW — mode "Feed" di tab Kalender (16 Des 2026)
// BACA-SAJA: mencari cover 9:16, slide 1 carousel, dan caption di 04_SIAP_TAYANG/ tiap folder
// konten. Tidak membuat, memindah, mengubah, atau membagikan file apa pun (AGENTS.md §6, pengecualian
// 16 Des 2026). Thumbnail dikirim sebagai data URI kecil, jadi file Drive tetap privat.
// Folder konten: kolom drive_folder_url; kalau kosong, dicari lewat kode K-JPR di nama folder.
// Hasil pindai di-cache 6 jam (batas CacheService); tombol "Pindai ulang" di dashboard memaksa pindai baru.
// ══════════════════════════════════════════════════════════════
var FEED_CACHE_SEC_ = 21600;
var FEED_CAP_MAX_ = 1200;
var FEED_KODE_RE_ = /K-JPR-\d{4}-\d{2}-M?\d+/;
var FEED_CHUNK_ = 30000; // karakter per potongan cache (nilai CacheService maks 100 KB, emoji bisa 4 byte)

function cachePutBig_(key, str) {
  var parts = {}, n = Math.max(1, Math.ceil(str.length / FEED_CHUNK_));
  for (var i = 0; i < n; i++) parts[key + '_' + i] = str.slice(i * FEED_CHUNK_, (i + 1) * FEED_CHUNK_);
  parts[key + '_n'] = String(n);
  CacheService.getScriptCache().putAll(parts, FEED_CACHE_SEC_);
}
function cacheGetBig_(key) {
  var c = CacheService.getScriptCache(), n = +c.get(key + '_n');
  if (!n) return null;
  var keys = [];
  for (var i = 0; i < n; i++) keys.push(key + '_' + i);
  var got = c.getAll(keys), s = '';
  for (i = 0; i < n; i++) { if (got[keys[i]] == null) return null; s += got[keys[i]]; }
  return s;
}

/** { bulan, dipindai, items: { <id baris>: { kode, folder, cariKode, thumb, cap, note } } } */
function readFeed_(ym, refresh) {
  if (!/^\d{4}-\d{2}$/.test(ym)) throw new Error('Parameter bulan tidak valid (format YYYY-MM).');
  var key = 'feed_v1_' + ym;
  if (!refresh) { var hit = cacheGetBig_(key); if (hit) return JSON.parse(hit); }
  var rows = readAllRows_().filter(function (r) { return String(r.fields.tanggal || '').slice(0, 7) === ym; });
  var items = {}, memo = {};
  rows.forEach(function (r) {
    var kode = (String(r.id).match(FEED_KODE_RE_) || String(r.fields.catatan || '').match(FEED_KODE_RE_) || [''])[0];
    var out = { kode: kode, folder: '', cariKode: false, thumb: null, cap: null, note: '' };
    try {
      var siap = feedSiapFolder_(r.fields.drive_folder_url, kode, memo, out);
      if (siap) {
        out.thumb = feedPilihThumb_(siap);
        out.cap = feedPilihCaption_(siap, r.fields.format);
      }
    } catch (err) {
      out.note = 'Gagal membaca folder: ' + (err.message || err);
    }
    items[r.id] = out;
  });
  var res = { bulan: ym, dipindai: nowStr_(), items: items };
  cachePutBig_(key, JSON.stringify(res));
  return res;
}

/** Folder 04_SIAP_TAYANG milik baris ini, atau null (alasannya ditulis ke out.note). */
function feedSiapFolder_(url, kode, memo, out) {
  var folder = null, fid = driveFolderIdDari_(url);
  if (fid) {
    try { folder = DriveApp.getFolderById(fid); } catch (err) { out.note = 'Link folder di Sheet tidak bisa dibuka.'; }
  }
  if (!folder && kode) {
    if (memo[kode] === undefined) {
      memo[kode] = null;
      var it = DriveApp.searchFolders('title contains "' + kode + '" and trashed = false');
      while (it.hasNext()) {
        var f = it.next(), n = f.getName();
        if (n === kode || n.indexOf(kode + '_') === 0) { memo[kode] = f; break; }
      }
    }
    folder = memo[kode];
    if (folder) { out.cariKode = true; out.note = ''; }
  }
  if (!folder) {
    if (!out.note) out.note = kode ? 'Folder konten ' + kode + ' tidak ditemukan di Drive.' : 'Belum ada kode K-JPR atau link folder.';
    return null;
  }
  out.folder = folder.getName();
  if (folder.getName() === '04_SIAP_TAYANG') return folder;
  var s = folder.getFoldersByName('04_SIAP_TAYANG');
  if (s.hasNext()) return s.next();
  out.note = 'Folder konten belum punya 04_SIAP_TAYANG/ (struktur lama sebelum Nov 2026).';
  return null;
}

function feedFiles_(parent, subName, re) {
  var out = [], fit = parent.getFoldersByName(subName);
  while (fit.hasNext()) {
    var it = fit.next().getFiles();
    while (it.hasNext()) { var f = it.next(); if (re.test(f.getName())) out.push(f); }
  }
  return out;
}
function feedTerbaru_(files) {
  files.sort(function (a, b) { return b.getLastUpdated() - a.getLastUpdated(); });
  return files[0] || null;
}

/** Aturan: ① cover 9:16 di video/ (cover_*1080x1920*, atau cover_*_repliz hasil arsip), ② slide 1 carousel (*_slide01 / 01.png). Yang terbaru menang. */
function feedPilihThumb_(siap) {
  var aturan = 'cover', sub = 'video';
  var f = feedTerbaru_(feedFiles_(siap, 'video', /^cover_.*(1080x1920|_repliz).*\.(png|jpe?g|webp)$/i));
  if (!f) {
    aturan = 'slide1'; sub = 'carousel';
    f = feedTerbaru_(feedFiles_(siap, 'carousel', /((^|[_-])slide0?1|^0?1)\.(png|jpe?g|webp)$/i));
  }
  if (!f) return null;
  return { id: f.getId(), nama: f.getName(), path: '04_SIAP_TAYANG/' + sub + '/' + f.getName(), aturan: aturan, diubah: f.getLastUpdated().getTime() };
}

/** caption_* versi tertinggi di caption/; baris Reels mendahulukan file "-reels_" kalau ada. */
function feedPilihCaption_(siap, format) {
  var files = feedFiles_(siap, 'caption', /^caption_.*\.(md|txt)$/i);
  if (!files.length) return null;
  if (/reels|video/i.test(format || '')) {
    var reels = files.filter(function (f) { return /-reels_/i.test(f.getName()); });
    if (reels.length) files = reels;
  }
  var versi = function (n) { var m = String(n).match(/_v(\d+)\.(md|txt)$/i); return m ? +m[1] : 0; };
  files.sort(function (a, b) { return (versi(b.getName()) - versi(a.getName())) || (b.getLastUpdated() - a.getLastUpdated()); });
  var f = files[0], p = parseCaption_(f.getBlob().getDataAsString('UTF-8'));
  return { nama: f.getName(), bagian: p.bagian, teks: p.teks.slice(0, FEED_CAP_MAX_), panjang: p.teks.length };
}

/**
 * Ambil teks caption untuk Facebook dari file caption yang formatnya beragam
 * (judul "## Facebook", "=== CAPTION FACEBOOK ===", garis ===== di atas-bawah judul, blok ```).
 * Urutan bagian: Facebook → Instagram → "caption utama" → "opsi caption" → bagian terpanjang.
 * Baris label suara AI dibuang (caption tidak memakai label AI, PROTOCOL.md §3.5).
 */
function parseCaption_(t) {
  t = String(t || '').replace(/\r/g, '').replace(/^﻿/, '').replace(/```[a-z]*\n([\s\S]*?)```/g, '$1');
  var L = t.split('\n'), secs = [], cur = { h: '', b: [] };
  var bar = function (l) { return /^\s*[=\-_]{5,}\s*$/.test(l); };
  for (var i = 0; i < L.length; i++) {
    var l = L[i];
    if (bar(l) && i + 2 < L.length && bar(L[i + 2]) && L[i + 1].trim()) { secs.push(cur); cur = { h: L[i + 1], b: [] }; i += 2; continue; }
    if (/^\s*(#{1,4}\s|===.*===\s*$)/.test(l)) { secs.push(cur); cur = { h: l, b: [] }; continue; }
    if (/^\s*-{3,}\s*$/.test(l)) { secs.push(cur); cur = { h: '', b: [] }; continue; }
    cur.b.push(l);
  }
  secs.push(cur);
  var body = function (s) { return s.b.join('\n').trim(); };
  var pick = null, keys = ['facebook', 'instagram', 'caption utama', 'opsi caption'];
  for (var k = 0; k < keys.length && !pick; k++) {
    for (var j = 0; j < secs.length; j++) {
      var h = secs[j].h.toLowerCase();
      if (h.indexOf(keys[k]) !== -1 && body(secs[j]).length > 80 && !/^[#=\s]*tiktok/.test(h)) { pick = secs[j]; break; }
    }
  }
  if (!pick) pick = secs.reduce(function (a, b) { return body(b).length > body(a).length ? b : a; });
  var teks = body(pick).split('\n').filter(function (x) { return !/^\s*(Narasi|Suara|Voice)\b.*\bAI\b/i.test(x); }).join('\n');
  teks = teks.replace(/\*\*(.+?)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1').replace(/\n{3,}/g, '\n\n').trim();
  return { teks: teks, bagian: pick.h.replace(/^[\s#=]+|[\s#=]+$/g, '').replace(/\\/g, '') };
}

/** Thumbnail kecil (lebar ±360 px) sebagai data URI. Hanya untuk file yang terpilih di hasil pindai bulan itu. */
function readThumb_(ym, fileId) {
  var feed = readFeed_(ym, false), t = null;
  for (var k in feed.items) {
    var x = feed.items[k].thumb;
    if (x && x.id === fileId) { t = x; break; }
  }
  if (!t) throw aksesDitolak_('file ini bukan thumbnail konten bulan ' + ym + '.');
  var cache = CacheService.getScriptCache(), key = 'thumb_v1_' + fileId + '_' + t.diubah;
  var hit = cache.get(key);
  if (hit) return { id: fileId, img: hit };
  var img = '';
  try {
    var auth = { headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true };
    var meta = JSON.parse(UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(fileId) + '?fields=thumbnailLink', auth).getContentText());
    if (meta.thumbnailLink) {
      var res = UrlFetchApp.fetch(meta.thumbnailLink.replace(/=s\d+$/, '=w360'), auth);
      if (res.getResponseCode() === 200) {
        var blob = res.getBlob();
        img = 'data:' + (blob.getContentType() || 'image/jpeg') + ';base64,' + Utilities.base64Encode(blob.getBytes());
      }
    }
  } catch (err) { Logger.log('thumbnailLink gagal: ' + err); }
  if (!img) {
    // cadangan: thumbnail bawaan DriveApp (lebih kecil, tapi selalu tersedia untuk gambar)
    var tb = DriveApp.getFileById(fileId).getThumbnail();
    if (tb) img = 'data:' + (tb.getContentType() || 'image/png') + ';base64,' + Utilities.base64Encode(tb.getBytes());
  }
  if (img && img.length < 95000) cache.put(key, img, FEED_CACHE_SEC_);
  return { id: fileId, img: img };
}

// ══════════════════════════════════════════════════════════════
// ARSIP DARI REPLIZ — tombol "Arsipkan dari Repliz" di panel Feed (16 Des 2026)
// Untuk konten yang tayang lewat Repliz tanpa pernah diunggah ke Drive. Pengecualian tulis
// AGENTS.md §6 (disetujui owner 16 Des 2026): HANYA dijalankan per klik admin/editor, hanya
// MENAMBAH file (tidak pernah menimpa, memindah, menghapus, atau membagikan), lalu mengisi
// drive_folder_url + kode di kolom catatan.
//   1. Cari postingan di Repliz lewat link publikasi baris itu (Instagram → Facebook → TikTok → YouTube).
//   2. Folder: link Sheet → folder ber-kode di Drive → buat baru
//      01_KONTEN/<tahun>/<YYYY-MM_Bulan>/<kode>_<Nama_Tema>/ (kode manual Mnn berikutnya kalau belum ada).
//   3. Simpan media + caption ke 04_SIAP_TAYANG/, catat sumbernya di LANJUTAN_PRODUKSI.md.
// File yang tersimpan adalah versi kompresi platform (bukan master), ditandai akhiran _repliz.
// ══════════════════════════════════════════════════════════════
var ARSIP_MAX_BYTES_ = 45 * 1024 * 1024;   // batas aman UrlFetch/DriveApp (50 MB)
var ARSIP_URUT_ = ['instagram', 'facebook', 'tiktok', 'youtube'];
var ARSIP_PF_LABEL_ = { instagram: 'Instagram', facebook: 'Facebook', tiktok: 'TikTok', youtube: 'YouTube' };
var BULAN_ID_ = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
var BLN3_ = ['jan', 'feb', 'mar', 'apr', 'mei', 'jun', 'jul', 'agu', 'sep', 'okt', 'nov', 'des'];
var ARSIP_STOP_ = ' dan atau di ke yang untuk dari ini itu dengan pada sebelum sudah tapi biar si e ko ';

/** Kunci pembanding URL postingan per platform (bentuk link manual dan link Repliz berbeda). */
function kunciUrl_(pf, url) {
  var u = String(url || '').trim(), m;
  if (pf === 'instagram') { m = u.match(/instagram\.com\/(?:[^\/?#]+\/)?(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)/i); return m ? 'ig:' + m[1] : ''; }
  if (pf === 'tiktok') { m = u.match(/\/(?:video|photo)\/(\d+)/); return m ? 'tt:' + m[1] : ''; }
  if (pf === 'youtube') { m = u.match(/(?:shorts\/|[?&]v=|youtu\.be\/|embed\/)([A-Za-z0-9_-]{6,})/); return m ? 'yt:' + m[1] : ''; }
  if (pf === 'facebook') {
    m = u.match(/facebook\.com\/\d+_(\d+)/) || u.match(/\/(?:posts|videos|reel|photos)\/(?:[^\/?#]*\/)?(\d{6,})/) || u.match(/[?&](?:story_fbid|fbid|v)=(\d{6,})/);
    return m ? 'fb:' + m[1] : '';
  }
  return '';
}

function arsipAkun_() {
  var res = replizGet_('/account?page=1&limit=100');
  if (res.code !== 200) throw new Error('Repliz /account gagal (' + res.code + '): ' + (res.body.message || ''));
  var ids = String(cfg_('REPLIZ_ACCOUNT_IDS') || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean);
  var out = {};
  (res.body.docs || []).forEach(function (a) {
    if (!a.isConnected || !PF_NAMA_[a.type] || out[a.type]) return;
    if (ids.length ? ids.indexOf(a._id) !== -1 : /POM di Jayapura/i.test(a.name || '')) out[a.type] = a._id;
  });
  return out;
}

/** Cari postingan Repliz yang kuncinya sama, mulai dari yang terbaru sampai 3 hari sebelum tanggal rencana. */
function arsipCariKonten_(akunId, pf, kunci, tanggal) {
  var batas = new Date(new Date((tanggal || '2000-01-01') + 'T00:00:00Z').getTime() - 3 * 864e5);
  var token = '', hal = 0;
  while (hal < 10) {
    var r = replizGet_('/content?accountId=' + akunId + (pf === 'instagram' ? '&type=media' : '') + (token ? '&nextToken=' + encodeURIComponent(token) : ''));
    if (r.code !== 200) throw new Error(ARSIP_PF_LABEL_[pf] + ': daftar konten Repliz ditolak (' + r.code + ') ' + (r.body.message || ''));
    var docs = r.body.docs || [], habis = false;
    for (var i = 0; i < docs.length; i++) {
      if (kunciUrl_(pf, docs[i].url) === kunci) return docs[i];
      if (new Date(docs[i].createdAt) < batas) habis = true;
    }
    token = r.body.nextToken || '';
    hal++;
    if (habis || !token) break;
  }
  return null;
}

/** Folder 01_KONTEN di Drive pemilik (Script Property KONTEN_ROOT_ID, atau dicari lewat nama sekali lalu disimpan). */
function kontenRoot_() {
  var props = PropertiesService.getScriptProperties();
  var fid = String(props.getProperty('KONTEN_ROOT_ID') || '').trim();
  if (fid) { try { return DriveApp.getFolderById(fid); } catch (err) { Logger.log('KONTEN_ROOT_ID tidak valid: ' + err); } }
  var it = DriveApp.getFoldersByName('01_KONTEN'), cocok = [];
  while (it.hasNext()) {
    var f = it.next(), p = f.getParents();
    if (!f.isTrashed() && p.hasNext() && p.next().getName() === 'Dashboard') cocok.push(f);
  }
  if (cocok.length !== 1) throw new Error('Folder 01_KONTEN tidak bisa dipastikan (' + cocok.length + ' kandidat). Isi Script Property KONTEN_ROOT_ID dengan ID folder 01_KONTEN.');
  props.setProperty('KONTEN_ROOT_ID', cocok[0].getId());
  return cocok[0];
}

function arsipFolderBulan_(ym) {
  var th = subfolder_(kontenRoot_(), ym.slice(0, 4));
  var it = th.getFolders();
  while (it.hasNext()) { var f = it.next(); if (f.getName().indexOf(ym + '_') === 0) return f; }
  return th.createFolder(ym + '_' + BULAN_ID_[+ym.slice(5, 7) - 1]);
}

/** Kode manual berikutnya K-JPR-YYYY-MM-Mnn (PROTOCOL.md §2), dari Sheet dan nama folder bulan itu. */
function arsipKodeBaru_(ym, rows, bulan) {
  var pre = 'K-JPR-' + ym + '-M', re = new RegExp(pre.replace(/-/g, '\\-') + '(\\d+)', 'g'), maks = 0;
  var cek = function (s) { String(s || '').replace(re, function (_, n) { maks = Math.max(maks, +n); return _; }); };
  rows.forEach(function (r) { cek(r.id); cek(r.fields.catatan); cek(r.fields.drive_folder_url); });
  var it = bulan.getFolders();
  while (it.hasNext()) cek(it.next().getName());
  var n = maks + 1;
  return pre + (n < 10 ? '0' + n : n);
}

function arsipKata_(judul) {
  return String(judul || '').normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Za-z0-9 ]+/g, ' ').trim().split(/\s+/).filter(Boolean);
}
function arsipSlug_(judul) {
  var k = arsipKata_(judul).map(function (w) { return w.toLowerCase(); });
  var isi = k.filter(function (w) { return ARSIP_STOP_.indexOf(' ' + w + ' ') === -1; });
  return (isi.length >= 2 ? isi : k).slice(0, 5).join('-') || 'konten';
}
function arsipNamaTema_(judul) {
  return arsipKata_(judul).slice(0, 6).map(function (w) { return w.charAt(0).toUpperCase() + w.slice(1); }).join('_') || 'Konten';
}

function arsipExt_(blob, url, cadangan) {
  var ct = String(blob.getContentType() || '').toLowerCase();
  if (/jpe?g/.test(ct)) return 'jpg';
  if (/png/.test(ct)) return 'png';
  if (/webp/.test(ct)) return 'webp';
  if (/mp4|quicktime/.test(ct)) return 'mp4';
  var m = String(url || '').split('?')[0].match(/\.(jpe?g|png|webp|mp4|mov)$/i);
  return m ? m[1].toLowerCase().replace('jpeg', 'jpg') : cadangan;
}

/** Unduh satu file media; null + alasan di `gagal` kalau terlalu besar atau ditolak. */
function arsipUnduh_(url, gagal, label) {
  if (!url) return null;
  try {
    var res = UrlFetchApp.fetch(url, { muteHttpExceptions: true, followRedirects: true });
    if (res.getResponseCode() !== 200) { gagal.push(label + ': unduhan ditolak (HTTP ' + res.getResponseCode() + ')'); return null; }
    var blob = res.getBlob();
    if (blob.getBytes().length > ARSIP_MAX_BYTES_) { gagal.push(label + ': lebih dari 45 MB, hanya link yang dicatat'); return null; }
    return blob;
  } catch (err) {
    gagal.push(label + ': ' + String(err.message || err).slice(0, 120));
    return null;
  }
}

/** Simpan blob ke subfolder; file bernama sama tidak ditimpa. */
function arsipSimpan_(siap, sub, nama, blob, hasil) {
  var folder = subfolder_(siap, sub);
  if (folder.getFilesByName(nama).hasNext()) { hasil.lewati.push(sub + '/' + nama + ' (sudah ada)'); return; }
  folder.createFile(blob.setName(nama));
  hasil.files.push(sub + '/' + nama);
}

function arsipRepliz_(id, linksBrowser, email) {
  var rows = readAllRows_(), row = null;
  for (var i = 0; i < rows.length; i++) if (rows[i].id === String(id)) { row = rows[i]; break; }
  if (!row) throw new Error('Record ' + id + ' tidak ditemukan');
  var f = row.fields, tanggal = String(f.tanggal || ''), ym = tanggal.slice(0, 7);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(tanggal)) throw new Error('Tanggal konten belum diisi.');

  // 1. link kandidat per platform: isian manual di Sheet + link yang terlihat di dashboard (termasuk link otomatis)
  var links = linkPublikasi_(f);
  Object.keys(linksBrowser || {}).forEach(function (k) {
    var u = String(linksBrowser[k] || '').trim();
    if (PF_NAMA_[k] && !links[k] && /^https?:\/\//i.test(u)) links[k] = u;
  });
  var kandidat = ARSIP_URUT_.filter(function (pf) { return links[pf] && kunciUrl_(pf, links[pf]); });
  if (!kandidat.length) throw new Error('Belum ada link publikasi Instagram/Facebook/TikTok/YouTube yang bisa dikenali untuk konten ini.');

  var akun = arsipAkun_(), doc = null, pf = '', catatanCari = [];
  for (i = 0; i < kandidat.length && !doc; i++) {
    pf = kandidat[i];
    if (!akun[pf]) { catatanCari.push(ARSIP_PF_LABEL_[pf] + ': akun belum tersambung di Repliz'); continue; }
    doc = arsipCariKonten_(akun[pf], pf, kunciUrl_(pf, links[pf]), tanggal);
    if (!doc) catatanCari.push(ARSIP_PF_LABEL_[pf] + ': postingan tidak ditemukan di Repliz');
  }
  if (!doc) throw new Error('Postingan tidak ditemukan di Repliz. ' + catatanCari.join('; '));

  // 2. folder konten (dikunci supaya dua klik bersamaan tidak memakai kode Mnn yang sama)
  var kode = (String(row.id).match(FEED_KODE_RE_) || String(f.catatan || '').match(FEED_KODE_RE_) || [''])[0];
  var kodeBaru = false, folder = null, folderBaru = false;
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var fid = driveFolderIdDari_(f.drive_folder_url);
    if (fid) { try { folder = DriveApp.getFolderById(fid); } catch (err) { folder = null; } }
    if (folder && folder.getName() === '04_SIAP_TAYANG') { var par = folder.getParents(); folder = par.hasNext() ? par.next() : folder; }
    if (!folder && kode) {
      var it = DriveApp.searchFolders('title contains "' + kode + '" and trashed = false');
      while (it.hasNext()) { var c = it.next(), n = c.getName(); if (n === kode || n.indexOf(kode + '_') === 0) { folder = c; break; } }
    }
    if (!folder) {
      var bulan = arsipFolderBulan_(ym);
      if (!kode) { kode = arsipKodeBaru_(ym, rows, bulan); kodeBaru = true; }
      folder = bulan.createFolder(kode + '_' + arsipNamaTema_(f.judul));
      folderBaru = true;
    }
    var siap = subfolder_(folder, '04_SIAP_TAYANG');
  } finally {
    lock.releaseLock();
  }

  // 3. media + caption
  var slug = arsipSlug_(f.judul), d = tanggal.split('-');
  var tglPendek = d[2] + BLN3_[+d[1] - 1] + d[0], tglAngka = d[2] + d[1] + d[0];
  var fmt = /reels/i.test(f.format || '') ? 'reels' : 'video';
  var hasil = { files: [], lewati: [], gagal: [] }, medias = doc.medias || [];
  if (doc.type === 'video' && medias.length === 1) {
    var m = medias[0];
    var vid = arsipUnduh_(m.url, hasil.gagal, 'video');
    if (vid) arsipSimpan_(siap, 'video', slug + '_' + fmt + '_' + tglAngka + '_repliz.' + arsipExt_(vid, m.url, 'mp4'), vid, hasil);
    else if (!m.url) hasil.gagal.push('video: ' + ARSIP_PF_LABEL_[pf] + ' tidak memberi file video lewat Repliz, hanya cover');
    var cov = arsipUnduh_(m.thumbnail, hasil.gagal, 'cover');
    if (cov) arsipSimpan_(siap, 'video', 'cover_' + slug + '_repliz.' + arsipExt_(cov, m.thumbnail, 'jpg'), cov, hasil);
  } else {
    medias.forEach(function (m, k) {
      var no = (k + 1 < 10 ? '0' : '') + (k + 1), src = m.url || m.thumbnail;
      var b = arsipUnduh_(src, hasil.gagal, 'slide ' + no);
      if (b) arsipSimpan_(siap, 'carousel', slug + '_slide' + no + '.' + arsipExt_(b, src, m.type === 'video' ? 'mp4' : 'jpg'), b, hasil);
    });
  }
  var teks = String(doc.description || doc.title || '').trim();
  if (teks) {
    var judulBagian = pf === 'instagram' ? 'Instagram & Facebook' : ARSIP_PF_LABEL_[pf];
    var capBlob = Utilities.newBlob('## ' + judulBagian + '\n\n' + teks + '\n', 'text/plain');
    arsipSimpan_(siap, 'caption', 'caption_' + slug + (fmt === 'reels' && doc.type === 'video' ? '-reels' : '') + '_' + tglPendek + '_repliz.txt', capBlob, hasil);
  }

  // 4. catatan sumber di LANJUTAN_PRODUKSI.md (ditambahkan di bawah kalau sudah ada)
  var waktuTayang = Utilities.formatDate(new Date(doc.createdAt), TZ_WIT, 'yyyy-MM-dd HH:mm');
  var blok = '## Arsip dari Repliz — ' + nowStr_() + ' (' + email + ')\n\n'
    + '- Sumber: ' + ARSIP_PF_LABEL_[pf] + ' ' + (doc.url || links[pf]) + ' (tayang ' + waktuTayang + ' WIT)\n'
    + '- File disimpan:\n' + (hasil.files.length ? hasil.files.map(function (x) { return '  - `04_SIAP_TAYANG/' + x + '`'; }).join('\n') : '  - (tidak ada)') + '\n'
    + (hasil.lewati.length ? '- Dilewati: ' + hasil.lewati.join('; ') + '\n' : '')
    + (hasil.gagal.length ? '- Tidak tersimpan: ' + hasil.gagal.join('; ') + '\n' : '')
    + '- Catatan: file adalah versi kompresi platform yang diambil lewat Repliz, bukan master produksi. Persetujuan konten tidak tercatat di sini.\n';
  var lp = folder.getFilesByName('LANJUTAN_PRODUKSI.md');
  if (lp.hasNext()) { var lf = lp.next(); lf.setContent(lf.getBlob().getDataAsString('UTF-8').replace(/\s*$/, '') + '\n\n' + blok); }
  else folder.createFile('LANJUTAN_PRODUKSI.md', '# LANJUTAN_PRODUKSI — ' + kode + '\n\n**Judul:** ' + f.judul + '\n**Tanggal rencana:** ' + tanggal + '\n**Status:** sudah tayang; folder dibuat otomatis dari arsip Repliz.\n\n' + blok, MimeType.PLAIN_TEXT);

  // 5. tautkan ke Sheet (kode di awal catatan, link folder) lewat updateRecord_ supaya audit & log tetap jalan
  var ubah = {}, catatan = String(f.catatan || '');
  if (catatan.indexOf(kode) === -1) ubah.catatan = kode + (catatan ? ' - ' + catatan : ' - Diarsipkan dari Repliz');
  if (driveFolderIdDari_(f.drive_folder_url) !== folder.getId()) ubah.drive_folder_url = folder.getUrl();
  if (Object.keys(ubah).length) {
    lock.waitLock(20000);
    try { updateRecord_(row.id, ubah, email, 'penuh'); } finally { lock.releaseLock(); }
  }
  writeLog_(email, 'arsip repliz', row.id, f.judul, 'Sumber ' + ARSIP_PF_LABEL_[pf] + ' ' + (doc.url || '') + '\nFolder ' + folder.getName() + '\n' + hasil.files.join('\n'), { silent: true });
  CacheService.getScriptCache().remove('feed_v1_' + ym + '_n');   // paksa Feed memindai ulang bulan ini

  return {
    id: row.id, kode: kode, kodeBaru: kodeBaru, folder: folder.getName(), folderBaru: folderBaru, url: folder.getUrl(),
    sumber: { platform: pf, url: doc.url || links[pf], tayang: waktuTayang },
    files: hasil.files, lewati: hasil.lewati, gagal: hasil.gagal, fields: ubah
  };
}


// Agenda Setting (§16). Relasi tetap mengikuti ID konten saat tanggal tayang berubah.
function agendaData_() {
  var ss = SpreadsheetApp.openById(SHEET_ID_());
  function table(name, columns) {
    var sh = ss.getSheetByName(name);
    if (!sh) throw new Error('Tab ' + name + ' belum tersedia.');
    var rows = sh.getDataRange().getDisplayValues();
    var header = rows.shift() || [];
    if (header.slice(0, columns.length).join('|') !== columns.join('|'))
      throw new Error('Periksa urutan kolom ' + name + ' di SETUP §16.');
    return { sheet: sh, rows: rows };
  }
  var master = table('agenda_setting', ['id_agenda','bulan','nomor','judul','deskripsi','framing','dokumen_url','halaman','tema','pesan_kunci','hari_besar']);
  var links = table('agenda_konten', ['id_agenda','id_konten','peran','dibuat_oleh','dibuat_pada']);
  return { master: master.rows, links: links };
}

function readAgenda_(ym, role) {
  if (role !== 'penuh' && role !== 'viewer') throw aksesDitolak_('agenda hanya untuk tim internal.');
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(ym)) throw new Error('Pilih bulan agenda.');
  var data = agendaData_(), seen = Object.create(null);
  var out = { bulan: ym, items: [] };
  data.master.forEach(function (r) {
    if (r[1] !== ym) return;
    if (!r[0] || seen[r[0]] || !r[3]) throw new Error('ID agenda kosong, ganda, atau judul belum diisi.');
    seen[r[0]] = true;
    out.tema = out.tema || r[8];
    out.pesan = out.pesan || r[9];
    out.hari = out.hari || r[10];
    out.pdf = out.pdf || r[6];
    var links = [], used = Object.create(null);
    data.links.rows.forEach(function (l) {
      if (l[0] !== r[0] || !l[1] || used[l[1]]) return;
      used[l[1]] = true;
      links.push({id:l[1], peran:l[2]});
    });
    out.items.push({ id:r[0], no:r[2], judul:r[3], deskripsi:r[4], framing:r[5], pdf:r[6], halaman:r[7], links:links });
  });
  out.items.sort(function (a,b) { return Number(a.no) - Number(b.no); });
  return out;
}

// Dipanggil di dalam kunci doPost. Tidak mengubah status atau menghapus konten terkait.
function writeAgenda_(p, email, role) {
  if (role !== 'penuh') throw aksesDitolak_('hanya admin dan editor yang bisa mengubah relasi agenda.');
  var data = agendaData_(), aid = String(p.agenda || ''), id = String(p.id || '');
  var match = data.master.filter(function (r) { return r[0] === aid; });
  if (!/^AGS-\d{4}-(0[1-9]|1[0-2])-\d+$/.test(aid) || match.length !== 1 || match[0][1] !== aid.slice(4,11))
    throw new Error('ID agenda tidak valid atau tidak unik.');
  var peran = p.peran || 'Utama', sh = data.links.sheet;
  if (['Utama','Pendamping','Pembuka','Penutup'].indexOf(peran) < 0) throw new Error('Peran konten tidak valid.');
  var title = match[0][3], rows = data.links.rows;
  if (p.action === 'unlink') {
    if (!id) throw new Error('Pilih konten.');
    for (var i = rows.length-1; i >= 0; i--) {
      if (rows[i][0] === aid && rows[i][1] === id) {
        sh.deleteRow(i+2);
        writeLog_(email, 'lepas agenda', id, title, aid + ' · ' + rows[i][2]);
      }
    }
    return { ok:true };
  }
  var created = false;
  if (p.action === 'create') {
    var f = p.fields || {};
    if (!normVal_(f.judul) || !normVal_(f.tanggal) || !normVal_(f.platform)) throw new Error('Lengkapi judul, tanggal, dan platform.');
    var code = String(f.catatan || '').match(/^K-JPR-\d{4}-(?:0[1-9]|1[0-2])-(?:M\d{2,}|\d{3})\b/);
    if (!code) throw new Error('Awali catatan dengan kode K-JPR yang valid.');
    if (readAllRows_().some(function (row) { return kodeDari_(row) === code[0]; }))
      throw new Error('Kode sudah dipakai. Periksa catatan atau hubungkan konten yang ada.');
    id = createRecord_(f, email, role).id;
    created = true;
  } else if (p.action === 'link') {
    if (!id || id.charAt(0) === '=' || findRowIndexById_(id) < 2) throw new Error('Konten tidak ditemukan.');
    if (rows.some(function (r) { return r[0] === aid && r[1] === id; })) return {ok:true, id:id};
  } else throw new Error('Aksi agenda tidak dikenal.');
  try {
    sh.appendRow([aid,id,peran,email,nowStr_()]);
    SpreadsheetApp.flush();
  } catch (err) {
    if (created) return {ok:false, id:id, warning:'Konten sudah tersimpan. Periksa relasinya lalu gunakan Hubungkan bila perlu.'};
    throw err;
  }
  writeLog_(email, 'hubungkan agenda', id, title, aid + ' · ' + peran);
  return {ok:true, id:id};
}
