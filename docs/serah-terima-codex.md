# Serah terima backend RekapTF — dompet, jenis transaksi, bukti

Dokumen ini bahan review Codex. Semua klaim di bawah berasal dari kode di
branch `develop-wallet` pada hash yang tercatat di bagian 1.

## 1. Identitas pekerjaan

| Item | Nilai |
| --- | --- |
| Repo | `D:\KULIAH\semester-5\pam\TUBES\RekapTF-backend` |
| Branch | `develop-wallet` |
| HEAD | `e3f5f4e` (lihat `git log -1`) |
| Baseline `main` | `5b9895d`, 40 commit |
| Commit total sekarang | 61 |
| Commit baru dari `main` | 21 |
| Commit baru sejak serah terima sebelumnya (`bbde9b0`) | 9 |
| Status worktree | bersih |
| Remote | `origin` ada, commit lokal belum di-push |
| Yang tidak dilakukan | push, merge ke `main`, deploy, publish, migrasi database produksi |

## 2. Daftar commit baru

| Hash | Jenis | Ringkasan |
| --- | --- | --- |
| `c7ccf5c` | feat | Dompet disimpan pada kolom bertipe |
| `9b6303a` | feat | CRUD `/v1/wallets` per akun |
| `c28fe25` | test | CRUD, catatan, isolasi akun dompet |
| `29541b8` | docs | Status implementasi dompet |
| `baa7d39` | feat | Normalisasi `type` dan `wallet_ref` |
| `be7e0b5` | feat | Simpan jenis, tautan dompet, rekap berselisih |
| `a1db264` | test | Jenis transaksi dan total rekap |
| `bbde9b0` | docs | Catatan kontrak lanjutan |
| `a9f8cb6` | feat | Kategori bertipe dan validasi jenis |
| `5252567` | feat | Filter rekap per dompet |
| `54208b2` | feat | Dompet bawaan dan indeks unik |
| `af50772` | feat | Arsip dompet yang masih dipakai |
| `7309e71` | docs | Aturan dompet, kategori, rekap |
| `1a91a68` | feat | Bukti struk/resi selain Livin |
| `9790a08` | feat | Dompet bawaan saat `walletId` kosong |
| `60ea1bb` | docs | Catatan bukti baru dan dompet bawaan |
| `e3f5f4e` | docs | Laporan normalisasi untuk Codex |
| `f40de0c` | chore | Dockerfile Azure |
| `5f920a6` | ci | CI vet dan test |
| `6251927` | docs | Kontrak rekap dan rencana migrasi |
| `aed7f6e` | docs | Variabel lingkungan Azure |

## 3. Fitur yang selesai

### 3.1 Dompet

- Satu akun banyak dompet; semua operasi difilter `account` dari token.
- Endpoint: daftar, buat, baca, ubah, hapus, cari (`?q=` pada nama/catatan).
- Dompet akun lain menghasilkan 404, bukan bocor data.
- `DELETE` dompet yang sudah dipakai transaksi/draf akan mengarsipkan
  (`archived=true`); dompet kosong dihapus permanen.
- `isDefault` disimpan; migrasi menyediakan satu dompet bawaan per akun.
- `PUT` tanpa `archived`/`isDefault` mempertahankan nilai lama.
- Transaksi/draf tanpa `walletId` memakai dompet bawaan yang belum diarsipkan.

### 3.2 Jenis transaksi dan kategori

- `transactions.type` dan `drafts.type`: `income`/`expense`, bawaan `income`.
- `categories.type`: `income`/`expense`, bawaan `income`.
- Transaksi dengan kategori beda jenis ditolak 400.
- `total` rekap tetap jumlah pemasukan agar APK lama tidak berubah arti.

### 3.3 Rekap dan statistik

- `GET /v1/recap?from&to&walletId` menyaring item dan total dengan filter sama.
- Balasan: `total`, `income`, `expense`, `net`, `count`, `items`, `walletId`.
- Dompet akun lain pada filter menghasilkan 404.

### 3.4 Bukti dan draf

- Bukti transfer tidak lagi wajib memuat kata "Livin".
- Struk belanja/nota penjualan diterima bila ada minimal dua penanda dan nominal.
- Bukti gagal/pending/tanpa nominal tetap 422.
- Draf OCR belum masuk rekap sampai dikonfirmasi; konfirmasi tetap atomik.
- Idempotensi transaksi manual lewat `requestId` dan konfirmasi paralel
  sudah diuji sejak sebelum putaran ini.

