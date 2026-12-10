const db = require('./db');
const { decrypt } = require('./crypto');

/**
 * Qoidalar:
 *  - "Hozir ishlayotgan" kalit = tartib bo'yicha birinchi faol kalit.
 *  - Faol kalit tahrirlanishi / siljitilishi mumkin FAQAT agar u hozir ishlayotgan bo'lmasa
 *    va hali ishlatilmagan bo'lsa (request_count = 0).
 *  - O'chirish har doim mumkin (foydalanuvchi o'z kalitini istalgan payt olib tashlay oladi).
 */

const listStmt = db.prepare('SELECT * FROM api_keys WHERE user_id = ? ORDER BY position ASC, id ASC');

// Vaqtinchalik tezlik limiti (429) yoki server bandligida kalit qisqa muddatga o'tkazib yuboriladi.
// Bu holat xotirada saqlanadi (server qayta ishga tushsa tozalanadi) – kalit "tugagan" hisoblanmaydi.
const cooldowns = new Map(); // keyId -> tugash vaqti (ms)

function setCooldown(keyId, seconds) {
  cooldowns.set(keyId, Date.now() + seconds * 1000);
}

function coolingUntil(keyId) {
  const t = cooldowns.get(keyId);
  if (!t) return 0;
  if (t <= Date.now()) {
    cooldowns.delete(keyId);
    return 0;
  }
  return t;
}

function movable(k, currentId) {
  return k.status === 'active' && k.id !== currentId && k.request_count === 0;
}

function view(k, currentId, activeList) {
  const isCurrent = k.status === 'active' && k.id === currentId;
  const canEdit = movable(k, currentId);
  let canUp = false;
  let canDown = false;
  if (canEdit) {
    const idx = activeList.findIndex((x) => x.id === k.id);
    canUp = activeList.slice(0, idx).some((x) => movable(x, currentId));
    canDown = activeList.slice(idx + 1).some((x) => movable(x, currentId));
  }
  let lockReason = null;
  if (k.status === 'active' && !canEdit) lockReason = isCurrent ? 'Hozir ishlatilmoqda' : 'Ishlatilgan';
  return {
    id: k.id,
    provider: k.provider,
    name: k.name,
    model: k.model,
    hint: k.key_hint,
    position: k.position,
    status: k.status,
    status_reason: k.status_reason,
    status_at: k.status_at,
    request_count: k.request_count,
    input_tokens: k.input_tokens,
    output_tokens: k.output_tokens,
    last_used_at: k.last_used_at,
    created_at: k.created_at,
    cooling_until: coolingUntil(k.id) || null,
    is_current: isCurrent,
    can_edit: canEdit,
    can_up: canUp,
    can_down: canDown,
    lock_reason: lockReason,
  };
}

function listForUser(userId) {
  const rows = listStmt.all(userId);
  const active = rows.filter((k) => k.status === 'active');
  const currentId = active.length ? active[0].id : null;
  const inactive = rows
    .filter((k) => k.status !== 'active')
    .sort((a, b) => (b.status_at || 0) - (a.status_at || 0));
  return {
    active: active.map((k) => view(k, currentId, active)),
    inactive: inactive.map((k) => view(k, currentId, active)),
  };
}

// Chat uchun: faol kalitlar tartib bo'yicha, kalit ochiq holatda (faqat server xotirasida)
function activeKeysForChat(userId) {
  return db
    .prepare("SELECT * FROM api_keys WHERE user_id = ? AND status = 'active' ORDER BY position ASC, id ASC")
    .all(userId)
    .map((k) => ({ ...k, apiKey: decrypt(k.key_enc) }));
}

function nextPosition(userId) {
  return db.prepare('SELECT COALESCE(MAX(position), 0) + 1 AS p FROM api_keys WHERE user_id = ?').get(userId).p;
}

function move(userId, keyId, dir) {
  const rows = listStmt.all(userId);
  const active = rows.filter((k) => k.status === 'active');
  const currentId = active.length ? active[0].id : null;
  const me = active.find((k) => k.id === keyId);
  if (!me || !movable(me, currentId)) return false;
  const idx = active.indexOf(me);
  const candidates = dir === 'up' ? active.slice(0, idx).reverse() : active.slice(idx + 1);
  const other = candidates.find((k) => movable(k, currentId));
  if (!other) return false;
  // Faqat ikkita siljitiladigan kalitning o'rni almashadi; qulflangan kalitlar joyida qoladi.
  const swap = db.transaction(() => {
    const upd = db.prepare('UPDATE api_keys SET position = ? WHERE id = ?');
    upd.run(-1, me.id);
    upd.run(me.position, other.id);
    upd.run(other.position, me.id);
  });
  swap();
  return true;
}

module.exports = { listForUser, activeKeysForChat, nextPosition, move, movable, setCooldown, coolingUntil };
