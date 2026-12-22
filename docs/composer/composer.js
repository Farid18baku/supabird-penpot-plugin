// The composer: text, thread, media, emoji, network and social set pickers, TikTok settings, save draft,
// Schedule / Post now footer. mountComposerFlow() also swaps in the result screen after sending.
import { ApiError, friendlyError, APP_URL, SITE_URL } from "./api.js";
import { KEYS } from "./adapter.js";
import { EMOJI } from "./emoji.js";
import { MAX_FILES, NETWORK_LIMITS, NETWORK_ORDER, OFFERED_NETWORKS, TIKTOK_BRANDED_URL, TIKTOK_COMMERCIAL, TIKTOK_MUSIC_URL, TIKTOK_PRIVACY, blocksSend, checkMedia, fix, networkLabel, textLength } from "./limits.js";
import { buildDraftBody, buildPostBody } from "./post-body.js";
import { mountResult } from "./result.js";
import { addDays, browserZone, dayKey, dayLong, dayName, debounce, feather, h, icon, initials, timeText, whenText, zonedToIso } from "./util.js";

const MAX_PARTS = 25;
let uid = 0;

// Composer plus result screens. Returns { load(content), setTiming(timing) } to drive it from the host.
export function mountComposerFlow(root, ctx) {
  let composer;
  const showComposer = (content) => {
    composer?.destroy();
    root.replaceChildren();
    composer = mountComposer(root, {
      ...ctx,
      initial: content,
      onResult: (result) => {
        root.replaceChildren();
        mountResult(root, {
          ...ctx,
          result,
          onAgain: () => showComposer(null),
        });
      },
    });
  };
  showComposer(ctx.initial ?? null);
  return {
    load: (content) => showComposer(content),
    setTiming: (timing) => composer?.setTiming(timing),
    // Removes the document listeners. Hosts that close the composer without closing the page (Obsidian's modal) call it.
    destroy: () => composer?.destroy(),
  };
}

