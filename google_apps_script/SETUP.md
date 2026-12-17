# Setup Google Sheets + Apps Script — Pengganti Airtable & Hermes

Panduan ini untuk **owner** (Marco). Langkah-langkah di bawah butuh akses Google
account dan tidak bisa dilakukan dari Claude Code — semua sudah disiapkan, tinggal
ikuti urutan ini.

---

## 1. Buat Google Sheet

1. Buka [sheets.google.com](https://sheets.google.com) → Blank spreadsheet
2. Ganti nama file jadi `konten_kalender_bpom_jayapura`
3. Ganti nama tab pertama (kanan-klik tab "Sheet1" di bawah) jadi `konten_kalender`
4. Isi baris pertama (header) persis seperti ini, kolom A–J:
   ```
   id | judul | tanggal | format | platform | status | catatan | tanggal_asal | drive_folder_url | link_publikasi
   ```
   (Kolom `link_publikasi` ditambahkan otomatis oleh `Code.gs` kalau belum ada, lihat §8.)
5. Import data lama: **File → Import → Upload** → pilih `google_apps_script/konten_kalender_export.csv`
   (ada di folder ini, hasil migrasi dari Airtable — 55 record, Mei–Agustus 2026)
   - Import location: **Replace current sheet** (biar header tidak dobel — cek ulang header setelah import)
   - Separator type: Comma
6. Format kolom `tanggal` dan `tanggal_asal` sebagai Date: blok kolom C dan H → Format → Number → Date (format `YYYY-MM-DD`)
7. (Opsional, tapi disarankan) Tambah data validation dropdown di kolom `status` (kolom F):
   blok F2:F1000 → Data → Data validation → List of items:
   `Draft, Naskah selesai, Desain selesai, Siap posting, Terjadwal, Posted`
8. Catat **Sheet ID** dari URL: `docs.google.com/spreadsheets/d/`**`INI_SHEET_ID`**`/edit`

---

## 2. Deploy Apps Script sebagai Web App

1. Di Google Sheet yang sama: **Extensions → Apps Script**
2. Hapus isi default `Code.gs`, paste seluruh isi file `google_apps_script/Code.gs` dari repo ini
3. Klik ikon jam (Triggers) di sidebar kiri — **belum**, dulu set config: klik ikon gerigi
   (Project Settings) → scroll ke **Script Properties** → **Add script property**, isi:
   | Property | Value |
   |---|---|
   | `SHEET_ID` | Sheet ID dari langkah 1.8 |
   | `SHEET_TAB` | `konten_kalender` |
   | `TELEGRAM_BOT_TOKEN` | token bot Telegram (lihat Langkah 4 di bawah) |
   | `TELEGRAM_CHAT_ID` | chat ID Telegram (lihat Langkah 4 di bawah) |
4. **Deploy → New deployment** → ikon gerigi → pilih **Web app**
   - Description: `konten kalender API`
   - Execute as: **Me**
   - Who has access: **Anyone**
5. Klik **Deploy**, izinkan akses (Google akan minta konfirmasi karena script baru)
6. **Copy URL Web App** yang muncul (bentuknya `https://script.google.com/macros/s/XXXXX/exec`)

---

## 3. Sambungkan ke dashboard (index.html)

Kasih tahu Claude Code URL Web App dari langkah 2.6 — akan diisikan ke `API_URL`
di `index.html` (baris yang sebelumnya `PROXY_URL`), lalu di-push ke GitHub supaya
dashboard di GitHub Pages otomatis pakai backend baru.

**Test manual sebelum itu:** buka URL Web App di browser, tambahkan
`?action=list` — harus muncul JSON `{"records":[...]}` berisi 55 konten hasil
migrasi. Kalau muncul error izin, ulangi Deploy dengan "Who has access: Anyone".

---

## 4. Setup Bot Telegram (pengganti reminder Hermes)

Hermes sebelumnya pakai bot Telegram miliknya sendiri — sekarang butuh bot baru
khusus untuk Apps Script:

1. Di Telegram, chat ke **@BotFather** → `/newbot` → ikuti instruksi → catat **token**
   (bentuknya `123456:ABC-DEF...`)
2. Chat bot barumu (`/start`), lalu buka di browser:
   `https://api.telegram.org/bot<TOKEN>/getUpdates` → cari `"chat":{"id": ...}` → catat **chat ID**
3. Isi `TELEGRAM_BOT_TOKEN` dan `TELEGRAM_CHAT_ID` di Script Properties (langkah 2.3)

**Status (12 Des 2026):** bot aktif = **@bbpomjpr_dash_bot**, dibuat owner; token dan chat ID
tersimpan hanya di Script Properties proyek `konten_kalender_api` (jangan ditulis di repo/chat).
Dipakai untuk reminder, laporan mingguan, dan notifikasi perubahan (§9.1).

---

## 5. Aktifkan trigger otomatis (pengganti cron Hermes)

**Cara cepat (disarankan):** di editor pilih fungsi `pasangTriggerMingguan` → ▶ Run (sekali saja).
Fungsi ini memasang dua trigger di bawah dalam zona WIT, menghapus duplikat kalau dijalankan
ulang, lalu mengirim konfirmasi ke Telegram berisi daftar trigger aktif. Trigger `syncRepliz`
(`pasangTriggerStatistik`) tidak disentuh.

Cara manual (sama hasilnya) — Apps Script editor → ikon jam (Triggers) di sidebar kiri → **Add Trigger**:

**Trigger 1 — Reminder mingguan (dulu: Minggu 20:00 via Hermes)**
- Function: `reminderMingguan`
- Event source: Time-driven
- Type: Week timer → **Every Sunday**, jam **8pm to 9pm**

**Trigger 2 — Weekly report (dulu: Jumat 15:00 via Hermes)**
- Function: `laporanMingguan`
- Event source: Time-driven
- Type: Week timer → **Every Friday**, jam **3pm to 4pm**

Test dulu manual: pilih function `reminderMingguan` di dropdown atas editor → klik ▶ Run
→ cek pesan masuk ke Telegram.

---

## 6. Batasi akses dashboard — Google Sign-In (undang orang tertentu saja)

Tanpa langkah ini, siapa pun yang tahu link dashboard bisa buka DAN mengedit data
(tidak ada proteksi bawaan di GitHub Pages maupun Apps Script "Anyone" access).
Langkah ini menambah layar login: hanya email yang kamu daftarkan yang bisa masuk.

1. Buka [console.cloud.google.com](https://console.cloud.google.com) (bisa pakai akun
   Google yang sama dengan pemilik Sheet). Kalau belum ada project, buat satu dulu
   (nama bebas, mis. `konten-kalender-bpom`).
2. **APIs & Services → OAuth consent screen**: pilih User Type **External**, isi nama
   app (mis. "Dashboard Konten BPOM Jayapura") dan email kontak, simpan (skip bagian
   scopes/test users, tidak wajib diisi untuk kasus ini).
3. **APIs & Services → Credentials → Create Credentials → OAuth client ID**:
   - Application type: **Web application**
   - Name: bebas (mis. `dashboard-konten-web`)
   - **Authorized JavaScript origins** → Add URI → isi origin dashboard GitHub Pages-mu
     (contoh: `https://marcomartinomarch2005.github.io` — **tanpa** path setelahnya)
   - Klik Create → copy **Client ID** yang muncul (bentuknya `xxxxx.apps.googleusercontent.com`)
4. Kembali ke Apps Script (Extensions → Apps Script di Sheet yang sama) → Project
   Settings → Script Properties → tambah 2 property baru:
   | Property | Value |
   |---|---|
   | `GOOGLE_CLIENT_ID` | Client ID dari langkah 3 (harus **persis sama** dengan yang dipakai di `index.html`) |
   | `ALLOWED_EMAILS` | daftar email Gmail yang diizinkan, pisah koma (mis. `owner@gmail.com,tim1@gmail.com`) |
5. Deploy ulang Web App kalau sudah pernah deploy sebelumnya (**Deploy → Manage
   deployments → ikon pensil → New version → Deploy**) supaya Script Properties baru
   ini kepakai.
6. Kasih tahu Claude Code Client ID dari langkah 3 — akan diisikan ke `GOOGLE_CLIENT_ID`
   di `index.html`.

**Kelola akses ke depannya:** tinggal edit isi `ALLOWED_EMAILS` di Script Properties
(tambah/hapus email, pisah koma) — tidak perlu deploy ulang untuk perubahan ini, cukup
save property-nya. Orang yang emailnya dihapus dari daftar otomatis ditolak saat request
API berikutnya (sesi yang sedang berjalan akan mentok begitu mereka refresh/reload).

---

## 7. Statistik postingan dari Repliz (tab "📊 Statistik" di dashboard)

Ditambahkan 1 Desember 2026. Apps Script menarik statistik dari **Repliz Public API** tiap pagi dan sore (06.00 & 18.00 WIT),
menyimpannya ke tiga tab baru di Sheet yang sama, lalu dashboard membacanya lewat `?action=stats`.

| Tab (dibuat otomatis) | Isi |
|---|---|
| `statistik` | satu baris per postingan per platform: views, reach, like, komentar, share, simpan, rata-rata ditonton, skip rate, retensi (TikTok/FB video), `kode` K-JPR hasil cocok otomatis, **`kode_manual`** (isi manual untuk mengoreksi; selalu menang) |
| `statistik_akun` | snapshot harian per akun: pengikut, reach/views/interaksi 30 hari |
| `statistik_harian` | metrik harian per platform (IG/FB reach, TikTok/YouTube views) untuk grafik tren |

**Langkah owner (sekali saja):**

1. **Cek paket Repliz.** Daftar & statistik **per postingan** butuh paket **Gold** ke atas; statistik per
   akun cukup Standard. Tanpa Gold, tab Statistik tetap menampilkan kartu akun dan tren harian, dan
   catatan di dashboard menyebut endpoint konten ditolak.
2. **Buat key API:** Repliz → Settings → **Public API** → salin *Access Key* dan *Secret Key*.
3. **Script Properties** (Apps Script → ⚙️ Project Settings → Script Properties), tambahkan:
   - `REPLIZ_ACCESS_KEY` = access key
   - `REPLIZ_SECRET_KEY` = secret key
   - opsional `REPLIZ_ACCOUNT_IDS` = `6aeab82bfc43f81b78543e87,6aeab88dfc43f81b78543f51,6aeab86afc43f81b78543f0f,6aeab8aefc43f81b78543f89`
     (IG, FB, TikTok, YouTube BBPOM Jayapura). Kalau kosong, akun dipilih otomatis dari nama "POM di Jayapura".
   - opsional `STATS_DAYS` = jumlah hari ke belakang yang diperbarui tiap sinkron (default `45`).
   Key **jangan** ditulis di kode, chat, atau repo.
4. **Sambung ulang Facebook Page di Repliz.** Page yang tersambung sebelum 13 Nov 2026 belum memberi izin
   `read_insights`, sehingga views/reach Facebook kosong (sudah terlihat pada uji 1 Des).
5. **Tempel `Code.gs` terbaru** ke editor Apps Script → Save.
6. Pilih fungsi **`syncRepliz`** → ▶ Run (izinkan akses UrlFetch & Sheets bila diminta). Cek tab
   `statistik` terisi dan lihat log di *Executions*.
7. Pilih fungsi **`pasangTriggerStatistik`** → ▶ Run **sekali** → trigger harian **06.00 dan 18.00 WIT**
   terpasang (sync sore ditambahkan 12 Des 2026, ±2 jam setelah jadwal posting 16.00). Aman dijalankan
   ulang (tidak dobel); konfirmasi dikirim ke Telegram. Ubah jam lewat `SYNC_JAM_` di `Code.gs`.
8. **Deploy ulang Web App** (Deploy → Manage deployments → ✏️ → Version: *New version* → Deploy).
   URL tetap sama, jadi `index.html` tidak perlu diubah.

**Catatan:**
- Postingan dicocokkan ke baris kalender dengan urutan: (1) `kode_manual`; (2) URL postingan sama dengan
  link di kolom `link_publikasi` baris kalender (dibandingkan per platform lewat ID postingan, tanpa syarat
  tanggal atau caption; sejak 16 Des 2026); (3) platform sama, tayang di tanggal rencana atau H+1, dan
  judul kalender berbagi kata dengan caption. Postingan lain tampil sebagai "di luar kalender".
  Cara termudah mencegah salah cocok: isi `link_publikasi` setelah konten tayang. Koreksi lain lewat kolom
  `kode_manual` di tab `statistik` (nilainya dipertahankan saat sinkron berikutnya).
- Kalau satu postingan gagal diambil (mis. izin FB), angka terakhir yang sudah tersimpan tidak ditimpa nol.
- Angka IG/FB baru stabil ±24 jam setelah tayang; Repliz menyimpan cache statistik 15 menit.

---

## 8. Link publikasi per platform (chip platform yang bisa diklik)

Chip platform di Tabel dan panel Kalender menjadi link ke postingannya. Ada dua sumber link:

- **Otomatis:** kolom `url` di tab `statistik` (hasil `syncRepliz`, §7). Postingan dihubungkan ke baris
  kalender lewat kode K-JPR di kolom `id` atau `catatan`. Untuk satu platform dipakai postingan ber-url
  dengan views terbanyak.
- **Manual:** kolom `link_publikasi` di tab `konten_kalender`, diisi lewat modal Edit (bagian
  "🔗 Link Publikasi") atau langsung di Sheets. Satu baris per platform di dalam sel:
  ```
  Instagram: https://www.instagram.com/p/...
  Facebook: https://www.facebook.com/...
  ```
  Link manual selalu menang atas link otomatis. Hanya URL `http(s)://` yang dipakai.

Aktivasi (sekali, setelah `Code.gs` versi 7 Des 2026):
1. **Tempel `Code.gs` terbaru** ke editor Apps Script → Save.
2. **Deploy ulang Web App** (Deploy → Manage deployments → ✏️ → Version: *New version* → Deploy).
3. Buka dashboard dan muat ulang. Header `link_publikasi` ditambahkan otomatis di ujung kanan tab
   `konten_kalender` pada permintaan pertama. Kolom lama tidak digeser.

Sebelum deploy ulang, link otomatis tetap tampil, tapi isian manual di modal Edit dikunci dengan
peringatan.

Arti chip: berwarna + ↗ = tertaut (✎ = diisi manual); kuning + ! = status "Sudah Tayang" tapi link
belum ada; abu-abu putus-putus = belum tayang. Di bawah status "Sudah Tayang" ada hitungan `🔗 n/m link`.

---

## 9. Audit log — siapa menambah, mengubah, menghapus konten

Sejak `Code.gs` versi 12 Des 2026, setiap simpan dari dashboard dicatat atas nama **email Google
yang login** (diambil server dari `id_token` yang sudah diverifikasi, bukan dari isian browser,
jadi tidak bisa dipalsukan).

Isinya:
- **Kolom baru di tab `konten_kalender`:** `dibuat_oleh`, `dibuat_pada`, `diubah_oleh`,
  `diubah_pada`. Ditambahkan otomatis di ujung kanan tanpa menggeser kolom lama. Di dashboard,
  modal **Edit** menampilkan "Dibuat oleh … / Terakhir diubah oleh …".
- **Tab baru `log_aktivitas`** (dibuat otomatis saat aksi pertama): satu baris per aksi berisi
  `waktu | email | aksi | id | judul | perubahan`.
  - `tambah`: isian awal konten.
  - `ubah`: hanya field yang berubah, format `status: "Naskah" → "Desain"`. Simpan tanpa perubahan
    tidak dicatat.
  - `hapus`: isi lengkap baris sebelum dihapus (JSON), supaya bisa dipulihkan manual.
- Penyimpanan dikunci (`LockService`) supaya dua orang yang menyimpan bersamaan tidak saling tabrak.

Aktivasi (sekali):
1. **Tempel `Code.gs` terbaru** ke editor Apps Script → Save.
2. **Deploy ulang Web App** (Deploy → Manage deployments → ✏️ → Version: *New version* → Deploy).
3. Muat ulang dashboard. Kolom audit muncul pada permintaan pertama; tab `log_aktivitas` muncul
   saat ada yang menyimpan.

Batasan:
- Hanya mencatat **mulai aktivasi**. Konten lama tampil "Pembuat/pengubah belum tercatat" sampai
  ada yang mengubahnya.
- Edit **langsung di Google Sheets** (bukan lewat dashboard) tidak masuk log ini; lihat
  *File → Version history* di Sheets. Supaya log lengkap, batasi akses edit Sheet ke owner saja
  dan beri anggota tim akses lewat dashboard (`ALLOWED_EMAILS`).
- Jangan mengedit atau menghapus baris di `log_aktivitas`. Kalau perlu lebih ketat, pasang
  *Data → Protect sheets and ranges* pada tab itu (hanya owner yang boleh edit; script jalan
  sebagai owner sehingga tetap bisa menulis).
- Nama tab bisa diganti lewat Script Property `LOG_TAB` (opsional).

### 9.1 Notifikasi Telegram per perubahan

Sejak 12 Des 2026, setiap baris `log_aktivitas` juga dikirim ke Telegram lewat bot yang sama
dengan reminder (langkah 4). Contoh:

```
✏️ Konten diubah
👤 anggota@gmail.com
📌 Masak Besar Saat Natal, Simpan Makanan dengan Benar (20 Des 2026)
• status: Draft → Desain selesai
🕐 12 Des 2026, 10.12 WIT
```

Default: dikirim langsung per perubahan ke `TELEGRAM_CHAT_ID`; perubahan oleh **pemilik script**
(akun yang men-deploy) tidak dikirim. Kalau Telegram gagal, simpan tetap berhasil (hanya
notifikasinya yang hilang; log di Sheet tetap tercatat).

Script Properties opsional:

| Property | Isi |
|---|---|
| `NOTIFY_CHANGES` | `off` untuk mematikan notifikasi perubahan |
| `NOTIFY_SKIP_EMAILS` | email yang perubahannya tidak dikirim, pisah koma. Kalau diisi, menggantikan default (pemilik script ikut dikirim kecuali dicantumkan) |
| `TELEGRAM_CHAT_ID_LOG` | chat/grup khusus notifikasi perubahan; kosong = sama dengan reminder |

Aktivasi: tempel `Code.gs` terbaru → Save → deploy ulang (*New version*). Kalau muncul
*Authorization required*, setujui (izin baru untuk membaca email akun pemilik script).

---

## 10. Kontributor — hanya mengajukan, owner yang mereview

Untuk orang yang boleh menyumbang naskah, foto, atau video tanpa bisa mengubah kalender tim.

### 10.1 Peran

| Daftar di Script Properties | Bisa apa |
|---|---|
| `ALLOWED_EMAILS` | akses penuh: semua konten, edit, hapus, statistik, **review pengajuan** |
| `KONTRIBUTOR_EMAILS` (baru) | hanya melihat **pengajuannya sendiri** (termasuk statistiknya setelah tayang, §10.5), mengajukan konten baru, memperbaiki pengajuan selama statusnya *Menunggu Review* / *Perlu Revisi*. Tidak bisa menghapus, mengubah status, melihat konten tim, atau melihat statistik akun |

Kontributor cukup dicantumkan di `KONTRIBUTOR_EMAILS` (pisah koma), tidak perlu juga di
`ALLOWED_EMAILS`. Kalau satu email ada di dua daftar, akses penuh yang berlaku. Semua
batasan dijaga di Apps Script (bukan cuma disembunyikan di browser).

### 10.2 Alur

1. Kontributor unggah file ke Google Drive-nya sendiri, bagikan (*siapa saja yang punya link* atau ke owner), lalu di dashboard klik **＋ Ajukan Konten** dan isi judul, tanggal usulan, format, platform, link Drive (wajib), catatan. Status otomatis **Diajukan** (label *Menunggu Review*).
2. Owner dapat notifikasi Telegram "📥 Pengajuan baru", dan banner hijau di dashboard. Buka kontennya (tombol **Review**):
   - **✅ Setujui →** pilih status lanjut: *Naskah Selesai*, *Desain Selesai*, atau *Siap Tayang*. Setelah itu proses biasa (jadwal Repliz, dst.).
   - **🔁 Minta revisi** + catatan wajib → status **Perlu revisi** (kolom `catatan_review`).
3. Kontributor melihat banner oranye "butuh tindakan", membuka konten (tombol **Perbaiki**), membaca catatan reviewer, memperbaiki, lalu **Ajukan ulang** → kembali *Diajukan*, owner dikabari "🔁 Revisi diajukan ulang".
4. Setiap status konten kontributor diubah orang lain (disetujui, perlu revisi, terjadwal, sudah tayang, dihapus), kontributor dapat pesan Telegram pribadi dari bot.

Status baru di Sheet: `Diajukan`, `Perlu revisi`. Kolom baru: `catatan_review` (dibuat
otomatis di ujung kanan saat pertama dipakai). Tab baru: `telegram_users`
(`email | chat_id | nama | ditautkan_pada`).

### 10.3 Menautkan Telegram kontributor (sekali saja)

1. Kontributor klik **🔔 Hubungkan Telegram** di header dashboard → muncul kode 6 huruf dan tombol *Buka @bbpomjpr_dash_bot*.
2. Di Telegram tekan **Start** (atau kirim kodenya ke bot).
3. Kembali ke dashboard, klik **Cek tautan** → bot membalas "✅ Telegram tertaut".

Kode berlaku 30 menit. Penautan diproses saat tombol *Cek tautan* ditekan (membaca
`getUpdates` bot), jadi **tidak perlu trigger tambahan**. Catatan: jangan pasang webhook
pada bot ini, karena `getUpdates` tidak jalan kalau bot memakai webhook.

### 10.4 Aktivasi

1. Tempel `Code.gs` terbaru → Save → **Deploy → Manage deployments → Edit → New version → Deploy**.
2. Script Properties: tambah `KONTRIBUTOR_EMAILS` = email kontributor (mis. `viva@gmail.com`).
3. Opsional: `TELEGRAM_BOT_USERNAME` (default `bbpomjpr_dash_bot`), `DASHBOARD_URL` (link di pesan bot; default URL GitHub Pages).
4. Pastikan dashboard (`index.html`) versi terbaru sudah ter-push ke GitHub Pages.
5. Kontributor login dengan tombol Google Sign-In yang sama (tidak perlu didaftarkan di Google Cloud, lihat §6).

### 10.5 Statistik untuk kontributor

Tab **📊 Statistik** juga terbuka untuk kontributor, tetapi server hanya mengirim postingan
yang tercocokkan dengan konten yang **dia ajukan**. Bagian *Akun* (pengikut, reach 30 hari)
dan *Tren harian* (angka seluruh akun BBPOM) tidak dikirim ke kontributor.

Pencocokan postingan ↔ konten memakai kode. Pengajuan kontributor yang belum punya kode
K-JPR otomatis memakai kode cadangan `U-` + 8 karakter awal id barisnya (mis. `U-3bf30c1c`),
dicocokkan saat `syncRepliz` (06.00 / 18.00 WIT) dengan aturan biasa: platform sama, tayang
di tanggal rencana atau H+1, judul berbagi kata dengan caption. Kalau owner menulis kode
K-JPR di catatan konten itu, kode K-JPR yang dipakai. Pencocokan keliru dikoreksi seperti
biasa lewat kolom `kode_manual` di tab `statistik` (isi dengan kode K-JPR atau `U-...`).
Baris tim tanpa kode K-JPR tidak berubah perilakunya.

---

## 11. Manajemen pengguna dari dashboard (khusus admin)

Tombol **👥 Pengguna** di header (hanya tampil untuk admin) membuka daftar semua pengguna:
tambah email baru beserta perannya, ganti peran lewat pilihan di tiap baris, atau hapus (🗑).

| Peran | Disimpan di Script Property | Bisa apa |
|---|---|---|
| Admin | `ADMIN_EMAILS` (baru) | akses penuh + kelola pengguna |
| Editor | `ALLOWED_EMAILS` | akses penuh (edit, review, statistik) |
| Viewer | `VIEWER_EMAILS` (baru) | hanya **melihat** seluruh dashboard (tabel, kalender, detail konten, statistik lengkap). Semua tombol ubah disembunyikan dan server menolak setiap penulisan (tambah, ubah, hapus, geser jadwal, review, kelola pengguna) |
| Kontributor | `KONTRIBUTOR_EMAILS` | ajukan konten & lihat pengajuannya sendiri (§10) |

- **Pemilik script** (akun yang men-deploy Web App) selalu admin, tidak perlu dicantumkan di daftar mana pun, dan tidak bisa diubah/dihapus dari dashboard. Ini pengaman agar tidak ada yang terkunci keluar.
- Admin tidak bisa mengubah atau menghapus akunnya sendiri dari dashboard (minta admin lain, atau edit Script Properties).
- Satu email hanya punya satu peran; mengganti peran memindahkannya antar-daftar.
- Menghapus pengguna: ia tidak bisa login lagi (permintaan berikutnya ditolak), konten buatannya tetap ada, tautan Telegram-nya dihapus dari tab `telegram_users`.
- Setiap tambah/ubah/hapus tercatat di tab `log_aktivitas` (aksi `tambah pengguna` / `ubah peran` / `hapus pengguna`) dan **selalu** dikirim ke Telegram, termasuk yang dilakukan pemilik.
- Script Properties tetap bisa diedit langsung seperti sebelumnya; panel dashboard hanya cara yang lebih mudah.

Aktivasi: tempel `Code.gs` terbaru → Save → deploy *New version*. Tidak ada property wajib
baru; isi `ADMIN_EMAILS` hanya kalau ingin admin selain pemilik (atau tambahkan lewat panel).

---

## 12. Laporan Kinerja Media Sosial (📑 Laporan)

Tombol **📑 Laporan** di toolbar (Admin, Editor, Viewer; tidak untuk Kontributor) membuka
laporan siap cetak berkop BBPOM di Jayapura.

**Pengaturan:**
- **Periode**: Bulan ini, Bulan lalu, 30/7 hari terakhir, Triwulan, Semester, Tahun ini, atau tanggal bebas (mulai–selesai).
- **Platform**: Instagram, Facebook, TikTok, YouTube (centang yang mana saja).
- **Bagian opsional** (bisa dimatikan): banding periode sebelumnya, konten terbaik, rencana vs realisasi, catatan analisis.
- Pilihan platform, bagian opsional, dan preset periode diingat di browser masing-masing.

**Isi laporan:**
1. **Ringkasan** — konten tayang, views, reach, interaksi, ER, pertumbuhan pengikut (+ naik/turun vs periode sebelumnya bila banding aktif).
2. **Kinerja per platform** — tabel per platform + grafik views per platform dan tren harian akun.
3. *(opsional)* **Konten terbaik** — 10 teratas menurut views.
4. *(opsional)* **Rencana vs realisasi** — baris kalender di periode itu (tanpa pengajuan yang belum disetujui) vs yang benar-benar tayang, daftar yang belum tayang, dan jumlah konten di luar kalender.
5. *(opsional)* **Catatan analisis** — kalimat kesimpulan dari angka; **bisa diedit langsung** sebelum dicetak.

**Cetak / PDF:** tombol *🖨 Cetak / Simpan PDF* → pilih printer atau *Save as PDF* (A4 tegak).
Nama file otomatis `Laporan Kinerja Medsos BBPOM Jayapura <mulai> sd <selesai>`.

**Cara menghitung (tertulis juga di kaki laporan):**
- Pembanding = periode dengan panjang sama tepat sebelum periode terpilih. Kalau periode pembanding belum punya data unggahan (mis. sebelum sinkron Repliz dimulai), perbandingan tidak ditampilkan.
- Views/reach/interaksi per unggahan adalah angka kumulatif per sinkron terakhir, dihitung ke tanggal tayangnya.
- Pertumbuhan pengikut = pengikut snapshot terakhir ≤ tanggal selesai dikurangi snapshot terakhir sebelum tanggal mulai (tab `statistik_akun`). Kalau riwayat baru mulai di tengah periode, angkanya diberi tanda `*` dengan keterangan "sejak …".
- Data diambil dari tab `statistik`, `statistik_harian`, `statistik_akun` (sinkron 06.00 & 18.00 WIT). Laporan hanya selengkap riwayat sinkron.

Aktivasi: tempel `Code.gs` terbaru → deploy *New version* (riwayat pengikut ditambahkan ke
respons statistik) dan pastikan `index.html` terbaru sudah ter-push.

---

## 13. Ketahanan sel tanggal (15 Des 2026)

Insiden: baris baru yang ditulis lewat API/konektor menyimpan `tanggal` sebagai **angka serial tanpa format tanggal**. `doGet` lalu gagal mengurutkan (`(a.fields.tanggal || "").localeCompare is not a function`), sehingga seluruh dashboard tidak memuat data.

Perbaikan:
- `Code.gs`: fungsi baru `cellDateStr_(v, withTime)` mengubah Date, angka serial Sheets, atau teks menjadi `yyyy-MM-dd` (kolom audit `*_pada`: `yyyy-MM-dd HH:mm:ss`). Dipakai di `readAllRows_` untuk `tanggal`/`tanggal_asal` dan kolom audit.
- `Code.gs`: pengurutan `doGet` memakai `String(...)`.
- `index.html`: `toRow` memaksa `tanggal` dan `tanggal_asal` menjadi string.

Aktivasi: tempel `Code.gs` terbaru → **Deploy → Manage deployments → ✏️ → New version → Deploy** (URL tetap), lalu push `index.html`.

## 14. Mode Feed di tab Kalender (16 Des 2026)

Tombol **Kalender / Feed** di kepala tab Kalender (hanya admin, editor, viewer; kontributor tidak melihatnya). Mode Feed menampilkan konten bulan yang dipilih seperti feed profil:
- **Instagram**: grid 3 kolom, potongan 3:4;
- **TikTok**: grid 3 kolom, rasio perkiraan 3:4;
- **YouTube Shorts**: kartu 9:16;
- **Facebook**: timeline, caption 3 baris + media 4:5 (perkiraan).

Konten sudah tayang, terjadwal, dan dalam produksi bisa disaring dengan chip. Klik tile untuk panel: area yang terpotong di grid, sumber cover, caption (mode FB), dan cek keragaman dengan 2 cover tetangga.

Backend (baca-saja, pengecualian AGENTS.md §6):
- `?action=feed&bulan=YYYY-MM[&refresh=1]` → `readFeed_`: per baris bulan itu cari folder konten (`drive_folder_url`, kalau kosong lewat kode K-JPR di `catatan`), lalu pilih cover `04_SIAP_TAYANG/video/cover_*1080x1920*` → slide 1 `carousel/*slide01*` → placeholder, dan caption terbaru di `caption/`. Hasil di-cache 6 jam; tombol **↻ Pindai ulang** memaksa pindai ulang.
- `?action=thumb&bulan=YYYY-MM&file=<id>` → `readThumb_`: thumbnail ±360 px sebagai data URI (Drive API `thumbnailLink`, cadangan `DriveApp.getThumbnail()`). Hanya file yang muncul di hasil pindai bulan itu yang dilayani; file Drive tetap privat.

Aktivasi: tempel `Code.gs` terbaru → **Deploy → Manage deployments → ✏️ → New version → Deploy** (URL tetap), lalu push `index.html`. Izin Drive dan UrlFetch sudah dipakai fitur lain. Kalau Apps Script meminta otorisasi ulang, setujui dengan akun pemilik. Pindai pertama satu bulan bisa makan waktu ±1 menit.

---

## 15. Arsipkan dari Repliz (16 Des 2026)

Untuk konten yang tayang lewat Repliz tanpa pernah diunggah ke Drive (pengecualian tulis AGENTS.md §6). Di mode Feed, panel konten yang **belum punya cover** dan punya link publikasi menampilkan tombol **🗄️ Arsipkan dari Repliz** (hanya admin dan editor). Setelah dikonfirmasi, `POST _method=ARSIP` → `arsipRepliz_`:

1. **Cari postingan** di Repliz lewat link publikasi (isian manual di `link_publikasi`, atau link otomatis dari tab statistik), urutan Instagram → Facebook → TikTok → YouTube. Pencarian mundur dari postingan terbaru sampai 3 hari sebelum tanggal rencana (maks 10 halaman).
2. **Folder**: folder di `drive_folder_url` (kalau yang tertaut `04_SIAP_TAYANG`, dipakai induknya) → folder ber-kode K-JPR di Drive → folder baru `01_KONTEN/YYYY/YYYY-MM_Bulan/<kode>_<Nama_Tema>/`. Baris tanpa kode mendapat kode manual `K-JPR-YYYY-MM-Mnn` berikutnya (nomor terbesar di Sheet dan nama folder bulan itu + 1).
3. **File** di `04_SIAP_TAYANG/` (nama yang sudah ada dilewati, tidak ditimpa):
   - video → `video/<slug>_<reels|video>_<ddmmyyyy>_repliz.mp4` + `video/cover_<slug>_repliz.jpg` (dipakai Feed sebagai cover);
   - carousel/foto → `carousel/<slug>_slide01.jpg`, `slide02`, …;
   - caption → `caption/caption_<slug>[-reels]_<ddmmmyyyy>_repliz.txt` dengan judul bagian `## Instagram & Facebook`.
   File di atas 45 MB atau yang gagal diunduh hanya dicatat. TikTok dan YouTube lewat Repliz hanya memberi cover kecil (tanpa file video), jadi Instagram/Facebook selalu didahulukan.
4. **Catatan**: `LANJUTAN_PRODUKSI.md` di folder konten ditambah blok sumber (permalink, jam tayang WIT, daftar file, yang gagal).
5. **Sheet**: kode di awal `catatan` dan `drive_folder_url` diisi lewat `updateRecord_` (kolom audit + `log_aktivitas` aksi `ubah`), lalu log `arsip repliz` berisi daftar file. Cache Feed bulan itu dibuang supaya cover langsung muncul.

Folder induk: Script Property `KONTEN_ROOT_ID` (ID folder `01_KONTEN`). Kalau kosong, dicari otomatis sekali (folder `01_KONTEN` di bawah `Dashboard`) lalu disimpan. Kalau ketemu lebih dari satu, isi manual.

Aktivasi: tempel `Code.gs` terbaru → **Deploy → Manage deployments → ✏️ → New version → Deploy**, lalu push `index.html`. Izin Drive (tulis) dan UrlFetch sudah dipakai fitur upload kontributor dan sinkron Repliz.

---

## 16. Agenda Setting bulanan (percontohan Desember 2026)

Gunakan dua tab di spreadsheet kalender yang sama. Pertahankan urutan header dan format teks biasa untuk bulan, ID dan stempel waktu.

- `agenda_setting` menyimpan satu baris per agenda prioritas. Urutannya `id_agenda, bulan, nomor, judul, deskripsi, framing, dokumen_url, halaman, tema, pesan_kunci, hari_besar, dibuat_oleh, dibuat_pada, diubah_oleh, diubah_pada`.
- `agenda_konten` menyimpan satu baris per pasangan unik. Urutannya `id_agenda, id_konten, peran, dibuat_oleh, dibuat_pada`. Ambil ID permanen dari kolom A kalender. Peran yang tersedia adalah Utama, Pendamping, Pembuka dan Penutup.

Untuk bulan berikutnya, salin PDF pusat ke subfolder privat `00_AGENDA_SETTING/` di folder bulan. Catat link Drive PDF dan halaman tiap poin. Gunakan ID seperti `AGS-2026-12-01` dan bulan `2026-12`. Isi tema, pesan kunci dan hari besar pada satu baris bulan tersebut, satu pesan atau tanggal per baris teks. Cocokkan hasil ekstraksi dengan PDF dan periksa revisi sebelum memasukkan data melalui konektor Sheets. Pertahankan ID saat mengubah uraian. Catat perubahan di log aktivitas.

Setelah memperbarui deployment Web App yang sama dengan Code.gs terbaru, buka Agenda Setting dan pilih bulan. Admin/editor dapat menambah, menghubungkan dan melepas konten. Saat menambah, periksa usulan kode manual di catatan terhadap folder bulan karena saran hanya membaca kalender. Viewer hanya membaca. Kontributor tidak mendapat data agenda. GET `action=agenda&bulan=YYYY-MM` membaca daftar. POST `_method=AGENDA` memproses `link`, `unlink` atau `create` dengan kunci dan audit yang sama seperti kalender.

Satu publikasi berstatus Posted dengan tautan platform di link_publikasi mencentang satu agenda. Tautan otomatis statistik belum dihitung. Agenda dengan sebagian konten tayang tetap muncul pada filter pekerjaan tersisa. Konten hilang tidak dihitung dan relasinya dapat dilepas. Cetak laporan mencakup semua agenda bulan terpilih dan tautan bukti, termasuk ketika memakai filter. Perbarui untuk membaca ulang Sheet.

---

## Setelah semua langkah di atas selesai

Kasih tahu Claude Code / AI sesi berikutnya. Yang perlu di-update di kode:
- `index.html` — isi `API_URL` dengan URL dari langkah 2.6, dan `GOOGLE_CLIENT_ID` dengan Client ID dari langkah 6.3
- `PROTOCOL.md` §1 dan §8 — sudah diupdate untuk arsitektur baru, tinggal isi Sheet ID kalau perlu direferensikan

Setelah dashboard terkonfirmasi jalan dengan data dari Sheets, `apps_script_proxy.js`
lama dan folder `worker/` (draft proxy Airtable) bisa dianggap arsip — sudah tidak
dipakai di arsitektur baru ini.
