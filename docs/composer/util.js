// Small DOM and date helpers shared by the composer parts. No framework.
import { FEATHER_PATH, FEATHER_VIEWBOX } from "./brand.js";

const SVG_NS = "http://www.w3.org/2000/svg";

// h("div", { class: "x", onclick: fn, text: "hi" }, child, "text")
export function h(tag, props, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") node.className = v;
    else if (k === "text") node.textContent = v;
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else if (k === "style") node.style.cssText = v;
    else node.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) {
    if (c === undefined || c === null || c === false) continue;
    node.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
  return node;
}

function svg(viewBox, inner, cls, attrs = {}) {
  const s = document.createElementNS(SVG_NS, "svg");
  s.setAttribute("viewBox", viewBox);
  s.setAttribute("aria-hidden", "true");
  if (cls) s.setAttribute("class", cls);
  for (const [k, v] of Object.entries(attrs)) s.setAttribute(k, v);
  for (const d of inner) {
    const p = document.createElementNS(SVG_NS, d.tag ?? "path");
    for (const [k, v] of Object.entries(d)) if (k !== "tag") p.setAttribute(k, v);
    s.append(p);
  }
  return s;
}

export function feather(cls) {
  return svg(FEATHER_VIEWBOX, [{ d: FEATHER_PATH, "fill-rule": "evenodd" }], cls ?? "sb-logo");
}

// Thin 1.5px outline icons, like the app's.
const ICONS = {
  thread: [{ tag: "circle", cx: 12, cy: 12, r: 9.5 }, { d: "M8 12h8" }, { d: "M12 8v8" }],
  image: [{ tag: "rect", x: 3, y: 3, width: 18, height: 18, rx: 3 }, { tag: "circle", cx: 9, cy: 9, r: 1.8 }, { d: "m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21" }],
  smile: [{ tag: "circle", cx: 12, cy: 12, r: 9.5 }, { d: "M8 14s1.5 2 4 2 4-2 4-2" }, { d: "M9 9.5h.01M15 9.5h.01" }],
  bookmark: [{ d: "m19 21-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" }],
  down: [{ d: "m6 9 6 6 6-6" }],
  left: [{ d: "m15 18-6-6 6-6" }],
  right: [{ d: "m9 18 6-6-6-6" }],
  external: [{ d: "M15 3h6v6" }, { d: "M10 14 21 3" }, { d: "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" }],
  settings: [{ d: "M21 4h-7M10 4H3M21 12h-9M8 12H3M21 20h-5M12 20H3M14 2v4M8 10v4M16 18v4" }],
  check: [{ d: "M20 6 9 17l-5-5" }],
  x: [{ d: "M18 6 6 18M6 6l12 12" }],
  calendar: [{ tag: "rect", x: 3, y: 4, width: 18, height: 18, rx: 2 }, { d: "M16 2v4M8 2v4M3 10h18" }],
  alert: [{ tag: "circle", cx: 12, cy: 12, r: 9.5 }, { d: "M12 8v5M12 16.5h.01" }],
};

export function icon(name, cls = "sb-ico") {
  return svg("0 0 24 24", ICONS[name], cls, { fill: "none", stroke: "currentColor", "stroke-width": "1.7", "stroke-linecap": "round", "stroke-linejoin": "round" });
}

// ---- time ----
// Every time shown is in the account's timezone (posting-slots `timezone`), 24-hour, like the app.

export function browserZone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

function parts(date, tz) {
  const f = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const o = {};
  for (const p of f.formatToParts(date)) o[p.type] = p.value;
  return o;
}

// "2026-12-03"
export function dayKey(isoOrDate, tz) {
  const p = parts(new Date(isoOrDate), tz);
  return `${p.year}-${p.month}-${p.day}`;
}

// "21:00"
export function timeText(isoOrDate, tz) {
  const p = parts(new Date(isoOrDate), tz);
  return `${p.hour}:${p.minute}`;
}

export function addDays(key, n) {
  const [y, m, d] = key.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}

// "Thu, Dec 3"
export function dayLong(key) {
  const [y, m, d] = key.split("-").map(Number);
  return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" }).format(new Date(Date.UTC(y, m - 1, d)));
}

// "Dec 3"
export function dayShort(key) {
  const [y, m, d] = key.split("-").map(Number);
  return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" }).format(new Date(Date.UTC(y, m - 1, d)));
}

// "Today", "Tomorrow" or "Thu, Dec 3"
export function dayName(key, tz, now = new Date()) {
  const today = dayKey(now, tz);
  if (key === today) return "Today";
  if (key === addDays(today, 1)) return "Tomorrow";
  return dayLong(key);
}

// "Today, 21:00"
export function whenText(iso, tz, now = new Date()) {
  return `${dayName(dayKey(iso, tz), tz, now)}, ${timeText(iso, tz)}`;
}

// Turns a wall-clock date and time in `tz` into an ISO instant.
export function zonedToIso(key, hhmm, tz) {
  const [y, m, d] = key.split("-").map(Number);
  const [hh, mm] = hhmm.split(":").map(Number);
  let guess = Date.UTC(y, m - 1, d, hh, mm);
  for (let i = 0; i < 2; i++) {
    const p = parts(new Date(guess), tz);
    const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
    guess -= asUtc - Date.UTC(y, m - 1, d, hh, mm);
  }
  return new Date(guess).toISOString();
}

export function initials(name) {
  return (name || "?").trim().slice(0, 1).toUpperCase();
}

export function debounce(fn, ms) {
  let t;
  const run = (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
  run.flush = (...a) => { clearTimeout(t); fn(...a); };
  return run;
}
