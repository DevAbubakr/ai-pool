const fs = require('fs');
const path = require('path');
const express = require('express');
const multer = require('multer');
const db = require('../db');
const config = require('../config');
const { requireAuth } = require('../auth');
const { randomName } = require('../crypto');
const keyStore = require('../keyStore');
const { streamChat } = require('../providers');
const attachments = require('../attachments');

const router = express.Router();
router.use(requireAuth);

// ---------- Yordamchilar ----------

const MAX_TEXT = 100000;

function findChat(req, res) {
  const id = parseInt(req.params.id, 10);
  const chat = Number.isFinite(id) ? db.prepare('SELECT * FROM chats WHERE id = ? AND user_id = ?').get(id, req.user.id) : null;
  if (!chat) res.status(404).json({ error: 'Chat topilmadi' });
  return chat;
}

function attachmentView(a) {
  return { id: a.id, name: a.original_name, mime: a.mime, kind: a.kind, size: a.size, url: `/api/files/${a.id}` };
}

function messagesOf(chatId) {
  const msgs = db
    .prepare('SELECT id, role, content, error, key_name, provider, model, created_at FROM messages WHERE chat_id = ? ORDER BY id')
    .all(chatId);
  const byMsg = new Map();
  for (const a of db.prepare('SELECT * FROM attachments WHERE chat_id = ? ORDER BY id').all(chatId)) {
    if (!byMsg.has(a.message_id)) byMsg.set(a.message_id, []);
    byMsg.get(a.message_id).push(attachmentView(a));
  }
  return msgs.map((m) => ({ ...m, attachments: byMsg.get(m.id) || [] }));
}

function chatView(c) {
  return { id: c.id, title: c.title, created_at: c.created_at, updated_at: c.updated_at };
}

// ---------- Chatlar ro'yxati / ko'rish / nom berish / o'chirish ----------

router.get('/', (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
  let rows;
  if (q) {
    const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    rows = db
      .prepare(
        `SELECT * FROM chats WHERE user_id = ?
           AND (title LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM messages m WHERE m.chat_id = chats.id AND m.content LIKE ? ESCAPE '\\'))
         ORDER BY updated_at DESC LIMIT 300`
      )
      .all(req.user.id, like, like);
  } else {
    rows = db.prepare('SELECT * FROM chats WHERE user_id = ? ORDER BY updated_at DESC LIMIT 300').all(req.user.id);
  }
  res.json({ chats: rows.map(chatView) });
});

router.get('/:id', (req, res) => {
  const chat = findChat(req, res);
  if (!chat) return;
  res.json({ chat: chatView(chat), messages: messagesOf(chat.id) });
});

router.patch('/:id', (req, res) => {
  const chat = findChat(req, res);
  if (!chat) return;
  const title = typeof req.body?.title === 'string' ? req.body.title.trim().slice(0, 80) : '';
  if (!title) return res.status(400).json({ error: "Nom bo'sh bo'lmasin" });
  db.prepare('UPDATE chats SET title = ? WHERE id = ?').run(title, chat.id);
  res.json({ chat: chatView({ ...chat, title }) });
});

router.delete('/:id', (req, res) => {
  const chat = findChat(req, res);
  if (!chat) return;
  const stored = db.prepare('SELECT stored_name FROM attachments WHERE chat_id = ?').all(chat.id).map((r) => r.stored_name);
  db.prepare('DELETE FROM chats WHERE id = ?').run(chat.id); // xabarlar va fayl yozuvlari CASCADE bilan o'chadi
  attachments.removeStored(req.user.id, stored);
  res.json({ ok: true });
});

// ---------- Fayl yuklash (multipart) ----------

const upload = multer({
  storage: multer.diskStorage({
    destination(req, file, cb) {
      const dir = path.join(config.UPLOAD_DIR, String(req.user.id));
      fs.mkdirSync(dir, { recursive: true });
      cb(null, dir);
    },
    filename(req, file, cb) {
      cb(null, randomName());
    },
  }),
  limits: { fileSize: config.maxFileBytes, files: config.maxFiles, fields: 10, fieldSize: 400 * 1024 },
});

