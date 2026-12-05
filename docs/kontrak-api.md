# Kontrak API RekapTF

Rute aktif terdaftar di [Express](../express/src/routes/index.js). Permintaan
`/v1` memakai JSON, kecuali ekstraksi gambar. Rute data dan akun aktif memerlukan
`Authorization: Bearer <accessToken>`.

| Metode | Endpoint | Perilaku |
| --- | --- | --- |
| GET, HEAD | `/health` | Mode ekstraksi dan jenis penyimpanan |
| POST | `/v1/auth/login` | Masuk akun lama dengan kredensial lokal; pendaftaran email tidak tersedia |
| POST | `/v1/auth/google`, `/v1/auth/google/link` | Masuk dengan ID token Google dan penautan akun lokal |
| POST | `/v1/auth/refresh`, `/v1/auth/logout` | Rotasi atau pencabutan refresh token |
| GET, HEAD | `/v1/account` | Nama usaha dan peran akun |
| GET, POST | `/v1/{collection}` | Kategori, pembayar, dompet, dan rekap tersimpan |
| GET | `/v1/transactions`, `/v1/drafts` | Daftar transaksi dan draf |
| GET, PUT, DELETE | `/v1/{collection}/{id}` | Kategori, pembayar, dompet, rekap tersimpan, draf, dan transaksi |
| POST | `/v1/transactions` | Transaksi manual dengan `requestId` 32 digit heksadesimal. Balasan pertama 201, replay 200 dengan ID yang sama |
| POST | `/v1/drafts/extract-text` | JSON dengan satu properti string `text`, maksimal 8 KiB. DeepSeek menyusun draf. |
| POST | `/v1/drafts/structured` | JSON hasil lokal dengan sekurangnya satu bidang utama yang valid, yaitu nominal atau tanggal. Balasan 201 berisi draf tanpa panggilan AI |
| POST | `/v1/drafts/extract-field` | Multipart `image` (JPEG/PNG) + `field` (`amount`, `paidOn`, `payerName`, `reference`) + `context` opsional ≤2 KiB dalam UTF-8. Balasan `{field,value}` dengan `value: null` jika bidang belum terbaca |
| POST | `/v1/drafts/extract` | Multipart dengan satu bagian file `image`, JPEG/PNG, maksimal 4 MiB. DeepSeek vision menyusun draf |
| POST | `/v1/drafts/{id}/confirm` | Konversi atomik ke transaksi. Balasan pertama 201, replay 200 |
| GET | `/v1/recap?from=…&to=…` | `total`, `count`, dan `items` untuk pemasukan |
| GET | `/v1/recap/stats?from=…&to=…` | `income`, `expense`, `net`, jumlah, dan rincian |

OCR awal dijalankan ML Kit di Android. Teks relevan atau potongan bidang hanya dikirim ke DeepSeek bila diperlukan; gambar utuh hanya untuk bukti yang tidak dapat dipetakan. Instruksi yang tertulis pada bukti diperlakukan sebagai data, bukan perintah.

Draf mempertahankan nilai yang valid. Nominal dan tanggal yang belum terbaca direpresentasikan sebagai `0` dan string kosong pada respons draf, lalu ditampilkan untuk dikoreksi sebelum konfirmasi. Konfirmasi tetap memerlukan nominal positif dan tanggal valid.

Kueri `walletId` bersifat opsional pada kedua rute rekap. Transaksi mendukung
filter `from` dan `to` dalam bentuk `YYYY-MM-DD`. Kategori dan transaksi
memakai `income` atau `expense` dan transaksi terhubung pada dompet milik akun.

Akun baru hanya dibuat melalui `POST /v1/auth/google`; `businessName` awal diambil dari klaim `name` Google yang telah diverifikasi, bukan dari masukan klien. Pendaftaran email tidak tersedia. Login email dipertahankan hanya untuk akun lama, dan penautan Google tetap memerlukan kata sandi akun lama serta email Google yang sama.

Sesi yang diterbitkan berisi `accessToken`, `refreshToken`, dan `businessName`.
Kegagalan Google menyertakan `code` stabil untuk APK. Referensi transaksi yang
tidak valid menghasilkan 400, data yang tidak tersedia pada akun aktif
menghasilkan 404, dan data yang masih dipakai menghasilkan 409. Nama rute
peka huruf besar/kecil dan garis miring di akhir rute.
