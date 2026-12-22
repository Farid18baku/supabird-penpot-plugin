// SupaBird for Penpot: the plugin code (runs in Penpot's plugin sandbox).
// Jobs: open the panel, keep the API key in the plugin's local storage (this browser only),
// and export the selected boards as PNG. It never changes the file.

const MAX_BOARDS = 20; // the most any network takes
const MAX_SIDE = 4096; // longest side of an export, in pixels
const BASE_SCALE = 2;
const ROOT_ID = "00000000-0000-0000-0000-000000000000";
const PREFIX = "sb:";

penpot.ui.open("SupaBird", `index.html?theme=${penpot.theme}`, { width: 380, height: 620 });

const toUi = (msg) => penpot.ui.sendMessage(msg);

const selectedBoards = () =>
  (penpot.selection || []).filter((s) => s.type === "board" && s.id !== ROOT_ID && s.width > 0 && s.height > 0);

async function exportBoard(board, format, wanted) {
  const side = Math.max(board.width, board.height);
  const scale = Math.max(0.01, Math.min(wanted, MAX_SIDE / side));
  const bytes = await board.export({ type: format === "JPG" ? "jpeg" : "png", scale });
  return { bytes, scale: Math.round(scale * 100) / 100 };
}

// ---- selection -> boards ----
let seq = 0;
let timer = null;

function scheduleSelection() {
  clearTimeout(timer);
  timer = setTimeout(sendSelection, 200);
}

async function sendSelection() {
  const mine = ++seq;
  const nodes = selectedBoards();
  const other = (penpot.selection || []).length - nodes.length;
  if (!nodes.length) {
    toUi({ type: "selection", seq: mine, boards: [], total: 0, failed: 0, other });
    return;
  }
  const use = nodes.slice(0, MAX_BOARDS);
  toUi({ type: "exporting", seq: mine, count: use.length });
  const boards = [];
  let failed = 0;
  for (const node of use) {
    try {
      const out = await exportBoard(node, "PNG", BASE_SCALE);
      if (mine !== seq) return; // the selection changed; a newer run took over
      boards.push({ id: node.id, name: node.name, width: Math.round(node.width), height: Math.round(node.height), scale: out.scale, bytes: out.bytes });
    } catch (e) {
      if (mine !== seq) return;
      failed++;
    }
  }
  toUi({ type: "selection", seq: mine, boards, total: nodes.length, failed, other });
}

penpot.on("selectionchange", scheduleSelection);
penpot.on("pagechange", scheduleSelection);
penpot.on("themechange", (theme) => toUi({ type: "theme", theme }));

// ---- storage (values are JSON strings) ----
function storage(op, key, value) {
  const k = PREFIX + key;
  if (op === "set") penpot.localStorage.setItem(k, JSON.stringify(value === undefined ? null : value));
  else if (op === "remove") penpot.localStorage.removeItem(k);
  else {
    const raw = penpot.localStorage.getItem(k);
    if (typeof raw !== "string") return undefined;
    try { return JSON.parse(raw) ?? undefined; } catch { return undefined; }
  }
  return undefined;
}

// ---- messages from the panel ----
penpot.ui.onMessage(async (msg) => {
  if (!msg || typeof msg.type !== "string") return;
  try {
    if (msg.type === "ready" || msg.type === "refresh") {
      await sendSelection();
    } else if (msg.type === "storage") {
      toUi({ type: "reply", id: msg.id, value: storage(msg.op, msg.key, msg.value) });
    } else if (msg.type === "export") {
      // Another version of one selected board (JPG, or a smaller scale) for a network with stricter limits.
      const node = selectedBoards().find((b) => b.id === msg.nodeId);
      if (!node) throw new Error("That board is no longer selected.");
      toUi({ type: "reply", id: msg.id, value: await exportBoard(node, msg.format, Number(msg.scale) || 1) });
    }
  } catch (e) {
    toUi({ type: "reply", id: msg.id, error: String((e && e.message) || e) });
  }
});
