// SupaBird for Penpot: the panel (an iboard inside Penpot, served from this folder). The Penpot host around the
// SupaBird composer:
//   - adapter: storage = penpot.localStorage (through messages to plugin.js), openUrl = window.open
//   - boards: the selected boards arrive from plugin.js as PNG bytes (2x) and go into the composer as files
//   - per-network fit: a board that a chosen network can't take (Instagram wants JPEG, Bluesky about 1 MB) is
//     exported again as JPG (2x, then 1x) before the network is flagged
import { createApi, assertAdapter, mountOnboarding, mountComposerFlow, KEYS, APP_URL, NETWORK_LIMITS, OFFERED_NETWORKS, ui } from "./composer/index.js";

const { h, icon, feather } = ui;

const WELCOME = "Turn your Penpot boards into posts for X, LinkedIn, Threads, Bluesky, Instagram and TikTok.";
const VARIANTS = [
  { key: "png2", format: "PNG", scale: 2, mime: "image/png", ext: "png" },
  { key: "jpg2", format: "JPG", scale: 2, mime: "image/jpeg", ext: "jpg" },
  { key: "jpg1", format: "JPG", scale: 1, mime: "image/jpeg", ext: "jpg" },
];

// ---------- messages with plugin.js ----------
const send = (msg) => parent.postMessage(msg, "*");
const waiting = new Map();
let nextId = 0;
const call = (msg) => new Promise((resolve, reject) => {
  const id = ++nextId;
  waiting.set(id, { resolve, reject });
  send({ ...msg, id });
});
const listeners = {};

// Only Penpot (the window that holds this iboard) may talk to the panel.
window.addEventListener("message", (e) => {
  const m = e.data;
  if (!m || typeof m.type !== "string" || e.source !== parent) return;
  if (m.type === "reply") {
    const w = waiting.get(m.id);
    if (!w) return;
    waiting.delete(m.id);
    m.error ? w.reject(new Error(m.error)) : w.resolve(m.value);
  } else listeners[m.type]?.(m);
});

const setTheme = (theme) => document.documentElement.classList.toggle("pp-dark", theme === "dark");
setTheme(new URLSearchParams(location.search || location.hash.slice(1)).get("theme"));
listeners.theme = (m) => setTheme(m.theme);

// ---------- adapter ----------
const cache = new Map(); // key -> value, so the composer's repeated reads don't wait on the main thread
const stored = async (key) => {
  if (!cache.has(key)) cache.set(key, await call({ type: "storage", op: "get", key }));
  return cache.get(key);
};
let chosenNetworks = ["x"];
let boards = []; // { id, name, width, height, files: { key: {file, scale} }, chosen }
const nets = () => chosenNetworks.filter((n) => OFFERED_NETWORKS.includes(n));

