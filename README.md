# RekapTF Backend

API RekapTF berjalan di Node.js 24 dengan Express dan PostgreSQL.
Kode aplikasi, konfigurasi, dan pengujian ada di [express/](express/).

## Pengembangan lokal

```powershell
cd express
npm ci
npm start
```

Default lokal memakai data demo di memori pada `http://127.0.0.1:8080`.
Periksa `GET /health` untuk memastikan proses aktif dan melihat mode serta jenis penyimpanan.
Gunakan [contoh konfigurasi](express/.env.example) sebagai acuan variabel lingkungan.
Untuk menjalankan konfigurasi dari berkas lokal `.env`, gunakan
`node --env-file=.env src/server.js` dari direktori `express`.

| Variabel | Penggunaan |
| --- | --- |
| `REKAP_DEMO_MODE` | `true` untuk data ekstraksi demo, `false` untuk penyedia OCR/AI |
| `ADDR`, `PORT` | `ADDR` menerima alamat dan port seperti `127.0.0.1:8080`. Pada mode produksi, `PORT` dipakai untuk bind publik jika `ADDR` kosong |
| `DATABASE_URL` | PostgreSQL. Mode demo juga bisa memakai PostgreSQL untuk pengujian lokal |
| `JWT_SECRET` | Minimal 32 byte bila memakai PostgreSQL atau rahasia yang ditetapkan sendiri |
| `REKAP_GOOGLE_CLIENT_IDS` | Daftar OAuth client ID yang diterima, dipisah koma |
| `DEEPSEEK_API_KEY`, `DEEPSEEK_MODEL` | Kunci wajib untuk mode produksi. Model bawaan `deepseek-flash` |
| `BAIDU_OCR_API_KEY`, `BAIDU_OCR_SECRET_KEY` | Keduanya diperlukan untuk ekstraksi gambar di produksi. Ekstraksi teks tetap dapat digunakan tanpa konfigurasi Baidu |

## Pengujian dan image

```powershell
cd express
npm run lint
npm test
```

Atur `REKAP_TEST_DATABASE_URL` ke database QA tersendiri untuk menjalankan
`npm run test:postgres`. Pengujian membuat skema sementara dan memerlukan izin
`CREATE SCHEMA`. Image backend dibangun dari root repo dengan
`docker build -t rekaptf-backend:local .`. Image membuka port 8080 dan memakai
mode produksi. Berikan rahasia lewat konfigurasi runtime Azure atau lingkungan
Docker.

Lihat [kontrak API](docs/kontrak-api.md) dan [serah terima Express](express/docs/serah-terima-express.md)
untuk detail migrasi, bukti pengujian, dan syarat untuk peralihan backend.
