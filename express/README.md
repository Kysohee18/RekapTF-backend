# RekapTF Express (kandidat)

Kandidat pengganti backend Fiber. Status: irisan awal dengan penyimpanan memori
dan PostgreSQL; belum setara penuh. Lihat `docs/serah-terima-express.md`.

```powershell
node --version   # v24.11.0 diuji
npm --version    # 11.21.3 diuji
npm ci
npm run lint
npm test
npm start        # demo, 127.0.0.1:8080
```

PostgreSQL QA terisolasi:

```powershell
$env:REKAP_TEST_DATABASE_URL = 'postgres://.../rekaptf_qa'
npm run test:postgres
```

Tanpa `REKAP_TEST_DATABASE_URL`, perintah itu berhenti dengan exit 1 dan pesan
bahwa uji PostgreSQL tidak dijalankan. Jangan menganggapnya lulus.
