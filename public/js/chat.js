// Chat oynasi: xabarlarni chizish, yozish maydoni, fayl biriktirish va javobni oqim bilan olish.
import { api, sendMessage, ApiError } from './api.js';
import { state, emit, on } from './state.js';
import { h, icon, toast, formatSize } from './ui.js';
import { renderMarkdown } from './markdown.js';

const messagesEl = document.getElementById('messages');
const thread = document.getElementById('thread');
const titleEl = document.getElementById('chat-title');
const form = document.getElementById('composer');
const prompt = document.getElementById('prompt');
const sendBtn = document.getElementById('btn-send');
const attachBtn = document.getElementById('btn-attach');
const fileInput = document.getElementById('file-input');
const pendingBox = document.getElementById('pending');

const MAX_FILES = 6;
const PROVIDER_LABEL = { claude: 'Claude', openai: 'OpenAI' };
const SWITCH_TEXT = {
  exhausted: 'limiti tugadi',
  invalid: 'yaroqsiz',
  rate_limit: 'tezlik limitiga yetdi',
  overloaded: 'band',
  network: 'ulanmadi',
  bad_request: "so'rovni qabul qilmadi",
};

let busy = false;
let abortCtl = null;
let pending = []; // yuborilishi kutilayotgan fayllar: { file, url }

// ---------- Aylantirish ----------
const nearBottom = () => messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight < 140;
const scrollDown = () => { messagesEl.scrollTop = messagesEl.scrollHeight; };

// ---------- Xabarlarni chizish ----------
function filesBlock(list) {
  const box = h('div', { class: 'files' });
  for (const a of list) {
    if (a.kind === 'image' && a.url) {
      box.append(h('a', { href: a.url, target: '_blank', rel: 'noopener' }, h('img', { class: 'file-thumb', src: a.url, alt: a.name, loading: 'lazy' })));
    } else if (a.kind === 'video' && a.url && /^video\/(mp4|webm|ogg|quicktime)$/.test(a.mime)) {
      box.append(h('video', { class: 'file-thumb', src: a.url, controls: true, preload: 'metadata' }));
    } else {
      const inner = [icon(a.kind === 'video' ? 'video' : 'file'), h('span', { title: a.name }, a.name), h('small', {}, formatSize(a.size))];
      box.append(a.url ? h('a', { class: 'chip', href: a.url, download: a.name }, inner) : h('span', { class: 'chip' }, inner));
    }
  }
  return box;
}

function userMessage(m) {
  const el = h('div', { class: 'msg user' });
  if (m.attachments && m.attachments.length) el.append(filesBlock(m.attachments));
  if (m.content) el.append(h('div', { class: 'bubble', text: m.content }));
  return el;
}

function metaLine(m) {
  if (!m.provider) return null;
  const meta = h('div', { class: 'meta' },
    h('span', {}, `${PROVIDER_LABEL[m.provider] || m.provider} · ${m.model}`),
    m.key_name ? h('span', {}, `Kalit: ${m.key_name}`) : null
  );
  if (m.content) {
    const copy = h('button', { class: 'meta-btn', type: 'button' }, 'Nusxa olish');
    copy.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(m.content); copy.textContent = 'Nusxalandi'; setTimeout(() => { copy.textContent = 'Nusxa olish'; }, 1500); } catch { toast("Nusxalab bo'lmadi", 'error'); }
    });
    meta.append(copy);
  }
  return meta;
}

function assistantShell(provider) {
  const avatar = h('div', { class: `avatar ${provider === 'claude' ? 'claude' : ''}` }, provider === 'claude' ? 'C' : provider === 'openai' ? 'O' : 'AI');
  const notes = h('div', { class: 'notes' });
  const content = h('div', { class: 'md' });
  const tail = h('div', { class: 'tail' });
  const body = h('div', { class: 'body' }, notes, content, tail);
  const el = h('div', { class: 'msg assistant' }, avatar, body);
  return { el, avatar, notes, content, tail };
}

function assistantMessage(m) {
  const s = assistantShell(m.provider);
  if (m.content) s.content.innerHTML = renderMarkdown(m.content);
  if (m.error) s.tail.append(h('div', { class: 'error-box', role: 'alert' }, m.error));
  const meta = metaLine(m);
  if (meta) s.tail.append(meta);
  return s.el;
}

function renderEmpty() {
  thread.replaceChildren();
  const hasKeys = state.keys.active.length > 0;
  const name = state.user ? state.user.display_name : '';
  const box = h('div', { class: 'empty' },
    h('h2', {}, name ? `${name}, nimani hal qilamiz?` : 'Nimani hal qilamiz?'),
    h('p', {}, hasKeys
      ? `Navbatda ${state.keys.active.length} ta faol kalit bor. Birinchisi tugasa, keyingisiga o'zi o'tadi.`
      : "Boshlash uchun o'ng tepada API kalit qo'shing: Claude yoki OpenAI.")
  );
  if (!hasKeys) box.append(h('button', { class: 'btn primary', type: 'button', onclick: () => emit('keys:open') }, icon('plus'), "API qo'shish"));
  thread.append(box);
}