### 3.5 Normalisasi PostgreSQL

- Kolom bertipe untuk `categories`, `payers`, `wallets`, `saved_recaps`,
  `drafts`, `transactions`.
- `data jsonb` dipertahankan sebagai amplop kompatibilitas; trigger
  `rekaptf_record_projection` menjaga keduanya sinkron.
- Migrasi versi `typed_business_records_v4` dan `wallet_default_v1`,
  idempoten, dalam satu transaksi dengan advisory lock.
- Detail kolom, indeks, backfill, dan risiko ada di
  `docs/laporan-review-codex.md`.

## 4. Kontrak API untuk Android

| Metode | Rute | Catatan |
| --- | --- | --- |
| GET | `/v1/wallets?q=` | Daftar dompet milik akun |
| POST | `/v1/wallets` | `name` wajib, `note`, `isDefault` |
| GET | `/v1/wallets/{id}` | 404 bila bukan milik akun |
| PUT | `/v1/wallets/{id}` | Ubah `name`, `note`, `archived`, `isDefault` |
| DELETE | `/v1/wallets/{id}` | Arsip bila terpakai, hapus bila kosong |
| POST | `/v1/transactions` | `requestId` wajib; `type`, `walletId` opsional |
| PUT | `/v1/transactions/{id}` | Idem, tanpa `requestId` |
| GET/POST | `/v1/categories` | Menerima `type` |
| GET/POST | `/v1/payers` | Tetap seperti lama |
| GET/POST | `/v1/drafts` | Draf belum dihitung di rekap |
| POST | `/v1/drafts/{id}/confirm` | Sekali jalan, 409 bila sudah dikonversi |
| POST | `/v1/drafts/extract` | Gambar; teks relevan saja yang diteruskan |
| POST | `/v1/drafts/extract-text` | Teks OCR; maksimal 8 KiB |
| GET | `/v1/recap?from&to&walletId` | Statistik + rincian |
| GET/POST | `/v1/saved-recaps` | Definisi rekap tersimpan |

Kode status yang dipakai: 200, 201, 204, 400, 401, 404, 409, 413, 422, 500,
502, 503. Contoh galat: kategori beda jenis 400, draf sudah dikonversi 409,
bukti tidak didukung 422, ekstraksi belum dikonfigurasi 503.

## 5. Uji dan bukti

Perintah:

```
go vet -buildvcs=false ./...
go test -buildvcs=false -count=1 ./...
git diff --check bbde9b0..HEAD
git log --format='%(trailers:only)' bbde9b0..HEAD
```

Hasil: vet bersih, seluruh uji lulus (`ok rekaptf/backend`), diff bersih,
tidak ada trailer pada rentang commit.

Uji baru pada putaran ini:

- `TestWalletAPI`, `TestWalletSearch` — CRUD, cari, isolasi akun.
- `TestTransactionWalletAndType` — jenis dan tautan dompet pada rekap.
- `TestCategoryTypeMatchesTransaction` — kategori beda jenis ditolak.
- `TestRecapFiltersByWallet` — total dan rincian memakai filter sama.
- `TestDeleteWalletArchivesWhenUsed` — arsip vs hapus.
- `TestTransactionUsesDefaultWallet` — fallback dompet bawaan.
- `TestUnsupportedReceipt` — bukti struk/resi didukung, bukti gagal ditolak.

Belum dijalankan: uji integrasi PostgreSQL (`REKAP_TEST_DATABASE_URL` kosong),
Gradle/APK, dan migrasi pada database nyata.

## 6. Risiko, batasan, dan hal yang belum terverifikasi

1. Migrasi PostgreSQL belum dieksekusi; seluruh klaim skema masih statis.
2. Mode demo menyimpan JSON di memori dan tidak menjalankan seed dompet
   bawaan, sehingga paritas dompet bawaan demo vs PostgreSQL berbeda.
3. Indeks unik `wallets (account) WHERE is_default` juga berlaku untuk dompet
   terarsip: dompet bawaan yang diarsipkan memblokir default baru.
4. `wallet_ref` belum foreign key; validasi hanya di lapisan API.
5. Kategori lama ter-backfill `income`; kategori pengeluaran lama perlu
   ditinjau manual.
6. Constraint `CHECK` anonim dari versi migrasi sebelumnya bisa tertinggal.
7. `source` draf OCR tetap `livin` walau bukti berupa struk.
8. Saran jenis (pemasukan/pengeluaran) dari OCR belum disimpan; pengguna
   memilih saat menyimpan.
