# Sprint Backlog RekapTF — Desember 2026

Periode 1–31 Desember 2026 (WIB). Status awal dicatat pada 30 November 2026.

**Product Goal** — Siapkan APK yang dapat mendemokan pencatatan pemasukan UMKM dari masuk akun, mencatat transaksi manual atau dari bukti, hingga memeriksa rekap dan membuka laporan.

| Iterasi | Periode | Sprint Goal | Increment yang ditargetkan |
|---|---|---|---|
| Desember 1 | 1–14 Des | Alur pencatatan inti berjalan dari perangkat Android sampai API. | APK debug dan API dengan versi tercatat, serta skenario utama yang bisa diulang. |
| Desember 2 | 15–28 Des | Alur rekap dan bukti penerimaan PAM dapat dipresentasikan. | Demo rekap dan berkas, matriks verifikasi PAM, dan hasil staging jika akses tersedia. |

## Desember 1 · 1–14 Desember

| ID | Prioritas | Area | Pekerjaan | Kriteria penerimaan | Status awal |
|---|---|---|---|---|---|
| RTF-D01 | Utama | Android + API | Build APK debug dari sumber aktif dan uji akun | APK dapat terhubung ke API. Dua akun sintetis hanya melihat data masing-masing. Versi APK, commit API, dan perangkat dicatat. | Belum diverifikasi di APK terbaru |
| RTF-D02 | Utama | Android + API | Uji manual, OCR lokal, dan konfirmasi draf | Koreksi nominal dan tanggal tersimpan. Retry manual dengan request ID yang sama dan konfirmasi ulang masing-masing hanya menghasilkan satu transaksi. Rekap hanya memasukkan transaksi terkonfirmasi. | Belum diverifikasi di APK terbaru |
| RTF-D03 | Utama | Backend | Ulangi regresi Fiber dan jalankan suite PostgreSQL QA | Build, vet, dan tes tercatat. Suite PostgreSQL menjalankan skenario migrasi, rollback, persistensi, dan dompet bawaan memakai database uji terpisah. | Go lulus pada QA sebelumnya. Suite PostgreSQL menunggu DSN QA |
| RTF-D04 | Utama | Backend | Build dan jalankan image Docker | Kontainer berjalan, port 8080 bisa diakses melalui pemetaan lokal dan health check melaporkan mode serta penyimpanan yang diharapkan. Tag atau digest dicatat. | Belum diverifikasi |

## Desember 2 · 15–28 Desember

| ID | Prioritas | Area | Pekerjaan | Kriteria penerimaan | Status awal |
|---|---|---|---|---|---|
| RTF-D05 | Utama | Android + API | Uji rekap, filter tersimpan, dan laporan | Total rekap sesuai transaksi pada periode uji. PDF dapat disimpan dan dibuka, dan snapshot JSON lama bisa dibaca tanpa mengubah riwayat. | Belum diverifikasi di APK terbaru |
| RTF-D06 | Utama | Android + API | Rekam bukti rubrik PAM dan latihan demo | Bukti per operasi untuk lima kandidat CRUDS (kategori, pengirim, draf, transaksi, rekap tersimpan), empat entitas yang berelasi, dan baca/tulis berkas. Catat penafsiran dynamic fields yang masih perlu dikonfirmasi. | Pemetaan tersedia. Bukti demo belum lengkap |
| RTF-D07 | Jika akses siap | Backend + Android | Verifikasi Azure, Neon dan penyedia pada staging | Health terjangkau lewat HTTPS dan melaporkan PostgreSQL. Data sintetis tetap tersedia setelah API dimulai ulang. Uji DeepSeek nyata dan Baidu jika APK memakai unggah gambar. | Deploy dan koneksi dari Azure belum terverifikasi |
| RTF-D08 | Jika masuk demo | Android + API | Uji Google Sign-In dan penautan akun | APK dengan audience yang sama dapat masuk lewat Google dan menautkan akun yang diuji. Hasil dan konfigurasi tanpa kredensial dicatat. | Belum diverifikasi di lingkungan demo |

## Penutupan · 29–31 Desember

Cocokkan APK, versi API, SRS v0.9 A–G, README, dan skenario presentasi. Catat lingkungan yang benar-benar digunakan. Jika staging belum lolos, gunakan hasil demo lokal yang sudah diuji dan bawa pekerjaan tersisa ke Product Backlog. Tanggal 31 Desember adalah rekap penyerahan.

## Pelaksanaan dan Definition of Done

- Planning pada 1 dan 15 Desember. Pilih item yang mendukung Sprint Goal, sepakati kapasitas, lalu tentukan langkah verifikasi dan dependensi.
- Periksa progres setiap hari kerja. Catat langkah berikutnya dan hambatan, lalu sesuaikan Sprint Backlog berdasarkan hasil.
- Review dan Retrospective pada 14 dan 28 Desember. Peragakan Increment, catat masukan serta pekerjaan yang kembali ke backlog, lalu pilih satu perbaikan proses.
- Item selesai setelah kriteria penerimaan terpenuhi, pemeriksaan relevan lulus di lingkungan yang disebut, dan tautan bukti serta versi tersedia. Cocokkan perubahan alur dengan README dan SRS. Gunakan data sintetis dan simpan rahasia di konfigurasi lingkungan.
- Waktu dan kegiatan di atas adalah penerapan praktik Scrum untuk proyek PAM. [Scrum Guide 2020](https://scrumguides.org/scrum-guide.html)

## Pelacakan di GitHub

Gunakan satu Issue per item yang diambil. Cantumkan ID, Sprint Goal terkait, kriteria penerimaan, dependensi, dan bukti. Jika tim memakai GitHub Projects, tetapkan Iteration 14 hari mulai 1 Desember, lalu gunakan Status **Todo**, **In progress**, **In review**, atau **Done**. Catat hambatan di Issue dan tautkan commit atau PR yang mendukung penyelesaian. [GitHub Projects — Iteration fields](https://docs.github.com/en/issues/planning-and-tracking-with-projects/understanding-fields/about-iteration-fields)

| Target | Isi pembaruan README GitHub |
|---|---|
| 7 Des | Hasil awal build dan pengujian Android/API serta kendala yang masih terbuka. |
| 14 Des | Bukti Sprint Review pertama dan item yang perlu dijadwalkan ulang. |
| 21 Des | Hasil pengujian rekap, berkas, dan kesiapan staging. |
| 28 Des | Bukti Sprint Review kedua dan status rubrik PAM. |
| 31 Des | Versi artefak penyerahan, hasil aktual, dan pekerjaan tersisa. |

Catat tanggal aktual, ID Issue, perubahan, status, hasil uji, dan hash commit atau PR setelah ada bukti. Catatan mingguan README GitHub dan minimal 30 commit adalah ketentuan PAM.
