const path = require('path');
const express = require('express');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const config = require('./src/config');
require('./src/db'); // jadvallarni yaratadi

const app = express();
app.disable('x-powered-by');
if (config.trustProxy) app.set('trust proxy', config.trustProxy);

app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        imgSrc: ["'self'", 'data:', 'blob:'],
        mediaSrc: ["'self'", 'blob:'],
        connectSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        upgradeInsecureRequests: config.isProd ? [] : null,
      },
    },
    hsts: config.isProd,
  })
);
app.use(express.json({ limit: '200kb' }));
app.use(cookieParser());

// CSRF qo'shimcha himoyasi: cookie SameSite=Lax, bundan tashqari boshqa saytdan kelgan
// o'zgartiruvchi so'rovlar (Origin boshqa) rad etiladi.
app.use('/api', (req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.get('origin');
  if (!origin) return next();
  let host = '';
  try { host = new URL(origin).host; } catch { /* noto'g'ri origin */ }
  if (host === req.get('host') || config.allowedOrigins.includes(origin)) return next();
  res.status(403).json({ error: "So'rov manzili ruxsat etilmagan (Origin)" });
});

app.get('/healthz', (req, res) => res.json({ ok: true }));

app.use('/api/auth', require('./src/routes/auth'));
app.use('/api/me', require('./src/routes/me'));
app.use('/api/keys', require('./src/routes/keys'));
app.use('/api/chats', require('./src/routes/chats'));
app.use('/api/files', require('./src/routes/files'));
app.use('/api', (req, res) => res.status(404).json({ error: 'Topilmadi' }));

const pub = path.join(__dirname, 'public');
app.use(express.static(pub, { index: false, maxAge: config.isProd ? '1h' : 0 }));
app.get('/', (req, res) => res.sendFile(path.join(pub, 'app.html')));
app.get('/login', (req, res) => res.sendFile(path.join(pub, 'login.html')));

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err && err.type === 'entity.too.large') return res.status(413).json({ error: "So'rov hajmi juda katta" });
  if (err && err.type === 'entity.parse.failed') return res.status(400).json({ error: "JSON noto'g'ri" });
  console.error(err);
  res.status(500).json({ error: 'Server xatosi' });
});

if (require.main === module) {
  app.listen(config.port, () => {
    console.log(`AI Pool Chat: http://localhost:${config.port}  (${config.isProd ? 'production' : 'development'})`);
  });
}

module.exports = app;
