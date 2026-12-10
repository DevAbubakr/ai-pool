const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

try { process.loadEnvFile(path.join(__dirname, '..', '.env')); } catch { /* .env yo'q bo'lsa ham bo'ladi */ }

const isProd = process.env.NODE_ENV === 'production';
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, '..', 'data'));
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

// Maxfiy kalitlar: productionda faqat muhit o'zgaruvchisidan olinadi.
// Developmentda birinchi ishga tushishda avtomatik yaratilib data/dev-secrets.json ga yoziladi.
function secret(name) {
  const fromEnv = process.env[name];
  if (fromEnv && fromEnv.length >= 16) return fromEnv;
  if (isProd) {
    throw new Error(`${name} o'rnatilmagan (kamida 16 belgi). .env.example ga qarang.`);
  }
  const file = path.join(DATA_DIR, 'dev-secrets.json');
  let stored = {};
  try { stored = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* yangi */ }
  if (!stored[name]) {
    stored[name] = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(file, JSON.stringify(stored), { mode: 0o600 });
  }
  return stored[name];
}

module.exports = {
  isProd,
  port: Number(process.env.PORT) || 3000,
  DATA_DIR,
  UPLOAD_DIR,
  jwtSecret: secret('JWT_SECRET'),
  encKey: crypto.createHash('sha256').update(secret('ENCRYPTION_KEY')).digest(),
  trustProxy: process.env.TRUST_PROXY ? Number(process.env.TRUST_PROXY) : (isProd ? 1 : false),
  cookieSecure: process.env.COOKIE_SECURE ? process.env.COOKIE_SECURE === 'true' : isProd,
  allowedOrigins: (process.env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean),
  maxFileBytes: (Number(process.env.MAX_FILE_MB) || 20) * 1024 * 1024,
  maxFiles: 6,
  maxTextChars: 50000,
  historyLimit: 40,
  providers: {
    claude: {
      label: 'Claude',
      baseUrl: (process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com').replace(/\/$/, ''),
      defaultModel: process.env.CLAUDE_DEFAULT_MODEL || 'claude-sonnet-5-5',
      maxTokens: Number(process.env.CLAUDE_MAX_TOKENS) || 8192,
    },
    openai: {
      label: 'OpenAI',
      baseUrl: (process.env.OPENAI_BASE_URL || 'https://api.openai.com').replace(/\/$/, ''),
      defaultModel: process.env.OPENAI_DEFAULT_MODEL || 'gpt-4o',
    },
  },
};
