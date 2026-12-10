// Chap paneldagi chatlar tarixi: ro'yxat, qidirish, nom o'zgartirish, o'chirish.
import { api } from './api.js';
import { state, emit, on } from './state.js';
import { h, icon, toast, confirmDialog, dayGroup, debounce } from './ui.js';

const list = document.getElementById('history-list');
const search = document.getElementById('history-search');
let chats = [];
let query = '';
let renamingId = null;

export async function loadChats() {
  try {
    chats = (await api('GET', `/api/chats${query ? `?q=${encodeURIComponent(query)}` : ''}`)).chats;
    render();
  } catch (err) {
    toast(err.message, 'error');
  }
}

function render() {
  list.replaceChildren();
  if (!chats.length) {
    list.append(h('p', { class: 'history-empty' }, query ? 'Hech narsa topilmadi.' : "Hali chat yo'q. Birinchi savolingizni yozing."));
    return;
  }
  let lastGroup = '';
  for (const c of chats) {
    const group = dayGroup(c.updated_at);
    if (group !== lastGroup) {
      list.append(h('div', { class: 'history-group' }, group));
      lastGroup = group;
    }
    list.append(item(c));
  }
}

function item(c) {
  const row = h('div', { class: `history-item ${c.id === state.chatId ? 'active' : ''}`, 'data-id': c.id });
  if (renamingId === c.id) {
    const input = h('input', { class: 'input', value: c.title, maxlength: 80, 'aria-label': 'Chat nomi' });
    const done = async (save) => {
      renamingId = null;
      const title = input.value.trim();
      if (save && title && title !== c.title) {
        try {
          await api('PATCH', `/api/chats/${c.id}`, { title });
          if (c.id === state.chatId) document.getElementById('chat-title').textContent = title;
        } catch (err) { toast(err.message, 'error'); }
      }
      loadChats();
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') done(true);
      if (e.key === 'Escape') done(false);
    });
    input.addEventListener('blur', () => done(true));
    row.append(input);
    queueMicrotask(() => { input.focus(); input.select(); });
    return row;
  }

  row.append(
    h('button', { class: 'open', type: 'button', title: c.title, onclick: () => emit('chat:open', c.id) }, c.title),
    h('div', { class: 'acts' },
      h('button', { class: 'icon-btn sm', type: 'button', 'aria-label': 'Nomini o\'zgartirish', title: "Nomini o'zgartirish", onclick: () => { renamingId = c.id; render(); } }, icon('edit')),
      h('button', { class: 'icon-btn sm danger', type: 'button', 'aria-label': "Chatni o'chirish", title: "O'chirish", onclick: () => remove(c) }, icon('trash'))
    )
  );
  return row;
}

async function remove(c) {
  if (!(await confirmDialog(`"${c.title}" chatini o'chirasizmi? Xabarlar va yuklangan fayllar ham o'chadi.`, "O'chirish"))) return;
  try {
    await api('DELETE', `/api/chats/${c.id}`);
    if (c.id === state.chatId) emit('chat:new');
    await loadChats();
  } catch (err) {
    toast(err.message, 'error');
  }
}

export function initHistory() {
  document.getElementById('history-new').addEventListener('click', () => emit('chat:new'));
  search.addEventListener('input', debounce(() => { query = search.value.trim(); loadChats(); }, 250));
  on('chat:changed', loadChats);
  on('chat:active', render);
}
