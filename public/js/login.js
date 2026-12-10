import { api } from './api.js';

const tabs = {
  login: { tab: document.getElementById('tab-login'), form: document.getElementById('form-login') },
  register: { tab: document.getElementById('tab-register'), form: document.getElementById('form-register') },
};

function show(name) {
  for (const [key, t] of Object.entries(tabs)) {
    const on = key === name;
    t.tab.setAttribute('aria-selected', String(on));
    t.form.hidden = !on;
  }
  const first = tabs[name].form.querySelector('input');
  if (first) first.focus();
}
tabs.login.tab.addEventListener('click', () => show('login'));
tabs.register.tab.addEventListener('click', () => show('register'));

// Allaqachon kirgan bo'lsa, to'g'ridan-to'g'ri chatga
api('GET', '/api/me').then(() => { location.href = '/'; }).catch(() => {});

function bind(form, url, pick) {
  const errorBox = form.querySelector('.form-error');
  const button = form.querySelector('button[type="submit"]');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    errorBox.hidden = true;
    button.disabled = true;
    try {
      const data = Object.fromEntries(new FormData(form));
      await api('POST', url, pick(data));
      location.href = '/';
    } catch (err) {
      errorBox.textContent = err.message;
      errorBox.hidden = false;
      button.disabled = false;
    }
  });
}

bind(tabs.login.form, '/api/auth/login', (d) => d);
bind(tabs.register.form, '/api/auth/register', (d) => d);
