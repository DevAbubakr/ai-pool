const jwt = require('jsonwebtoken');
const config = require('./config');
const db = require('./db');

const COOKIE = 'token';
const MAX_AGE = 30 * 24 * 60 * 60 * 1000;

function issueSession(res, user) {
  const token = jwt.sign({ uid: user.id, tv: user.token_version }, config.jwtSecret, { expiresIn: '30d' });
  res.cookie(COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.cookieSecure,
    maxAge: MAX_AGE,
    path: '/',
  });
}

function clearSession(res) {
  res.clearCookie(COOKIE, { path: '/', httpOnly: true, sameSite: 'lax', secure: config.cookieSecure });
}

const getUser = db.prepare('SELECT * FROM users WHERE id = ?');

function requireAuth(req, res, next) {
  const token = req.cookies && req.cookies[COOKIE];
  if (!token) return res.status(401).json({ error: 'Tizimga kiring' });
  try {
    const payload = jwt.verify(token, config.jwtSecret);
    const user = getUser.get(payload.uid);
    if (!user || user.token_version !== payload.tv) {
      clearSession(res);
      return res.status(401).json({ error: 'Sessiya tugagan, qaytadan kiring' });
    }
    req.user = user;
    next();
  } catch {
    clearSession(res);
    res.status(401).json({ error: 'Sessiya tugagan, qaytadan kiring' });
  }
}

function publicUser(u) {
  return {
    id: u.id,
    username: u.username,
    email: u.email,
    display_name: u.display_name,
    created_at: u.created_at,
  };
}

module.exports = { issueSession, clearSession, requireAuth, publicUser };
