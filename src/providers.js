const config = require('./config');

/**
 * Xato turlari (kind):
 *  exhausted  – balans/kvota/oylik limit tugagan  -> kalit "tugagan" ro'yxatga o'tadi
 *  invalid    – kalit yaroqsiz yoki ruxsat yo'q    -> kalit "yaroqsiz" ro'yxatga o'tadi
 *  rate_limit – vaqtinchalik tezlik limiti         -> kalit qisqa vaqtga o'tkazib yuboriladi
 *  overloaded – server band / 5xx                  -> keyingi kalit, qisqa pauza
 *  network    – ulanish xatosi                     -> keyingi kalit, qisqa pauza
 *  bad_request– so'rov noto'g'ri (model nomi, fayl hajmi...) -> keyingi kalit, holat o'zgarmaydi
 */
class ProviderError extends Error {
  constructor(kind, message, { status, retryAfter } = {}) {
    super(message);
    this.kind = kind;
    this.status = status;
    this.retryAfter = retryAfter; // sekund
  }
}

const CLAUDE_EXHAUSTED_RE = /credit balance|purchase credits|plans?\s*(&|and)\s*billing|usage limits?|spend limit|regain access/i;
const OPENAI_EXHAUSTED_CODES = new Set(['insufficient_quota', 'billing_hard_limit_reached', 'billing_not_active']);
const OPENAI_EXHAUSTED_RE = /exceeded your current quota|insufficient[_ ]quota|billing hard limit|billing/i;

function parseRetryAfter(headers) {
  const v = headers && headers.get && headers.get('retry-after');
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.min(n, 600) : undefined;
}

function errorFromResponse(provider, status, text, headers) {
  let json = null;
  try { json = JSON.parse(text); } catch { /* matn bo'lishi mumkin */ }
  const err = (json && json.error) || {};
  const message = String(err.message || (typeof json?.message === 'string' ? json.message : '') || text || `HTTP ${status}`).slice(0, 400);
  const retryAfter = parseRetryAfter(headers);
  const opts = { status, retryAfter };

  if (provider === 'claude') {
    if (status === 401 || status === 403) return new ProviderError('invalid', message, opts);
    if (status === 402) return new ProviderError('exhausted', message, opts);
    if ((status === 400 || status === 429) && CLAUDE_EXHAUSTED_RE.test(message)) return new ProviderError('exhausted', message, opts);
    if (status === 429) return new ProviderError('rate_limit', message, opts);
    if (status === 529 || status >= 500) return new ProviderError('overloaded', message, opts);
    return new ProviderError('bad_request', message, opts);
  }

  // openai
  const code = String(err.code || err.type || '');
  if (OPENAI_EXHAUSTED_CODES.has(code)) return new ProviderError('exhausted', message, opts);
  if (status === 401) return new ProviderError('invalid', message, opts);
  if (status === 403 && /country|region|territory|permission|access/i.test(message)) {
    return new ProviderError('invalid', message, opts);
  }
  if (status === 402) return new ProviderError('exhausted', message, opts);
  if (status === 429) {
    return new ProviderError(OPENAI_EXHAUSTED_RE.test(message) ? 'exhausted' : 'rate_limit', message, opts);
  }
  if (status >= 500) return new ProviderError('overloaded', message, opts);
  return new ProviderError('bad_request', message, opts);
}

async function* sseData(body) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).replace(/\r$/, '');
      buf = buf.slice(i + 1);
      if (line.startsWith('data:')) {
        const d = line.slice(5).trim();
        if (d) yield d;
      }
    }
  }
}

async function doFetch(provider, url, init) {
  try {
    return await fetch(url, init);
  } catch (e) {
    if (e && e.name === 'AbortError') throw e;
    throw new ProviderError('network', `Ulanib bo'lmadi: ${e && e.cause && e.cause.code ? e.cause.code : e.message}`);
  }
}