function uploadMiddleware(req, res, next) {
  upload.array('files', config.maxFiles)(req, res, (err) => {
    if (!err) return next();
    const mb = Math.round(config.maxFileBytes / 1024 / 1024);
    if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: `Bitta fayl ${mb} MB dan oshmasligi kerak` });
    if (err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE') {
      return res.status(400).json({ error: `Bir vaqtda ${config.maxFiles} tagacha fayl yuborish mumkin` });
    }
    res.status(400).json({ error: "Fayllarni yuklashda xato" });
  });
}

// ---------- Xabar yuborish (SSE oqim) ----------

const insertUsage = db.prepare(
  `INSERT INTO api_usage (user_id, key_id, key_name, provider, model, chat_id, status, input_tokens, output_tokens, detail, created_at)
   VALUES (?,?,?,?,?,?,?,?,?,?,?)`
);
const markKey = db.prepare('UPDATE api_keys SET status = ?, status_reason = ?, status_at = ? WHERE id = ?');
const countKey = db.prepare(
  'UPDATE api_keys SET request_count = request_count + 1, input_tokens = input_tokens + ?, output_tokens = output_tokens + ?, last_used_at = ? WHERE id = ?'
);

const KIND_LABEL = {
  exhausted: "Limit yoki balans tugagan",
  invalid: "Kalit yaroqsiz yoki ruxsat yo'q",
};

function makeTitle(text, files) {
  const t = text.replace(/\s+/g, ' ').trim().slice(0, 60);
  if (t) return t;
  return files.length ? files[0].name.slice(0, 60) : 'Yangi chat';
}

function summarize(failures) {
  const last = failures[failures.length - 1];
  if (failures.every((f) => f.kind === 'exhausted' || f.kind === 'invalid')) {
    return "Barcha API kalitlarning limiti tugagan yoki ular yaroqsiz. «API» menyusida balansni to'ldirib kalitni qayta faollashtiring yoki yangi kalit qo'shing.";
  }
  if (last.kind === 'rate_limit') return "API kalitlar vaqtincha tezlik limitiga yetdi. Birozdan keyin qayta urinib ko'ring.";
  return `Xato (${last.keyName}): ${last.message}`;
}

