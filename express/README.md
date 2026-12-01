# RekapTF Express (kandidat)

Kandidat pengganti backend Fiber. Status: **irisan pertama**, belum setara penuh.
Lihat `docs/serah-terima-express.md` untuk matriks dan batasan.

```powershell
node --version   # v24.11.0 diuji
npm --version    # 11.21.3 diuji
npm ci
npm run lint
npm test
npm start        # demo, 127.0.0.1:8080
```

`npm run test:postgres` saat ini berhenti dengan pesan bahwa PostgreSQL belum
diimplementasikan; jangan anggap lulus bila pemeriksaan dilewati.
