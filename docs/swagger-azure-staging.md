# Swagger RekapTF di Azure staging

Swagger tersedia pada proses Express utama jika REKAP_SWAGGER_ENABLED=true. UI dan aset memakai domain API yang sama dan kontrak menetapkan server relatif ke root. Endpoint operasi tetap mengikuti autentikasi Express.

## Rilis ke Container Apps

1. Catat nama Container App, image lama, dan revisi aktif dalam resource group rg-rekaptf-staging.
2. Unggah image acrrekaptfstaging.azurecr.io/rekaptf-express:swagger-staging-20261205 ke registry staging.
3. Buat revisi dari konfigurasi staging yang aktif. Ganti image dan tambahkan variabel REKAP_SWAGGER_ENABLED=true. Pertahankan referensi secret, identitas registry, dan pengaturan ingress. Tunggu revisi sehat sebelum mengarahkan lalu lintas.
4. Gunakan Application URL dari Overview. Periksa /health, /openapi.json, dan /docs. Buka GET /health di Swagger, lalu pilih Try it out dan Execute. Bukti lulus adalah respons 200 dengan Request URL pada domain Azure staging.
5. Bila revisi gagal, arahkan lalu lintas kembali ke revisi sehat sebelumnya atau gunakan image lama. Untuk mematikan tampilan dokumentasi, hapus atau ubah flag ke false.

## Bukti uji lokal

Image Docker berhasil dibangun. Smoke test menjalankan proses Express utama dengan penyimpanan memori terisolasi. /health, /docs, /openapi.json, CSS, bundle JavaScript, dan bootstrap UI memberi HTTP 200. /v1/account tanpa token memberi 401. Akses file package.json melalui rute aset memberi 404. /docs memberi 404 saat flag dinonaktifkan. Kontrak yang disajikan memuat 26 path dan server relatif /.

npm run lint lulus. Suite npm test dengan PostgreSQL 17 QA terisolasi mencatat 32 lulus, 0 gagal, dan 0 dilewati. Bukti lokal ini tidak membuktikan status Azure, Neon, Google, atau DeepSeek.

Setelah hasil Azure tersedia, pasang tautan dan screenshot Swagger staging di SRS bagian 2.6.2. Cantumkan revisi, waktu, URL yang diuji, dan status aktual.

## Bukti HTTPS Azure staging

- Container App: rekaptf-staging
- Swagger UI: https://rekaptf-staging.kindmeadow-31f2a131.indonesiacentral.azurecontainerapps.io/docs
- OpenAPI JSON: https://rekaptf-staging.kindmeadow-31f2a131.indonesiacentral.azurecontainerapps.io/openapi.json
- Digest image: sha256:7380573101439e6c90c7b48b68a835098a9cfca7a8b47e8ffcb472aed1cf7b00
- Image sebelumnya untuk pemulihan: sha256:4680830bad0dd834b69d4a8aed465cb6f3c20cae60b53e98dc66176d6ff10fc5

- /docs → HTTP 200
- /health → HTTP 200
- /openapi.json → HTTP 200
- /swagger-assets/swagger-ui.css → HTTP 200
- /swagger-assets/swagger-ui-bundle.js → HTTP 200
- /swagger-assets/rekaptf-init.js → HTTP 200
- /v1/account → HTTP 401

Payload /health: {"status":"ok","mode":"production","storage":"postgres"}

OpenAPI yang dilayani memuat 26 path dan servers relatif ke /. Pemeriksaan dilakukan lewat permintaan HTTPS langsung.
