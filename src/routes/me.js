const fs = require('fs');
const path = require('path');
const express = require('express');
const bcrypt = require('bcryptjs');
const db = require('../db');
const config = require('../config');
const { issueSession, clearSession, requireAuth, publicUser } = require('../auth');
const { checkPassword } = require('./auth');

const router = express.Router();
router.use(requireAuth);

const USERNAME_RE = /^[a-zA-Z0-9_.]{3,24}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function stats(userId) {
  const one = (sql) => db.prepare(sql).get(userId).n;
  return {
    chats: one('SELECT COUNT(*) n FROM chats WHERE user_id = ?'),
    messages: one('SELECT COUNT(*) n FROM messages WHERE user_id = ?'),
    keys_active: one("SELECT COUNT(*) n FROM api_keys WHERE user_id = ? AND status = 'active'"),
    keys_total: one('SELECT COUNT(*) n FROM api_keys WHERE user_id = ?'),
    requests: one("SELECT COUNT(*) n FROM api_usage WHERE user_id = ? AND status = 'ok'"),
  };
}

router.get('/', (req, res) => {
  res.json({ user: publicUser(req.user), stats: stats(req.user.id) });
});

router.patch('/', (req, res) => {
  const body = req.body || {};
  const u = req.user;
  let { display_name: displayName, username, email } = {
    display_name: u.display_name,
    username: u.username,
    email: u.email,
  };

  if (body.display_name !== undefined) {
    displayName = String(body.display_name).trim().slice(0, 40);
    if (!displayName) return res.status(400).json({ error: "Ism bo'sh bo'lmasin" });
  }
  if (body.username !== undefined) {
    const v = String(body.username).trim();
    username = v || null;
    if (username && !USERNAME_RE.test(username)) {
      return res.status(400).json({ error: 'Foydalanuvchi nomi 3–24 belgi: harf, raqam, nuqta yoki _' });
    }
    if (username && db.prepare('SELECT 1 FROM users WHERE username = ? AND id != ?').get(username, u.id)) {
      return res.status(409).json({ error: 'Bu foydalanuvchi nomi band' });
    }
  }
  if (body.email !== undefined) {
    const v = String(body.email).trim().toLowerCase();
    email = v || null;
    if (email && (email.length > 254 || !EMAIL_RE.test(email))) {
      return res.status(400).json({ error: "Email noto'g'ri formatda" });
    }
    if (email && db.prepare('SELECT 1 FROM users WHERE email = ? AND id != ?').get(email, u.id)) {
      return res.status(409).json({ error: "Bu email allaqachon ro'yxatdan o'tgan" });
    }
  }
  if (!username && !email) {
    return res.status(400).json({ error: "Kamida foydalanuvchi nomi yoki email qolishi kerak" });
  }

  db.prepare('UPDATE users SET display_name = ?, username = ?, email = ? WHERE id = ?').run(
    displayName,
    username,
    email,
    u.id
  );
  const fresh = db.prepare('SELECT * FROM users WHERE id = ?').get(u.id);
  res.json({ user: publicUser(fresh) });
});

router.post('/password', async (req, res, next) => {
  try {
    const { current_password: current, new_password: next_ } = req.body || {};
    if (typeof current !== 'string' || !(await bcrypt.compare(current.slice(0, 72), req.user.password_hash))) {
      return res.status(403).json({ error: "Joriy parol noto'g'ri" });
    }
    const err = checkPassword(next_);
    if (err) return res.status(400).json({ error: err });

    const hash = await bcrypt.hash(next_, 12);
    // token_version ni oshirish boshqa qurilmalardagi eski sessiyalarni bekor qiladi
    db.prepare('UPDATE users SET password_hash = ?, token_version = token_version + 1 WHERE id = ?').run(
      hash,
      req.user.id
    );
    const fresh = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
    issueSession(res, fresh);
    res.json({ ok: true });
  } catch (e) {
    next(e);
  }
});

router.delete('/', async (req, res, next) => {
  try {
    const { password } = req.body || {};
    if (typeof password !== 'string' || !(await bcrypt.compare(password.slice(0, 72), req.user.password_hash))) {
      return res.status(403).json({ error: "Parol noto'g'ri" });
    }
    db.prepare('DELETE FROM users WHERE id = ?').run(req.user.id); // chatlar, kalitlar, tarix CASCADE bilan o'chadi
    fs.rmSync(path.join(config.UPLOAD_DIR, String(req.user.id)), { recursive: true, force: true });
    clearSession(res);
    res.json({ ok: true });
  } catch (e) {
    next(e);
  }
});

module.exports = router;
