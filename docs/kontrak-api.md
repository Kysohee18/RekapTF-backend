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
