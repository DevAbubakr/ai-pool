const express = require('express');
const bcrypt = require('bcryptjs');
const rateLimit = require('express-rate-limit');
const db = require('../db');
const { issueSession, clearSession, requireAuth, publicUser } = require('../auth');

const router = express.Router();

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Juda ko'p urinish. 15 daqiqadan keyin qayta urinib ko'ring." },
});

const USERNAME_RE = /^[a-zA-Z0-9_.]{3,24}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function checkPassword(pw) {
  if (typeof pw !== 'string' || pw.length < 8) return "Parol kamida 8 belgidan iborat bo'lsin";
  if (pw.length > 72) return "Parol 72 belgidan oshmasin";
  return null;
}

// Foydalanuvchi bo'lmaganda ham bcrypt vaqti sarflansin (login orqali foydalanuvchini aniqlashni qiyinlashtiradi)
const DUMMY_HASH = bcrypt.hashSync('dummy-password-for-timing', 10);

router.post('/register', authLimiter, async (req, res, next) => {
  try {
    const body = req.body || {};
    const username = typeof body.username === 'string' ? body.username.trim() : '';
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = body.password;

    if (!username && !email) return res.status(400).json({ error: 'Foydalanuvchi nomi yoki email kiriting' });
    if (username && !USERNAME_RE.test(username)) {
      return res.status(400).json({ error: "Foydalanuvchi nomi 3–24 belgi: harf, raqam, nuqta yoki _" });
    }
    if (email && (email.length > 254 || !EMAIL_RE.test(email))) {
      return res.status(400).json({ error: "Email noto'g'ri formatda" });
    }
    const pwErr = checkPassword(password);
    if (pwErr) return res.status(400).json({ error: pwErr });

    if (username && db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) {
      return res.status(409).json({ error: 'Bu foydalanuvchi nomi band' });
    }
    if (email && db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) {
      return res.status(409).json({ error: "Bu email allaqachon ro'yxatdan o'tgan" });
    }

    let displayName = typeof body.display_name === 'string' ? body.display_name.trim().slice(0, 40) : '';
    if (!displayName) displayName = username || email.split('@')[0];

    const hash = await bcrypt.hash(password, 12);
    const info = db
      .prepare('INSERT INTO users (username, email, password_hash, display_name, created_at) VALUES (?,?,?,?,?)')
      .run(username || null, email || null, hash, displayName, Date.now());
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid);
    issueSession(res, user);
    res.status(201).json({ user: publicUser(user) });
  } catch (e) {
    next(e);
  }
});

router.post('/login', authLimiter, async (req, res, next) => {
  try {
    const body = req.body || {};
    const login = typeof body.login === 'string' ? body.login.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    if (!login || !password) return res.status(400).json({ error: 'Login va parolni kiriting' });

    const user = login.includes('@')
      ? db.prepare('SELECT * FROM users WHERE email = ?').get(login.toLowerCase())
      : db.prepare('SELECT * FROM users WHERE username = ?').get(login);

    const ok = await bcrypt.compare(password.slice(0, 72), user ? user.password_hash : DUMMY_HASH);
    if (!user || !ok) return res.status(401).json({ error: "Login yoki parol noto'g'ri" });

    issueSession(res, user);
    res.json({ user: publicUser(user) });
  } catch (e) {
    next(e);
  }
});

router.post('/logout', (req, res) => {
  clearSession(res);
  res.json({ ok: true });
});

module.exports = router;
module.exports.checkPassword = checkPassword;
module.exports.requireAuth = requireAuth;