router.post('/send', uploadMiddleware, async (req, res) => {
  const userId = req.user.id;
  const files = req.files || [];
  const discard = () => attachments.removeStored(userId, files.map((f) => f.filename));

  try {
    const text = typeof req.body.text === 'string' ? req.body.text.trim() : '';
    if (!text && !files.length) {
      discard();
      return res.status(400).json({ error: 'Xabar yozing yoki fayl biriktiring' });
    }
    if (text.length > MAX_TEXT) {
      discard();
      return res.status(400).json({ error: `Xabar ${MAX_TEXT} belgidan oshmasligi kerak` });
    }

    let chat = null;
    if (req.body.chat_id) {
      chat = db.prepare('SELECT * FROM chats WHERE id = ? AND user_id = ?').get(parseInt(req.body.chat_id, 10) || 0, userId);
      if (!chat) {
        discard();
        return res.status(404).json({ error: 'Chat topilmadi' });
      }
    }

    // Hech narsa saqlashdan oldin: ishlatsa bo'ladigan kalit bormi?
    const allKeys = keyStore.activeKeysForChat(userId);
    if (!allKeys.length) {
      discard();
      return res.status(409).json({ code: 'no_keys', error: "Faol API kalit yo'q. O'ng tepadagi «API» tugmasi orqali kalit qo'shing." });
    }
    const ready = allKeys.filter((k) => !keyStore.coolingUntil(k.id));
    if (!ready.length) {
      const wait = Math.max(1, Math.ceil((Math.min(...allKeys.map((k) => keyStore.coolingUntil(k.id))) - Date.now()) / 1000));
      discard();
      return res.status(429).json({ code: 'cooling', error: `Barcha kalitlar vaqtincha band. Taxminan ${wait} soniyadan keyin qayta urinib ko'ring.` });
    }

    // Foydalanuvchi xabari + fayl yozuvlarini saqlaymiz
    const described = files.map((f) => ({ file: f, ...attachments.describe(f) }));
    const now = Date.now();
    const saved = db.transaction(() => {
      let c = chat;
      let isNew = false;
      if (!c) {
        const info = db
          .prepare('INSERT INTO chats (user_id, title, created_at, updated_at) VALUES (?,?,?,?)')
          .run(userId, makeTitle(text, described), now, now);
        c = db.prepare('SELECT * FROM chats WHERE id = ?').get(info.lastInsertRowid);
        isNew = true;
      }
      const m = db.prepare("INSERT INTO messages (chat_id, user_id, role, content, created_at) VALUES (?,?,'user',?,?)").run(c.id, userId, text, now);
      const insAtt = db.prepare(
        'INSERT INTO attachments (user_id, chat_id, message_id, original_name, stored_name, mime, kind, size) VALUES (?,?,?,?,?,?,?,?)'
      );
      for (const d of described) {
        insAtt.run(userId, c.id, m.lastInsertRowid, d.name, d.file.filename, d.mime, d.kind, d.file.size);
      }
      db.prepare('UPDATE chats SET updated_at = ? WHERE id = ?').run(now, c.id);
      return { chat: c, isNew, userMessageId: Number(m.lastInsertRowid) };
    })();
    chat = saved.chat;
    const attRows = db.prepare('SELECT * FROM attachments WHERE message_id = ? ORDER BY id').all(saved.userMessageId);

    // Oldingi xabarlar (kontekst)
    const history = db
      .prepare(
        `SELECT m.role, m.content,
                (SELECT group_concat(original_name, ', ') FROM attachments a WHERE a.message_id = m.id) AS files
           FROM messages m
          WHERE m.chat_id = ? AND m.id < ? AND m.error IS NULL
          ORDER BY m.id DESC LIMIT ?`
      )
      .all(chat.id, saved.userMessageId, config.historyLimit)
      .reverse()
      .map((r) => ({ role: r.role, text: [r.content, r.files ? `[Biriktirilgan fayllar: ${r.files}]` : ''].filter(Boolean).join('\n') }))
      .filter((m) => m.text.trim());

    // ---- SSE ----
    res.status(200).set({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();
    const send = (event, data) => {
      if (!res.writableEnded && !res.destroyed) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    const ping = setInterval(() => !res.writableEnded && res.write(': ping\n\n'), 15000);
    const ac = new AbortController();
    res.on('close', () => {
      clearInterval(ping);
      if (!res.writableFinished) ac.abort();
    });

    send('chat', { chat: chatView(chat), is_new: saved.isNew });
    send('user_message', { id: saved.userMessageId, attachments: attRows.map(attachmentView) });

    const built = await attachments.buildInput(userId, attRows);
    const lastText = [text || "Biriktirilgan fayllarni ko'rib chiq.", ...built.notes].join('\n\n');
    const input = { history, last: { text: lastText, parts: built.parts } };

    const failures = [];
    let badRequests = 0;
    let answered = false;
    let keysChanged = false;

    for (const key of ready) {
      if (ac.signal.aborted) break;
      send('key', { id: key.id, name: key.name, provider: key.provider, model: key.model });
      let full = '';
      const log = (status, detail, inTok = 0, outTok = 0) =>
        insertUsage.run(userId, key.id, key.name, key.provider, key.model, chat.id, status, inTok, outTok, detail ? String(detail).slice(0, 400) : null, Date.now());

      const saveAssistant = (content, error) => {
        const info = db
          .prepare('INSERT INTO messages (chat_id, user_id, role, content, error, key_name, provider, model, created_at) VALUES (?,?,?,?,?,?,?,?,?)')
          .run(chat.id, userId, 'assistant', content, error || null, key.name, key.provider, key.model, Date.now());
        db.prepare('UPDATE chats SET updated_at = ? WHERE id = ?').run(Date.now(), chat.id);
        return {
          id: Number(info.lastInsertRowid), role: 'assistant', content, error: error || null,
          key_name: key.name, provider: key.provider, model: key.model, created_at: Date.now(), attachments: [],
        };
      };

      try {
        const usage = await streamChat(key.provider, {
          apiKey: key.apiKey,
          model: key.model,
          input,
          signal: ac.signal,
          onDelta: (t) => { full += t; send('delta', { text: t }); },
        });
        countKey.run(usage.inputTokens, usage.outputTokens, Date.now(), key.id);
        log('ok', null, usage.inputTokens, usage.outputTokens);
        send('done', { message: saveAssistant(full, null), keys_changed: keysChanged });
        answered = true;
        break;
      } catch (e) {
        // Foydalanuvchi "To'xtatish" ni bosdi yoki sahifani yopdi
        if (ac.signal.aborted || (e && e.name === 'AbortError')) {
          if (full) {
            countKey.run(0, 0, Date.now(), key.id);
            log('ok', "Javob foydalanuvchi tomonidan to'xtatildi");
            saveAssistant(full, null);
          }
          answered = true;
          break;
        }

        const kind = e && e.kind ? e.kind : 'network';
        const message = e && e.message ? e.message : "Noma'lum xato";

        if (kind === 'exhausted' || kind === 'invalid') {
          markKey.run(kind, `${KIND_LABEL[kind]}: ${message}`.slice(0, 300), Date.now(), key.id);
          log(kind, message);
          keysChanged = true;
        } else if (kind === 'rate_limit') {
          keyStore.setCooldown(key.id, e.retryAfter || 30);
          log('rate_limit', message);
        } else {
          if (kind === 'overloaded' || kind === 'network') keyStore.setCooldown(key.id, e.retryAfter || 10);
          log('error', message);
        }

        // Javob yarmida uzilsa, qismini saqlab qo'yamiz (boshqa kalitda qayta boshlamaymiz – matn takrorlanib ketadi)
        if (full) {
          countKey.run(0, 0, Date.now(), key.id);
          send('done', { message: saveAssistant(full, `Javob yarmida uzildi: ${message}`), keys_changed: keysChanged });
          answered = true;
          break;
        }

        failures.push({ keyName: key.name, kind, message });
        if (kind === 'bad_request' && ++badRequests >= 2) break; // so'rovning o'zi noto'g'ri – boshqa kalit ham yordam bermaydi

        const hasNext = ready.indexOf(key) < ready.length - 1;
        send('switch', { from: key.name, kind, reason: KIND_LABEL[kind] || message, will_retry: hasNext });
      }
    }

    if (!answered && !ac.signal.aborted) {
      const msg = summarize(failures.length ? failures : [{ keyName: '-', kind: 'network', message: "Javob olinmadi" }]);
      const info = db
        .prepare("INSERT INTO messages (chat_id, user_id, role, content, error, created_at) VALUES (?,?,'assistant','',?,?)")
        .run(chat.id, userId, msg, Date.now());
      send('failed', {
        message: { id: Number(info.lastInsertRowid), role: 'assistant', content: '', error: msg, attachments: [], created_at: Date.now() },
        keys_changed: keysChanged,
      });
    }
    clearInterval(ping);
    res.end();
  } catch (e) {
    console.error('chat send xatosi:', e);
    if (res.headersSent) {
      res.write(`event: failed\ndata: ${JSON.stringify({ message: { error: 'Server xatosi' } })}\n\n`);
      return res.end();
    }
    discard();
    res.status(500).json({ error: 'Server xatosi' });
  }
});

module.exports = router;
