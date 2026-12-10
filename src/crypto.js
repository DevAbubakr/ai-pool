const crypto = require('crypto');
const config = require('./config');

// API kalitlar bazada ochiq holda saqlanmaydi: AES-256-GCM (iv.tag.ciphertext, base64).
function encrypt(plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', config.encKey, iv);
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv, tag, enc].map((b) => b.toString('base64')).join('.');
}

function decrypt(payload) {
  const [iv, tag, enc] = payload.split('.').map((s) => Buffer.from(s, 'base64'));
  const decipher = crypto.createDecipheriv('aes-256-gcm', config.encKey, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
}

// Bir foydalanuvchi bir xil kalitni ikki marta qo'shmasligi uchun (kalitning o'zi saqlanmaydi).
function fingerprint(userId, key) {
  return crypto.createHmac('sha256', config.encKey).update(`${userId}:${key}`).digest('hex');
}

function randomName(ext = '') {
  return crypto.randomBytes(16).toString('hex') + ext;
}

module.exports = { encrypt, decrypt, fingerprint, randomName };
