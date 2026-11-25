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