9. `md5(account || ':wallet-default')` deterministik, bukan UUID.
10. Saldo awal, saldo aktual, dan transfer antar-dompet belum ada.

## 7. Bahan revisi SRS

| Topik | Kondisi kode | Keputusan yang dibutuhkan |
| --- | --- | --- |
| Pengeluaran | Tersimpan dan dihitung | `rules.md:9` menyebut di luar rilis awal |
| Dompet bawaan | Dipakai saat `walletId` kosong | Tetapkan aturan resmi dan penamaan |
| Dompet terarsip | Tetap terbaca di riwayat | Tentukan apakah muncul di filter rekap |
| Kategori lama | Ter-backfill `income` | Aturan peninjauan kategori pengeluaran |
| Bukti | Transfer, struk, nota | Daftar jenis bukti resmi dan pesan galat |
| Rekap | `total` = pemasukan | Tegaskan `total` vs `net` di SRS |

## 8. Dampak ke Android (belum dikerjakan di repo ini)

- Halaman Kelola dompet: daftar, tambah, ubah, arsipkan, pilih bawaan.
- Form transaksi: jenis, dompet, kategori bertipe, nominal, tanggal.
- Bottom bar `+`: pindai bukti atau tambah manual.
- Alur pindai: kamera/galeri → pratinjau → draf → koreksi → simpan.
- Rekap: filter periode dan dompet, kartu pemasukan/pengeluaran/selisih,
  rincian, ekspor PDF memakai angka `income`/`expense`/`net`.

## 9. Checklist review Codex

1. Cocokkan kontrak di bagian 4 dengan pemakaian APK saat ini, khususnya arti
   `total` dan field baru `type`, `walletId`, `income`, `expense`, `net`.
2. Tinjau `docs/laporan-review-codex.md` bagian 8 (delapan titik keputusan).
3. Setujui atau tolak perilaku arsip dompet terpakai dan fallback dompet bawaan.
4. Tentukan apakah `wallet_ref` perlu foreign key dan bagaimana menangani
   dompet terarsip pada indeks unik default.
5. Putuskan cakupan pengeluaran terhadap `rules.md:9` dan tulis di SRS.
6. Setelah keputusan, jalankan migrasi pada database uji terpisah dan
   laporkan hasilnya; jangan memakai database produksi.

## 10. Cara memeriksa ulang

```
cd D:\KULIAH\semester-5\pam\TUBES\RekapTF-backend
git log --oneline main..HEAD
git diff --stat main..HEAD
go vet -buildvcs=false ./...
go test -buildvcs=false -count=1 ./...
```

Bila ingin menjalankan uji PostgreSQL, set `REKAP_TEST_DATABASE_URL` ke
database uji terpisah; tanpa variabel itu seluruh uji PostgreSQL di-skip.

## 11. Putaran perbaikan QA (setelah `325a815`)

| Hash | Perbaikan |
| --- | --- |
| `4aee0c3` | `/v1/recap` kembali pemasukan-saja; `/v1/recap/stats` untuk pemasukan, pengeluaran, selisih, dan rincian gabungan |
| `ccc332d` | Dompet bawaan dibuat saat pendaftaran email/Google; konfirmasi draf memilih dompet pengguna → dompet draf → dompet bawaan aktif |
| `f0e5c0a` | Satu dompet bawaan terjaga; arsip/hapus default ditolak sampai ada pengganti; dompet arsip tetap terbaca |
| `88c60eb` | Migrasi `wallet_backfill_v1` mengisi `walletId` transaksi lama tanpa mengubah nominal, tanggal, atau ID |
| `1051c65` | Koreksi dokumen: konfirmasi 200 vs 409, label sumber Livin, pemisahan jenis dokumen dan arah uang |

Regresi baru: `TestDraftConfirmSelectsWallet`, `TestDefaultWalletLifecycle`,
dan penyesuaian `TestRecapFiltersByWallet`/`TestTransactionWalletAndType`
untuk dua kontrak rekap. Uji PostgreSQL tetap di-skip tanpa
`REKAP_TEST_DATABASE_URL`.

## 12. Uji migrasi PostgreSQL yang disiapkan (belum dijalankan)

Berkas: `wallet_migration_test.go`, fungsi `TestPostgresWalletMigration`.

Cakupan bila `REKAP_TEST_DATABASE_URL` diisi:

1. Migrasi awal membuat skema, lalu pendaftaran akun memicu seed satu dompet
   bawaan dengan `is_default = true`.
