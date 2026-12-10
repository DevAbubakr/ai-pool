const express = require('express');
const db = require('../db');
const config = require('../config');
const { encrypt, fingerprint } = require('../crypto');
const { requireAuth } = require('../auth');
const { verifyKey } = require('../providers');
const store = require('../keyStore');

const router = express.Router();
router.use(requireAuth);

const KEY_RE = /^[\x21-\x7e]{10,400}$/; // bo'shliqsiz, ko'rinadigan ASCII

function hintOf(key) {
  return `${key.slice(0, 7)}…${key.slice(-4)}`;
}

function cleanName(v, fallback) {
  const s = typeof v === 'string' ? v.trim().slice(0, 40) : '';
  return s || fallback;
}

function cleanModel(v, provider) {
  const s = typeof v === 'string' ? v.trim().slice(0, 80) : '';
  return /^[\w.:\-/]+$/.test(s) ? s : config.providers[provider].defaultModel;
}

router.get('/', (req, res) => {
  res.json({
    ...store.listForUser(req.user.id),
    providers: Object.fromEntries(
      Object.entries(config.providers).map(([id, p]) => [id, { label: p.label, default_model: p.defaultModel }])
    ),
  });
});

router.get('/usage', (req, res) => {
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 100, 1), 500);
  const rows = db
    .prepare(
      `SELECT id, key_id, key_name, provider, model, chat_id, status, input_tokens, output_tokens, detail, created_at
       FROM api_usage WHERE user_id = ? ORDER BY id DESC LIMIT ?`
    )
    .all(req.user.id, limit);
  res.json({ usage: rows });
});

router.post('/', async (req, res, next) => {
  try {
    const body = req.body || {};
    const provider = body.provider;
    if (!config.providers[provider]) return res.status(400).json({ error: 'Provayderni tanlang (Claude yoki OpenAI)' });

    const apiKey = typeof body.api_key === 'string' ? body.api_key.trim() : '';
    if (!KEY_RE.test(apiKey)) return res.status(400).json({ error: "API kalit noto'g'ri formatda" });

    const userId = req.user.id;
    const fp = fingerprint(userId, apiKey);
    if (db.prepare('SELECT 1 FROM api_keys WHERE user_id = ? AND fingerprint = ?').get(userId, fp)) {
      return res.status(409).json({ error: "Bu kalit allaqachon qo'shilgan" });
    }

    const check = await verifyKey(provider, apiKey);
    if (!check.ok) return res.status(400).json({ error: check.message });

    const count = db.prepare('SELECT COUNT(*) n FROM api_keys WHERE user_id = ?').get(userId).n;
    if (count >= 50) return res.status(400).json({ error: "Kalitlar soni 50 tadan oshmasin" });

    const name = cleanName(body.name, `${config.providers[provider].label} kalit ${count + 1}`);
    const model = cleanModel(body.model, provider);
    db.prepare(
      `INSERT INTO api_keys (user_id, provider, name, model, key_enc, key_hint, fingerprint, position, created_at)
       VALUES (?,?,?,?,?,?,?,?,?)`
    ).run(userId, provider, name, model, encrypt(apiKey), hintOf(apiKey), fp, store.nextPosition(userId), Date.now());

    res.status(201).json(store.listForUser(userId));
  } catch (e) {
    next(e);
  }
});

function findOwn(req, res) {
  const id = parseInt(req.params.id, 10);
  const key = Number.isFinite(id) ? db.prepare('SELECT * FROM api_keys WHERE id = ? AND user_id = ?').get(id, req.user.id) : null;
  if (!key) res.status(404).json({ error: 'Kalit topilmadi' });
  return key;
}

router.patch('/:id', async (req, res, next) => {
  try {
    const key = findOwn(req, res);
    if (!key) return;

    const active = db
      .prepare("SELECT id FROM api_keys WHERE user_id = ? AND status = 'active' ORDER BY position ASC, id ASC")
      .all(req.user.id);
    const currentId = active.length ? active[0].id : null;
    if (!store.movable(key, currentId)) {
      return res.status(403).json({ error: "Bu kalitni tahrirlab bo'lmaydi: u hozir ishlatilmoqda yoki ishlatilgan" });
    }

    const body = req.body || {};
    const name = body.name !== undefined ? cleanName(body.name, key.name) : key.name;
    const model = body.model !== undefined ? cleanModel(body.model, key.provider) : key.model;
    let { key_enc: keyEnc, key_hint: keyHint, fingerprint: fp } = key;

    if (typeof body.api_key === 'string' && body.api_key.trim()) {
      const apiKey = body.api_key.trim();
      if (!KEY_RE.test(apiKey)) return res.status(400).json({ error: "API kalit noto'g'ri formatda" });
      fp = fingerprint(req.user.id, apiKey);
      if (db.prepare('SELECT 1 FROM api_keys WHERE user_id = ? AND fingerprint = ? AND id != ?').get(req.user.id, fp, key.id)) {
        return res.status(409).json({ error: "Bu kalit allaqachon qo'shilgan" });
      }
      const check = await verifyKey(key.provider, apiKey);
      if (!check.ok) return res.status(400).json({ error: check.message });
      keyEnc = encrypt(apiKey);
      keyHint = hintOf(apiKey);
    }

    db.prepare('UPDATE api_keys SET name = ?, model = ?, key_enc = ?, key_hint = ?, fingerprint = ? WHERE id = ?').run(
      name, model, keyEnc, keyHint, fp, key.id
    );
    res.json(store.listForUser(req.user.id));
  } catch (e) {
    next(e);
  }
});

router.post('/:id/move', (req, res) => {
  const key = findOwn(req, res);
  if (!key) return;
  const dir = req.body && req.body.direction;
  if (dir !== 'up' && dir !== 'down') return res.status(400).json({ error: "direction: 'up' yoki 'down'" });
  if (!store.move(req.user.id, key.id, dir)) {
    return res.status(403).json({ error: "Bu kalitni siljitib bo'lmaydi" });
  }
  res.json(store.listForUser(req.user.id));
});

// Balansni to'ldirgandan keyin tugagan kalitni qaytadan ishga tushirish (ro'yxat oxiriga qo'shiladi)
router.post('/:id/reactivate', (req, res) => {
  const key = findOwn(req, res);
  if (!key) return;
  if (key.status === 'active') return res.status(400).json({ error: 'Kalit allaqachon faol' });
  db.prepare("UPDATE api_keys SET status = 'active', status_reason = NULL, status_at = NULL, position = ? WHERE id = ?").run(
    store.nextPosition(req.user.id),
    key.id
  );
  res.json(store.listForUser(req.user.id));
});

router.delete('/:id', (req, res) => {
  const key = findOwn(req, res);
  if (!key) return;
  // api_usage.key_id NULL bo'ladi, tarix esa key_name bilan saqlanib qoladi
  db.prepare('DELETE FROM api_keys WHERE id = ?').run(key.id);
  res.json(store.listForUser(req.user.id));
});

module.exports = router;
