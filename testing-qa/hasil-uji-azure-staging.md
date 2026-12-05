# Laporan pengujian Azure staging RekapTF

- Waktu uji: 5 Desember 2026 pukul 07.15.51 WIB
- Host: https://rekaptf-staging.kindmeadow-31f2a131.indonesiacentral.azurecontainerapps.io
- Azure Container App: rekaptf-staging di rg-rekaptf-staging. Azure CLI melaporkan provisioning Succeeded.
- Image aktif yang diperiksa: sha256:7380573101439e6c90c7b48b68a835098a9cfca7a8b47e8ffcb472aed1cf7b00.
- Hasil: 10 lulus, 0 gagal pada 10 pemeriksaan HTTPS.

| ID | Permintaan | HTTP harapan | HTTP aktual | Status | Bukti |
| --- | --- | ---: | ---: | --- | --- |
| AZ-01 | GET /health | 200 | 200 | Lulus | {"status":"ok","mode":"production","storage":"postgres"} |
| AZ-02 | HEAD /health | 200 | 200 | Lulus | Body kosong |
| AZ-03 | GET /docs | 200 | 200 | Lulus | HTML Swagger UI tersedia |
| AZ-04 | GET /openapi.json | 200 | 200 | Lulus | OpenAPI 3.0.3, 26 path, 59 operasi. Kontrak cocok dengan sumber, dengan server relatif / |
| AZ-05 | GET /swagger-assets/swagger-ui.css | 200 | 200 | Lulus | CSS tersedia |
| AZ-06 | GET /swagger-assets/swagger-ui-bundle.js | 200 | 200 | Lulus | Bundle JavaScript tersedia |
| AZ-07 | GET /swagger-assets/rekaptf-init.js | 200 | 200 | Lulus | Swagger mengambil spesifikasi dari domain yang sama |
| AZ-08 | GET /v1/account | 401 | 401 | Lulus | Permintaan tanpa token ditolak |
| AZ-09 | GET /v1/wallets | 401 | 401 | Lulus | Permintaan tanpa token ditolak |
| AZ-10 | GET /v1/recap | 401 | 401 | Lulus | Permintaan tanpa token ditolak |

## Bukti browser

Gambar API-01 pada SRS §2.6.2 memperlihatkan GET /health dari Swagger UI Azure staging dengan HTTP 200 dan storage postgres. Tangkapan itu merupakan bukti browser yang diambil sebelumnya. Tabel di atas merupakan uji HTTPS langsung pada waktu yang tercatat di laporan ini.

## Cakupan AT-09 yang masih terbuka

- Masuk Google, keluar akun, pencatatan transaksi, dan pembacaan rekap dengan sesi uji. Pemeriksaan 401 hanya menguji akses tanpa token.
- Menyimpan kembali dan membaca transaksi yang sama setelah layanan dimulai ulang. Pemeriksaan /health membuktikan koneksi ke PostgreSQL, sedangkan persistensi membutuhkan transaksi uji dan pembacaan sesudah restart.
- Pemeriksaan ini tidak membuat data, tidak mengubah deployment, dan tidak memulai ulang layanan.
