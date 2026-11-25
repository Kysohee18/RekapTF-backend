# Audit kontrak API sebelum dompet

Dokumen ini mencatat kontrak yang dipakai APK saat ini dan keputusan kompatibilitas
untuk penambahan dompet, pengeluaran, dan statistik. Rujukan kode: `main.go`,
`resources.go`, dan klien Android `RekapRepository.kt`, `IncomeModels.kt`.

## Rute yang terdaftar

| Metode | Rute | Keterangan |
|---|---|---|
| GET | `/health` | Status penyimpanan dan mode penyedia |
| POST | `/v1/auth/register`, `/v1/auth/login`, `/v1/auth/google`, `/v1/auth/google/link` | Masuk dan penautan akun |
| POST | `/v1/auth/refresh`, `/v1/auth/logout` | Rotasi sesi |
| GET | `/v1/account` | Profil akun aktif |
| GET/POST | `/v1/categories`, `/v1/payers`, `/v1/saved-recaps` | Daftar dan tambah |
| GET/PUT/DELETE | `/v1/{collection}/{id}` untuk `categories`, `payers`, `saved-recaps`, `transactions`, `drafts` | Baca, ubah, hapus |
| GET | `/v1/transactions`, `/v1/drafts` | Daftar dengan `q`, `from`, `to` |
| POST | `/v1/transactions` | Pemasukan manual dengan `requestId` |
| POST | `/v1/drafts/extract`, `/v1/drafts/extract-text` | Ekstraksi bukti |
| POST | `/v1/drafts/{id}/confirm` | Konfirmasi draf menjadi transaksi |
| GET | `/v1/recap?from=&to=` | Total, jumlah, dan rincian |

## Kontrak rekap yang dibaca APK

APK membaca `from`, `to`, `total`, `count`, dan `items` (`Recap` di
`IncomeModels.kt`). `total` saat ini berarti jumlah pemasukan. Rincian memakai
bentuk transaksi yang sama dengan daftar transaksi.

Keputusan kompatibilitas:

1. `total` dipertahankan sebagai jumlah pemasukan. Penambahan pengeluaran tidak
   mengubah arti `total` agar APK lama tetap benar.
2. Field baru ditambahkan tanpa menghapus field lama: `income`, `expense`, `net`,
   dan `walletId`.
3. Setiap field baru wajib punya nilai bawaan yang aman bila tidak dikirim.

## Status dan kode kegagalan yang sudah dipakai

| Status | Pemakaian |
|---|---|
| 400 | Payload tidak valid atau input di atas batas |
| 401 | Sesi tidak ada, kedaluwarsa, atau token salah |
| 404 | ID tidak valid atau data bukan milik akun |
| 409 | Bentrok data, termasuk `requestId` dengan sumber berbeda |
| 503 | Penyedia ekstraksi belum dikonfigurasi |

Kode kegagalan stabil yang sudah dipakai APK dipertahankan; kode baru ditambahkan
sebagai nilai tambahan, bukan pengganti.

## Keputusan yang menunggu Codex

1. Cakupan pengeluaran: `rules.md` menyebut pengeluaran di luar rilis awal,
   sedangkan brief dompet meminta pengeluaran. Perlu keputusan SRS sebelum rilis.
2. Arti `total` pada rekap: tetap pemasukan (usulan) atau berubah menjadi selisih.
3. Saldo awal, saldo aktual, dan transfer antar-dompet: ditunda sampai ada aturan.
4. `payerId` pada pengeluaran: dibiarkan kosong atau memakai kelompok pengirim
   yang sama.

## Rencana migrasi

1. Tambah `wallets` dengan satu dompet bawaan per akun.
2. Tambah `transactions.type` dan `transactions.wallet_id` sebagai kolom nullable.
3. Isi dompet bawaan untuk transaksi lama, lalu isi `type = 'income'`.
4. Jalankan ulang migrasi tanpa membuat dompet ganda.
5. Tegakkan `NOT NULL` setelah backfill selesai dan terverifikasi.

