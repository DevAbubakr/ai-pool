// O'ng tepadagi "API" menyusi: kalit qo'shish, navbat, tahrirlash, tugagan kalitlar, ishlatish tarixi.
import { api } from './api.js';
import { state, emit, on } from './state.js';
import { h, icon, toast, confirmDialog, formatTime, formatNumber } from './ui.js';

const body = document.getElementById('panel-body');
const tabKeys = document.getElementById('ptab-keys');
const tabUsage = document.getElementById('ptab-usage');
const apiBtn = document.getElementById('btn-api');
const apiCount = document.getElementById('api-count');

const MODEL_HINTS = {
  claude: ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5'],
  openai: ['gpt-4o', 'gpt-4o-mini', 'gpt-4.1'],
};
const KEY_PLACEHOLDER = { claude: 'sk-ant-api03-…', openai: 'sk-…' };
const PROVIDER_LABEL = { claude: 'Claude', openai: 'OpenAI' };
const STATUS_LABEL = {
  ok: ['Bajarildi', 'ok'],
  exhausted: ['Limit tugadi', 'bad'],
  invalid: ['Yaroqsiz', 'bad'],
  rate_limit: ['Tezlik limiti', 'warn'],
  error: ['Xato', 'warn'],
};

let tab = 'keys'; // 'keys' | 'usage'
let showAdd = false;
let editingId = null;
let usage = [];

// ---------- Ma'lumot yuklash ----------
export async function loadKeys() {
  const data = await api('GET', '/api/keys');
  state.keys = data;
  updateApiButton();
  render();
}

function applyKeys(data) {
  state.keys = { ...state.keys, active: data.active, inactive: data.inactive };
  updateApiButton();
  render();
}

export function updateApiButton() {
  const { active, inactive } = state.keys;
  const allCooling = active.length > 0 && active.every((k) => k.cooling_until);
  apiBtn.dataset.state = active.length === 0 ? 'none' : allCooling ? 'warn' : 'ok';
  apiCount.replaceChildren(
    h('span', {}, active.length ? `${active.length} faol` : "kalit yo'q"),
    inactive.length ? h('span', { class: 'c-dead' }, ` · ${inactive.length} tugagan`) : ''
  );
}

// ---------- Chizish ----------
function render() {
  body.replaceChildren();
  if (tab === 'keys') renderKeys();
  else renderUsage();
}

function setTab(next) {
  tab = next;
  tabKeys.setAttribute('aria-selected', String(next === 'keys'));
  tabUsage.setAttribute('aria-selected', String(next === 'usage'));
  if (next === 'usage') loadUsage();
  else render();
}

function renderKeys() {
  const { active, inactive } = state.keys;

  body.append(
    h('button', { class: `btn ${showAdd ? '' : 'primary'} block`, type: 'button', onclick: () => { showAdd = !showAdd; render(); } },
      icon(showAdd ? 'x' : 'plus'), showAdd ? 'Yopish' : "API qo'shish")
  );
  if (showAdd) body.append(addForm());

  body.append(
    h('h3', { class: 'section-title' }, 'Navbat'),
    h('p', { class: 'section-note' }, "So'rov birinchi kalitdan boshlanadi. Uning limiti tugasa, avtomatik keyingisiga o'tadi.")
  );
  if (!active.length) {
    body.append(h('div', { class: 'panel-empty' }, "Faol kalit yo'q. Yuqoridagi tugma orqali Claude yoki OpenAI kalitini qo'shing."));
  } else {
    body.append(h('ol', { class: 'lane' }, active.map((k, i) => keyItem(k, i + 1))));
  }

  // Limiti tugagan kalitlar – pastda, alohida ajratilgan
  if (inactive.length) {
    body.append(
      h('section', { class: 'dead-zone' },
        h('h3', { class: 'section-title' }, `Limiti tugagan (${inactive.length})`),
        h('p', { class: 'section-note' }, "Bu kalitlar so'rovlarda ishtirok etmaydi. Balansni to'ldirgan bo'lsangiz qayta yoqing, aks holda o'chirib tashlang."),
        h('ul', { class: 'dead-list' }, inactive.map(deadItem))
      )
    );
  }
}

