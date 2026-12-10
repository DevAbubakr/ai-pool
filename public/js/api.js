// Serverga so'rovlar. Hamma fetch chaqiruvlari shu yerda – xatolar bir xil ko'rinishda qaytadi.

export class ApiError extends Error {
  constructor(message, status, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function parse(res) {
  let data = null;
  try { data = await res.json(); } catch { /* bo'sh javob */ }
  if (!res.ok) {
    // Sessiya tugagan bo'lsa kirish sahifasiga qaytaramiz
    if (res.status === 401 && !location.pathname.startsWith('/login')) location.href = '/login';
    throw new ApiError((data && data.error) || `Xato (${res.status})`, res.status, data && data.code);
  }
  return data;
}

export async function api(method, url, body) {
  const opts = { method, credentials: 'same-origin', headers: {} };
  if (body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch(url, opts);
  } catch {
    throw new ApiError("Serverga ulanib bo'lmadi. Internetni tekshiring.", 0);
  }
  return parse(res);
}

/**
 * Xabar yuborish: server javobni SSE (oqim) ko'rinishida qaytaradi.
 * onEvent(nomi, ma'lumot) har bir hodisa uchun chaqiriladi: chat, user_message, key, switch, delta, done, failed
 */
export async function sendMessage(formData, signal, onEvent) {
  let res;
  try {
    res = await fetch('/api/chats/send', { method: 'POST', body: formData, signal, credentials: 'same-origin' });
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    throw new ApiError("Serverga ulanib bo'lmadi. Internetni tekshiring.", 0);
  }
  if (!res.ok) await parse(res); // xato tashlaydi

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let end;
    while ((end = buf.indexOf('\n\n')) >= 0) {
      const raw = buf.slice(0, end);
      buf = buf.slice(end + 2);
      let name = 'message';
      let data = '';
      for (const line of raw.split('\n')) {
        if (line.startsWith('event:')) name = line.slice(6).trim();
        else if (line.startsWith('data:')) data += line.slice(5).trim();
      }
      if (!data) continue; // ": ping" kabi izohlar
      try { onEvent(name, JSON.parse(data)); } catch (e) { console.error('SSE xatosi', e); }
    }
  }
}
