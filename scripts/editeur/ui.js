// Petits outils d'interface : éléments, icônes, menus, fenêtres, messages.
export const h = (tag, a = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(a)) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (k === "class") e.className = v;
    else if (k === "value") e.value = v;
    else e.setAttribute(k, v === true ? "" : v);
  }
  e.append(...kids.flat().filter((x) => x != null && x !== false));
  return e;
};
const P = {
  menu: "M4 7h16M4 12h16M4 17h16", back: "M15 5l-7 7 7 7", undo: "M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3", redo: "m15 14 5-5-5-5M20 9H10a6 6 0 0 0 0 12h3",
  bold: "M7 4h6a4 4 0 0 1 0 8H7zM7 12h7a4 4 0 0 1 0 8H7z", italic: "M11 4h7M6 20h7M15 4 9 20", strike: "M4 12h16M17 7a4 3 0 0 0-4-3h-2a4 4 0 0 0-3 6.500M7 17a4 3 0 0 0 4 3h2a4 4 0 0 0 3.500-6", code: "m8 7-5 5 5 5M16 7l5 5-5 5",
  ul: "M9 6h11M9 12h11M9 18h11M4.500 6h.01M4.500 12h.01M4.500 18h.01", ol: "M10 6h10M10 12h10M10 18h10M4 4.500 5.500 4v5M4 14.500c.500-1 2.500-1 2.500.300 0 1-2.500 1.700-2.500 3.200h2.500", task: "M4 6l1.500 1.500L8 5M4 16l1.500 1.500L8 15M12 6.500h8M12 16.500h8",
  quote: "M5 5v14M10 7h9M10 12h9M10 17h6", decide: "M9 9a3 3 0 1 1 4.500 2.600c-1 .6-1.500 1.200-1.500 2.400M12 17.500h.01M12 2.500a9.500 9.500 0 1 0 0 19 9.500 9.500 0 0 0 0-19Z", link: "M10 14a4 4 0 0 0 6 .5l3-3a4 4 0 0 0-6-6l-1 1M14 10a4 4 0 0 0-6-.5l-3 3a4 4 0 0 0 6 6l1-1",
  image: "M4 5h16v14H4zM4 16l4.500-4.500 4 4 2.500-2.500 5 5M15.500 9h.01", table: "M4 5h16v14H4zM4 10h16M4 14.500h16M10 5v14M15 5v14", hr: "M4 12h16", search: "M11 5a6 6 0 1 0 0 12 6 6 0 0 0 0-12ZM20 20l-4.500-4.500", more: "M12 5.500h.01M12 12h.01M12 18.500h.01",
  outline: "M4 6h16M8 12h12M12 18h8", docs: "M14 3H6v18h12V7zM14 3v4h4M9 12h6M9 16h6", history: "M4 12a8 8 0 1 0 2.500-5.800L4 8.500M4 4v4.500h4.500M12 8v4.500l3 1.800", edit: "M4 20h4L19 9l-4-4L4 16zM13.500 6.500l4 4", eye: "M2.500 12S6 5.500 12 5.500 21.500 12 21.500 12 18 18.500 12 18.500 2.500 12 2.500 12ZM12 9.300a2.700 2.700 0 1 0 0 5.400 2.700 2.700 0 0 0 0-5.400Z",
  plus: "M12 5v14M5 12h14", x: "M6 6l12 12M18 6 6 18", check: "m5 12.500 4.500 4.500L19 7.500", down: "m7 10 5 5 5-5", up: "m7 14 5-5 5 5", trash: "M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13", focus: "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5", theme: "M20 14.500A8.500 8.500 0 1 1 9.500 4a7 7 0 0 0 10.500 10.500Z", dl: "M12 4v11M7 11l5 5 5-5M5 20h14", print: "M7 9V4h10v5M7 17H4V9h16v8h-3M7 14h10v6H7z", kbd: "M3 7h18v10H3zM7 14h10M7 10.500h.01M12 10.500h.01M17 10.500h.01", src: "M4 5h16v14H4zM8 15V9l2.500 3L13 9v6M16.500 9v6M15 13.500l1.500 1.500 1.500-1.500", clear: "M5 5h12M11 5 8.500 19M14 14l6 6M20 14l-6 6", para: "M5 6h14M5 11h14M5 16h9", home: "M3 11 12 4l9 7M6 9v11h12V9",
};
export const icon = (n) => { const s = document.createElementNS("http://www.w3.org/2000/svg", "svg"); s.setAttribute("viewBox", "0 0 24 24"); s.setAttribute("aria-hidden", "true"); const p = document.createElementNS(s.namespaceURI, "path"); p.setAttribute("d", P[n] || ""); s.append(p); return s; };
export const MAC = /Mac|iP(hone|ad)/.test(navigator.platform || navigator.userAgent);
export const kbd = (k) => (k ? k.split("-").map((x) => ({ Mod: MAC ? "⌘" : "Ctrl", Alt: MAC ? "⌥" : "Alt", Shift: MAC ? "⇧" : "Maj", Up: "↑", Down: "↓" }[x] || x)).join(MAC ? "" : "+") : "");
export const mobile = () => matchMedia("(max-width:820px)").matches;
// Bouton qui ne vole pas la sélection du texte.
export const btn = (ic, label, run, { text, key, cls = "" } = {}) => h("button", { type: "button", class: "b " + cls, title: label + (key ? ` (${kbd(key)})` : ""), "aria-label": label, onmousedown: (e) => e.preventDefault(), onclick: run }, ic && icon(ic), text && h("span", {}, text));

