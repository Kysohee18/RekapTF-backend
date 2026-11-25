# Laporan normalisasi dan dompet untuk review Codex

Status: backend dinormalisasi pada jalur PostgreSQL. Mode demo tetap
menyimpan JSON di memori tanpa kolom bertipe. Migrasi belum dijalankan pada
database uji; laporan ini bahan review, bukan bukti eksekusi.

## 1. Ringkasan

- Branch `develop-wallet`, HEAD saat laporan dibuat: lihat `git log -1`.
- Skema PostgreSQL memakai kolom bertipe; `data jsonb` dipertahankan sebagai
  amplop kompatibilitas untuk APK lama.
- Setiap tabel record memiliki trigger `rekaptf_record_projection` yang
  menyalin `data` -> kolom bertipe dan menyusun ulang `data` dari kolom
  bertipe setelah baris ditulis.
- Migrasi idempoten dan tercatat di `rekaptf_schema_migrations`.

## 2. Peta skema

| Tabel | Kolom bertipe | Catatan |
| --- | --- | --- |
| `categories` | `name`, `note`, `type` | `type` bawaan `income` |
| `payers` | `name`, `note` | tanpa jenis |
| `wallets` | `name`, `note`, `archived`, `is_default` | baru |
| `saved_recaps` | `name`, `period`, `from_date`, `to_date` | tanpa dompet |
| `drafts` | kolom transaksi + `status` | `type`, `wallet_ref` ikut |
| `transactions` | `amount`, `paid_date`, `receipt_payer_name`, `receipt_reference`, `note`, `source`, `category_ref`, `payer_ref`, `type`, `wallet_ref` | `type` bawaan `income` |

Kolom bersama tiap tabel: `account`, `id`, `data jsonb`, `created`.

## 3. Versi migrasi

| Versi | Isi |
| --- | --- |
| `typed_business_records_v4` | Tambah kolom bertipe untuk semua jenis, backfill, `NOT NULL`, cek bernama, fungsi dan trigger sinkron |
| `wallet_default_v1` | Indeks unik parsial `wallets_account_default` + seed dompet bawaan |

Sifat idempoten:

- `ADD COLUMN IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS`,
  `CREATE OR REPLACE FUNCTION`, `DROP TRIGGER IF EXISTS` sebelum membuat ulang.
- `CHECK` memakai nama tetap dan `DROP CONSTRAINT IF EXISTS` lebih dulu.
- Versi ditulis dengan `INSERT ... ON CONFLICT DO NOTHING`.
- Semua langkah berjalan dalam satu transaksi dengan
  `pg_advisory_xact_lock(904235510)`; penanda versi ikut commit.

## 4. Aturan backfill

| Data lama | Hasil |
| --- | --- |
| Transaksi tanpa `type` | `income` |
| Transaksi tanpa `wallet_ref` | `NULL`; API mengisi dompet bawaan saat transaksi baru dibuat |
| Kategori tanpa `type` | `income` |
| Akun tanpa dompet | Satu dompet `Dompet utama` dengan `is_default = true` |
| ID lama | Dipertahankan; dompet bawaan memakai `md5(account || ':wallet-default')` |

## 5. Indeks dan batasan

- `transactions (account, paid_date)` — rentang rekap.
- `wallets (account) WHERE is_default` — satu dompet bawaan per akun.
- `transactions_typed_check`: `amount > 0`, `paid_date NOT NULL`,
  `type IN ('income','expense')`.
- `drafts_typed_check`: `amount >= 0`, `status IN ('draft','converted')`.
- `saved_recaps_typed_check`: periode valid dan `from_date <= to_date`.
- Belum ada foreign key `wallet_ref -> wallets`.

## 6. Paritas mode demo dan PostgreSQL

| Aspek | Demo (memori) | PostgreSQL |
| --- | --- | --- |
| Penyimpanan | JSON saja | Kolom bertipe + JSON |
| Dompet bawaan otomatis | Tidak (hanya jika dibuat lewat API) | Ya, lewat migrasi |
| Validasi API | Sama | Sama |
| Filter rekap per dompet | Sama | Sama |

Perbedaan seed dompet bawaan adalah risiko paritas yang perlu diputuskan:
demo tidak menjalankan migrasi.

## 7. Kontrak API saat ini

- `GET/POST /v1/wallets`, `GET/PUT/DELETE /v1/wallets/{id}`, dukung `?q=`.
- `DELETE` dompet terpakai = arsip; dompet kosong = hapus.
- `POST /v1/transactions`: `type` opsional (bawaan `income`), `walletId`
  opsional (jatuh ke dompet bawaan), `requestId` wajib untuk idempotensi.
- `GET /v1/recap?from&to&walletId`: `total` tetap pemasukan, ditambah
  `income`, `expense`, `net`, `count`, `items`, `walletId`.
- `categories.type` divalidasi terhadap `transactions.type`.

## 8. Titik yang perlu diputuskan Codex

1. Indeks `wallets_account_default` berlaku juga untuk dompet terarsip; jika
   dompet bawaan diarsipkan, akun tidak bisa punya dompet bawaan baru tanpa
   mengubah `is_default` lama lebih dulu.
2. `wallet_ref` belum foreign key; validasi hanya di lapisan API.
3. Kategori lama ter-backfill `income`; kategori pengeluaran lama perlu
   ditinjau manual.
4. `md5(account || ':wallet-default')` deterministik; tabrakan praktis tidak
   ada, tetapi bukan UUID.
5. Constraint `CHECK` lama dari versi sebelumnya bisa tertinggal sebagai
   constraint anonim; perlu pembersihan manual bila dianggap masalah.
6. Migrasi belum dijalankan pada PostgreSQL; seluruh klaim di atas baru
   diperiksa secara statis dan lewat uji mode demo.
7. `source` draf OCR masih `livin` meski bukti berupa struk.
8. Pengeluaran masih bertentangan dengan `rules.md:9` di repo Android.

## 9. Verifikasi yang sudah dijalankan

```
go vet -buildvcs=false ./...
go test -buildvcs=false -count=1 ./...
git diff --check <hash-awal>..HEAD
git log --format='%(trailers:only)' <hash-awal>..HEAD
```

Hasil: vet bersih, seluruh uji lulus, diff bersih, tanpa trailer. Uji
PostgreSQL di-skip karena `REKAP_TEST_DATABASE_URL` tidak diset.
