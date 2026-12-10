// Profil oynasi: ism, foydalanuvchi nomi, email, statistika, parol, hisobni o'chirish.
import { api } from './api.js';
import { state } from './state.js';
import { h, toast, confirmDialog, formatNumber } from './ui.js';

const dlg = document.getElementById('profile-dialog');

export function initialOf(u) {
  return ((u && (u.display_name || u.username || u.email)) || '?').trim().charAt(0).toUpperCase();
}

function field(label, input, hint) {
  return h('div', { class: 'field' }, h('label', {}, label, input), hint ? h('span', { class: 'hint' }, hint) : null);
}

export async function openProfile(onUserChanged) {
  let data;
  try {
    data = await api('GET', '/api/me');
  } catch (err) {
    return toast(err.message, 'error');
  }
  state.user = data.user;
  const u = data.user;
  const s = data.stats;

  // ----- Profil ma'lumotlari -----
  const err1 = h('p', { class: 'form-error', hidden: true });
  const name = h('input', { class: 'input', value: u.display_name, maxlength: 40 });
  const username = h('input', { class: 'input', value: u.username || '', maxlength: 24, autocapitalize: 'none' });
  const email = h('input', { class: 'input', type: 'email', value: u.email || '' });
  const saveProfile = h('button', { class: 'btn primary', type: 'submit' }, 'Saqlash');
  const profileForm = h('form', {}, err1, field('Ism', name), field('Foydalanuvchi nomi', username), field('Email', email), h('div', { class: 'dialog-actions' }, saveProfile));
  profileForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    err1.hidden = true;
    saveProfile.disabled = true;
    try {
      const res = await api('PATCH', '/api/me', { display_name: name.value, username: username.value, email: email.value });
      state.user = res.user;
      onUserChanged();
      toast('Profil saqlandi');
    } catch (err) {
      err1.textContent = err.message;
      err1.hidden = false;
    }
    saveProfile.disabled = false;
  });

  // ----- Parol -----
  const err2 = h('p', { class: 'form-error', hidden: true });
  const cur = h('input', { class: 'input', type: 'password', autocomplete: 'current-password' });
  const next = h('input', { class: 'input', type: 'password', autocomplete: 'new-password', minlength: 8 });
  const savePw = h('button', { class: 'btn', type: 'submit' }, "Parolni o'zgartirish");
  const pwForm = h('form', {}, err2, field('Joriy parol', cur), field('Yangi parol', next, 'Kamida 8 belgi. Boshqa qurilmalardagi sessiyalar yopiladi.'), h('div', { class: 'dialog-actions' }, savePw));
  pwForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    err2.hidden = true;
    savePw.disabled = true;
    try {
      await api('POST', '/api/me/password', { current_password: cur.value, new_password: next.value });
      cur.value = '';
      next.value = '';
      toast("Parol o'zgartirildi");
    } catch (err) {
      err2.textContent = err.message;
      err2.hidden = false;
    }
    savePw.disabled = false;
  });

  // ----- Hisobni o'chirish -----
  const err3 = h('p', { class: 'form-error', hidden: true });
  const delPw = h('input', { class: 'input', type: 'password', autocomplete: 'current-password', placeholder: 'Parolni kiriting' });
  const delBtn = h('button', { class: 'btn danger', type: 'button' }, "Hisobni o'chirish");
  delBtn.addEventListener('click', async () => {
    err3.hidden = true;
    if (!delPw.value) { err3.textContent = 'Tasdiqlash uchun parolni kiriting'; err3.hidden = false; return; }
    if (!(await confirmDialog("Hisob, barcha chatlar, fayllar va API kalitlar butunlay o'chadi. Davom etasizmi?", "Butunlay o'chirish"))) return;
    try {
      await api('DELETE', '/api/me', { password: delPw.value });
      location.href = '/login';
    } catch (err) {
      err3.textContent = err.message;
      err3.hidden = false;
    }
  });

  const close = h('button', { class: 'btn', type: 'button', onclick: () => dlg.close() }, 'Yopish');
  dlg.replaceChildren(
    h('div', { class: 'dialog-body' },
      h('h2', {}, 'Profil'),
      h('div', { class: 'stats' },
        stat(s.chats, 'chat'), stat(s.messages, 'xabar'), stat(s.requests, "so'rov"),
        stat(s.keys_active, 'faol kalit'), stat(s.keys_total, 'jami kalit')
      ),
      profileForm,
      h('hr'),
      h('h3', {}, 'Parol'),
      pwForm,
      h('hr'),
      h('h3', {}, 'Xavfli hudud'),
      err3,
      field('Parol', delPw, "Chatlar, fayllar va kalitlar qaytarib bo'lmaydigan tarzda o'chiriladi."),
      delBtn,
      h('div', { class: 'dialog-actions' }, close)
    )
  );
  if (!dlg.open) dlg.showModal();
}

function stat(n, label) {
  return h('div', { class: 'stat' }, h('b', {}, formatNumber(n)), h('span', {}, label));
}