## Status implementasi dompet (siap ditinjau Codex)

Langkah 1 rencana migrasi sudah dikerjakan dengan pendekatan normalisasi yang
sama seperti resource lain: tabel `wallets` memakai kolom bertipe `name`,
`note`, dan `archived`; payload JSON hanya menyimpan kunci milik versi lama.
Migrasi berjalan di dalam `migrateNormalizedRecords` sehingga idempoten
(`rekaptf_schema_migrations`, advisory lock) dan membuat kolom yang belum ada.

| Metode | Rute | Isi |
| --- | --- | --- |
| GET | `/v1/wallets` | Daftar dompet milik akun, dukung `q` untuk nama/catatan |
| POST | `/v1/wallets` | Buat dompet: `name` wajib, `note` opsional |
| GET | `/v1/wallets/{id}` | Ambil satu dompet milik akun |
| PUT | `/v1/wallets/{id}` | Ubah `name`, `note`, atau `archived` |
| DELETE | `/v1/wallets/{id}` | Hapus dompet yang belum dipakai transaksi |

Bentuk balasan: `{"id", "name", "note", "archived"}`. Validasi: nama 1-120
karakter, catatan maksimal 1000 karakter, akun lain mendapat 404.

Belum dikerjakan dan tetap menunggu keputusan:

1. `transactions.type` dan `transactions.wallet_id` (langkah 2-5).
2. Aturan hapus: arsipkan bila dompet sudah dipakai, tolak dengan 409.
3. Satu dompet bawaan per akun beserta indeks unik parsial.
4. Filter rekap per dompet dan penambahan `income`, `expense`, `net`.

## Status lanjutan: jenis transaksi, dompet, dan angka rekap

Migrasi versi `typed_business_records_v2` menambahkan kolom bertipe
`transactions.type` (bawaan `income`), `transactions.wallet_ref`,
`drafts.type`, `drafts.wallet_ref`, dan `categories.type`. Migrasi kini
idempoten: kolom memakai `IF NOT EXISTS`, fungsi sinkron memakai
`CREATE OR REPLACE`, trigger dibuat ulang, dan `CHECK` bernama agar aman
dijalankan pada database yang sudah pernah dimigrasi.

Aturan yang berlaku sekarang:

1. `POST/PUT /v1/transactions` menerima `type` (`income` atau `expense`,
   kosong berarti `income`) dan `walletId` opsional. `walletId` harus milik
   akun yang sama; dompet akun lain menghasilkan 400.
2. `GET /v1/recap` mengembalikan `total` (tetap jumlah pemasukan), ditambah
   `income`, `expense`, dan `net = income - expense`; `count` dan `items`
   tidak berubah.
3. Draf menerima `type` dan `walletId` yang sama supaya saran pengeluaran bisa
   disimpan sebelum konfirmasi.

Belum dikerjakan dan tetap perlu keputusan Codex:

1. Dompet bawaan otomatis dan indeks unik satu dompet bawaan per akun.
2. `DELETE /v1/wallets/{id}`: arsipkan bila sudah dipakai (409), bukan hapus.
3. Kunci asing `wallet_ref` ke `wallets` setelah semua baris terisi.
4. `categories.type` belum dipakai untuk menolak kategori lintas jenis.

## Status setelah putaran lanjutan

| Perilaku | Status |
| --- | --- |
| `categories.type` (`income`/`expense`, bawaan `income`) | Selesai, migrasi v4 |
| Transaksi ditolak bila jenis kategori berbeda | Selesai, 400 |
| `GET /v1/recap?walletId=...` menyaring item dan total | Selesai, dompet akun lain 404 |
| `DELETE /v1/wallets/{id}` | Dompet terpakai diarsipkan (`archived=true`), dompet kosong dihapus |
| `wallets.is_default` + indeks unik parsial | Migrasi `wallet_default_v1`, satu dompet bawaan per akun |
| Dompet bawaan otomatis untuk akun lama | Seed migrasi `wallet_default_v1` |
| `PUT /v1/wallets/{id}` tanpa `archived`/`isDefault` | Nilai lama dipertahankan |

