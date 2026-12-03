# Laporan audit dan serah terima tiga jalur OCR

Tanggal: 2 Desember 2026
Backend: worktree `RekapTF-backend-express-main`, branch `main`, commit awal `36bb19c`, HEAD `421962e` sebelum perubahan OCR; perubahan OCR di commit `df8070c`.
Android: worktree `rekap-utama`, branch `develop-rekaptf`, perubahan OCR di `1db8400`, `0a1e213`, `7e705e6`.
Verdict Builder: **PASS WITH LIMITS untuk backend dengan mock; Android belum dibangun/diuji perangkat.**

## 1. Ringkasan audit alur awal

Alur: pemilih galeri Android (`EvidenceScreen`) → `EvidenceReader.extract` → ML Kit `TextRecognition` → `relevantEvidenceText` → `RekapRepository.extractEvidence(text/gambar)` → Express `POST /v1/drafts/extract-text` atau `/v1/drafts/extract` → `ReceiptProvider` → `cleanIncome` → `MemoryStore`/`PostgresStore` → daftar draf → konfirmasi `POST /v1/drafts/:id/confirm` → transaksi → `GET /v1/recap` dan `/v1/recap/stats`.

Temuan:
- Debug memakai ML Kit lokal; release default masih `REKAP_LOCAL_OCR=false`, sehingga gambar dikirim ke Baidu.
- Endpoint gambar Express bergantung pada kredensial Baidu; OCR teks memakai DeepSeek.
- `relevantEvidenceText` sudah memvalidasi bukti Livin’/struk dan menolak transfer gagal/QRIS, tetapi belum membedakan bidang utama valid, sebagian, dan tidak terpetakan.
- Konfirmasi draf sudah atomik dan idempoten; retry `requestId` transaksi juga atomik. Mekanisme ini dipertahankan.
- Batas lama: teks 8 KiB, JSON 32 KiB, gambar 4 MiB, satu bagian `image`, permintaan 65 detik.

## 2. Perubahan yang dibuat

### Backend (Express)
- `src/providers/receipt.js`: Baidu dihapus. `extractImage` mengirim gambar utuh sebagai `image_url` data URL ke DeepSeek `deepseek-flash` dengan prompt JSON; `extractField` meminta satu bidang; respons dibatasi 1 MiB, timeout 45 detik, JSON divalidasi.
- `src/services/receipt.js`: validasi hasil vision langsung tanpa baris OCR, validasi per bidang (`amount`, `paidOn`, `payerName`, `reference`), membuang bidang di luar kontrak.
- `src/handlers/extraction.js`: endpoint baru `POST /v1/drafts/structured` (tanpa AI) dan `POST /v1/drafts/extract-field`; multipart menerima satu `image` + `field` + `context` ≤2 KiB; error tetap memakai kode stabil lama.
- `src/routes/index.js`: rute baru didaftarkan. `src/config/index.js` dan `.env.example`: kredensial Baidu dihapus.
- `docs/kontrak-api.md`: kontrak ketiga jalur, validasi, dan batas AI.

### Android
- `app/build.gradle.kts`: release default `REKAP_LOCAL_OCR=true` (ML Kit); debug tetap true.
- `EvidenceText.kt`: `EvidenceFields`, `parseEvidenceFields`, normalisasi tanggal `DD/MM/YYYY`/ISO, validasi nominal/tanggal.
- `EvidenceReader.kt`: bidang utama valid → draf terstruktur tanpa AI; bidang kurang → crop label/sekitar dan kirim `extract-field`, gabungkan hanya bidang yang diminta tanpa menimpa nilai lokal valid; gagal → gambar utuh ke `/extract`.
- `RekapApi.kt`/`RekapRepository.kt`: multipart field + JSON terstruktur.
- String UI: disclosure ML Kit lokal, potongan bidang/gambar ke DeepSeek; teks “Baidu” dihapus.

## 3. Matriks tiga jalur

| Jalur | Kontrak | Panggilan AI | Bukti |
|---|---|---|---|
| Bidang utama valid | `POST /v1/drafts/structured` | **0** | tes endpoint: 201, mock provider tidak dipanggil |
| Sebagian bidang | `POST /v1/drafts/extract-field` multipart | 1 per bidang yang diminta | provider mock, request memuat hanya `field`/`context`, nilai divalidasi |
| Tidak terpetakan | `POST /v1/drafts/extract` multipart | 1 gambar utuh | provider mock, `image_url` data URL, JSON divalidasi |
| Bukti gagal/QRIS/di luar cakupan | ditolak lokal | 0 | tes `UNSUPPORTED_EVIDENCE` |
| AI JSON rusak/timeout | 502 | 1 | tes respons `{` → 502; error provider → 502 |

