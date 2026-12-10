// Haqiqiy Claude/OpenAI o'rniga ishlaydigan soxta server (test va ekran tasvirlari uchun).
// Xatti-harakat kalit matniga qarab tanlanadi:
//   "exhausted"  -> balans/kvota tugagan xatosi
//   "invalid"    -> 401
//   "ratelimit"  -> vaqtinchalik 429
//   "badauth"    -> /v1/models da 401 (kalit qo'shishda rad etiladi)
//   boshqasi     -> muvaffaqiyatli oqimli javob
const http = require('http');

function start(port = 0) {
  const seen = []; // test uchun: qabul qilingan so'rovlar
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const claude = req.url.startsWith('/v1/messages');
      const key = req.headers['x-api-key'] || String(req.headers.authorization || '').replace(/^Bearer /, '');
      const json = (status, obj, headers = {}) => {
        res.writeHead(status, { 'content-type': 'application/json', ...headers });
        res.end(JSON.stringify(obj));
      };

      if (req.url.startsWith('/v1/models')) {
        if (/badauth/.test(key)) return json(401, { error: { message: 'invalid api key' } });
        return json(200, { data: [] });
      }
      if (!claude && !req.url.startsWith('/v1/chat/completions')) return json(404, { error: { message: 'not found' } });

      let body = {};
      try { body = JSON.parse(raw); } catch { /* bo'sh */ }
      const provider = claude ? 'claude' : 'openai';
      seen.push({ provider, key, body });

      if (/exhausted/.test(key)) {
        return claude
          ? json(400, { type: 'error', error: { type: 'invalid_request_error', message: 'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.' } })
          : json(429, { error: { message: 'You exceeded your current quota, please check your plan and billing details.', type: 'insufficient_quota', code: 'insufficient_quota' } });
      }
      if (/invalid/.test(key)) return json(401, { error: { message: 'invalid x-api-key' } });
      if (/ratelimit/.test(key)) {
        return json(429, { error: { message: 'Rate limit reached', type: claude ? 'rate_limit_error' : 'requests', code: 'rate_limit_exceeded' } }, { 'retry-after': '2' });
      }

      // Oxirgi foydalanuvchi xabarini topamiz
      const msgs = body.messages || [];
      const last = msgs[msgs.length - 1] || {};
      const parts = Array.isArray(last.content) ? last.content : [{ type: 'text', text: String(last.content || '') }];
      const text = (parts.find((p) => p.type === 'text') || {}).text || '';
      const images = parts.filter((p) => p.type === 'image' || p.type === 'image_url').length;
      const docs = parts.filter((p) => p.type === 'document' || p.type === 'file').length;
      const answer = `Salom! Men ${provider} (${key.slice(-4)}) javobiman.\n\n**Rasmlar:** ${images}, **hujjatlar:** ${docs}, **tarix:** ${msgs.length - 1}\n\n\`\`\`js\nconsole.log("test");\n\`\`\`\n\nSo'rovingiz: ${text.slice(0, 200)}`;

      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const chunks = answer.match(/[\s\S]{1,18}/g);
      let i = 0;
      const ev = (name, obj) => res.write(`event: ${name}\ndata: ${JSON.stringify(obj)}\n\n`);
      if (claude) ev('message_start', { type: 'message_start', message: { usage: { input_tokens: 25, output_tokens: 1 } } });
      const timer = setInterval(() => {
        if (i < chunks.length) {
          const t = chunks[i++];
          if (claude) ev('content_block_delta', { type: 'content_block_delta', delta: { type: 'text_delta', text: t } });
          else res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: t } }] })}\n\n`);
        } else {
          clearInterval(timer);
          if (claude) {
            ev('message_delta', { type: 'message_delta', usage: { output_tokens: 42 } });
            ev('message_stop', { type: 'message_stop' });
          } else {
            res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 25, completion_tokens: 42 } })}\n\n`);
            res.write('data: [DONE]\n\n');
          }
          res.end();
        }
      }, 25);
      res.on('close', () => clearInterval(timer));
    });
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ server, seen, port: server.address().port })));
}

module.exports = { start };

if (require.main === module) {
  start(Number(process.env.MOCK_PORT) || 4010).then(({ port }) => console.log(`Mock Claude/OpenAI: http://127.0.0.1:${port}`));
}