function setTitle(t) {
  titleEl.textContent = t || '';
  document.title = t ? `${t} — AI Pool Chat` : 'AI Pool Chat';
}

// ---------- Chatni ochish / yangi chat ----------
export async function openChat(id) {
  if (busy) return toast('Javob tugashini kuting yoki «To\'xtatish» ni bosing', 'warn');
  try {
    const data = await api('GET', `/api/chats/${id}`);
    state.chatId = data.chat.id;
    setTitle(data.chat.title);
    thread.replaceChildren(...data.messages.map((m) => (m.role === 'user' ? userMessage(m) : assistantMessage(m))));
    history.replaceState(null, '', `/?c=${data.chat.id}`);
    emit('chat:active', state.chatId);
    requestAnimationFrame(scrollDown);
  } catch (err) {
    toast(err.message, 'error');
    if (err instanceof ApiError && err.status === 404) newChat(true);
  }
}

export function newChat(force = false) {
  if (busy && !force) return toast('Javob tugashini kuting yoki «To\'xtatish» ni bosing', 'warn');
  state.chatId = null;
  setTitle('');
  renderEmpty();
  history.replaceState(null, '', '/');
  emit('chat:active', null);
  prompt.focus();
}

// ---------- Yozish maydoni ----------
function autosize() {
  prompt.style.height = 'auto';
  prompt.style.height = `${Math.min(prompt.scrollHeight, 220)}px`;
  refreshSend();
}

function refreshSend() {
  sendBtn.disabled = !busy && !prompt.value.trim() && pending.length === 0;
}

function setBusy(v) {
  busy = v;
  sendBtn.replaceChildren(icon(v ? 'stop' : 'send'));
  sendBtn.classList.toggle('stop', v);
  sendBtn.setAttribute('aria-label', v ? "To'xtatish" : 'Yuborish');
  attachBtn.disabled = v;
  refreshSend();
}

function renderPending() {
  pendingBox.replaceChildren();
  pendingBox.hidden = pending.length === 0;
  pending.forEach((p, i) => {
    const thumb = p.url ? h('img', { src: p.url, alt: '' }) : icon(p.file.type.startsWith('video/') ? 'video' : 'file');
    const remove = h('button', { type: 'button', 'aria-label': `${p.file.name} ni olib tashlash` }, icon('x'));
    remove.addEventListener('click', () => {
      if (p.url) URL.revokeObjectURL(p.url);
      pending.splice(i, 1);
      renderPending();
      refreshSend();
    });
    pendingBox.append(h('span', { class: 'chip' }, thumb, h('span', { title: p.file.name }, p.file.name), h('small', {}, formatSize(p.file.size)), remove));
  });
}

function addFiles(files) {
  for (const file of files) {
    if (pending.length >= MAX_FILES) {
      toast(`Bir vaqtda ${MAX_FILES} tagacha fayl yuborish mumkin`, 'warn');
      break;
    }
    pending.push({ file, url: file.type.startsWith('image/') ? URL.createObjectURL(file) : null });
  }
  renderPending();
  refreshSend();
}

function clearPending() {
  for (const p of pending) if (p.url) URL.revokeObjectURL(p.url);
  pending = [];
  renderPending();
}

// ---------- Yuborish ----------
const switchText = (s) => `«${s.from}» ${SWITCH_TEXT[s.kind] || 'javob bermadi'}${s.will_retry ? ' — keyingi kalitga o\'tilmoqda…' : ''}`;

