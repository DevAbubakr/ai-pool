// Uchidan-uchiga test: haqiqiy serverni soxta Claude/OpenAI bilan ishga tushirib tekshiradi.
// Ishga tushirish: npm test
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const mock = require('./mock-providers');

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

let passed = 0;
async function step(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    console.error(`  ✗ ${name}\n    ${e.message}`);
    throw e;
  }
}

function client(base) {
  let cookie = '';
  const call = async (method, url, body) => {
    const headers = {};
    if (cookie) headers.cookie = cookie;
    let payload;
    if (body instanceof FormData) payload = body;
    else if (body !== undefined) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body); }
    const res = await fetch(base + url, { method, headers, body: payload, redirect: 'manual' });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0].startsWith('token=') && set.split(';')[0] !== 'token=' ? set.split(';')[0] : (set.includes('token=;') ? '' : cookie);
    return res;
  };
  const json = async (method, url, body) => {
    const res = await call(method, url, body);
    let data = null;
    try { data = await res.json(); } catch { /* bo'sh */ }
    return { status: res.status, data };
  };
  // Xabar yuborish va barcha SSE hodisalarini yig'ish
  const send = async (text, { chatId, files = [] } = {}) => {
    const fd = new FormData();
    if (chatId) fd.append('chat_id', String(chatId));
    fd.append('text', text);
    for (const f of files) fd.append('files', new Blob([f.data], { type: f.type }), f.name);
    const res = await call('POST', '/api/chats/send', fd);
    if (!String(res.headers.get('content-type')).includes('event-stream')) {
      return { status: res.status, json: await res.json(), events: [] };
    }
    const events = [];
    const raw = await res.text();
    for (const block of raw.split('\n\n')) {
      let name = 'message';
      let data = '';
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) name = line.slice(6).trim();
        else if (line.startsWith('data:')) data += line.slice(5).trim();
      }
      if (data) events.push({ name, data: JSON.parse(data) });
    }
    return { status: res.status, events, text: events.filter((e) => e.name === 'delta').map((e) => e.data.text).join('') };
  };
  return { call, json, send, cookie: () => cookie };
}

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aipool-test-'));
  const m = await mock.start(0);
  const appPort = 4100 + Math.floor(Math.random() * 500);
  const base = `http://127.0.0.1:${appPort}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: {
      ...process.env,
      PORT: String(appPort),
      DATA_DIR: tmp,
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${m.port}`,
      OPENAI_BASE_URL: `http://127.0.0.1:${m.port}`,
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  try {
    for (let i = 0; i < 50; i++) {
      try { if ((await fetch(`${base}/healthz`)).ok) break; } catch { /* kutamiz */ }
      await new Promise((r) => setTimeout(r, 100));
    }

    const A = client(base);
    const B = client(base);
    const anon = client(base);
    let chatId;
    let keysA;

    console.log('Autentifikatsiya');
    await step("ro'yxatdan o'tish (username) va kirish", async () => {
      const r = await A.json('POST', '/api/auth/register', { username: 'alisher', password: 'parol12345', display_name: 'Alisher' });
      assert.equal(r.status, 201);
      assert.equal(r.data.user.display_name, 'Alisher');
      assert.equal(r.data.user.password_hash, undefined);
      const me = await A.json('GET', '/api/me');
      assert.equal(me.status, 200);
    });
    await step("ro'yxatdan o'tish (email) va ikki marta band nomni rad etish", async () => {
      const r = await B.json('POST', '/api/auth/register', { email: 'Vali@Example.com', password: 'parol12345' });
      assert.equal(r.status, 201);
      assert.equal((await client(base).json('POST', '/api/auth/register', { username: 'ALISHER', password: 'parol12345' })).status, 409);
      assert.equal((await client(base).json('POST', '/api/auth/register', { username: 'x', password: 'parol12345' })).status, 400);
      assert.equal((await client(base).json('POST', '/api/auth/register', { username: 'yangi_user', password: 'qisqa' })).status, 400);
    });
    await step("login username va email bilan ishlaydi, noto'g'ri parol rad etiladi", async () => {
      assert.equal((await client(base).json('POST', '/api/auth/login', { login: 'alisher', password: 'parol12345' })).status, 200);
      assert.equal((await client(base).json('POST', '/api/auth/login', { login: 'vali@example.com', password: 'parol12345' })).status, 200);
      assert.equal((await client(base).json('POST', '/api/auth/login', { login: 'alisher', password: 'xato-parol' })).status, 401);
    });
    await step('kirmagan foydalanuvchi API ga kira olmaydi', async () => {
      for (const u of ['/api/me', '/api/keys', '/api/chats', '/api/files/1']) assert.equal((await anon.json('GET', u)).status, 401, u);
    });

    console.log('API kalitlar');
    await step("kalit qo'shish: yaroqsiz kalit rad etiladi, kalit hech qachon qaytarilmaydi", async () => {
      assert.equal((await A.json('POST', '/api/keys', { provider: 'claude', api_key: 'sk-ant-badauth-0000' })).status, 400);
      const r1 = await A.json('POST', '/api/keys', { provider: 'claude', name: 'Claude asosiy', api_key: 'sk-ant-exhausted-1111' });
      assert.equal(r1.status, 201);
      await A.json('POST', '/api/keys', { provider: 'openai', name: 'OpenAI jamoa', api_key: 'sk-good-2222' });
      const r3 = await A.json('POST', '/api/keys', { provider: 'claude', name: 'Claude zaxira', api_key: 'sk-ant-good-3333' });
      keysA = r3.data;
      assert.equal(keysA.active.length, 3);
      const dump = JSON.stringify(keysA);
      for (const secret of ['exhausted-1111', 'good-2222', 'good-3333']) assert.ok(!dump.includes(secret), `${secret} javobda chiqib qoldi`);
      assert.equal((await A.json('POST', '/api/keys', { provider: 'openai', api_key: 'sk-good-2222' })).status, 409);
    });
    await step("kalitlar bazada shifrlangan holda saqlanadi", async () => {
      const Database = require('better-sqlite3');
      const db = new Database(path.join(tmp, 'app.db'), { readonly: true });
      const rows = db.prepare('SELECT key_enc, key_hint FROM api_keys').all();
      db.close();
      assert.equal(rows.length, 3);
      for (const r of rows) assert.ok(!/good|exhausted/.test(r.key_enc), 'kalit ochiq saqlanmoqda');
    });
    await step("boshqa foydalanuvchi kalitlarni ko'rmaydi va o'zgartira olmaydi", async () => {
      await B.json('POST', '/api/keys', { provider: 'claude', name: 'Vali kaliti', api_key: 'sk-ant-good-bbbb' });
      const list = await B.json('GET', '/api/keys');
      assert.equal(list.data.active.length, 1);
      assert.equal(list.data.active[0].name, 'Vali kaliti');
      const foreign = keysA.active[0].id;
      assert.equal((await B.json('PATCH', `/api/keys/${foreign}`, { name: 'hack' })).status, 404);
      assert.equal((await B.json('DELETE', `/api/keys/${foreign}`)).status, 404);
      assert.equal((await B.json('POST', `/api/keys/${foreign}/move`, { direction: 'down' })).status, 404);
    });
    await step("hali ishlatilmagan, hozir ishlamayotgan kalit tahrirlanadi; hozirgisi qulflangan", async () => {
      const [first, second, third] = keysA.active;
      assert.equal(first.is_current, true);
      assert.equal(first.can_edit, false);
      assert.equal(second.can_edit, true);
      assert.equal(third.can_edit, true);
      assert.equal((await A.json('PATCH', `/api/keys/${first.id}`, { name: 'x' })).status, 403);
      const r = await A.json('PATCH', `/api/keys/${third.id}`, { name: 'Claude zaxira 2' });
      assert.equal(r.status, 200);
    });
    await step('tartibni o\'zgartirish', async () => {
      const [, second, third] = keysA.active;
      const r = await A.json('POST', `/api/keys/${third.id}/move`, { direction: 'up' });
      assert.equal(r.status, 200);
      assert.deepEqual(r.data.active.map((k) => k.id), [keysA.active[0].id, third.id, second.id]);
      const back = await A.json('POST', `/api/keys/${third.id}/move`, { direction: 'down' });
      assert.deepEqual(back.data.active.map((k) => k.id), keysA.active.map((k) => k.id));
      assert.equal((await A.json('POST', `/api/keys/${keysA.active[0].id}/move`, { direction: 'down' })).status, 403);
    });

    console.log('Chat va avtomatik almashish');
    await step("limiti tugagan kalitdan keyingisiga avtomatik o'tadi", async () => {
      const r = await A.send('Salom, test xabari');
      assert.equal(r.status, 200);
      const names = r.events.map((e) => e.name);
      assert.ok(names.includes('switch'), "switch hodisasi yo'q: " + names.join(','));
      const keyEvents = r.events.filter((e) => e.name === 'key').map((e) => e.data.name);
      assert.deepEqual(keyEvents, ['Claude asosiy', 'OpenAI jamoa']);
      const done = r.events.find((e) => e.name === 'done');
      assert.equal(done.data.message.provider, 'openai');
      assert.equal(done.data.keys_changed, true);
      assert.match(r.text, /openai \(2222\)/);
      chatId = r.events.find((e) => e.name === 'chat').data.chat.id;
    });
    await step("tugagan kalit pastki ro'yxatga o'tdi, navbatdagi kalit hozirgi bo'ldi va qulflandi", async () => {
      const k = (await A.json('GET', '/api/keys')).data;
      assert.deepEqual(k.inactive.map((x) => [x.name, x.status]), [['Claude asosiy', 'exhausted']]);
      assert.match(k.inactive[0].status_reason, /Limit yoki balans tugagan/);
      assert.equal(k.active[0].name, 'OpenAI jamoa');
      assert.equal(k.active[0].is_current, true);
      assert.equal(k.active[0].can_edit, false);
      assert.equal(k.active[0].request_count, 1);
      assert.equal(k.active[0].input_tokens, 25);
      assert.equal(k.active[0].output_tokens, 42);
    });
    await step('tugagan kalit keyingi so\'rovlarda umuman ishlatilmaydi', async () => {
      const before = m.seen.length;
      const r = await A.send('Ikkinchi savol', { chatId });
      assert.deepEqual(r.events.filter((e) => e.name === 'key').map((e) => e.data.name), ['OpenAI jamoa']);
      assert.equal(m.seen.length - before, 1);
      assert.match(r.text, /tarix:\*\*\s*2/); // oldingi savol va javob kontekstga qo'shilgan
    });
    await step("ishlatish tarixi: har bir urinish yozilgan", async () => {
      const u = (await A.json('GET', '/api/keys/usage')).data.usage;
      const statuses = u.map((x) => `${x.key_name}:${x.status}`);
      assert.ok(statuses.includes('Claude asosiy:exhausted'));
      assert.equal(statuses.filter((s) => s === 'OpenAI jamoa:ok').length, 2);
      assert.equal((await B.json('GET', '/api/keys/usage')).data.usage.length, 0);
    });
    await step("tugagan kalitni qayta yoqish (navbat oxiriga) va o'chirish", async () => {
      const dead = (await A.json('GET', '/api/keys')).data.inactive[0];
      const r = await A.json('POST', `/api/keys/${dead.id}/reactivate`);
      assert.equal(r.data.inactive.length, 0);
      assert.equal(r.data.active[r.data.active.length - 1].id, dead.id);
      // yana tugaydi (mock hali ham "exhausted" deydi) – oxirgi o'rinda bo'lgani uchun faqat boshqalar tugasa ishlatiladi
      const del = await A.json('DELETE', `/api/keys/${dead.id}`);
      assert.equal(del.data.active.every((k) => k.id !== dead.id), true);
      assert.equal((await A.json('GET', '/api/keys/usage')).data.usage.some((x) => x.key_name === 'Claude asosiy'), true, "o'chirilgan kalit tarixi saqlanishi kerak");
    });

    console.log('Fayllar');
    await step('rasm + matn fayli + video yuboriladi, modelga to\'g\'ri uzatiladi', async () => {
      const files = [
        { name: 'rasm.png', type: 'image/png', data: PNG },
        { name: 'eslatma.txt', type: 'text/plain', data: Buffer.from("Bu maxfiy matn: FAYL-MAZMUNI-123") },
      ];
      let hasVideo = false;
      try {
        const vp = path.join(tmp, 'v.mp4');
        execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=2:size=160x120:rate=5', '-pix_fmt', 'yuv420p', '-y', vp]);
        files.push({ name: 'video.mp4', type: 'video/mp4', data: fs.readFileSync(vp) });
        hasVideo = true;
      } catch { console.log('    (ffmpeg yo\'q – video tekshiruvi o\'tkazib yuborildi)'); }
      const before = m.seen.length;
      const r = await A.send('Fayllarni tahlil qil', { chatId, files });
      assert.equal(r.status, 200);
      const req = m.seen[before];
      const last = req.body.messages[req.body.messages.length - 1];
      const textPart = (Array.isArray(last.content) ? last.content.find((p) => p.type === 'text') : { text: last.content }).text;
      assert.match(textPart, /FAYL-MAZMUNI-123/);
      const imgCount = (Array.isArray(last.content) ? last.content : []).filter((p) => p.type === 'image' || p.type === 'image_url').length;
      assert.equal(imgCount, hasVideo ? 5 : 1);
      const um = r.events.find((e) => e.name === 'user_message').data;
      assert.deepEqual(um.attachments.map((a) => a.kind), hasVideo ? ['image', 'text', 'video'] : ['image', 'text']);
      globalThis.__att = um.attachments;
    });
    await step("fayl faqat egasiga ochiladi; rasm inline, matn yuklab olinadi", async () => {
      const [img, txt] = globalThis.__att;
      const ok = await A.call('GET', img.url);
      assert.equal(ok.status, 200);
      assert.equal(ok.headers.get('content-type'), 'image/png');
      assert.match(ok.headers.get('content-disposition'), /^inline/);
      const t = await A.call('GET', txt.url);
      assert.match(t.headers.get('content-disposition'), /^attachment/);
      assert.equal(t.headers.get('content-type'), 'application/octet-stream');
      assert.equal((await B.call('GET', img.url)).status, 404);
      assert.equal((await anon.call('GET', img.url)).status, 401);
    });
    await step("soxta PNG (aslida matn) rasm sifatida qabul qilinmaydi", async () => {
      const r = await A.send('soxta rasm', { chatId, files: [{ name: 'fake.png', type: 'image/png', data: Buffer.from('<script>alert(1)</script>') }] });
      assert.equal(r.events.find((e) => e.name === 'user_message').data.attachments[0].kind, 'other');
    });

    console.log('Chatlar tarixi va izolyatsiya');
    await step("chatlar ro'yxati, qidirish, nom o'zgartirish", async () => {
      const list = (await A.json('GET', '/api/chats')).data.chats;
      assert.equal(list.length, 1);
      assert.equal(list[0].title, 'Salom, test xabari');
      assert.equal((await A.json('GET', '/api/chats?q=ikkinchi')).data.chats.length, 1);
      assert.equal((await A.json('GET', '/api/chats?q=yoqmasdir')).data.chats.length, 0);
      assert.equal((await A.json('PATCH', `/api/chats/${chatId}`, { title: 'Yangi nom' })).data.chat.title, 'Yangi nom');
      const full = (await A.json('GET', `/api/chats/${chatId}`)).data;
      assert.ok(full.messages.length >= 8);
      assert.equal(full.messages[1].role, 'assistant');
      assert.equal(full.messages[1].key_name, 'OpenAI jamoa');
    });
    await step("boshqa foydalanuvchi chatni ko'ra, o'zgartira, o'chira olmaydi va unga yoza olmaydi", async () => {
      assert.equal((await B.json('GET', '/api/chats')).data.chats.length, 0);
      assert.equal((await B.json('GET', `/api/chats/${chatId}`)).status, 404);
      assert.equal((await B.json('PATCH', `/api/chats/${chatId}`, { title: 'x' })).status, 404);
      assert.equal((await B.json('DELETE', `/api/chats/${chatId}`)).status, 404);
      const r = await B.send('hujum', { chatId });
      assert.equal(r.status, 404);
    });

    console.log('Xatolar');
    await step("vaqtinchalik tezlik limiti kalitni 'tugagan' qilmaydi, qisqa pauza beradi", async () => {
      const C = client(base);
      await C.json('POST', '/api/auth/register', { username: 'rate_user', password: 'parol12345' });
      await C.json('POST', '/api/keys', { provider: 'claude', name: 'Sekin', api_key: 'sk-ant-ratelimit-9999' });
      const r = await C.send('salom');
      assert.equal(r.events.at(-1).name, 'failed');
      assert.match(r.events.at(-1).data.message.error, /tezlik limitiga/);
      const k = (await C.json('GET', '/api/keys')).data;
      assert.equal(k.active.length, 1);
      assert.ok(k.active[0].cooling_until > Date.now());
      const again = await C.send('yana');
      assert.equal(again.status, 429);
      assert.equal(again.json.code, 'cooling');
    });
    await step("hamma kalit tugasa aniq xabar chiqadi va xato chatda saqlanadi", async () => {
      const D = client(base);
      await D.json('POST', '/api/auth/register', { username: 'dead_user', password: 'parol12345' });
      await D.json('POST', '/api/keys', { provider: 'claude', name: 'K1', api_key: 'sk-ant-exhausted-aaaa' });
      await D.json('POST', '/api/keys', { provider: 'openai', name: 'K2', api_key: 'sk-exhausted-bbbb' });
      await D.json('POST', '/api/keys', { provider: 'openai', name: 'K3', api_key: 'sk-invalid-cccc' });
      const r = await D.send('savol');
      const failed = r.events.find((e) => e.name === 'failed');
      assert.ok(failed);
      assert.match(failed.data.message.error, /Barcha API kalitlarning limiti tugagan/);
      const k = (await D.json('GET', '/api/keys')).data;
      assert.equal(k.active.length, 0);
      assert.deepEqual(k.inactive.map((x) => x.status).sort(), ['exhausted', 'exhausted', 'invalid']);
      const after = await D.send('yana savol');
      assert.equal(after.status, 409);
      assert.equal(after.json.code, 'no_keys');
      const chats = (await D.json('GET', '/api/chats')).data.chats;
      assert.equal(chats.length, 1);
    });

    console.log('Profil');
    await step("profilni yangilash, parolni o'zgartirish, chatni o'chirish, hisobni o'chirish", async () => {
      const p = await A.json('PATCH', '/api/me', { display_name: 'Alisher B.' });
      assert.equal(p.data.user.display_name, 'Alisher B.');
      assert.equal((await A.json('PATCH', '/api/me', { username: 'rate_user' })).status, 409);
      assert.equal((await A.json('POST', '/api/me/password', { current_password: 'noto-gri', new_password: 'yangiparol123' })).status, 403);
      assert.equal((await A.json('POST', '/api/me/password', { current_password: 'parol12345', new_password: 'yangiparol123' })).status, 200);
      assert.equal((await A.json('GET', '/api/me')).status, 200); // yangi cookie bilan davom etadi
      const upDir = path.join(tmp, 'uploads');
      const userDirs = fs.readdirSync(upDir);
      assert.ok(userDirs.length >= 1);
      assert.equal((await A.json('DELETE', `/api/chats/${chatId}`)).status, 200);
      await new Promise((r) => setTimeout(r, 200));
      const left = fs.readdirSync(upDir).flatMap((d) => fs.readdirSync(path.join(upDir, d)));
      assert.equal(left.length, 0, "chat o'chirilganda fayllar ham o'chishi kerak");
      assert.equal((await A.json('DELETE', '/api/me', { password: 'xato' })).status, 403);
      assert.equal((await A.json('DELETE', '/api/me', { password: 'yangiparol123' })).status, 200);
      assert.equal((await client(base).json('POST', '/api/auth/login', { login: 'alisher', password: 'yangiparol123' })).status, 401);
    });

    console.log('Xavfsizlik sarlavhalari');
    await step("CSP va boshqa himoya sarlavhalari mavjud, boshqa saytdan POST rad etiladi", async () => {
      const res = await fetch(`${base}/login`);
      assert.match(res.headers.get('content-security-policy'), /script-src 'self'/);
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
      const evil = await fetch(`${base}/api/auth/logout`, { method: 'POST', headers: { origin: 'https://evil.example' } });
      assert.equal(evil.status, 403);
    });

    console.log(`\nHammasi o'tdi: ${passed} ta tekshiruv`);
  } finally {
    srv.kill();
    m.server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

main().catch((e) => {
  console.error('\nTest muvaffaqiyatsiz:', e.message);
  process.exit(1);
});
