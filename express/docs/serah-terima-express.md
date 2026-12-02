# Serah terima kandidat Express RekapTF

Status: **kandidat irisan awal + PostgreSQL**, belum setara penuh dan belum siap cutover.

## 0. Commit di main
- `c9b9f1f` feat(express): tambahkan kandidat backend Express mode memori — scaffold, auth, CRUD dasar, transaksi/retry, rekap, tes memori.
- `1af401a` feat(express): simpan data di PostgreSQL dengan migrasi Fiber — skema, migrasi, repositori PG, uji PG, dokumentasi.
- `c6fd7f7` test(express): pastikan migrasi Fiber dapat diulang — verifikasi migrasi kedua tidak menduplikasi dompet/transaksi atau marker.
- Commit dokumen ini mencatat hasil integrasi; HEAD akhir terlihat dengan `git log -1` di worktree main.
- Verifikasi **setelah** pindah ke worktree main bersih (basis `5b9895d`) diulang: `npm ci` 0, `npm run lint` 0, `npm test` 3 lulus, `npm run test:postgres` 3 lulus. Tidak ada dependensi commit `develop-wallet`.

## 1. Lokasi, baseline, dan Git
- Implementasi/QA: `D:\KULIAH\semester-5\pam\TUBES\RekapTF-backend-express` (worktree `develop-express`, basis `463cc25`).
- Integrasi bersih: `D:\KULIAH\semester-5\pam\TUBES\RekapTF-backend-express-main` (branch `main`, basis `5b9895d`).
- Baseline perilaku Fiber: source lokal `D:\KULIAH\semester-5\pam\TUBES\RekapTF-backend`, `develop-wallet` `463cc25` **ditambah perubahan lokal** `cmd/api`, `internal/httpapi`, `internal/storage`, migrasi FK dompet (belum ada di commit). Worktree `express` tidak mengubah folder tersebut.
- Tidak ada perubahan Android, SRS, branch Fiber, atau database Neon.
- Dependensi commit: kandidat Express berdiri sendiri dan **tidak memerlukan commit `develop-wallet`** yang belum ada di `main`. Baseline hanya dipakai untuk membaca perilaku/skema. Tidak ada cherry-pick.

## 2. Susunan dan alur
`src/app.js` (rute/middleware) → `src/handlers/*` (HTTP) → `src/services/*` (token, validasi) → `src/repositories/memory.js` atau `postgres.js` → JSON. `src/config/` membaca env; `src/repositories/migrations.js` menjalankan DDL/migrasi PostgreSQL; `src/server.js` memilih memori (demo) atau PostgreSQL dan menutup pool saat sinyal berhenti.

Contoh `POST /v1/transactions`: auth JWT → validasi `cleanIncome` → cek `requestId` → `INSERT ... ON CONFLICT DO NOTHING` (PG) → 201, atau 200 hasil tersimpan saat bentrok. Nama dompet bawaan dibuat dalam transaksi database yang sama dengan akun saat registrasi.

## 3. Skema dan migrasi PostgreSQL
Diporting dari Fiber: tabel `accounts`, `categories`, `payers`, `saved_recaps`, `wallets`, `drafts`, `transactions`, `google_identities`; kolom bertipe (amount bigint, paid_date/from_date/to_date date, boolean dompet, type, wallet_ref), trigger proyeksi JSONB, indeks `transactions_workspace_date`, `transactions_workspace_paid_date`, indeks unik parsial `wallets_account_default`, serta FK `(account, wallet_ref)`.
Versi ledger: `typed_business_records_v4`, `wallet_default_v1`, `wallet_backfill_v1`, `wallet_default_v2`, `wallet_default_v3`, `wallet_reference_fk_v1`. Migrasi berjalan dalam satu transaksi dengan `pg_advisory_xact_lock(904235510)`, idempoten, dan dapat diulang. Upgrade mengisi dompet bawaan, memindahkan `walletId` transaksi lama, dan mempertahankan record JSONB yang tidak dikenal.

## 4. Matriks kesetaraan
| Area | Status | Bukti |
|---|---|---|
| `/health`, register/login/refresh/logout, `/v1/account` | Lulus (memori + PG) | `test/app.test.js`, `test/postgres.test.js` |
| Kategori, pembayar, dompet, rekap tersimpan (CRUD dasar) | Sebagian | tes memori; aturan arsip/default belum selengkap Fiber |
| Transaksi manual + retry `requestId` (termasuk bersamaan) | Lulus | tes PG: satu baris, status 201/200 |
| Rekap pemasukan-saja + `/v1/recap/stats` | Lulus | tes memori/PG |
| Konfirmasi draf atomik + replay | Lulus | tes PG paralel: satu transaksi, 201/200 |
| Ekstraksi teks/gambar DeepSeek/Baidu | Belum setara | hanya draf demo; provider nyata belum diuji |
| Google Sign-In/link | Belum ada | — |
| Karakterisasi HEAD/405/case/trailing slash | Sebagian | 404/405 dasar sudah ada |
| Docker build/APK | Belum diuji | — |

## 5. Verifikasi (perintah, exit code, lingkungan)
Lingkungan: Node **v24.11.0**, npm **11.21.3**, PostgreSQL **17** dari kontainer lokal `postgres:17-alpine` di `127.0.0.1:55432`, database QA terisolasi `rekaptf_qa`. Kredensial hanya diberikan lewat `REKAP_TEST_DATABASE_URL` (tidak ditulis di laporan/repo). Bukan Neon/Azure.

| Perintah | Exit | Ringkasan |
|---|---|---|
| `npm ci` | 0 | 97 paket, lockfile dipatuhi |
| `npm run lint` | 0 | `lint OK` |
| `npm test` | 0 | 3 lulus, 0 gagal (memori) |
| `REKAP_TEST_DATABASE_URL=... npm run test:postgres` | 0 | 3 lulus, 0 gagal: skema baru+isolasi+retry bersamaan+konfirmasi atomik; restart; upgrade skema lama + migrasi diulang tanpa duplikasi |
| `npm run test:postgres` tanpa DSN | 1 | pesan jelas `Uji PostgreSQL TIDAK dijalankan` (tidak diklaim lulus) |
| smoke `npm start` | 0 | `/health` 200, registrasi 201 |

Uji PG memakai `DROP SCHEMA public CASCADE` pada database QA khusus. Upgrade diuji dengan fixture skema Fiber lama (accounts/categories/wallets/drafts/transactions JSONB) berisi satu akun dan transaksi, lalu migrasi dijalankan dan kolom bertipe, dompet bawaan, `wallet_ref`, marker, serta trigger diperiksa. Persistensi diuji dengan menutup pool/server lalu membuka store baru dan membaca rekap.

## 6. Kompatibilitas dan peralihan
Belum ada dasar cutover: Google, OCR nyata, unggah gambar, paritas aturan dompet, Docker, dan APK belum diuji. Skema PostgreSQL sudah kompatibel dengan bentuk Fiber dan upgrade diuji pada fixture; rollback ke Fiber belum diuji dengan image nyata. Tidak ada perubahan skema yang merusak data. APK belum diarahkan ke kandidat; URL uji belum diberikan.

## 7. Pekerjaan terbuka
1. Port Google Sign-In/link, Baidu OCR unggah gambar (4 MiB, satu part `image`), DeepSeek nyata dengan mock.
2. Lengkapi aturan dompet/arsip/default dan karakterisasi HTTP Fiber.
3. Uji Docker build, restart kontainer, APK, dan konkurensi lebih luas.
4. Putuskan apakah kandidat dilanjutkan; perbarui README/SRS hanya setelah keputusan.