async function send() {
  const text = prompt.value.trim();
  if (!text && !pending.length) return;
  if (!state.keys.active.length) {
    toast("Avval API kalit qo'shing", 'warn');
    emit('keys:open');
    return;
  }

  const snapshot = { text, files: pending.slice() };
  const fd = new FormData();
  if (state.chatId) fd.append('chat_id', String(state.chatId));
  fd.append('text', text);
  snapshot.files.forEach((p) => fd.append('files', p.file));

  // Darhol ko'rsatamiz (fayllar serverga yuklangach havolaga aylanadi)
  if (thread.querySelector('.empty')) thread.replaceChildren();
  const userEl = userMessage({
    content: text,
    attachments: snapshot.files.map((p) => ({ name: p.file.name, size: p.file.size, kind: 'other', url: null })),
  });
  const shell = assistantShell(null);
  shell.tail.append(h('div', { class: 'typing', 'aria-label': 'Javob yozilmoqda' }, h('i'), h('i'), h('i')));
  thread.append(userEl, shell.el);
  scrollDown();

  prompt.value = '';
  pending = [];
  renderPending();
  autosize();
  setBusy(true);
  abortCtl = new AbortController();

  let full = '';
  let renderQueued = false;
  let gotAnyEvent = false;
  let finished = false;
  let lastNote = null; // oxirgi "kalit almashdi" eslatmasi: javob kelgach o'tgan zamonga o'zgaradi
  let lastSwitch = null;
  const paint = () => {
    renderQueued = false;
    const stick = nearBottom();
    shell.content.innerHTML = renderMarkdown(full);
    if (stick) scrollDown();
  };

  const finish = (m) => {
    finished = true;
    shell.tail.replaceChildren();
    paint();
    shell.avatar.className = `avatar ${m.provider === 'claude' ? 'claude' : ''}`;
    shell.avatar.textContent = m.provider === 'claude' ? 'C' : m.provider === 'openai' ? 'O' : 'AI';
    if (m.error) shell.tail.append(h('div', { class: 'error-box', role: 'alert' }, m.error));
    const meta = metaLine({ ...m, content: full });
    if (meta) shell.tail.append(meta);
  };

  try {
    await sendMessage(fd, abortCtl.signal, (name, data) => {
      gotAnyEvent = true;
      switch (name) {
        case 'chat':
          state.chatId = data.chat.id;
          setTitle(data.chat.title);
          history.replaceState(null, '', `/?c=${data.chat.id}`);
          emit('chat:changed');
          break;
        case 'user_message':
          userEl.querySelector('.files')?.replaceWith(filesBlock(data.attachments));
          snapshot.files.forEach((p) => p.url && URL.revokeObjectURL(p.url));
          break;
        case 'key': {
          shell.avatar.className = `avatar ${data.provider === 'claude' ? 'claude' : ''}`;
          shell.avatar.textContent = data.provider === 'claude' ? 'C' : 'O';
          const typing = shell.tail.querySelector('.typing');
          if (typing) typing.setAttribute('title', `${PROVIDER_LABEL[data.provider]} · ${data.name}`);
          if (lastNote && lastSwitch) lastNote.lastChild.textContent = `«${lastSwitch.from}» ${SWITCH_TEXT[lastSwitch.kind] || 'javob bermadi'} — «${data.name}» orqali davom etildi`;
          break;
        }
        case 'switch':
          lastSwitch = data;
          lastNote = h('div', { class: 'switch-note', role: 'status' }, icon('swap'), switchText(data));
          shell.notes.append(lastNote);
          emit('keys:changed');
          if (nearBottom()) scrollDown();
          break;
        case 'delta':
          if (!full) shell.tail.querySelector('.typing')?.remove();
          full += data.text;
          if (!renderQueued) { renderQueued = true; requestAnimationFrame(paint); }
          break;
        case 'done':
          full = data.message.content;
          finish(data.message);
          break;
        case 'failed':
          finish(data.message);
          break;
        default:
      }
    });
    if (!finished) finish({ provider: null });
  } catch (err) {
    if (err.name === 'AbortError') {
      if (!finished) finish({ provider: null });
    } else if (!gotAnyEvent) {
      // Server xabarni umuman qabul qilmadi: hammasini joyiga qaytaramiz
      userEl.remove();
      shell.el.remove();
      prompt.value = snapshot.text;
      snapshot.files.forEach((p) => pending.push(p));
      renderPending();
      autosize();
      if (!state.chatId) renderEmpty();
      toast(err.message, 'error');
      if (err instanceof ApiError && err.code === 'no_keys') emit('keys:open');
    } else {
      finish({ provider: null, error: err.message });
    }
  } finally {
    setBusy(false);
    abortCtl = null;
    emit('chat:changed');
    emit('keys:changed');
    prompt.focus();
  }
}

// ---------- Ulash ----------
export function initChat() {
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (busy) abortCtl?.abort();
    else send();
  });

  prompt.addEventListener('input', autosize);
  prompt.addEventListener('keydown', (e) => {
    // Kompyuterda Enter – yuborish, Shift+Enter – yangi qator. Telefonda Enter yangi qator.
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !matchMedia('(pointer: coarse)').matches) {
      e.preventDefault();
      if (!busy) send();
    }
  });
  prompt.addEventListener('paste', (e) => {
    const files = [...(e.clipboardData?.files || [])];
    if (files.length) { e.preventDefault(); addFiles(files); }
  });

  attachBtn.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => { addFiles([...fileInput.files]); fileInput.value = ''; });

  // Fayllarni tortib tashlash
  ['dragenter', 'dragover'].forEach((t) => form.addEventListener(t, (e) => { e.preventDefault(); form.classList.add('drag'); }));
  ['dragleave', 'drop'].forEach((t) => form.addEventListener(t, (e) => { e.preventDefault(); form.classList.remove('drag'); }));
  form.addEventListener('drop', (e) => addFiles([...(e.dataTransfer?.files || [])]));

  // Kod blokidagi "Nusxa olish"
  thread.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-copy]');
    if (!btn) return;
    const code = btn.closest('.code')?.querySelector('code')?.textContent || '';
    try {
      await navigator.clipboard.writeText(code);
      btn.textContent = 'Nusxalandi';
      setTimeout(() => { btn.textContent = 'Nusxa olish'; }, 1500);
    } catch { toast("Nusxalab bo'lmadi", 'error'); }
  });

  on('chat:open', openChat);
  on('chat:new', () => newChat());
  on('keys:changed', () => { if (!state.chatId && !busy && thread.querySelector('.empty')) renderEmpty(); });

  setBusy(false);
  autosize();
}

export { renderEmpty };
