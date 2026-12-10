const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');
const config = require('./config');
const { randomName } = require('./crypto');

const run = promisify(execFile);

const IMAGE_MAX_BYTES = 5 * 1024 * 1024; // Claude/OpenAI rasm chegarasi taxminan shu
const VIDEO_FRAMES = 4;

const TEXT_EXT = new Set([
  'txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'jsonl', 'xml', 'yaml', 'yml', 'toml', 'ini', 'log', 'env',
  'html', 'htm', 'css', 'scss', 'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'vue', 'svelte', 'py', 'rb', 'php',
  'java', 'kt', 'c', 'h', 'cpp', 'hpp', 'cs', 'go', 'rs', 'swift', 'sh', 'bat', 'sql', 'svg',
]);

// Rasm turini brauzer aytgan MIME ga emas, faylning boshidagi baytlarga qarab aniqlaymiz.
function sniffImage(head) {
  if (head.length >= 8 && head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'image/jpeg';
  if (head.length >= 6 && /^GIF8[79]a$/.test(head.subarray(0, 6).toString('latin1'))) return 'image/gif';
  if (head.length >= 12 && head.subarray(0, 4).toString('latin1') === 'RIFF' && head.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

function readHead(file, n = 16) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(n);
    const read = fs.readSync(fd, buf, 0, n, 0);
    return buf.subarray(0, read);
  } finally {
    fs.closeSync(fd);
  }
}

// multer yuklagan faylni tasniflaydi: image | pdf | video | text | other
function describe(file) {
  // multer originalname ni latin1 deb o'qiydi – UTF-8 ga qaytaramiz (o'zbekcha/kirillcha nomlar uchun)
  const name = Buffer.from(file.originalname || 'fayl', 'latin1').toString('utf8').replace(/[\\/\0]/g, '_').slice(0, 120) || 'fayl';
  const ext = path.extname(name).slice(1).toLowerCase();
  const claimed = String(file.mimetype || '').toLowerCase();
  const head = readHead(file.path);

  const imageMime = sniffImage(head);
  if (imageMime) return { name, kind: 'image', mime: imageMime };
  if (head.subarray(0, 5).toString('latin1') === '%PDF-') return { name, kind: 'pdf', mime: 'application/pdf' };
  if (claimed.startsWith('video/') || ['mp4', 'mov', 'webm', 'mkv', 'avi', 'm4v', 'ogv'].includes(ext)) {
    return { name, kind: 'video', mime: claimed.startsWith('video/') ? claimed : 'video/mp4' };
  }
  if (claimed.startsWith('text/') || claimed === 'application/json' || TEXT_EXT.has(ext)) {
    return { name, kind: 'text', mime: 'text/plain' };
  }
  return { name, kind: 'other', mime: 'application/octet-stream' };
}

async function videoFrames(file) {
  let duration;
  try {
    const { stdout } = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file], { timeout: 15000 });
    duration = parseFloat(stdout);
  } catch {
    return null; // ffmpeg o'rnatilmagan yoki fayl o'qilmadi
  }
  if (!Number.isFinite(duration) || duration <= 0) duration = 1;

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'frames-'));
  const frames = [];
  try {
    for (let i = 0; i < VIDEO_FRAMES; i++) {
      const t = (duration * (i + 0.5)) / VIDEO_FRAMES;
      const out = path.join(dir, `${i}.jpg`);
      try {
        await run('ffmpeg', ['-v', 'error', '-ss', t.toFixed(2), '-i', file, '-frames:v', '1', '-vf', 'scale=768:-2', '-q:v', '4', '-y', out], { timeout: 30000 });
        frames.push(fs.readFileSync(out).toString('base64'));
      } catch { /* bu kadrni o'tkazib yuboramiz */ }
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  return { frames, duration };
}

/**
 * Yuborilayotgan xabar uchun fayllarni modelga tayyorlaydi:
 *  - rasm  -> rasm bloki
 *  - pdf   -> hujjat bloki
 *  - matn/kod -> xabar matniga qo'shiladi
 *  - video -> 4 ta kadr (ffmpeg bo'lsa), aks holda faqat eslatma
 */
async function buildInput(userId, rows) {
  const parts = [];
  const notes = [];
  for (const a of rows) {
    const file = path.join(config.UPLOAD_DIR, String(userId), a.stored_name);
    try {
      if (a.kind === 'image') {
        if (a.size > IMAGE_MAX_BYTES) notes.push(`[Rasm "${a.original_name}" juda katta (5 MB dan ortiq) – modelga yuborilmadi]`);
        else parts.push({ type: 'image', mime: a.mime, data: fs.readFileSync(file).toString('base64'), name: a.original_name });
      } else if (a.kind === 'pdf') {
        parts.push({ type: 'pdf', data: fs.readFileSync(file).toString('base64'), name: a.original_name });
      } else if (a.kind === 'text') {
        const buf = fs.readFileSync(file);
        if (buf.includes(0)) {
          notes.push(`[Fayl "${a.original_name}" matn emas – o'qib bo'lmadi]`);
        } else {
          let text = buf.toString('utf8');
          const cut = text.length > config.maxTextChars;
          if (cut) text = text.slice(0, config.maxTextChars);
          notes.push(`--- Fayl: ${a.original_name}${cut ? ' (boshi qismi)' : ''} ---\n${text}\n--- Fayl tugadi ---`);
        }
      } else if (a.kind === 'video') {
        const res = await videoFrames(file);
        if (res && res.frames.length) {
          notes.push(`[Video "${a.original_name}" (${Math.round(res.duration)} soniya): quyida uning ${res.frames.length} ta kadri berilgan. Ovoz tahlil qilinmaydi.]`);
          for (const data of res.frames) parts.push({ type: 'image', mime: 'image/jpeg', data, name: a.original_name });
        } else {
          notes.push(`[Video "${a.original_name}" biriktirildi, lekin serverda kadrlarni ajratib bo'lmadi (ffmpeg kerak) – model videoni ko'ra olmaydi]`);
        }
      } else {
        notes.push(`[Fayl "${a.original_name}" biriktirildi, lekin bu turdagi faylni model o'qiy olmaydi]`);
      }
    } catch {
      notes.push(`[Fayl "${a.original_name}" ni o'qib bo'lmadi]`);
    }
  }
  return { parts, notes };
}

function removeStored(userId, storedNames) {
  for (const n of storedNames) {
    fs.rm(path.join(config.UPLOAD_DIR, String(userId), n), { force: true }, () => {});
  }
}

module.exports = { describe, buildInput, removeStored, randomName };