2. Kolom `categories.type`, indeks `wallets_account_default`, dan trigger
   `rekaptf_record_projection` ada setelah migrasi.
3. Transaksi lama tanpa `walletId` mendapat dompet bawaan pada `data` dan
   `wallet_ref`, tanpa mengubah nominal, tanggal, atau jenis.
4. Migrasi dijalankan berulang: tetap satu dompet per akun dan ketiga penanda
   versi (`wallet_default_v1`, `wallet_backfill_v1`,
   `typed_business_records_v4`) hanya tercatat sekali.

Eksekusi ditunda sesuai arahan pengguna. Tanpa variabel tersebut uji otomatis
di-skip, dan hasil `go test` demo tidak berubah.

Review yang masih terbuka untuk Codex:

- Foreign key gabungan `(account, wallet_ref)` belum ditambahkan; perlu audit
  baris lama setelah migrasi berjalan di database uji.
- Dompet bawaan terarsip: API menolak arsip default tanpa pengganti, tetapi
  indeks unik parsial tetap perlu ditinjau untuk data yang sudah terlanjur
  memiliki dua default dari versi sebelumnya.

## 13. Putaran QA kedua (setelah `6c7026a`)

| Hash | Perbaikan |
| --- | --- |
| `5b1dea1` | Pendaftaran email/Google membatalkan akun bila dompet bawaan gagal dibuat, sehingga email bisa dipakai ulang |
| `b037a6e` | Satu bawaan aktif: tolak arsip+bawaan, tolak pencabutan bawaan tanpa pengganti, tolak promosi dompet arsip, dan tolak transaksi tanpa dompet aktif |
| `b037a6e` | PUT dari klien lama mempertahankan `walletId` dan `type` bila field tidak dikirim; pilihan eksplisit tetap divalidasi |
| sesudahnya | Migrasi `wallet_default_v2` memulihkan dompet bawaan untuk akun yang sudah punya dompet aktif tanpa bawaan; tes PostgreSQL menyiapkan data lama sebelum migrasi pertama |

Uji baru: `TestRegistrationRollsBackOnWalletFailure`, `TestWalletDefaultRules`,
`TestUpdateKeepsWalletAndType`, dan `TestPostgresWalletMigration` yang
diperbaiki urutannya.

Belum terverifikasi:

1. PostgreSQL belum dieksekusi (`REKAP_TEST_DATABASE_URL` kosong); seluruh
   klaim migrasi masih statis.
2. Jalur kegagalan pembuatan dompet pada pendaftaran **Google** memakai
   kompensasi akun yang sama tetapi belum diuji dengan identitas Google nyata.
3. Foreign key gabungan `(account, wallet_ref)` masih ditinjau, belum ditambahkan.

## 14. Putaran QA ketiga (setelah `fd0004c`)

| Hash | Perbaikan |
| --- | --- |
| `223275a` | Akun, refresh hash, dompet bawaan, dan identitas Google disimpan dalam satu operasi: satu transaksi PostgreSQL, satu kunci demo. Tidak ada lagi kompensasi dengan konteks request yang bisa gagal |
| `538bdd4` | Konfirmasi draf menolak dompet kosong; transaksi manual dan konfirmasi memakai aturan dompet yang sama; pilihan eksplisit dompet arsip ditolak untuk transaksi baru/pemindahan, tetapi koreksi historis pada dompet arsip tetap diizinkan |
| sesudahnya | Migrasi `wallet_default_v3`: mencabut bawaan yang terarsip, mempromosikan dompet aktif, membuat bawaan baru bila perlu, dan mengulang backfill transaksi yang terlewat walau `wallet_backfill_v1` sudah tercatat |

Uji baru: `TestGoogleRegistrationRollsBackOnFailure` (memakai verifier fixture,
tanpa akun Google nyata), `TestRegistrationRollsBackOnWalletFailure`,
`TestConfirmRequiresActiveWallet`, `TestArchivedWalletSelection`, serta
`TestPostgresWalletUpgradeWithOldMarkers` untuk jalur upgrade bertanda lama.

Belum terverifikasi:

1. PostgreSQL tetap ditunda; ketiga fungsi migrasi hanya diperiksa statis.
2. Foreign key gabungan `(account, wallet_ref)` masih ditinjau.
3. `register` dan `registerGoogleAccount` lama tetap ada untuk pengujian
   penyimpanan; jalur HTTP pendaftaran sudah memakai operasi atomik.