function providerBadge(p) {
  return h('span', { class: `badge ${p}` }, PROVIDER_LABEL[p] || p);
}

function stats(k) {
  const tokens = k.input_tokens + k.output_tokens;
  return `${k.request_count} so'rov · ${formatNumber(tokens)} token`;
}

function keyItem(k, n) {
  const li = h('li', { class: `key ${k.is_current ? 'current' : ''}` }, h('span', { class: 'num' }, n));
  const card = h('div', { class: 'key-card' });
  card.append(
    h('div', { class: 'key-top' }, h('span', { class: 'key-name', title: k.name }, k.name), providerBadge(k.provider)),
    h('div', { class: 'key-sub' }, h('span', {}, k.model), h('code', {}, k.hint), h('span', {}, stats(k)))
  );

  const status = [];
  if (k.is_current) status.push(h('span', { class: 'badge ok' }, 'Hozir ishlatilmoqda'));
  else if (k.lock_reason) status.push(h('span', { class: 'badge' }, icon('lock'), k.lock_reason));
  if (k.cooling_until) {
    const s = Math.max(1, Math.ceil((k.cooling_until - Date.now()) / 1000));
    status.push(h('span', { class: 'badge warn' }, `Band · ${s} s`));
  }

  const actions = h('div', { class: 'key-actions' });
  // Faqat tahrirlash mumkin bo'lgan kalitda (hali ishlatilmagan va hozir ishlamayotgan) ko'rsatiladi
  if (k.can_edit) {
    actions.append(
      iconBtn('up', 'Yuqoriga', () => move(k, 'up'), !k.can_up),
      iconBtn('down', 'Pastga', () => move(k, 'down'), !k.can_down),
      iconBtn('edit', 'Tahrirlash', () => { editingId = editingId === k.id ? null : k.id; render(); })
    );
  }
  actions.append(iconBtn('trash', "O'chirish", () => remove(k), false, 'danger'));
  card.append(h('div', { class: 'key-foot' }, h('div', {}, status), actions));

  if (editingId === k.id && k.can_edit) card.append(editForm(k));
  li.append(card);
  return li;
}

function iconBtn(name, label, onclick, disabled = false, extra = '') {
  return h('button', { class: `icon-btn sm ${extra}`, type: 'button', 'aria-label': label, title: label, onclick, disabled }, icon(name));
}

function deadItem(k) {
  const [label] = k.status === 'invalid' ? ['Yaroqsiz'] : ['Limit tugadi'];
  const card = h('div', { class: 'key-card' },
    h('div', { class: 'key-top' }, h('span', { class: 'key-name', title: k.name }, k.name), providerBadge(k.provider), h('span', { class: 'badge bad' }, label)),
    h('div', { class: 'key-sub' }, h('span', {}, k.model), h('code', {}, k.hint), h('span', {}, stats(k))),
    k.status_reason ? h('div', { class: 'reason' }, k.status_reason) : null,
    h('div', { class: 'key-foot' },
      h('span', { class: 'key-sub' }, k.status_at ? formatTime(k.status_at) : ''),
      h('div', { class: 'key-actions' },
        h('button', { class: 'btn small', type: 'button', onclick: () => reactivate(k) }, icon('refresh'), 'Qayta yoqish'),
        h('button', { class: 'btn small danger', type: 'button', onclick: () => remove(k) }, icon('trash'), "O'chirish")
      )
    )
  );
  return h('li', {}, card);
}

// ---------- Formalar ----------
function modelList(id, provider) {
  return h('datalist', { id }, MODEL_HINTS[provider].map((m) => h('option', { value: m })));
}