let tt;
export function toast(msg, { ko, action, ms = 3500 } = {}) {
  document.querySelector(".toast")?.remove(); clearTimeout(tt);
  const t = h("div", { class: "toast" + (ko ? " ko" : ""), role: "status" }, msg, action && h("button", { type: "button", onclick: () => { t.remove(); action.run(); } }, action.label));
  document.body.append(t); tt = setTimeout(() => t.remove(), action ? 8000 : ms);
}

// Menu : sous le bouton sur ordinateur, en feuille du bas sur téléphone.
let closeCur = null;
export function closeMenu() { closeCur?.(); }
export function menu(anchor, items, { title } = {}) {
  const same = closeCur?.anchor === anchor; closeMenu(); if (same) return;
  const m = h("div", { class: "menu", role: "menu" }, title && h("p", { class: "mt" }, title), items.filter(Boolean).map((i) => i === "-" ? h("hr") : h("button", { type: "button", role: "menuitem", class: (i.on ? "on " : "") + (i.cls || ""), onmousedown: (e) => e.preventDefault(), onclick: () => { closeMenu(); i.run(); } }, i.icon ? icon(i.icon) : h("i"), h("span", {}, i.label), i.key && h("kbd", {}, kbd(i.key)), i.on && icon("check"))));
  const back = h("div", { class: "back", onmousedown: (e) => { e.preventDefault(); closeMenu(); } });
  document.body.append(back, m); anchor?.setAttribute("aria-expanded", "true");
  if (!mobile()) { const r = anchor.getBoundingClientRect(); m.style.left = Math.max(8, Math.min(r.left, innerWidth - m.offsetWidth - 8)) + "px"; m.style.top = Math.min(r.bottom + 6, Math.max(8, innerHeight - m.offsetHeight - 8)) + "px"; }
  const key = (e) => {
    const l = [...m.querySelectorAll("button")], i = l.indexOf(document.activeElement);
    if (e.key === "Escape") { e.preventDefault(); closeMenu(); anchor?.focus?.(); }
    else if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); l[(i + (e.key === "ArrowDown" ? 1 : -1) + l.length) % l.length]?.focus(); }
  };
  document.addEventListener("keydown", key, true);
  closeCur = () => { m.remove(); back.remove(); document.removeEventListener("keydown", key, true); anchor?.removeAttribute("aria-expanded"); closeCur = null; };
  closeCur.anchor = anchor;
}

// Fenêtre : renvoie la valeur du bouton choisi (null si fermée).
export function dialog(title, body, buttons = [], { cls = "" } = {}) {
  return new Promise((ok) => {
    const d = h("dialog", { class: cls, "aria-label": title }), end = (v) => { d.close(); d.remove(); ok(v); };
    const f = h("form", { onsubmit: (e) => { e.preventDefault(); const p = buttons.find((b) => b.main); if (p) end(p.value); } },
      h("div", { class: "dh" }, h("h2", {}, title), btn("x", "Fermer", () => end(null))), h("div", { class: "db" }, body),
      buttons.length ? h("div", { class: "df" }, buttons.map((b) => h("button", { type: b.main ? "submit" : "button", class: b.main ? "p" : "", onclick: b.main ? null : () => end(b.value) }, b.label))) : null);
    d.append(f); d.addEventListener("cancel", (e) => { e.preventDefault(); end(null); }); d.addEventListener("mousedown", (e) => { if (e.target === d) end(null); });
    d.end = end; document.body.append(d); d.showModal(); d.querySelector("[autofocus]")?.focus();
  });
}
export const ago = (iso) => { const s = (Date.now() - new Date(iso)) / 1000; return s < 90 ? "à l'instant" : s < 3600 ? `il y a ${Math.round(s / 60)} min` : s < 86400 ? `il y a ${Math.round(s / 3600)} h` : new Date(iso).toLocaleDateString("fr-FR", { day: "numeric", month: "short", year: "numeric" }); };
export const norm = (s) => s.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
