# Serah terima backend Express RekapTF

## Keadaan Git dan cakupan

- Worktree: `D:\KULIAH\semester-5\pam\TUBES\RekapTF-backend-express-main`, branch `main`.
- Saat mulai: `HEAD` `b6caa50`, `MERGE_HEAD` `8076a08`; konversi sudah di-stage dan merge belum ditutup.
- Baseline kontrak Fiber: `D:\KULIAH\semester-5\pam\TUBES\RekapTF-backend`, `develop-wallet` `463cc25` beserta perubahan lokal `cmd/api`, `internal`, dan migrasi dompet. Sumber ini tidak diubah dan dipakai untuk image rollback.
- Perubahan hanya backend: Go/Fiber di root diganti runtime Node.js 24 + Express di `express/`; Dockerfile root, CI, README, `.dockerignore`, dan `docs/kontrak-api.md` ikut disesuaikan. Android, SRS, dan repo pengumpulan tidak disentuh.
- Struktur: `express/src/app.js` (middleware), `routes/index.js` (rute), `handlers/` (HTTP), `services/` (validasi/token/rekap), `providers/` (Google/DeepSeek), `repositories/` (memori/PostgreSQL/migrasi).

## Perilaku yang dipertahankan

| Area | Implementasi |
| --- | --- |
| Akun dan sesi | Registrasi, login, refresh rotation, logout, profil. Klaim JWT (`iss`, `aud`, `jti`, `sub`) tetap kompatibel dua arah; sesi Fiber diterima Express dan sebaliknya |
| Google | Verifikasi ID token, penautan akun, issuer lama, satu identitas per akun; kegagalan memakai `code` stabil |
| Dompet | Satu bawaan aktif per akun, transfer bawaan atomik, arsip dompet yang masih dipakai, transaksi tanpa dompet memakai bawaan |
| Transaksi | `requestId` 32 hex, replay 200 dengan ID sama termasuk retry bersamaan; validasi kategori/pembayar/dompet per akun |
| Draf | Konfirmasi atomik dengan lock baris, replay 200, konflik 409 untuk draf tanpa hasil |
| Rekap | `total` tetap pemasukan-saja; `/v1/recap/stats` menambah income/expense/net; filter tanggal inklusif dan `walletId` |
| Nominal | JSON integer sesuai PostgreSQL `bigint`/Android `Long`; agregat overflow ditolak |
| OCR | ML Kit Android untuk teks/bidang. Draf terstruktur tanpa AI; potongan bidang dan gambar utuh memakai DeepSeek vision dengan batas 4 MiB/dimensi. Mock di tes |
| Migrasi | Ledger Fiber (`typed_business_records_v4`, `wallet_default_v1..v3`, `wallet_backfill_v1`, `wallet_reference_fk_v1`) plus penyesuaian identitas Google; atomik dengan advisory lock, idempoten |

## Verifikasi terbaru

Lingkungan: Windows, Node.js **v24.11.0**, npm **11.21.3**, Docker 29.1.3, PostgreSQL **17** (`postgres:17-alpine`) pada database QA lokal terisolasi `rekaptf_qa`. Kredensial QA hanya lewat `REKAP_TEST_DATABASE_URL` dan variabel runtime; tidak ditulis ke repo/dokumen. **Bukan Neon, Azure, staging, atau produksi.**

| Perintah | Exit | Hasil |
| --- | --- | --- |
| `npm ci` (dari `express`) | 0 | 97 paket, lockfile |
| `npm run lint` | 0 | `lint OK` |
| `REKAP_REQUIRE_POSTGRES=1 REKAP_TEST_DATABASE_URL=… npm test` | 0 | **28 lulus, 0 gagal, 0 dilewati** |
| `REKAP_TEST_DATABASE_URL=… npm run test:postgres` | 0 | **9 lulus, 0 gagal** |
| `npm run test:postgres` tanpa DSN | 1 | pesan bahwa uji PostgreSQL tidak dijalankan; tidak diklaim lulus |
| `docker build -t rekaptf-express:qa .` (root) | 0 | image Express |
| `docker build -t rekaptf-fiber:qa .` (sumber Fiber) | 0 | image rollback |

Cakupan PostgreSQL: skema baru, upgrade skema Fiber dengan data contoh, migrasi diulang tanpa duplikasi, pemulihan dompet bawaan terarsip, identitas Google lama, rollback transaksi dompet, batas `bigint`, persistensi setelah restart, isolasi dua akun, retry `requestId` bersamaan, dan konfirmasi draf atomik paralel.

## Bukti peralihan Fiber → Express → Fiber

Satu database QA dipakai bergantian oleh image `rekaptf-fiber:qa` (port 18080) dan `rekaptf-express:qa` (port 18081), dengan `JWT_SECRET` yang sama.

1. Fiber membuat akun sintetis dan transaksi pemasukan Rp125.000.
2. Express menerima login akun lama (200), menerima access token Fiber (200), dan mengulang `requestId` yang sama (200, ID identik).
3. Express menulis pengeluaran Rp10.000; Express melakukan refresh token dan Fiber menerima token rotasi Express (200).
4. Setelah kembali ke Fiber, Fiber membaca kedua transaksi dan statistik `income=125000`, `expense=10000`, `net=115000`, `count=2`.
5. Express membaca statistik yang sama. Semua langkah lulus.

## Batas verifikasi

- Google dan DeepSeek hanya diuji dengan verifier/mock lokal; belum ada uji kredensial live.
- APK/perangkat, Neon, Azure, staging, dan deployment belum diuji.
- Rollback sudah diuji lokal dengan image Fiber yang dibangun dari sumber `463cc25` + perubahan lokal, bukan versi image produksi.
- Docker dijalankan lokal; health image Express dan migrasi startup lulus. Tidak ada push, deploy, atau perubahan database Neon.

## Peralihan

1. Siapkan staging dengan PostgreSQL terisolasi, `JWT_SECRET` sama, dan kredensial provider asli; uji APK login lama/baru, Google, kedua mode OCR, transaksi, draf, serta rekap.
2. Simpan image Fiber lama, konfigurasi, backup, dan referensi database sebelum cutover.
3. Alihkan setelah health dan alur data lulus. Rollback = jalankan kembali image Fiber dengan database dan secret yang sama; skema sudah diuji kompatibel dua arah secara lokal.
4. Verifikasi Neon/Azure dan versi image produksi pada langkah terpisah sebelum menyatakan rollback produksi aman.
