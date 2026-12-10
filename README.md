# AI Pool Chat

Mini AI chatbot: har bir foydalanuvchi **o'z** Claude / OpenAI API kalitlarini qo'shadi. Bitta kalitning balansi yoki limiti tugasa, so'rov avtomatik **keyingi kalit** orqali davom etadi.

## Imkoniyatlar

- Ro'yxatdan o'tish va kirish: username **yoki** email bilan
- Chat (oqimli javob), chap tepada ☰ — chatlar tarixi va qidiruv
- Prompt maydonida rasm, PDF, matn/kod va video biriktirish
- O'ng tepada **API** tugmasi:
  - bir nechta kalit qo'shish (Claude va OpenAI), navbat tartibi bilan
  - limiti tugaganlar pastda alohida ro'yxatda: **o'chirish** yoki balans to'ldirgach **qayta yoqish**
  - **Ishlatish tarixi** yorlig'i: har bir so'rov qaysi kalit orqali o'tgani va natijasi
  - tahrirlash va o'rnini o'zgartirish faqat hali ishlatilmagan va hozir ishlamayotgan kalitda; hozirgi yoki ishlatilgan kalitda bu tugmalar chiqmaydi
- Har bir foydalanuvchining alohida profili, chatlari va kalitlari. Boshqalar ularni ko'ra olmaydi.

## Xavfsizlik

- Parollar bcrypt bilan xeshlanadi; sessiya httpOnly + SameSite cookie'da
- API kalitlar bazada AES-256-GCM bilan **shifrlangan**; brauzerga faqat `sk-ant-…3333` ko'rinishidagi qisqa belgi qaytadi
- Har bir so'rov `user_id` bo'yicha cheklanadi; login uchun tezlik limiti, CSP va boshqa himoya sarlavhalari yoqilgan

## Lokal ishga tushirish

```bash
npm install
npm start          # http://localhost:3000
npm test           # 23 ta end-to-end tekshiruv (soxta Claude/OpenAI serveri bilan, kalit sarflanmaydi)
```

Developmentda maxfiy kalitlar `data/dev-secrets.json` ga avtomatik yaratiladi.

## Internetga joylashtirish

Talab: Node.js 20.12+, **doimiy disk** (baza va fayllar `DATA_DIR` da saqlanadi) va HTTPS.

1. Maxfiy qiymatlarni yarating (ikki marta ishga tushiring):
   ```bash
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   ```
2. Hostingda muhit o'zgaruvchilarini kiriting (`.env.example` ga qarang):
   `NODE_ENV=production`, `JWT_SECRET`, `ENCRYPTION_KEY`, `DATA_DIR`, `TRUST_PROXY=1`
3. Build: `npm ci --omit=dev`, start: `npm start`.

Variantlar:
- **Docker** (Railway, Fly.io, VPS): `docker build -t ai-pool .` va `docker run -p 3000:3000 -v aipool-data:/data -e JWT_SECRET=... -e ENCRYPTION_KEY=... ai-pool`
- **Render / Railway:** "Web Service" yarating, **Disk** (Volume) ulab `DATA_DIR` ni shu yo'lga yo'naltiring. Diskisiz bepul tarifda har deployda baza o'chib ketadi.
- **VPS:** `pm2 start server.js` + Nginx reverse proxy + Let's Encrypt (HTTPS).

### Muhim

- **`ENCRYPTION_KEY` ni yo'qotmang va keyin o'zgartirmang**: saqlangan kalitlar o'qilmay qoladi. Zaxira nusxasini xavfsiz joyda saqlang.
- `data/` papkasini (baza) muntazam zaxiralang.
- Provayderlar (Anthropic, OpenAI) shartlari kalitni boshqalarga ulashishni cheklashi mumkin. Bu tizimda har kim faqat o'z kalitini ishlatadi.

## Tuzilma

```
server.js          Express ilovasi
src/               db, auth, shifrlash, providerlar, kalit navbati
src/routes/        auth, keys, chats, files, me
public/            login.html, app.html, js/, css/
tests/             e2e testlar va soxta provayder serveri
```