const adapter = assertAdapter({
  // Boards are exported as images, so there is no video.
  capabilities: { video: false },
  id: "penpot",
  hostWord: "plugin",
  storage: {
    // The boards are the media: a composer that starts empty (Write another) gets the current boards back.
    async get(key) {
      if (key === KEYS.draft) return { parts: (await stored(KEYS.draft))?.parts ?? [""], files: currentFiles() };
      return stored(key);
    },
    async set(key, value) {
      cache.set(key, value);
      if (key === KEYS.networks) onNetworks(value);
      await call({ type: "storage", op: "set", key, value });
    },
    async remove(key) {
      cache.set(key, undefined);
      await call({ type: "storage", op: "remove", key });
    },
  },
  openUrl: (url) => { if (/^https:\/\//i.test(url)) window.open(url, "_blank", "noopener,noreferrer"); },
});

// ---------- the API, wrapped for the Penpot host ----------
// SupaBird's upload link is its own credential, and it refuses a browser request that also carries the API key
// (the CORS preflight fails). So the key is left off requests to the upload link.
const UPLOAD_PATH = /^https:\/\/api\.supabird\.io\/mcp\/uploads\//;
const fetchImpl = (url, init = {}) => {
  if (!UPLOAD_PATH.test(String(url))) return fetch(url, init);
  const { Authorization, ...headers } = init.headers ?? {};
  return fetch(url, { ...init, headers });
};
const baseApi = createApi({ getKey: () => stored(KEYS.apiKey), fetchImpl });
let busy = 0;
const reads = new Map();
const guarded = (fn, after) => async (...a) => {
  busy++;
  try {
    const out = await fn(...a);
    after?.();
    return out;
  } finally {
    busy--;
    if (!busy) setTimeout(drain, 120);
  }
};
// Reads are cached for 30 s: re-mounting the composer when the selection changes must not re-fetch them.
const cached = (name, fn) => async (...a) => {
  const k = name + JSON.stringify(a);
  const hit = reads.get(k);
  if (hit && Date.now() - hit.at < 30000) return hit.value;
  const value = await fn(...a);
  reads.set(k, { at: Date.now(), value });
  return value;
};
const api = {
  ...baseApi,
  socialSets: cached("sets", baseApi.socialSets),
  socials: cached("socials", baseApi.socials),
  postingSlots: cached("slots", baseApi.postingSlots),
  createPost: guarded(baseApi.createPost, () => reads.clear()),
  saveDraft: guarded(baseApi.saveDraft),
  waitForJob: guarded(baseApi.waitForJob),
  uploadMedia: guarded((files, opts) => {
    const hint = document.querySelector('[data-role="hint"]');
    if (hint) hint.textContent = `Uploading ${files.length} board${files.length === 1 ? "" : "s"}…`;
    return baseApi.uploadMedia(files, opts);
  }),
};

// ---------- boards and their file versions ----------
const slug = (s) => (s || "board").replace(/[^\w.-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "board";
const fileFor = (f, i, v, bytes) => new File([bytes], `${String(i + 1).padStart(2, "0")}-${slug(f.name)}.${v.ext}`, { type: v.mime });
const currentFiles = () => boards.map((f) => f.files[f.chosen].file);

function fits(v, size) {
  return nets().every((n) => {
    const lim = NETWORK_LIMITS[n];
    return !(lim.imageTypes && !lim.imageTypes.includes(v.mime)) && !(lim.maxImageBytes && size > lim.maxImageBytes);
  });
}

// Picks, for each board, the first version every chosen network accepts: PNG 2x, JPG 2x, JPG 1x.
// Returns true when some board changed version.
async function fitBoards() {
  let changed = false;
  for (const [i, f] of boards.entries()) {
    let pick = null;
    for (const v of VARIANTS) {
      if (!f.files[v.key]) {
        try {
          const out = await call({ type: "export", nodeId: f.id, format: v.format, scale: v.scale });
          f.files[v.key] = { file: fileFor(f, i, v, out.bytes), scale: out.scale };
        } catch {
          continue; // the board can't be exported that way; try the next version
        }
      }
      if (fits(v, f.files[v.key].file.size)) { pick = v.key; break; }
    }
    // Nothing fits: send the smallest one and let the composer flag the network.
    pick ??= Object.keys(f.files).sort((a, b) => f.files[a].file.size - f.files[b].file.size)[0];
    if (pick !== f.chosen) { f.chosen = pick; changed = true; }
  }
  return changed;
}

function onNetworks(list) {
  chosenNetworks = Array.isArray(list) ? list : ["x"];
  if (!boards.length) return;
  fitBoards().then((changed) => { if (changed) applyBoards(true); });
}

// ---------- screen ----------
const app = document.getElementById("app");
let main;
let emptyEl, stripEl, composeEl, flow;
let exporting = false;
let pendingSel = null;
let signature = "";
let truncated = 0;
let failed = 0;
let otherSelected = 0;

function hostBar() {
  return h("div", { class: "pp-host" },
    h("span", { class: "pp-hi" }, feather("pp-hi-ico")),
    h("span", { class: "pp-name", text: "SupaBird" }),
    h("button", { class: "pp-dash sb-btnreset", onclick: () => adapter.openUrl(APP_URL) }, "Dashboard ", icon("external", "sb-ico sb-ico-s")));
}

async function start(notice) {
  app.replaceChildren();
  flow = null;
  boards = [];
  const key = await stored(KEYS.apiKey);
  chosenNetworks = (await stored(KEYS.networks)) ?? ["x"];
  main = h("div", { class: "pp-main" });
  app.append(hostBar(), main);
  if (!key) {
    main.classList.add("pp-onb");
    mountOnboarding(main, { api, adapter, notice, welcomeText: WELCOME, onConnected: () => start() });
    return;
  }
  buildMain();
  send({ type: "ready" });
}

async function forgetKey() {
  await adapter.storage.remove(KEYS.apiKey);
  await adapter.storage.remove(KEYS.account);
  reads.clear();
}

async function disconnect() {
  await forgetKey();
  start();
}

async function onUnauthorized() {
  await forgetKey();
  start("This key no longer works. Connect again with a new key.");
}

function buildMain() {
  emptyEl = h("div", { class: "pp-emptywrap" });
  stripEl = h("div", { class: "pp-strip", hidden: true });
  composeEl = h("div", { class: "pp-compose", hidden: true });
  main.append(emptyEl, stripEl, composeEl);
  new MutationObserver(sync).observe(composeEl, { childList: true });
  // The boards are the media: no pasting or dropping extra files into the composer.
  for (const type of ["paste", "drop"]) {
    composeEl.addEventListener(type, (e) => {
      if (e.clipboardData?.files?.length || e.dataTransfer?.files?.length) { e.preventDefault(); e.stopPropagation(); }
    }, true);
  }
  // Ctrl+Enter posts from the text box; not while the boards are being refreshed.
  composeEl.addEventListener("keydown", (e) => { if (exporting && e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); e.stopPropagation(); } }, true);
  renderEmpty();
  sync();
}

async function renderEmpty() {
  const me = await stored(KEYS.account);
  const who = me?.name ? `${me.name}${me.x_username ? ` · @${me.x_username}` : ""}` : "";
  emptyEl.replaceChildren(
    h("div", { class: "pp-empty" },
      h("div", { class: "pp-box" }),
      h("b", { text: exporting ? "Preparing your boards…" : otherSelected ? "That isn't a board" : "Select a board to post" }),
      h("span", {}, "Pick one or more boards on the canvas.", h("br"), "They become the images of your post.")),
    h("div", { class: "sb-foot" },
      h("span", { class: "sb-hint", text: who }),
      h("button", { class: "pp-disc sb-btnreset", onclick: disconnect, text: "Disconnect" })));
}

const inResult = () => !!composeEl?.querySelector(".sb-ok");

function sync() {
  if (!composeEl) return;
  const result = inResult();
  const has = boards.length > 0;
  emptyEl.hidden = has || result;
  stripEl.hidden = !has || result;
  composeEl.hidden = !has && !result;
  app.classList.toggle("pp-exporting", exporting);
}

const fmtLabel = (f) => {
  const c = f.files[f.chosen];
  const v = VARIANTS.find((x) => x.key === f.chosen);
  const s = Number.isInteger(c.scale) ? c.scale : c.scale.toFixed(1);
  return `${v.format} · ${s}x`;
};

let thumbUrls = [];
function renderStrip() {
  thumbUrls.forEach((u) => URL.revokeObjectURL(u));
  thumbUrls = [];
  const n = boards.length;
  const labels = [...new Set(boards.map(fmtLabel))].join(", ");
  const tiles = boards.map((f) => {
    const url = URL.createObjectURL(f.files[f.chosen].file);
    thumbUrls.push(url);
    return h("div", { class: "pp-f", title: f.name }, h("img", { src: url, alt: f.name }), h("span", { text: f.name }));
  });
  stripEl.replaceChildren(
    h("div", {},
      h("div", { class: "sb-lbl" }, `${n} board${n === 1 ? "" : "s"} selected`,
        h("span", { class: "pp-fmt" }, labels, " ", h("button", { class: "sb-link sb-btnreset", onclick: () => { exporting = true; sync(); send({ type: "refresh" }); }, text: "Refresh" }))),
      h("div", { class: "sb-card pp-boards" }, ...tiles, n < 4 ? h("div", { class: "pp-more", text: "Select more boards to add" }) : null),
      truncated || failed
        ? h("div", { class: "pp-warn" }, [truncated ? `Using the first ${n + failed} of ${n + failed + truncated} boards.` : "", failed ? `${failed} board${failed === 1 ? "" : "s"} couldn't be exported.` : ""].filter(Boolean).join(" "))
        : null));
}

const liveParts = () => {
  const ta = [...(composeEl?.querySelectorAll("textarea.sb-txt") ?? [])];
  return ta.length ? ta.map((t) => t.value) : null;
};

// Shows the current boards: strip, and the composer with the boards as its media.
async function applyBoards(force) {
  const sig = boards.map((f) => `${f.id}:${f.chosen}:${f.files[f.chosen].file.size}`).join("|");
  if (!force && sig === signature) { sync(); return; }
  signature = sig;
  if (boards.length) renderStrip();
  if (boards.length && !inResult()) {
    const parts = liveParts() ?? (await stored(KEYS.draft))?.parts ?? [""];
    const initial = { parts, files: currentFiles() };
    if (flow) flow.load(initial);
    else flow = mountComposerFlow(composeEl, { api, adapter, initial, onUnauthorized });
  }
  sync();
}

async function onSelection(m) {
  if (busy) { pendingSel = m; return; }
  exporting = false;
  otherSelected = m.other || 0;
  truncated = Math.max(0, m.total - m.boards.length - m.failed);
  failed = m.failed;
  boards = m.boards.map((f) => ({
    id: f.id, name: f.name, width: f.width, height: f.height, chosen: "png2",
    files: { png2: { file: null, scale: f.scale } },
  }));
  boards.forEach((f, i) => { f.files.png2.file = fileFor(f, i, VARIANTS[0], m.boards[i].bytes); });
  await fitBoards();
  renderEmpty();
  await applyBoards();
}

function drain() {
  if (busy || !pendingSel) return;
  const m = pendingSel;
  pendingSel = null;
  setTimeout(() => onSelection(m), 80); // after the composer has swapped in its result screen
}

listeners.selection = onSelection;
listeners.exporting = () => { exporting = true; if (composeEl) { sync(); if (!boards.length) renderEmpty(); } };

// Opened on its own (not inside Penpot) there is nothing to talk to: say how to install it.
if (window.parent === window) {
  app.append(h("div", { class: "pp-empty" },
    h("b", { text: "SupaBird for Penpot" }),
    h("span", {}, "In Penpot, open Plugins and add this address:"),
    h("code", { text: new URL("manifest.json", location.href).href })));
} else start();
