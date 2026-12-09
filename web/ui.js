// Small UI helpers shared by the vectorizer (app.js) and the 3D studio (studio/studio.js).

// A short message at the bottom of the window, optionally with one action button (e.g. Undo).
// Returns a function that closes it.
export function toast(text, { action, onAction, error = false, timeout } = {}) {
  const box = document.getElementById("toasts");
  if (!box) return () => {};
  const el = document.createElement("div");
  el.className = `toast${error ? " error" : ""}`;
  el.setAttribute("role", error ? "alert" : "status");
  const span = document.createElement("span");
  span.textContent = text;
  el.append(span);
  let timer = 0;
  const close = () => {
    clearTimeout(timer);
    el.classList.add("out");
    setTimeout(() => el.remove(), 200);
  };
  if (action) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = action;
    b.addEventListener("click", () => {
      close();
      onAction?.();
    });
    el.append(b);
  }
  // Keep at most three on screen.
  while (box.children.length >= 3) box.firstElementChild.remove();
  box.append(el);
  timer = setTimeout(close, timeout ?? (action ? 7000 : error ? 6000 : 3500));
  return close;
}

// True when a key press is meant for a text field, not for a shortcut.
export function typing(e) {
  const t = e.target;
  if (!(t instanceof Element)) return false;
  if (t.closest("textarea, select, [contenteditable]")) return true;
  const input = t.closest("input");
  return !!input && !["checkbox", "radio", "range", "color", "button"].includes(input.type);
}

// Saved preferences (localStorage can be unavailable, e.g. in a private window).
export const prefs = {
  get(key, fallback) {
    try {
      return localStorage.getItem(`vectorizer.${key}`) ?? fallback;
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(`vectorizer.${key}`, value);
    } catch {
      /* not saved */
    }
  },
};