// ---------- Claude (Anthropic Messages API) ----------
async function streamClaude({ apiKey, model, input, onDelta, signal }) {
  const cfg = config.providers.claude;
  const messages = [];
  for (const m of input.history) {
    if (!messages.length && m.role !== 'user') continue; // birinchi xabar user bo'lishi shart
    messages.push({ role: m.role, content: m.text });
  }
  const content = [{ type: 'text', text: input.last.text }];
  for (const p of input.last.parts) {
    if (p.type === 'image') content.push({ type: 'image', source: { type: 'base64', media_type: p.mime, data: p.data } });
    else if (p.type === 'pdf') content.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: p.data } });
  }
  messages.push({ role: 'user', content });

  const res = await doFetch('claude', `${cfg.baseUrl}/v1/messages`, {
    method: 'POST',
    signal,
    headers: {
      'content-type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({ model, max_tokens: cfg.maxTokens, stream: true, messages }),
  });
  if (!res.ok) throw errorFromResponse('claude', res.status, await res.text(), res.headers);

  let inputTokens = 0;
  let outputTokens = 0;
  for await (const d of sseData(res.body)) {
    let ev;
    try { ev = JSON.parse(d); } catch { continue; }
    if (ev.type === 'message_start' && ev.message && ev.message.usage) {
      inputTokens = ev.message.usage.input_tokens || 0;
      outputTokens = ev.message.usage.output_tokens || 0;
    } else if (ev.type === 'content_block_delta' && ev.delta && ev.delta.type === 'text_delta') {
      onDelta(ev.delta.text);
    } else if (ev.type === 'message_delta' && ev.usage) {
      if (ev.usage.output_tokens != null) outputTokens = ev.usage.output_tokens;
      if (ev.usage.input_tokens != null) inputTokens = ev.usage.input_tokens;
    } else if (ev.type === 'error' && ev.error) {
      const t = ev.error.type || '';
      const kind = t === 'overloaded_error' || t === 'api_error' ? 'overloaded' : t === 'rate_limit_error' ? 'rate_limit' : 'bad_request';
      throw new ProviderError(kind, String(ev.error.message || t).slice(0, 400));
    }
  }
  return { inputTokens, outputTokens };
}

// ---------- OpenAI (Chat Completions) ----------
async function streamOpenAI({ apiKey, model, input, onDelta, signal }) {
  const cfg = config.providers.openai;
  const messages = input.history.map((m) => ({ role: m.role, content: m.text }));
  const content = [{ type: 'text', text: input.last.text }];
  for (const p of input.last.parts) {
    if (p.type === 'image') {
      content.push({ type: 'image_url', image_url: { url: `data:${p.mime};base64,${p.data}` } });
    } else if (p.type === 'pdf') {
      content.push({ type: 'file', file: { filename: p.name || 'document.pdf', file_data: `data:application/pdf;base64,${p.data}` } });
    }
  }
  messages.push({ role: 'user', content });

  const res = await doFetch('openai', `${cfg.baseUrl}/v1/chat/completions`, {
    method: 'POST',
    signal,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ model, messages, stream: true, stream_options: { include_usage: true } }),
  });
  if (!res.ok) throw errorFromResponse('openai', res.status, await res.text(), res.headers);

  let inputTokens = 0;
  let outputTokens = 0;
  for await (const d of sseData(res.body)) {
    if (d === '[DONE]') break;
    let ev;
    try { ev = JSON.parse(d); } catch { continue; }
    if (ev.error) {
      const code = String(ev.error.code || ev.error.type || '');
      const kind = OPENAI_EXHAUSTED_CODES.has(code) ? 'exhausted' : /rate_limit/.test(code) ? 'rate_limit' : 'overloaded';
      throw new ProviderError(kind, String(ev.error.message || code).slice(0, 400));
    }
    const delta = ev.choices && ev.choices[0] && ev.choices[0].delta;
    if (delta && typeof delta.content === 'string' && delta.content) onDelta(delta.content);
    if (ev.usage) {
      inputTokens = ev.usage.prompt_tokens || 0;
      outputTokens = ev.usage.completion_tokens || 0;
    }
  }
  return { inputTokens, outputTokens };
}

function streamChat(provider, args) {
  if (provider === 'claude') return streamClaude(args);
  if (provider === 'openai') return streamOpenAI(args);
  throw new ProviderError('bad_request', `Noma'lum provayder: ${provider}`);
}

/**
 * Kalit qo'shishda tekshirish (bepul "models" so'rovi, token sarflamaydi).
 * Faqat aniq 401/403 bo'lsa rad etiladi; tarmoq muammosi bo'lsa kalit baribir saqlanadi.
 */
async function verifyKey(provider, apiKey) {
  const cfg = config.providers[provider];
  const headers = provider === 'claude'
    ? { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }
    : { authorization: `Bearer ${apiKey}` };
  try {
    const res = await fetch(`${cfg.baseUrl}/v1/models`, { headers, signal: AbortSignal.timeout(8000) });
    if (res.status === 401 || res.status === 403) {
      return { ok: false, message: "Provayder bu kalitni qabul qilmadi (401/403). Kalitni tekshiring." };
    }
  } catch { /* tarmoq xatosi – tekshirib bo'lmadi, lekin kalitni rad etmaymiz */ }
  return { ok: true };
}

module.exports = { ProviderError, streamChat, verifyKey };