function addForm() {
  const errorBox = h('p', { class: 'form-error', hidden: true });
  const name = h('input', { class: 'input', id: 'add-name', maxlength: 40, placeholder: 'Masalan: Asosiy Claude' });
  const keyInput = h('input', { class: 'input', id: 'add-key', type: 'password', autocomplete: 'off', spellcheck: 'false', placeholder: KEY_PLACEHOLDER.claude, required: true });
  const model = h('input', { class: 'input', id: 'add-model', list: 'add-models', value: MODEL_HINTS.claude[0], autocomplete: 'off', spellcheck: 'false' });
  let list = modelList('add-models', 'claude');
  let modelTouched = false;
  model.addEventListener('input', () => { modelTouched = true; });

  const radio = (value, text, checked) => [
    h('input', { type: 'radio', name: 'provider', id: `prov-${value}`, value, checked }),
    h('label', { for: `prov-${value}` }, text),
  ];
  const seg = h('div', { class: 'segmented', role: 'radiogroup', 'aria-label': 'Provayder' }, radio('claude', 'Claude', true), radio('openai', 'OpenAI', false));
  seg.addEventListener('change', (e) => {
    const p = e.target.value;
    keyInput.placeholder = KEY_PLACEHOLDER[p];
    if (!modelTouched) model.value = MODEL_HINTS[p][0];
    const fresh = modelList('add-models', p);
    list.replaceWith(fresh);
    list = fresh;
  });

  const toggle = h('button', { class: 'btn', type: 'button', 'aria-label': "Kalitni ko'rsatish", onclick: () => { keyInput.type = keyInput.type === 'password' ? 'text' : 'password'; } }, icon('eye'));
  const submit = h('button', { class: 'btn primary block', type: 'submit' }, "Qo'shish");

  const form = h('form', { class: 'add-box', novalidate: true },
    errorBox,
    h('div', { class: 'field' }, h('span', { class: 'label' }, 'Provayder'), seg),
    h('div', { class: 'field' }, h('label', { for: 'add-name' }, 'Nom'), name),
    h('div', { class: 'field' }, h('label', { for: 'add-key' }, 'API kalit'), h('div', { class: 'input-row' }, keyInput, toggle),
      h('span', { class: 'hint' }, "Kalit serverda shifrlab saqlanadi va faqat sizga tegishli.")),
    h('div', { class: 'field' }, h('label', { for: 'add-model' }, 'Model'), model, list),
    submit
  );
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    errorBox.hidden = true;
    submit.disabled = true;
    try {
      const provider = form.querySelector('input[name="provider"]:checked').value;
      const data = await api('POST', '/api/keys', { provider, name: name.value, api_key: keyInput.value, model: model.value });
      showAdd = false;
      applyKeys(data);
      emit('keys:changed');
    } catch (err) {
      errorBox.textContent = err.message;
      errorBox.hidden = false;
      submit.disabled = false;
    }
  });
  queueMicrotask(() => name.focus());
  return form;
}

function editForm(k) {
  const errorBox = h('p', { class: 'form-error', hidden: true });
  const name = h('input', { class: 'input', value: k.name, maxlength: 40, 'aria-label': 'Nom' });
  const model = h('input', { class: 'input', value: k.model, list: `edit-models-${k.id}`, 'aria-label': 'Model', autocomplete: 'off' });
  const keyInput = h('input', { class: 'input', type: 'password', placeholder: 'Yangi kalit (o\'zgartirmaslik uchun bo\'sh qoldiring)', autocomplete: 'off', 'aria-label': 'Yangi API kalit' });
  const save = h('button', { class: 'btn primary small', type: 'submit' }, 'Saqlash');
  const cancel = h('button', { class: 'btn small', type: 'button', onclick: () => { editingId = null; render(); } }, 'Bekor qilish');
  const form = h('form', { class: 'key-edit' }, errorBox,
    h('div', { class: 'field' }, h('span', { class: 'label' }, 'Nom'), name),
    h('div', { class: 'field' }, h('span', { class: 'label' }, 'Model'), model, modelList(`edit-models-${k.id}`, k.provider)),
    h('div', { class: 'field' }, h('span', { class: 'label' }, 'API kalit'), keyInput),
    h('div', { class: 'row' }, save, cancel));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    save.disabled = true;
    try {
      const payload = { name: name.value, model: model.value };
      if (keyInput.value.trim()) payload.api_key = keyInput.value;
      applyKeys(await api('PATCH', `/api/keys/${k.id}`, payload));
      editingId = null;
      render();
    } catch (err) {
      errorBox.textContent = err.message;
      errorBox.hidden = false;
      save.disabled = false;
    }
  });
  return form;
}

