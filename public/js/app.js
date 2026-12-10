// Ilovaning kirish nuqtasi: foydalanuvchini yuklaydi, panellarni ochish/yopishni boshqaradi.
import { api } from './api.js';
import { state, emit, on } from './state.js';
import { h, icon } from './ui.js';
import { initChat, openChat, renderEmpty } from './chat.js';
import { initHistory, loadChats } from './history.js';
import { initKeysPanel, loadKeys } from './keys-panel.js';
import { openProfile, initialOf } from './profile.js';

const stage = document.getElementById('stage');
const scrim = document.getElementById('scrim');
const left = document.getElementById('drawer-history');
const right = document.getElementById('drawer-api');
const btnHistory = document.getElementById('btn-history');
const btnApi = document.getElementById('btn-api');
const btnUser = document.getElementById('btn-user');
const menu = document.getElementById('user-menu');

const wide = () => matchMedia('(min-width: 960px)').matches;

// ---------- Yon panellar ----------
function setDrawer(el, button, open) {
  el.classList.toggle('open', open);
  el.inert = !open;
  button.setAttribute('aria-expanded', String(open));
  if (el === left) stage.classList.toggle('has-left', open);
  scrim.classList.toggle('on', right.classList.contains('open') || (left.classList.contains('open') && !wide()));
}

function openRight() {
  setDrawer(left, btnHistory, left.classList.contains('open') && wide());
  setDrawer(right, btnApi, true);
  right.querySelector('button, input')?.focus();
}
function closeRight() {
  const was = right.classList.contains('open');
  setDrawer(right, btnApi, false);
  if (was) btnApi.focus();
}
function toggleLeft() {
  const open = !left.classList.contains('open');
  if (open && !wide()) closeRight();
  setDrawer(left, btnHistory, open);
  if (open) document.getElementById('history-new').focus();
}
function closeLeft() { setDrawer(left, btnHistory, false); }

btnHistory.addEventListener('click', toggleLeft);
btnApi.addEventListener('click', () => (right.classList.contains('open') ? closeRight() : openRight()));
scrim.addEventListener('click', () => { closeRight(); if (!wide()) closeLeft(); });
document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => (b.dataset.close === 'api' ? closeRight() : closeLeft())));
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (!menu.hidden) return closeMenu();
  if (right.classList.contains('open')) closeRight();
  else if (left.classList.contains('open') && !wide()) closeLeft();
});
on('keys:open', () => { openRight(); emit('keys:add'); });
// Tor ekranda chatni tanlagach tarix paneli yopiladi
on('chat:open', () => { if (!wide()) closeLeft(); });
on('chat:new', () => { if (!wide()) closeLeft(); });

// ---------- Foydalanuvchi menyusi ----------
function renderUser() {
  const u = state.user;
  btnUser.textContent = initialOf(u);
  menu.replaceChildren(
    h('div', { class: 'who' }, h('b', {}, u.display_name), h('span', {}, u.username ? `@${u.username}` : u.email)),
    h('button', { type: 'button', role: 'menuitem', onclick: () => { closeMenu(); openProfile(renderUser); } }, icon('user'), 'Profil'),
    h('button', { type: 'button', role: 'menuitem', onclick: logout }, icon('logout'), 'Chiqish')
  );
}
function closeMenu() { menu.hidden = true; btnUser.setAttribute('aria-expanded', 'false'); }
btnUser.addEventListener('click', (e) => {
  e.stopPropagation();
  menu.hidden = !menu.hidden;
  btnUser.setAttribute('aria-expanded', String(!menu.hidden));
});
document.addEventListener('click', (e) => { if (!menu.hidden && !menu.contains(e.target)) closeMenu(); });

async function logout() {
  try { await api('POST', '/api/auth/logout'); } catch { /* baribir chiqamiz */ }
  location.href = '/login';
}

document.getElementById('btn-new').addEventListener('click', () => emit('chat:new'));

// ---------- Ishga tushirish ----------
async function boot() {
  state.user = (await api('GET', '/api/me')).user;
  renderUser();
  initChat();
  initHistory();
  initKeysPanel();
  await Promise.all([loadKeys(), loadChats()]);

  const id = parseInt(new URLSearchParams(location.search).get('c'), 10);
  if (Number.isFinite(id)) await openChat(id);
  else renderEmpty();
}

boot().catch((err) => {
  console.error(err);
  document.body.append(h('p', { class: 'form-error' }, `Yuklashda xato: ${err.message}`));
});
