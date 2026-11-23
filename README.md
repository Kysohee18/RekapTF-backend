# API RekapTF Sprint 1

Jalankan API Go dari folder ini dengan `go run .`. API lokal mendengarkan di `127.0.0.1:8080`. Gunakan akun dan data sintetis. Penyimpanan bawaan berada di memori dan hilang saat proses API berhenti.

| Metode | Endpoint | Kebutuhan |
|---|---|---|
| GET | `/health` | Melaporkan mode `demo` dan jenis penyimpanan |
| POST | `/v1/auth/register` | JSON `businessName`, `email`, `password` |
| POST | `/v1/auth/login` | JSON `email` dan `password` |
| POST | `/v1/auth/refresh` | JSON `refreshToken`. Token lama diganti setelah permintaan berhasil. |
| POST | `/v1/auth/logout` | JSON `refreshToken`. Berhasil dengan HTTP 204. |
| GET | `/v1/account` | `Authorization: Bearer <accessToken>`. Menampilkan nama usaha dan peran `UMKM_USER`. |

Daftar, masuk, dan refresh mengembalikan `accessToken`, `refreshToken`, dan `businessName`. Keluar mencabut token refresh. Access token yang telah diterbitkan tetap berlaku hingga kedaluwarsa dalam 15 menit. Aplikasi membuang kedua token dari sesi lokal saat berhasil keluar.

Untuk PostgreSQL lokal, atur `DATABASE_URL` dan `JWT_SECRET` minimal 32 byte melalui lingkungan proses. Gunakan database khusus pengembangan. API tetap memakai mode demo dan alamat loopback. `ADDR` dapat memilih port atau alamat loopback lain.

`go test ./...` menjalankan uji API penyimpanan memori. Atur `REKAP_TEST_DATABASE_URL` ke database PostgreSQL uji jika ingin menjalankan skenario yang sama dengan skema uji terpisah. Role PostgreSQL harus diizinkan membuat skema.