// ---------- Amallar ----------
async function move(k, direction) {
  try {
    applyKeys(await api('POST', `/api/keys/${k.id}/move`, { direction }));
  } catch (err) {
    toast(err.message, 'error');
    loadKeys();
  }
}

async function remove(k) {
  const ok = await confirmDialog(`"${k.name}" kalitini o'chirasizmi? Ishlatish tarixi saqlanib qoladi.`, "O'chirish");
  if (!ok) return;
  try {
    applyKeys(await api('DELETE', `/api/keys/${k.id}`));
    emit('keys:changed');
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function reactivate(k) {
  try {
    applyKeys(await api('POST', `/api/keys/${k.id}/reactivate`));
  } catch (err) {
    toast(err.message, 'error');
  }
}

// ---------- Ishlatish tarixi ----------
async function loadUsage() {
  body.replaceChildren(h('p', { class: 'section-note' }, 'Yuklanmoqda…'));
  try {
    usage = (await api('GET', '/api/keys/usage?limit=150')).usage;
  } catch (err) {
    toast(err.message, 'error');
    usage = [];
  }
  if (tab === 'usage') render();
}

function renderUsage() {
  body.append(
    h('h3', { class: 'section-title' }, 'Ishlatilgan API lar tarixi'),
    h('p', { class: 'section-note' }, "Har bir so'rov qaysi kalit orqali o'tgani va natijasi. Oxirgi 150 ta yozuv.")
  );
  if (!usage.length) {
    body.append(h('div', { class: 'panel-empty' }, "Hali so'rov yuborilmagan."));
    return;
  }
  body.append(
    h('ul', { class: 'usage-list' }, usage.map((u) => {
      const [label, kind] = STATUS_LABEL[u.status] || [u.status, ''];
      const tokens = u.input_tokens + u.output_tokens;
      return h('li', {},
        h('div', { class: 'usage-top' }, h('strong', {}, u.key_name), providerBadge(u.provider), h('span', { class: `badge ${kind}` }, label), h('time', {}, formatTime(u.created_at))),
        h('div', { class: 'usage-sub' }, `${u.model}${tokens ? ` · ${formatNumber(u.input_tokens)} kirish / ${formatNumber(u.output_tokens)} chiqish token` : ''}`),
        u.detail ? h('div', { class: 'usage-sub' }, u.detail) : null
      );
    }))
  );
}

export function initKeysPanel() {
  tabKeys.addEventListener('click', () => setTab('keys'));
  tabUsage.addEventListener('click', () => setTab('usage'));
  // Chat javobidan keyin hisoblagichlar va qulflar o'zgaradi
  on('keys:changed', async () => {
    try { await loadKeys(); } catch { /* jim */ }
    if (tab === 'usage') loadUsage();
  });
  // "Band" hisoblagichi tugagach yangilash
  setInterval(() => {
    if (state.keys.active.some((k) => k.cooling_until && k.cooling_until < Date.now())) loadKeys().catch(() => {});
  }, 5000);
  on('keys:add', () => { tab = 'keys'; showAdd = true; setTab('keys'); });
}
