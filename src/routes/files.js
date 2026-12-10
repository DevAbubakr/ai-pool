const fs = require('fs');
const path = require('path');
const express = require('express');
const db = require('../db');
const config = require('../config');
const { requireAuth } = require('../auth');

const router = express.Router();
router.use(requireAuth);

// Faqat shu turlar brauzerda ko'rsatiladi; qolgan hamma narsa yuklab olinadi (XSS dan himoya).
const INLINE_VIDEO = new Set(['video/mp4', 'video/webm', 'video/ogg', 'video/quicktime']);

router.get('/:id', (req, res) => {
  const id = parseInt(req.params.id, 10);
  // Foydalanuvchi faqat o'z fayllarini oladi (user_id bo'yicha tekshiriladi)
  const row = Number.isFinite(id) ? db.prepare('SELECT * FROM attachments WHERE id = ? AND user_id = ?').get(id, req.user.id) : null;
  if (!row) return res.status(404).json({ error: 'Fayl topilmadi' });

  const file = path.join(config.UPLOAD_DIR, String(req.user.id), row.stored_name);
  if (!fs.existsSync(file)) return res.status(404).json({ error: 'Fayl topilmadi' });

  const inline = row.kind === 'image' || (row.kind === 'video' && INLINE_VIDEO.has(row.mime));
  res.set({
    'Content-Type': inline ? row.mime : 'application/octet-stream',
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(row.original_name)}`,
    'Cache-Control': 'private, max-age=3600',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "sandbox; default-src 'none'",
  });
  res.sendFile(file);
});

module.exports = router;