export function mountComposer(root, ctx) {
  const { api, adapter } = ctx;
  const st = {
    parts: [""],
    active: 0,
    files: [], // { id, file, kind, previewUrl }
    urls: [], // { id, url }
    source: null,
    sets: [],
    setId: null,
    networks: new Set(),
    limits: {},
    tz: browserZone(),
    slots: [], // free future slots: { iso, local }
    timing: ctx.timing ?? null, // null = next free slot, or { mode: "at", iso }
    // TikTok settings, asked on every post: privacy starts empty (never chosen for the user), consent unticked.
    tiktok: { privacy: "", musicConsent: false, commercial: "none", aiGenerated: false },
    ttOpen: null, // TikTok settings box: null = open while a required choice is missing, then whatever the user chose
    sending: false,
    status: "",
    kept: false,
    loadError: null,
    error: null,
    popover: null, // "schedule" | "emoji" | "sets"
    popNote: "",
    dayPick: null,
  };

  const el = h("div", { class: "sb-composer" });
  root.append(el);
  // Host capability: false where a video upload can't work (see "Host capabilities" in the README). Photos only then.
  const videoOk = adapter.capabilities?.video !== false;
  const MEDIA_WORDS = videoOk ? "photos and videos" : "photos";
  const NO_VIDEO_MSG = "Videos can't be uploaded from this plugin yet. Use the SupaBird browser extension or x.supabird.io.";
  const fileInput = h("input", { type: "file", multiple: true, accept: videoOk ? "image/*,video/*" : "image/*", class: "sb-hidden", onchange: (e) => { addFiles([...e.target.files]); e.target.value = ""; } });

  // ---------- derived ----------
  const currentSet = () => st.sets.find((s) => s.id === st.setId) ?? st.sets[0];
  const mediaList = () => [
    ...st.files.map((f) => ({ kind: f.kind, size: f.file.size, type: f.file.type, name: f.file.name })),
    ...st.urls.map((u) => ({ kind: "image", url: u.url })),
  ];
  const hasContent = () => st.parts.some((p) => p.trim()) || mediaList().length > 0;
  const limitFor = (n) => st.limits[n] ?? NETWORK_LIMITS[n]?.textLimit ?? 5000;

  function availableNetworks() {
    const set = currentSet();
    const found = new Map();
    for (const s of set?.socials ?? []) if (OFFERED_NETWORKS.includes(s.network)) found.set(s.network, s);
    return NETWORK_ORDER.filter((n) => found.has(n)).map((n) => {
      const s = found.get(n);
      return { id: n, usable: s.api_can_post !== false && !s.needs_reconnect, needsReconnect: !!s.needs_reconnect };
    });
  }

  function selected() {
    const usable = new Set(availableNetworks().filter((n) => n.usable).map((n) => n.id));
    return NETWORK_ORDER.filter((n) => st.networks.has(n) && usable.has(n));
  }

  // { network: ["sentence", ...] } for the selected networks.
  function warnings() {
    const out = {};
    const media = mediaList();
    for (const n of selected()) {
      const list = [];
      const lim = limitFor(n);
      let worst = 0;
      st.parts.forEach((p) => { worst = Math.max(worst, textLength(p, n) - lim); });
      if (worst > 0) list.push(`${worst} character${worst === 1 ? "" : "s"} too long. ${fix(NETWORK_LIMITS[n] ?? { label: networkLabel(n) }, "Shorten the post")}`);
      list.push(...checkMedia(n, media));
      if (list.length) out[n] = list;
    }
    return out;
  }

  function remaining() {
    const sel = selected();
    if (!sel.length) return null;
    const part = st.parts[st.active] ?? "";
    return Math.min(...sel.map((n) => limitFor(n) - textLength(part, n)));
  }

  const nextSlot = () => st.slots[0] ?? null;
  const tooManyFiles = () => Math.max(0, mediaList().length - MAX_FILES);
  const tiktokReady = () => !selected().includes("tiktok") || (!!st.tiktok.privacy && st.tiktok.musicConsent);

  // What stops Post and Schedule: only what makes the API refuse the whole call. A problem on X (422
  // media_not_supported), more than 20 files, or every chosen network skipped. Any other network is just skipped.
  function blocked() {
    const warn = warnings();
    const sel = selected();
    return tooManyFiles() > 0 || sel.some((n) => warn[n] && blocksSend(n)) || sel.every((n) => warn[n]);
  }

  function canSend() {
    return !st.sending && hasContent() && selected().length > 0 && !blocked() && tiktokReady();
  }

  // A draft is saved whatever the networks' limits (its warnings come back); only the 20-file cap applies.
  const canSaveDraft = () => !st.sending && hasContent() && tooManyFiles() === 0;

  // ---------- persistence ----------
  const keep = debounce(async () => {
    if (!st.parts.some((p) => p.trim()) && !st.urls.length) await adapter.storage.remove(KEYS.draft);
    else await adapter.storage.set(KEYS.draft, { parts: st.parts, mediaUrls: st.urls.map((u) => u.url) });
    st.kept = hasContent();
    paintFooterHint();
  }, 200);

  const rememberNetworks = () => adapter.storage.set(KEYS.networks, [...st.networks]);

  // ---------- data ----------
  async function load() {
    el.replaceChildren(h("div", { class: "sb-loading", text: "Loading…" }));
    try {
      const sets = (await api.socialSets()).data ?? [];
      st.sets = sets;
      const savedSet = await adapter.storage.get(KEYS.socialSetId);
      st.setId = (sets.find((s) => s.id === savedSet) ?? sets.find((s) => s.is_default) ?? sets[0])?.id ?? null;
      const saved = (await adapter.storage.get(KEYS.networks)) ?? ["x"];
      st.networks = new Set(saved);
      await loadSetData();
      const init = ctx.initial ?? (await adapter.storage.get(KEYS.draft));
      if (init) applyContent(init);
      st.kept = !ctx.initial && hasContent();
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return ctx.onUnauthorized?.();
      st.loadError = e;
    }
    render();
  }

  async function loadSetData() {
    const qs = st.sets.length > 1 ? st.setId : undefined;
    const [socials, slots] = await Promise.all([
      api.socials(qs).catch(() => null),
      api.postingSlots({ days: 7, social_set: qs }).catch((e) => { if (e instanceof ApiError && (e.status === 401 || e.status === 402)) throw e; return null; }),
    ]);
    st.limits = {};
    if (socials?.x?.character_limit) st.limits.x = socials.x.character_limit;
    for (const n of socials?.networks ?? []) if (n.character_limit) st.limits[n.id] = n.character_limit;
    st.tz = slots?.timezone ?? browserZone();
    const now = Date.now() + 60000;
    st.slots = (slots?.days ?? []).flatMap((d) => d.slots ?? []).filter((s) => s.status === "free" && new Date(s.at).getTime() > now).map((s) => ({ iso: s.at, local: s.local_time }));
    const usable = availableNetworks().filter((n) => n.usable).map((n) => n.id);
    st.networks = new Set([...st.networks].filter((n) => usable.includes(n)));
    if (!st.networks.size && usable.length) st.networks.add(usable.includes("x") ? "x" : usable[0]);
  }

  function applyContent(c) {
    const parts = c.parts?.length ? c.parts : [c.text ?? ""];
    st.parts = parts.map((p) => p ?? "");
    st.active = 0;
    st.urls = (c.mediaUrls ?? []).map((url) => ({ id: ++uid, url }));
    st.files = [];
    for (const f of c.files ?? []) pushFile(f);
    st.source = c.source ?? null;
  }

  function pushFile(file) {
    if (!videoOk && file.type.startsWith("video/")) return false;
    const kind = file.type.startsWith("video/") ? "video" : file.type.startsWith("image/") ? "image" : null;
    if (!kind) return false;
    st.files.push({ id: ++uid, file, kind, previewUrl: kind === "image" ? URL.createObjectURL(file) : null });
    return true;
  }

  function addFiles(files) {
    let skipped = 0;
    let over = 0;
    let videos = 0;
    for (const f of files) {
      if (!videoOk && f.type.startsWith("video/")) videos++;
      else if (mediaList().length >= MAX_FILES) over++;
      else if (!pushFile(f)) skipped++;
    }
    st.error = videos ? { text: NO_VIDEO_MSG }
      : over ? { text: `A post holds up to ${MAX_FILES} ${MEDIA_WORDS}. ${over === 1 ? "1 file was" : `${over} files were`} left out.` }
      : skipped ? { text: `Only ${MEDIA_WORDS} can be added.` } : null;
    render();
  }

  // ---------- rendering ----------
  function render() {
    const keepScroll = el.querySelector(".sb-body")?.scrollTop ?? 0;
    const active = el.ownerDocument.activeElement;
    const focus = active?.dataset?.part;
    const focusTt = active?.dataset?.tt;
    const sel = active?.selectionStart;
    el.replaceChildren();
    if (st.loadError) return renderLoadError();
    const body = h("div", { class: "sb-body" });
    if (st.source) body.append(renderSource());
    body.append(renderEditor(), renderNetworks());
    if (selected().includes("tiktok")) body.append(renderTikTok());
    // The status line (next slot, warnings, errors) sits between the scrolling body and the footer, so it is never scrolled out of sight.
    const status = h("div", { class: "sb-status" }, renderNote());
    if (st.error) status.append(renderError());
    el.append(body, status, renderFooter(), fileInput);
    if (st.popover === "schedule") el.append(renderSchedulePopover());
    body.scrollTop = keepScroll;
    if (focus !== undefined) {
      const ta = el.querySelector(`[data-part="${focus}"]`);
      if (ta) { ta.focus(); if (typeof sel === "number") ta.setSelectionRange(sel, sel); }
    }
    if (focusTt) el.querySelector(`[data-tt="${focusTt}"]`)?.focus();
    autosizeAll();
  }

  function renderLoadError() {
    const e = st.loadError;
    const paid = e instanceof ApiError && e.status === 402;
    el.append(h("div", { class: "sb-loading" },
      h("p", { text: friendlyError(e) }),
      paid ? h("button", { class: "sb-ghost", onclick: () => adapter.openUrl(SITE_URL), text: "Start free trial" }) : null,
      h("button", { class: "sb-ghost", onclick: () => { st.loadError = null; load(); }, text: "Try again" }),
    ));
  }

  function renderSource() {
    const s = st.source;
    return h("div", { class: "sb-card sb-src" },
      s.thumb ? h("img", { class: "sb-th", src: s.thumb, alt: "" }) : h("div", { class: "sb-th sb-g1" }),
      h("div", {}, h("div", { class: "sb-t", text: s.title ?? "" }), h("div", { class: "sb-u", text: s.url ?? "" })),
    );
  }

  function renderEditor() {
    const set = currentSet();
    const xs = set?.socials?.find((s) => s.network === "x") ?? set?.socials?.[0];
    const name = xs?.name ?? set?.name ?? "";
    const handle = xs?.username ? `@${xs.username}` : set?.name ?? "";
    const who = h("div", { class: "sb-who" },
      h("span", { class: "sb-av" }, initials(name)),
      h("b", { text: name }),
      st.sets.length > 1
        ? h("button", { class: "sb-handle sb-btnreset", "aria-label": "Posting as. Choose social set", onclick: (e) => { e.stopPropagation(); st.popover = st.popover === "sets" ? null : "sets"; render(); } }, `${handle} `, icon("down", "sb-ico sb-ico-s"))
        : h("span", { text: handle }),
    );
    const card = h("div", { class: "sb-card sb-ed" }, who);
    if (st.popover === "sets") card.append(renderSetMenu());

    st.parts.forEach((text, i) => {
      const ta = h("textarea", {
        class: "sb-txt", rows: 1, "data-part": i, placeholder: i === 0 ? "What's happening?" : "Add another post…",
        "aria-label": i === 0 ? "Post text" : `Post ${i + 1} of the thread`,
      });
      ta.value = text;
      ta.addEventListener("input", () => { st.parts[i] = ta.value; autosize(ta); onTextChange(); });
      ta.addEventListener("focus", () => { if (st.active !== i) { st.active = i; paintCounter(); } });
      ta.addEventListener("paste", (e) => {
        const fs = [...(e.clipboardData?.files ?? [])].filter((f) => f.type.startsWith("image/") || f.type.startsWith("video/"));
        if (fs.length) { e.preventDefault(); addFiles(fs); }
      });
      ta.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && canSend()) { e.preventDefault(); send("now"); }
      });
      if (i > 0) {
        card.append(h("div", { class: "sb-partsep" },
          h("span", { text: `Post ${i + 1}` }),
          h("button", { class: "sb-btnreset sb-x", "aria-label": `Remove post ${i + 1}`, onclick: () => { st.parts.splice(i, 1); st.active = Math.max(0, i - 1); onTextChange(); render(); } }, icon("x", "sb-ico sb-ico-s")),
        ));
      }
      card.append(ta);
    });

    card.addEventListener("dragover", (e) => { if (e.dataTransfer?.types?.includes("Files")) e.preventDefault(); });
    card.addEventListener("drop", (e) => {
      const fs = [...(e.dataTransfer?.files ?? [])];
      if (fs.length) { e.preventDefault(); addFiles(fs); }
    });

    const media = mediaList();
    if (media.length) {
      const strip = h("div", { class: "sb-imgs" });
      for (const f of st.files) {
        strip.append(h("div", { class: "sb-thumb", title: f.file.name },
          f.kind === "image" ? h("img", { src: f.previewUrl, alt: f.file.name }) : h("span", { class: "sb-vid", text: "▶" }),
          h("button", { class: "sb-btnreset sb-rm", "aria-label": `Remove ${f.file.name}`, onclick: () => { st.files = st.files.filter((x) => x.id !== f.id); if (f.previewUrl) URL.revokeObjectURL(f.previewUrl); onTextChange(); render(); } }, "×"),
        ));
      }
      for (const u of st.urls) {
        strip.append(h("div", { class: "sb-thumb", title: u.url },
          h("img", { src: u.url, alt: "" }),
          h("button", { class: "sb-btnreset sb-rm", "aria-label": "Remove image", onclick: () => { st.urls = st.urls.filter((x) => x.id !== u.id); onTextChange(); render(); } }, "×"),
        ));
      }
      card.append(strip);
    }

    const faded = !hasContent() || st.sending;
    const tb = h("div", { class: "sb-tb" },
      h("button", { class: "sb-tbb", disabled: st.parts.length >= MAX_PARTS || st.sending, "aria-label": "Add post to thread", onclick: addPart }, icon("thread"), "Thread"),
      h("button", { class: "sb-tbb", disabled: st.sending, "aria-label": videoOk ? "Add photos or video" : "Add photos", onclick: () => fileInput.click() }, icon("image"), "Media"),
      h("button", { class: "sb-tbb", "aria-label": "Emoji", onclick: (e) => { e.stopPropagation(); st.popover = st.popover === "emoji" ? null : "emoji"; render(); } }, icon("smile"), "Emoji"),
      h("button", { class: "sb-tbb", disabled: faded || !canSaveDraft(), "aria-label": "Save to drafts", onclick: saveDraft }, icon("bookmark"), "Save draft"),
      h("span", { class: "sb-cnt", "aria-live": "polite" }),
    );
    card.append(tb);
    if (st.popover === "emoji") card.append(renderEmoji());
    queueMicrotask(paintCounter);
    return card;
  }

  function renderSetMenu() {
    const menu = h("div", { class: "sb-menu sb-setmenu", role: "menu" }, h("div", { class: "sb-menu-h", text: "Post as" }));
    for (const s of st.sets) {
      menu.append(h("button", {
        class: `sb-menu-o${s.id === st.setId ? " on" : ""}`, role: "menuitem",
        onclick: async () => {
          st.popover = null; st.setId = s.id;
          await adapter.storage.set(KEYS.socialSetId, s.id);
          try { await loadSetData(); } catch (e) { st.error = { text: friendlyError(e) }; }
          render();
        },
      }, h("span", { class: "sb-av" }, initials(s.name)), h("span", { text: s.name }), s.id === st.setId ? icon("check", "sb-ico sb-ico-s sb-menu-ck") : null));
    }
    return menu;
  }

  function renderEmoji() {
    const grid = h("div", { class: "sb-emoji", role: "listbox" });
    for (const e of EMOJI) {
      grid.append(h("button", { class: "sb-btnreset sb-em", onclick: () => insertEmoji(e), text: e, "aria-label": e }));
    }
    return grid;
  }

  function insertEmoji(e) {
    const i = st.active;
    const ta = el.querySelector(`[data-part="${i}"]`);
    const at = ta && typeof ta.selectionStart === "number" ? ta.selectionStart : st.parts[i].length;
    const end = ta && typeof ta.selectionEnd === "number" ? ta.selectionEnd : at;
    st.parts[i] = st.parts[i].slice(0, at) + e + st.parts[i].slice(end);
    st.popover = null;
    onTextChange();
    render();
    const ta2 = el.querySelector(`[data-part="${i}"]`);
    ta2?.focus();
    ta2?.setSelectionRange(at + e.length, at + e.length);
  }

  function renderNetworks() {
    const nets = availableNetworks();
    const warn = warnings();
    const wrap = h("div", {}, h("div", { class: "sb-lbl", text: "Post to" }));
    const chips = h("div", { class: "sb-nets" });
    if (!nets.length) {
      chips.append(h("span", { class: "sb-hint-text", text: "No network is connected to this account yet. Connect one in SupaBird." }));
    }
    for (const n of nets) {
      const on = st.networks.has(n.id) && n.usable;
      const cls = ["sb-chip", on ? "on" : "", on && warn[n.id] ? "warn" : "", n.usable ? "" : "off"].join(" ");
      chips.append(h("button", {
        class: cls, role: "switch", "aria-checked": String(on), disabled: !n.usable || st.sending,
        title: n.needsReconnect ? "Reconnect in SupaBird" : n.usable ? "" : "This network can't post through the API",
        onclick: () => { st.networks.has(n.id) ? st.networks.delete(n.id) : st.networks.add(n.id); rememberNetworks(); render(); },
      }, h("i", {}, on && warn[n.id] ? "!" : "✓"), networkLabel(n.id), n.needsReconnect ? h("small", { text: " · Reconnect in SupaBird" }) : null));
    }
    wrap.append(chips);
    return wrap;
  }

  // TikTok settings, shown while TikTok is chosen. Posting and scheduling wait for a privacy choice and the
  // Music Usage Confirmation; saving a draft doesn't (drafts don't take TikTok settings).
  function renderTikTok() {
    const t = st.tiktok;
    const branded = t.commercial === "branded_content";
    const change = (patch) => { Object.assign(st.tiktok, patch); render(); };
    const privacy = h("select", { class: "sb-input", "data-tt": "privacy", "aria-label": "Who can see this TikTok video", disabled: st.sending, onchange: (e) => change({ privacy: e.target.value }) },
      h("option", { value: "", text: "Choose…", disabled: true }),
      // TikTok doesn't let branded content be private.
      ...TIKTOK_PRIVACY.map(([v, label]) => h("option", { value: v, text: label, disabled: branded && v === "SELF_ONLY" })));
    privacy.value = t.privacy;
    const commercial = h("select", {
      class: "sb-input", "data-tt": "commercial", "aria-label": "Does this TikTok video promote something", disabled: st.sending,
      onchange: (e) => change({ commercial: e.target.value, privacy: e.target.value === "branded_content" && t.privacy === "SELF_ONLY" ? "" : t.privacy }),
    }, ...TIKTOK_COMMERCIAL.map(([v, label]) => h("option", { value: v, text: label })));
    commercial.value = t.commercial;
    const link = (url, text) => h("a", { href: url, onclick: (e) => { e.preventDefault(); adapter.openUrl(url); } }, text);
    const box = (key, ...label) => h("label", { class: "sb-ck" },
      h("input", { type: "checkbox", "data-tt": key, checked: t[key], disabled: st.sending, onchange: (e) => change({ [key]: e.target.checked }) }),
      h("span", {}, ...label));
    const missing = !t.privacy || !t.musicConsent;
    // Opens by itself while a required choice is missing, then stays open until the user closes it (no jump when the last box is ticked).
    if (st.ttOpen === null && missing) st.ttOpen = true;
    const open = st.ttOpen ?? false;
    const privacyLabel = TIKTOK_PRIVACY.find(([v]) => v === t.privacy)?.[1];
    const commercialLabel = TIKTOK_COMMERCIAL.find(([v]) => v === t.commercial)?.[1];
    const summary = missing
      ? [!t.privacy ? "Choose who can see it" : privacyLabel, !t.musicConsent ? "agree to music terms" : null].filter(Boolean).join(" · ")
      : [privacyLabel, commercialLabel, t.aiGenerated ? "AI-generated" : null].filter(Boolean).join(" · ");
    const head = h("button", {
      class: `sb-tt-head sb-btnreset${missing ? " need" : ""}`, type: "button", "aria-expanded": String(open), "aria-controls": "sb-tt-fields",
      onclick: () => { st.ttOpen = !open; render(); },
    }, h("b", { text: "TikTok settings" }), h("span", { class: "sb-tt-sum", text: summary }), icon("down", `sb-ico sb-ico-s sb-tt-chev${open ? " up" : ""}`));
    return h("div", { class: `sb-card sb-tt${missing ? " need" : ""}`, role: "group", "aria-label": "TikTok settings" },
      head,
      open ? h("div", { class: "sb-tt-fields", id: "sb-tt-fields" },
        h("label", { class: "sb-tt-row" }, h("span", { text: "Who can see this video" }), privacy),
        h("label", { class: "sb-tt-row" }, h("span", { text: "Promotes something?" }), commercial),
        box("aiGenerated", "AI-generated content"),
        box("musicConsent", "I agree to TikTok's ", branded ? [link(TIKTOK_BRANDED_URL, "Branded Content Policy"), " and "] : null,
          link(TIKTOK_MUSIC_URL, "Music Usage Confirmation"), ".")) : null,
    );
  }

  function renderNote() {
    const warn = warnings();
    const lines = [];
    const entries = Object.entries(warn);
    for (const [n, list] of entries) {
      lines.push(h("div", { class: "sb-note" }, h("span", { class: "sb-dot w" }), h("span", {}, h("b", { text: `${networkLabel(n)}:` }), ` ${list[0]}`)));
    }
    const over = tooManyFiles();
    if (over) {
      lines.push(h("div", { class: "sb-note" }, h("span", { class: "sb-dot w" }), h("span", {}, `A post holds up to ${MAX_FILES} ${MEDIA_WORDS}, you have ${mediaList().length}. Remove ${over}.`)));
    }
    if (!tiktokReady()) {
      lines.push(h("div", { class: "sb-note" }, h("span", { class: "sb-dot w" }), h("span", {}, h("b", { text: "TikTok:" }), " choose who can see the video and agree to the Music Usage Confirmation to post.")));
    }
    const sel = selected();
    const media = mediaList();
    const bits = [];
    if (media.length && !entries.length && !over) {
      const imgs = media.filter((m) => m.kind === "image").length;
      const vids = media.length - imgs;
      const what = [imgs ? `${imgs} image${imgs === 1 ? "" : "s"}` : "", vids ? `${vids} video${vids === 1 ? "" : "s"}` : ""].filter(Boolean).join(" and ");
      bits.push(h("span", {}, `${what} · fits ${sel.length === 1 ? networkLabel(sel[0]) : `all ${sel.length} networks`}. `));
    }
    if (st.timing?.mode === "at") {
      bits.push(h("span", {}, "Will be scheduled for ", h("b", { text: whenText(st.timing.iso, st.tz) }), " "));
      bits.push(h("button", { class: "sb-link sb-btnreset", onclick: () => { st.timing = null; render(); }, text: "Clear" }));
    } else if (nextSlot()) {
      bits.push(h("span", {}, "Next free slot: ", h("b", { text: whenText(nextSlot().iso, st.tz) })));
    } else {
      bits.push(h("span", {}, "No free posting slot in the next 7 days. Pick a time with the arrow next to Schedule."));
    }
    lines.push(h("div", { class: "sb-note" }, h("span", { class: "sb-dot" }), h("span", {}, ...bits)));
    return h("div", { class: "sb-notes" }, ...lines);
  }

  function renderError() {
    const e = st.error;
    return h("div", { class: "sb-err", role: "alert" },
      icon("alert", "sb-ico sb-ico-s"),
      h("span", { text: e.text }),
      e.action ? h("button", { class: "sb-ghost sb-ghost-s", onclick: e.action.run, text: e.action.label }) : null,
    );
  }

  function renderFooter() {
    const n = selected().length;
    const ok = canSend();
    const sendingNow = st.sending && st.sendMode === "now";
    const sendingSched = st.sending && st.sendMode !== "now";
    const foot = h("div", { class: "sb-foot" },
      h("span", { class: "sb-hint", "data-role": "hint", text: st.sending ? st.status : st.kept ? "Draft kept" : "" }),
      h("span", { class: "sb-sch" },
        h("button", { class: "sb-sch-main sb-btnreset", disabled: !ok, onclick: () => send(st.timing?.mode === "at" ? "at" : "next_slot") }, icon("calendar", "sb-ico sb-ico-s"), sendingSched ? "Scheduling…" : "Schedule"),
        h("button", { class: "sb-sch-more sb-btnreset", disabled: !ok, "aria-label": "Pick a time", "aria-expanded": String(st.popover === "schedule"), onclick: (e) => { e.stopPropagation(); st.popover = st.popover === "schedule" ? null : "schedule"; st.popNote = ""; render(); } }, icon("down", "sb-ico sb-ico-s")),
      ),
      h("button", { class: "sb-btn sb-post", disabled: !ok, onclick: () => send("now") }, feather("sb-btn-ico"), sendingNow ? "Posting…" : "Post", n && !sendingNow ? h("span", { class: "sb-n", text: n }) : null),
    );
    return foot;
  }

  function paintFooterHint() {
    const hint = el.querySelector('[data-role="hint"]');
    if (hint) hint.textContent = st.sending ? st.status : st.kept ? "Draft kept" : "";
  }

  function paintCounter() {
    const c = el.querySelector(".sb-cnt");
    if (!c) return;
    const r = remaining();
    c.textContent = r === null ? "" : String(r);
    c.className = `sb-cnt${r !== null && r < 0 ? " over" : r !== null && r <= 20 ? " near" : ""}`;
  }

  // ---------- schedule popover ----------
  function renderSchedulePopover() {
    const pop = h("div", { class: "sb-pop", role: "dialog", "aria-label": "Pick a time" });
    const today = dayKey(new Date(), st.tz);
    const tomorrow = addDays(today, 1);
    const byDay = (key) => st.slots.filter((s) => dayKey(s.iso, st.tz) === key).slice(0, 6);
    let firstShown = false;
    for (const key of [today, tomorrow]) {
      const list = byDay(key);
      pop.append(h("div", { class: "sb-pop-h" }, dayName(key, st.tz), h("span", { text: dayLong(key) })));
      if (!list.length) pop.append(h("div", { class: "sb-pop-o none", text: "No free slots" }));
      for (const s of list) {
        const isNext = !firstShown && s.iso === nextSlot()?.iso;
        if (isNext) firstShown = true;
        pop.append(h("button", { class: `sb-pop-o${isNext ? " on" : ""}`, onclick: () => send("at", s.iso) },
          h("b", { text: s.local ?? timeText(s.iso, st.tz) }), isNext ? h("span", { text: "Next free slot" }) : null, isNext ? h("i", { text: "↵" }) : null));
      }
    }
    const days = Array.from({ length: 30 }, (_, i) => addDays(today, i));
    const sel = h("select", { class: "sb-input", "aria-label": "Day" }, ...days.map((d) => h("option", { value: d, text: i18nDay(d, today) })));
    sel.value = st.dayPick?.day ?? today;
    const time = h("input", { class: "sb-input sb-time", type: "text", inputmode: "numeric", placeholder: "HH:MM", maxlength: 5, "aria-label": "Time, 24-hour", value: st.dayPick?.time ?? "" });
    if (!time.value) time.value = nextSlot() ? timeText(nextSlot().iso, st.tz) : "09:00";
    const set = () => {
      st.dayPick = { day: sel.value, time: time.value };
      const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(time.value.trim());
      if (!m) return showPopNote("Use 24-hour time, like 21:00.");
      const iso = zonedToIso(sel.value, `${m[1].padStart(2, "0")}:${m[2]}`, st.tz);
      if (new Date(iso).getTime() < Date.now() + 60000) return showPopNote("Pick a time in the future.");
      send("at", iso);
    };
    time.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); set(); } });
    pop.append(
      h("div", { class: "sb-pop-c" }, sel, time, h("button", { class: "sb-ghost sb-ghost-s", onclick: set, text: "Schedule" })),
      h("div", { class: "sb-pop-note", "data-role": "popnote", text: st.popNote }),
    );
    return pop;
  }

  const i18nDay = (key, today) => (key === today ? "Today" : key === addDays(today, 1) ? "Tomorrow" : dayLong(key));
  function showPopNote(t) {
    st.popNote = t;
    const n = el.querySelector('[data-role="popnote"]');
    if (n) n.textContent = t;
  }

  // ---------- actions ----------
  function onTextChange() {
    keep();
    const nc = el.querySelector(".sb-notes");
    // A full re-render would steal focus on every key, so repaint only the parts that depend on text.
    if (nc) nc.replaceWith(renderNote());
    const nets = el.querySelector(".sb-nets")?.parentElement;
    if (nets) nets.replaceWith(renderNetworks());
    const foot = el.querySelector(".sb-foot");
    if (foot) foot.replaceWith(renderFooter());
    paintCounter();
    const save = el.querySelector('[aria-label="Save to drafts"]');
    if (save) save.disabled = !canSaveDraft();
  }

  function addPart() {
    if (st.parts.length >= MAX_PARTS) return;
    st.parts.push("");
    st.active = st.parts.length - 1;
    render();
    el.querySelector(`[data-part="${st.active}"]`)?.focus();
    el.querySelector(".sb-body")?.scrollTo({ top: 1e5 });
  }

  function autosize(ta) {
    ta.style.height = "auto";
    ta.style.height = `${Math.min(ta.scrollHeight, 220)}px`;
  }
  const autosizeAll = () => el.querySelectorAll(".sb-txt").forEach(autosize);

  function lock(on, mode, status = "") {
    st.sending = on;
    st.sendMode = mode;
    st.status = status;
    render();
  }

  async function uploadIfNeeded() {
    if (!st.files.length) return [];
    st.status = `Uploading ${st.files.length === 1 ? "1 file" : `${st.files.length} files`}…`;
    paintFooterHint();
    return api.uploadMedia(st.files.map((f) => f.file));
  }

  function stateForBody(mediaIds) {
    return {
      parts: st.parts, networks: selected(), mediaIds, mediaUrls: st.urls.map((u) => u.url),
      socialSetId: st.sets.length > 1 ? st.setId : undefined, tiktok: st.tiktok,
    };
  }

  async function send(mode, iso) {
    if (!canSend()) return;
    st.popover = null;
    const timing = mode === "now" ? { mode: "now" } : mode === "at" ? { mode: "at", iso: iso ?? st.timing.iso } : { mode: "next_slot" };
    lock(true, mode, "Sending…");
    try {
      const mediaIds = await uploadIfNeeded();
      st.status = mode === "now" ? "Posting…" : "Scheduling…";
      paintFooterHint();
      const res = await api.createPost(buildPostBody(stateForBody(mediaIds), timing));
      let post;
      if (res.kind === "job") {
        st.status = "Publishing…";
        paintFooterHint();
        post = await api.waitForJob(res.jobId);
      } else post = res.post;
      await adapter.storage.remove(KEYS.draft);
      for (const f of st.files) if (f.previewUrl) URL.revokeObjectURL(f.previewUrl);
      ctx.onResult({ kind: mode === "now" ? "published" : "scheduled", post, networks: selected(), tz: st.tz, setId: st.sets.length > 1 ? st.setId : null });
    } catch (e) {
      fail(e, { scheduling: mode !== "now" });
    }
  }

  async function saveDraft() {
    if (!canSaveDraft()) return;
    lock(true, "draft", "Saving draft…");
    try {
      const mediaIds = await uploadIfNeeded();
      const draft = await api.saveDraft(buildDraftBody(stateForBody(mediaIds)));
      await adapter.storage.remove(KEYS.draft);
      ctx.onResult({ kind: "draft", post: draft, networks: selected(), tz: st.tz });
    } catch (e) {
      fail(e, {});
    }
  }

  function fail(e, { scheduling }) {
    st.sending = false;
    st.status = "";
    if (e instanceof ApiError && e.status === 401) return ctx.onUnauthorized?.();
    const err = { text: friendlyError(e) };
    if (e instanceof ApiError && e.status === 402) err.action = { label: "Start free trial", run: () => adapter.openUrl(SITE_URL) };
    else if (e instanceof ApiError && e.status === 0) err.text = "We couldn't confirm that it was sent. Check Calendar or SupaBird before you try again.";
    else if (e instanceof ApiError && e.code === "no_free_slot" && scheduling) { st.popover = "schedule"; st.popNote = "No free slot in the next 8 days. Pick a time instead."; err.text = ""; }
    st.error = err.text ? err : null;
    render();
  }

  // Close popovers on an outside click or Escape.
  const onDocClick = (e) => {
    if (!st.popover) return;
    if (e.target.closest?.(".sb-pop, .sb-emoji, .sb-menu")) return;
    st.popover = null;
    render();
  };
  const onKey = (e) => { if (e.key === "Escape" && st.popover) { st.popover = null; render(); } };
  const doc = el.ownerDocument; // the window the composer is in (a popout window has its own document)
  doc.addEventListener("click", onDocClick);
  doc.addEventListener("keydown", onKey);

  load();

  return {
    // Host sets a time (for example Calendar's "+ Add post" on a free slot).
    setTiming(t) { st.timing = t; if (!st.loadError && !el.querySelector(".sb-loading")) render(); },
    destroy() { doc.removeEventListener("click", onDocClick); doc.removeEventListener("keydown", onKey); },
    openDashboard: () => adapter.openUrl(APP_URL),
  };
}
