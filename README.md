# RekapTF Backend

API RekapTF berjalan di Node.js 24 dengan Express dan PostgreSQL. Akun baru hanya melalui Google Sign-In; akun lama tetap dapat masuk dengan kata sandi untuk penautan Google.
Kode aplikasi, konfigurasi, dan pengujian ada di [express/](express/).

[Repositori Android RekapTF](https://github.com/Kysohee18/0046_RekapTF)

## Cakupan

- Mengelola akun dan sesi, termasuk autentikasi Google serta penautan akun lama.
- Menyimpan transaksi pemasukan manual, draf bukti, dan transaksi hasil konfirmasi.
- Menyediakan kategori, dompet, riwayat transaksi, rekap, dan statistik sesuai kontrak API.
- Menyediakan endpoint draf terstruktur tanpa AI, pembacaan crop bidang, dan fallback gambar untuk integrasi ML Kit Android dengan DeepSeek.

## Swagger dan OpenAPI

[Swagger Azure staging](https://rekaptf-staging.kindmeadow-31f2a131.indonesiacentral.azurecontainerapps.io/docs) melayani dokumentasi interaktif dari backend staging. [Laporan QA](testing-qa/hasil-uji-azure-staging.md) mencatat pemeriksaan HTTPS.

Swagger UI lokal tersedia di `http://127.0.0.1:8080/docs`; spesifikasinya tersedia di `http://127.0.0.1:8080/openapi.json`. Jalankan hanya di mesin pengembangan dan gunakan data demo sintetis. Petunjuk menjalankan dan mencoba endpoint ada pada bagian [Swagger UI dan OpenAPI](#swagger-ui-dan-openapi).

## Teknologi

Node.js 24, Express, PostgreSQL, dan OpenAPI 3.0.3. PostgreSQL staging disediakan Neon; API staging berjalan di Azure Container Apps.

## Dokumentasi

| Kebutuhan | Rujukan |
|---|---|
| Endpoint dan skema request/response | [Kontrak API](docs/kontrak-api.md) · [OpenAPI JSON](docs/openapi.json) |
| Konfigurasi lokal | [Contoh environment](express/.env.example) |
| Struktur dan handoff backend | [Serah terima Express](express/docs/serah-terima-express.md) · [Laporan QA Lead](express/docs/laporan-qa-lead.md) |
| Menjalankan Swagger UI | [Panduan Swagger lokal](#swagger-ui-dan-openapi) |
| Deploy staging | [Runbook Azure Container Apps dan Neon](#azure-container-apps-dan-neon-staging) |

## Progres sprint

Lihat [indeks progres mingguan](docs/reports/sprints/README.md), [log harian](docs/reports/progress/PROGRESS_DAILY.md), dan [bukti uji Azure staging](testing-qa/hasil-uji-azure-staging.md).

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
| `ADDR`, `PORT` | `ADDR` menerima alamat dan port seperti `127.0.0.1:8080`. Pada mode produksi, `PORT` dipakai untuk bind publik jika `ADDR` kosong; Container Apps memakai `PORT=8080` dan target port ingress 8080 |
| `DATABASE_URL` | PostgreSQL. Mode demo juga bisa memakai PostgreSQL untuk pengujian lokal |
| `JWT_SECRET` | Minimal 32 byte bila memakai PostgreSQL atau rahasia yang ditetapkan sendiri |
| `REKAP_GOOGLE_CLIENT_IDS` | Daftar OAuth client ID yang diterima, dipisah koma |
| `DEEPSEEK_API_KEY`, `DEEPSEEK_MODEL` | Kunci wajib untuk mode produksi. Model bawaan `deepseek-flash` |
| `REKAP_LOCAL_OCR` | Build Android memakai ML Kit secara lokal; bidang valid tidak memanggil AI. Potongan bidang/gambar utuh memakai DeepSeek vision |

## Pengujian dan image

### Swagger UI dan OpenAPI

[Spesifikasi OpenAPI 3.0.3](docs/openapi.json) mendeskripsikan rute Express,
autentikasi Bearer, payload JSON/multipart, contoh, dan respons HTTP. Lihat juga
[ringkasan kontrak API](docs/kontrak-api.md).

Jalankan dari root repo setelah `npm ci` di direktori `express`:

```powershell
node express/scripts/swagger.js
```

Buka [Swagger UI lokal](http://127.0.0.1:8080/docs) atau
[JSON OpenAPI lokal](http://127.0.0.1:8080/openapi.json). UI memuat aset Swagger
dari jsDelivr. Hentikan `npm start` dahulu jika port 8080 sedang dipakai.
Server dokumentasi hanya mengikat loopback dan memakai data demo dalam memori.

1. Jalankan `GET /health`. Mode lokal mengembalikan `200`, `mode: demo`, dan `storage: memory`.
2. Jalankan `GET /v1/account` tanpa token untuk melihat `401`.
3. Jalankan `POST /v1/auth/login` dengan akun demo
   `swagger@example.test` dan kata sandi `rekaptf-demo-only`. Salin
   `accessToken` ke **Authorize**, lalu ulangi `GET /v1/account` untuk melihat `200`.
4. Kirim `{"amount":125000,"paidOn":"2026-12-05"}` ke
   `POST /v1/drafts/structured`. Respons `201` berisi draf yang bisa dibaca
   melalui `GET /v1/drafts/{id}`.

Gunakan prosedur rilis staging untuk membuktikan autentikasi Google, persistensi
Neon, dan DeepSeek dengan akun uji. Catat SHA image/API serta hasilnya. UI demo
lokal hanya memakai data sintetis.

### Uji otomatis backend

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

## Azure Container Apps dan Neon staging

Runbook ini untuk **staging saja** dan belum membuktikan deploy berhasil. Nama
resource group yang direncanakan adalah `rg-rekaptf-staging` di **Southeast
Asia**; pastikan resource group dan kuota langganan benar-benar tersedia sebelum
membuat resource. Jangan memakai Neon branch `production`, menyalin `express/.env`
ke image/Azure, atau menaruh nilai rahasia di command line, commit, tiket, maupun
log.

### 1. Siapkan image yang dapat dilacak

Jalankan setelah perubahan backend lolos QA dan sudah berada pada commit yang
akan dirilis. Gunakan Azure Container Registry (ACR) yang namanya unik secara
global. Tag image dengan SHA commit penuh, bukan `latest` atau tag `staging` yang
akan ditimpa:

```powershell
$registryName = "<nama-acr-unik>"
$imageTag = (git rev-parse HEAD).Trim()
$image = "$registryName.azurecr.io/rekaptf-express:$imageTag"

az acr login --name $registryName
docker build -t $image .
docker push $image
az acr repository update --name $registryName --image "rekaptf-express:$imageTag" --write-enabled false
```

Perintah terakhir mengunci tag yang sudah didorong agar tidak tertimpa; simpan
SHA commit, tag, dan digest image sebagai catatan rilis. Akun yang menjalankan
`az acr login` perlu hak push ke ACR. Untuk Container App, gunakan **user-assigned
managed identity** khusus pull image: buat identity, berikan role `AcrPull` pada
scope ACR, lalu pilih identity itu sebagai autentikasi registry saat membuat
Container App. Jangan aktifkan admin user ACR hanya untuk mempermudah pull.
Lihat [panduan pull image ACR dengan managed identity](https://learn.microsoft.com/en-us/azure/container-apps/managed-identity-image-pull)
dan [praktik tag image ACR](https://learn.microsoft.com/en-us/azure/container-registry/container-registry-image-tag-version).

### 2. Buat Container Apps environment dan Container App

Di Azure Portal, pilih langganan Azure for Students dan resource group
`rg-rekaptf-staging`. Buat Container Apps environment di Southeast Asia, lalu
buat Container App `rekaptf-staging` menggunakan image penuh dari langkah 1.
Atur registry ke ACR tersebut dan autentikasi pull dengan user-assigned identity
ber-role `AcrPull`.

Aktifkan ingress **External** dengan transport **Auto**, target port container
**8080**, dan `Allow insecure connections` **off**. Dengan begitu ingress
menerima HTTPS dan mengarahkan trafik ke port Express 8080. Container image
menetapkan `PORT=8080`; jangan set `ADDR` ke loopback. Lihat [konfigurasi ingress
Container Apps](https://learn.microsoft.com/en-us/azure/container-apps/ingress-how-to).

### 3. Atur konfigurasi dan secret runtime

Simpan secret lewat **Container App → Secrets** di Azure Portal. Pada konfigurasi
environment variable, pilih referensi secret untuk variabel rahasia; jangan
menempel nilainya di command deployment. Gunakan nama secret bebas seperti
`neon-staging-url`, `jwt-secret`, dan `deepseek-api-key`, dengan pemetaan:

| Environment variable | Sumber | Persyaratan staging |
| --- | --- | --- |
| `DATABASE_URL` | Secret `neon-staging-url` | Connection string dari branch Neon **staging** yang sudah diverifikasi; TLS aktif (`sslmode=require`). Jangan gunakan `production`. |
| `JWT_SECRET` | Secret `jwt-secret` | Minimal 32 byte; buat nilai khusus staging. |
| `DEEPSEEK_API_KEY` | Secret `deepseek-api-key` | Kunci khusus environment staging. |
| `PORT` | Nilai biasa | `8080`. |
| `REKAP_DEMO_MODE` | Nilai biasa | `false`. |
| `DEEPSEEK_MODEL` | Nilai biasa | `deepseek-flash` kecuali model staging telah disetujui berbeda. |
| `REKAP_GOOGLE_CLIENT_IDS` | Nilai biasa | Web OAuth client ID yang cocok dengan APK staging; daftar dipisah koma bila lebih dari satu. |

Jangan membuat atau mengunggah `.env` ke Azure. Berkas `.env` lokal bukan sumber
konfigurasi deployment. Pastikan koneksi Neon yang dipilih memang branch staging
dengan memeriksa project/branch di Neon Console tanpa menyalin URL-nya ke log.

### 4. Verifikasi revision dan rencana rollback

Sesudah revision aktif, periksa `GET https://<fqdn>/health`. Terima hanya respons
`status=ok`, `mode=production`, dan `storage=postgres`; periksa log revision
untuk memastikan startup/migrasi berhasil dan tidak mencetak secret. Uji endpoint
dengan APK staging dan data uji, bukan data pengguna. Kode menjalankan migrasi
saat startup, jadi catat skema Neon sebelum perubahan dan pastikan migrasi sesuai
dengan versi backend yang dirilis.

Sebelum mengalihkan trafik, catat revision Express sebelumnya yang **sudah diuji
dengan APK dan skema Neon staging**. Jika revision baru gagal, arahkan trafik
kembali ke revision Express kompatibel tersebut melalui Revisions and replicas.
Jangan menganggap rollback mengembalikan perubahan skema database. APK saat ini
menggunakan endpoint `/v1/drafts/structured`, `/v1/drafts/extract-field`, dan
`/v1/drafts/extract`; revision rollback harus menyediakan kontrak itu. Rollback
ke Fiber memerlukan pasangan APK yang kompatibel dan QA terpisah.

Setelah deploy staging, jalankan **AT-09 Staging Checks** dari SRS RekapTF v0.17.
Catat URL HTTPS, hasil `/health`, pembuatan akun dan sesi sesuai kontrak Google,
persistensi transaksi, pembacaan rekap dari APK, dan akses setelah layanan
dimulai ulang. Lampirkan hasil aktual per langkah, versi APK, revision, dan
digest image yang diuji.

Lihat [kontrak API](docs/kontrak-api.md) dan [serah terima Express](express/docs/serah-terima-express.md)
untuk detail migrasi, bukti pengujian, dan syarat untuk peralihan backend.
