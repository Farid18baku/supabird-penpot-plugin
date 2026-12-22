// Result screens: Published (a View link per network), Scheduled (with Undo) and Saved to drafts.
import { ApiError, APP_URL, friendlyError } from "./api.js";
import { h, icon, whenText } from "./util.js";
import { networkLabel } from "./limits.js";

const POLL_MS = 2000;
const POLL_TRIES = 20;

export function mountResult(root, ctx) {
  const { api, adapter, result } = ctx;
  const wrap = h("div", { class: "sb-ok" });
  root.append(wrap);
  let stopped = false;

  const ids = (() => {
    const p = result.post ?? {};
    const list = (p.posts ?? []).map((x) => x.id).filter(Boolean);
    return list.length ? list : p.id ? [p.id] : [];
  })();

  const dashboardBtn = () => h("button", { class: "sb-ghost", onclick: () => adapter.openUrl(APP_URL) }, "Open in SupaBird ", icon("external", "sb-ico sb-ico-s"));
  const againBtn = (label = "Write another") => h("button", { class: "sb-ghost", onclick: () => { stopped = true; ctx.onAgain(); } }, label);
  const tick = (cls = "") => h("div", { class: `sb-tick ${cls}` }, icon("check", "sb-ico sb-ico-l"));

  // Networks the API skipped (they couldn't take the files or the text): { network: reason }.
  const skipped = new Map();
  for (const s of [...(result.post?.cross_post?.skipped ?? []), ...(result.post?.posts?.[0]?.cross_post?.skipped ?? [])]) {
    if (s?.network && !skipped.has(s.network)) skipped.set(s.network, s.reason || "This network can't take this post.");
  }

  if (result.kind === "draft") {
    // A draft is saved either way; its warnings name the networks that won't take the files once it's scheduled.
    const warns = (result.post?.warnings ?? []).filter((w) => w?.network);
    wrap.append(tick(), h("h3", { text: "Saved to drafts" }), h("p", { text: "Find it in Library, or in Drafts in SupaBird." }),
      warns.length ? h("div", { class: "sb-card sb-res" }, ...warns.map((w) => h("div", {}, networkLabel(w.network), h("em", { class: "wait", text: "Won't post" }), h("small", { class: "sb-reason", text: w.message ?? "" })))) : "",
      h("div", { class: "sb-acts" }, againBtn(), dashboardBtn()));
    return;
  }
  if (result.kind === "scheduled") return renderScheduled();
  renderPublished();

  function renderScheduled() {
    const at = result.post?.scheduled_at ?? result.post?.posts?.[0]?.scheduled_at;
    const when = at ? whenText(at, result.tz) : "";
    const n = result.networks.length;
    const status = h("p", { class: "sb-ok-err" });
    const undo = h("button", { class: "sb-ghost", onclick: async () => {
      undo.disabled = true; status.textContent = "";
      try {
        for (const id of ids) await api.unschedule(id);
        wrap.replaceChildren(tick("muted"), h("h3", { text: "Unscheduled" }), h("p", { text: "The post moved to Drafts and will not go out." }),
          h("div", { class: "sb-acts" }, againBtn(), dashboardBtn()));
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) return ctx.onUnauthorized?.();
        status.textContent = friendlyError(e);
        undo.disabled = false;
      }
    } }, "Undo");
    wrap.append(
      tick(), h("h3", { text: "Scheduled" }), h("p", { text: `${when}${when ? " · " : ""}${n} network${n === 1 ? "" : "s"}` }),
      h("div", { class: "sb-card sb-res" }, ...result.networks.map((net) => skipped.has(net)
        ? h("div", {}, networkLabel(net), h("em", { class: "bad", text: "Skipped" }), h("small", { class: "sb-reason", text: skipped.get(net) }))
        : h("div", {}, networkLabel(net), h("em", { text: "Scheduled" })))),
      status,
      h("div", { class: "sb-acts" }, undo, againBtn(), dashboardBtn()),
    );
  }

  function renderPublished() {
    const rows = new Map(result.networks.map((n) => [n, skipped.has(n) ? { state: "skipped", reason: skipped.get(n) } : { state: "pending" }]));
    const title = h("h3", { text: "Publishing…" });
    const sub = h("p", { text: "Just now" });
    const list = h("div", { class: "sb-card sb-res" });
    const acts = h("div", { class: "sb-acts" }, againBtn(), dashboardBtn());
    wrap.append(h("div", { class: "sb-tick pending", "data-role": "tick" }, icon("check", "sb-ico sb-ico-l")), title, sub, list, acts);

    const paint = () => {
      list.replaceChildren(...[...rows].map(([net, r]) => h("div", {},
        networkLabel(net),
        h("em", { class: r.state === "failed" || r.state === "skipped" ? "bad" : r.state === "pending" ? "wait" : "", text: r.state === "live" ? "Live" : r.state === "failed" ? "Failed" : r.state === "skipped" ? "Skipped" : "Publishing…" }),
        r.url ? h("a", { href: r.url, onclick: (e) => { e.preventDefault(); adapter.openUrl(r.url); } }, "View ", icon("external", "sb-ico sb-ico-s")) : null,
        r.reason ? h("small", { class: "sb-reason", text: r.reason }) : null,
      )));
      const states = [...rows.values()].map((r) => r.state);
      const done = states.every((s) => s === "live" || s === "failed" || s === "skipped");
      const live = states.filter((s) => s === "live").length;
      const stuck = states.includes("wait");
      title.textContent = done ? (live ? "Published" : "Not published") : stuck ? "Sent" : "Publishing…";
      sub.textContent = `Just now · ${rows.size} network${rows.size === 1 ? "" : "s"}`;
      const tk = wrap.querySelector('[data-role="tick"]');
      if (tk) tk.className = `sb-tick${done ? (live ? "" : " bad") : " pending"}`;
    };

    const apply = (post) => {
      for (const u of [...(post.urls ?? []), ...(post.published_urls ?? [])]) {
        const net = u.network;
        if (!rows.has(net) || rows.get(net).state === "skipped") continue;
        if (u.url) rows.set(net, { state: "live", url: u.url });
        else if (u.status === "failed" || u.status === "error" || u.error) rows.set(net, { state: "failed", reason: u.error || u.message || "This network didn't take the post." });
      }
    };

    (async () => {
      paint();
      for (let i = 0; i < POLL_TRIES && !stopped; i++) {
        try {
          for (const id of ids) apply(await api.getPost(id));
        } catch (e) {
          if (e instanceof ApiError && e.status === 401) return ctx.onUnauthorized?.();
        }
        paint();
        if ([...rows.values()].every((r) => r.state !== "pending")) return;
        await new Promise((r) => setTimeout(r, POLL_MS));
      }
      if (stopped) return;
      for (const [net, r] of rows) if (r.state === "pending") rows.set(net, { state: "wait", reason: "Still going out. Open SupaBird to check." });
      paint();
    })();
  }
}
