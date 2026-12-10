// Umumiy holat va modullar o'rtasidagi oddiy "xabar almashish" (emit/on).
// Masalan: chat yuborilganda emit('keys:changed') – API paneli o'zini yangilaydi.

export const state = {
  user: null,
  keys: { active: [], inactive: [], providers: {} },
  chatId: null,
};

const bus = new EventTarget();
export const emit = (name, detail) => bus.dispatchEvent(new CustomEvent(name, { detail }));
export const on = (name, fn) => bus.addEventListener(name, (e) => fn(e.detail));