Belum terverifikasi dan menjadi bahan QA Codex:

1. Migrasi `wallet_default_v1` dan `typed_business_records_v4` hanya diuji
   secara statis; belum dijalankan pada PostgreSQL nyata (`REKAP_TEST_DATABASE_URL` kosong).
2. `is_default` belum dipakai untuk memilih dompet saat transaksi tanpa `walletId`.
3. `wallet_ref` belum memakai foreign key ke `wallets`.
4. `categories.type` lama diisi `income` lewat backfill; kategori pengeluaran
   lama perlu ditinjau manual.

## Putaran bukti dan dompet bawaan

| Perilaku | Status |
| --- | --- |
| Bukti transfer tanpa kata "Livin" | Diterima bila ada penanda transfer berhasil dan bukan gagal/pending |
| Struk belanja dan nota penjualan | Diterima bila minimal dua penanda struk dan ada nominal |
| Bukti gagal, pending, atau tanpa nominal | Tetap 422 |
| Transaksi tanpa `walletId` | Memakai dompet `isDefault` yang belum diarsipkan |
| Tidak ada dompet bawaan | `walletId` dibiarkan kosong seperti perilaku lama |

Batas yang masih terbuka:

1. Pesan galat OCR masih menyebut struk/transfer; teks kampanye produk perlu ditinjau Codex.
2. `source` draf OCR tetap `livin` untuk kompatibilitas APK, walau bukti berasal dari struk.
3. Saran jenis pemasukan/pengeluaran dari OCR belum disimpan; pengguna tetap memilih saat konfirmasi.
4. Migrasi PostgreSQL belum dieksekusi pada database uji.

## Koreksi hasil QA

### Rekap lama vs statistik

- `GET /v1/recap` memakai himpunan **pemasukan saja**: `total`, `count`, dan
  `items` konsisten satu sama lain dan kompatibel dengan APK lama.
- `GET /v1/recap/stats` adalah kontrak terpisah: `income`, `expense`, `net`,
  `count` gabungan, `incomeCount`, `expenseCount`, `items` gabungan, `walletId`.
- Filter `from`, `to`, dan `walletId` dipakai bersama oleh kedua rute.

### Konfirmasi draf

- Konfirmasi yang sudah punya hasil tersimpan mengembalikan **200** beserta
  transaksi yang sama (idempoten).
- **409** hanya untuk draf berstatus `converted` yang tidak punya hasil
  tersimpan, yaitu data lama yang tidak konsisten.
- Urutan dompet saat konfirmasi: dompet yang dipilih pengguna, lalu dompet
  pada draf, lalu dompet bawaan yang aktif. Dompet pilihan yang hilang atau
  sudah diarsipkan menghasilkan 400.

### Dompet bawaan

- Pendaftaran email dan Google membuat satu dompet bawaan di mode demo dan
  PostgreSQL.
- Mengarsipkan atau menghapus dompet bawaan ditolak sampai ada dompet
  pengganti ditetapkan; menetapkan default baru otomatis mencabut default lama.
- Dompet arsip tetap dapat dibaca untuk riwayat.
- Migrasi `wallet_backfill_v1` mengisi `walletId` transaksi lama dari dompet
  bawaan tanpa mengubah ID, nominal, tanggal, atau total historis.

### Label sumber dan arah uang

- Draf dari struk dan nota masih dilabeli `source = "Livin’ by Mandiri"`
  karena field lama dipakai APK. Ini label sumber yang tidak akurat, bukan
  penanda arah uang.
- Kontrak berikutnya perlu memisahkan `documentKind` (transfer, struk
  penjualan, struk belanja, nota) dari `direction` (income, expense), lalu
  memetakan `source` lama sebagai alias baca.