## 4. Perintah dan hasil aktual

Lingkungan: Node.js 24.11.0, npm 11.21.3, PostgreSQL 17 kontainer QA lokal, Docker 29.1.3. Kredensial: hanya `REKAP_TEST_DATABASE_URL` dan `DEEPSEEK_API_KEY=qa-dummy`; tidak ada kredensial live.

| Perintah | Exit | Hasil |
|---|---|---|
| `npm ci` | 0 | lockfile |
| `npm run lint` | 0 | `lint OK` |
| `REKAP_REQUIRE_POSTGRES=1 REKAP_TEST_DATABASE_URL=… npm test` | 0 | **32 lulus, 0 gagal, 0 dilewati** |
| `REKAP_TEST_DATABASE_URL=… npm run test:postgres` | 0 | **9 lulus, 0 gagal** |
| `docker build -t rekaptf-express:audit .` | 0 | image non-root |
| Smoke container `/health` + register + `/v1/drafts/structured` | 0 | 200, 201, 201 |

Cakupan PostgreSQL lama tetap lulus: skema baru, upgrade Fiber + data contoh, migrasi berulang, isolasi dua akun, retry `requestId` bersamaan, konfirmasi draf atomik, persistensi restart, rollback dompet, bigint JSON.

## 5. Bukti kemampuan vision DeepSeek

Dokumentasi resmi DeepSeek (diakses 2 Desember 2026) menyatakan `deepseek-flash` menerima `image_url` berupa URL atau data URL base64, mendukung JSON output, dan merupakan model vision multimodal: <https://api-docs.deepseek.com/guides/vision/>. Kontrak yang dipakai: `model=deepseek-flash`, `response_format={"type":"json_object"}`, satu gambar per permintaan.

**Batas:** panggilan nyata ke DeepSeek tidak dijalankan karena tidak ada kredensial. Semua bukti jalur AI memakai mock yang meniru bentuk respons resmi. Klaim “vision bekerja pada deployment ini” belum terverifikasi live.

## 6. Batas verifikasi dan risiko

1. Android **belum dikompilasi/diuji** pada sesi ini; Gradle/APK dijalankan pengguna. Perubahan Kotlin perlu build dan tes unit.
2. Crop bidang memakai bounding box ML Kit dan fallback area bawah/atas; akurasi pada screenshot panjang/foto miring belum diukur.
3. Batch 10 gambar, pembatalan, koneksi putus, dan hasil “belum diketahui” belum diuji end-to-end pada APK.
4. Batas yang disarankan dan diimplementasikan: 1 gambar/permintaan, 4 MiB, maksimal 10 gambar/pilihan, 1 panggilan bidang per bidang yang hilang, 1 fallback gambar utuh, timeout 45 detik provider/50 detik endpoint.
5. Belum ada rate limiting login; di luar lingkup perubahan ini.
6. SRS v0.17 masih menyebut Baidu. Perlu revisi: OCR awal ML Kit, DeepSeek vision untuk fallback, endpoint baru, status data gambar, dan skenario uji.
7. APK lama yang masih memanggil `/extract` akan memakai DeepSeek vision, bukan Baidu; tidak ada endpoint gambar lama yang dihapus, sehingga kompatibilitas HTTP tetap.

## 7. Checklist Lead

- [ ] Setujui perubahan kontrak tiga jalur dan hapus Baidu dari SRS/README.
- [ ] Jalankan Gradle Sync, `testDebugUnitTest`, dan build APK.
- [ ] Uji perangkat: struk jelas, bukti Livin jelas, satu bidang buram, gambar tidak terpetakan, JSON AI rusak/timeout, transfer gagal/QRIS, batch 10, koneksi putus.
- [ ] Sediakan `DEEPSEEK_API_KEY` nyata di staging dan catat model, jumlah panggilan, ukuran kiriman, waktu, serta ketepatan nominal/tanggal.
- [ ] Putuskan apakah crop heuristik cukup atau perlu koreksi manual sebelum fallback gambar utuh.
- [ ] Setelah review, setujui commit/push; belum ada push/deploy.
