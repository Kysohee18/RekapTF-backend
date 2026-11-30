# RekapTF Backend

API ini mendukung aplikasi Android RekapTF untuk pencatatan dan rekap pemasukan UMKM. Acuan perilaku dokumen ini adalah [develop-wallet pada 2a71a14](https://github.com/Kysohee18/RekapTF-backend/commit/2a71a1465454bc5041fd91204f9ab9acbff238a5), dengan Go 1.26 dan Fiber v3.7.0. Checkout lokal yang lebih lama perlu dibandingkan dengan acuan tersebut sebelum menyiapkan pasangan API untuk APK atau membangun image staging.

## Status per 30 November 2026

| Bagian | Sudah ada | Bukti yang masih diperlukan |
|---|---|---|
| HTTP dan sesi | Fiber, health dengan mode dan storage, JWT/refresh, profil akun, masuk dan tautkan Google. | Uji Google dengan APK dan audience yang dipakai. |
| Data usaha | Kategori, pembayar, draf, transaksi, rekap tersimpan, API dompet, serta statistik. `requestId` mencegah transaksi manual ganda saat retry. | Suite PostgreSQL dengan DSN QA untuk migrasi, rollback dan dompet bawaan. |
| OCR dan AI | Jalur teks OCR serta jalur unggah gambar tunggal. Validasi multipart dan batas 4 MiB sudah diuji lokal. | Uji DeepSeek nyata; uji Baidu nyata jika jalur gambar didemokan. |
| Kualitas dan rilis | Pada QA port `2a71a14`, `go build`, `go vet`, dan tes Go lokal lulus. Subtes PostgreSQL dilewati karena DSN uji belum tersedia. | Build image, verifikasi Azure dari APK, HTTPS, koneksi Neon dari staging dan persistensi. |

## Rute penting pada baseline Fiber

| Metode dan jalur | Tujuan |
|---|---|
| `GET /health` | Status, mode, storage. Demo lokal melaporkan `memory` bila tanpa PostgreSQL. |
| `POST /v1/auth/register`, `/v1/auth/login`, `/v1/auth/refresh`, `/v1/auth/logout` | Pendaftaran dan sesi lokal. |
| `POST /v1/auth/google`, `/v1/auth/google/link` | Masuk dengan Google dan penautan ke akun lama. |
| `GET /v1/account` | Nama usaha dan peran `UMKM_USER`. |
| `/v1/categories`, `/v1/payers`, `/v1/wallets`, `/v1/saved-recaps` | Data milik akun. Gunakan rute item untuk baca, ubah, dan hapus. |
| `POST /v1/transactions` | Catat manual dengan `requestId` 32 karakter heksadesimal. |
| `POST /v1/drafts/extract-text` | JSON dengan satu properti `text`, panjang teks sampai 8 KiB. |
| `POST /v1/drafts/extract` | Satu part multipart `image` JPEG/PNG, maksimum 4 MiB. |
| `POST /v1/drafts/{id}/confirm` | Konfirmasi draf dan kembalikan hasil yang sama jika draf dikonfirmasi ulang. |
| `GET /v1/recap`, `/v1/recap/stats` | Rekap periode dan statistik. |

## Konfigurasi produksi

- `REKAP_DEMO_MODE=false` untuk produksi; gunakan `PORT` atau `ADDR` sesuai hosting.
- `DATABASE_URL` dipakai saat migrasi startup dan saat aplikasi berjalan. `JWT_SECRET` minimal 32 byte.
- `DEEPSEEK_API_KEY` diperlukan di mode produksi. Jalur unggah gambar memerlukan `BAIDU_OCR_API_KEY` dan `BAIDU_OCR_SECRET_KEY`. Jalur teks tidak memerlukan Baidu.
- `REKAP_GOOGLE_CLIENT_IDS` menentukan audience token Google yang diterima. Simpan nilai konfigurasi rahasia di lingkungan backend.
- Jalankan `go build ./...`, `go vet ./...`, dan `go test -count=1 ./...`. Untuk QA migrasi, sediakan `REKAP_TEST_DATABASE_URL` pada database terpisah dan catat subtes yang dijalankan.

## Sprint Desember 2026

Dua sprint berlangsung pada **1–14** dan **15–28 Desember**. Penutupan dan penyerahan berlangsung **29–31 Desember**. [Sprint Backlog dan jadwal pelaporan GitHub](docs/sprint-desember-2026.md)

## Menjalankan API secara lokal

Gunakan Go 1.26.0 atau versi yang kompatibel. Jalankan API dari root repo ini dengan `go run .`. API lokal mendengarkan di `127.0.0.1:8080`. Gunakan akun dan data sintetis. Penyimpanan bawaan berada di memori dan hilang saat proses API berhenti.

Untuk detail payload dan respons, lihat [kontrak API](docs/kontrak-api.md). Periksa versi kontrak saat mencocokkannya dengan rute Fiber di atas.

Daftar, masuk, dan refresh mengembalikan `accessToken`, `refreshToken`, dan `businessName`. Keluar di server mencabut token refresh. Access token yang telah diterbitkan tetap berlaku hingga kedaluwarsa dalam 15 menit. Android menghapus kedua token saat keluar secara lokal. Jika permintaan keluar gagal, Android melaporkan bahwa pencabutan sesi server belum terkonfirmasi.

Kategori dan sumber pembayar membutuhkan `Authorization: Bearer <accessToken>` dan selalu memakai ruang data dari token. Setiap data mengembalikan `id`, `name`, dan `note`. Isi nama maksimal 120 karakter dan catatan maksimal 1000 karakter.

Untuk PostgreSQL lokal, atur `DATABASE_URL` dan `JWT_SECRET` minimal 32 byte melalui lingkungan proses. Gunakan database khusus pengembangan. API tetap memakai mode demo dan alamat loopback. `ADDR` dapat memilih port atau alamat loopback lain.

`go test ./...` menjalankan uji API penyimpanan memori. Atur `REKAP_TEST_DATABASE_URL` ke database PostgreSQL uji jika ingin menjalankan skenario yang sama dengan skema uji terpisah. Role PostgreSQL harus diizinkan membuat skema.

## Menjalankan di Azure

Gunakan image dari `Dockerfile`. Lihat panduan staging Azure di `docs/staging-azure.md` jika tersedia di checkout
untuk konfigurasi port, secret, database uji, dan pemeriksaan sebelum rilis.
