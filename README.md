# RekapTF-backend

Gunakan Go 1.26.0 atau versi yang kompatibel. Jalankan API dari root repo ini dengan `go run .`. API lokal mendengarkan di `127.0.0.1:8080`. Gunakan akun dan data sintetis. Penyimpanan bawaan berada di memori dan hilang saat proses API berhenti.

| Metode | Endpoint | Kebutuhan |
|---|---|---|
| GET | `/health` | Melaporkan mode `demo` dan jenis penyimpanan |
| POST | `/v1/auth/register` | JSON `businessName`, `email`, `password` |
| POST | `/v1/auth/login` | JSON `email` dan `password` |
| POST | `/v1/auth/refresh` | JSON `refreshToken`. Token lama diganti setelah permintaan berhasil. |
| POST | `/v1/auth/logout` | JSON `refreshToken`. Berhasil dengan HTTP 204. |
| GET | `/v1/account` | `Authorization: Bearer <accessToken>`. Menampilkan nama usaha dan peran `UMKM_USER`. |
| GET | `/v1/categories?q=` atau `/v1/payers?q=` | Daftar `items` milik akun. Kueri `q` opsional dan mencari nama tanpa membedakan huruf besar dan kecil. |
| POST | `/v1/categories` atau `/v1/payers` | JSON `name` dan `note` opsional. Mengembalikan data baru dengan HTTP 201. |
| GET, PUT, DELETE | `/v1/categories/{id}` atau `/v1/payers/{id}` | Baca, ubah dengan JSON `name` dan `note` opsional, atau hapus dengan HTTP 204. |

Daftar, masuk, dan refresh mengembalikan `accessToken`, `refreshToken`, dan `businessName`. Keluar di server mencabut token refresh. Access token yang telah diterbitkan tetap berlaku hingga kedaluwarsa dalam 15 menit. Android menghapus kedua token saat keluar secara lokal. Jika permintaan keluar gagal, Android melaporkan bahwa pencabutan sesi server belum terkonfirmasi.

Kategori dan sumber pembayar membutuhkan `Authorization: Bearer <accessToken>` dan selalu memakai ruang data dari token. Setiap data mengembalikan `id`, `name`, dan `note`. Isi nama maksimal 120 karakter dan catatan maksimal 1000 karakter.

Untuk PostgreSQL lokal, atur `DATABASE_URL` dan `JWT_SECRET` minimal 32 byte melalui lingkungan proses. Gunakan database khusus pengembangan. API tetap memakai mode demo dan alamat loopback. `ADDR` dapat memilih port atau alamat loopback lain.

`go test ./...` menjalankan uji API penyimpanan memori. Atur `REKAP_TEST_DATABASE_URL` ke database PostgreSQL uji jika ingin menjalankan skenario yang sama dengan skema uji terpisah. Role PostgreSQL harus diizinkan membuat skema.

## Menjalankan di Azure

Gunakan image dari `Dockerfile` (multi-stage, `CGO_ENABLED=0`) pada Azure App Service
for Containers atau Azure Container Apps. Setel variabel lingkungan berikut:

- `REKAP_DEMO_MODE=false`
- `DATABASE_URL` ke PostgreSQL dengan TLS
- `JWT_SECRET` minimal 32 byte
- `PORT` dibiarkan diisi platform

Health check memakai `GET /health`. Port bawaan kontainer 8080; jangan mengaktifkan
kredensial di berkas yang masuk Git.
