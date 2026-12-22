// Onboarding: a Welcome screen with two paths, then the setup steps.
//   "I'm new to SupaBird":      1. Start your free trial  2. Create an API key  3. Paste it here
//   "I already have an account": the same screen without step 1
// Connect checks the key with GET /v1/me. A 402 means a free account: "Start your trial to finish".
import { ApiError, APP_URL, SITE_URL, friendlyError } from "./api.js";
import { KEYS } from "./adapter.js";
import { feather, h, icon } from "./util.js";

export const HELP_URL = SITE_URL;

// opts: { api, adapter, notice?: string, welcomeText?: string, startAt?: "welcome"|"new"|"existing", onConnected(me) }
export function mountOnboarding(root, opts) {
  const { api, adapter } = opts;
  const word = adapter.hostWord ?? "plugin";
  let trialOpened = false;

  function welcome() {
    root.replaceChildren(h("div", { class: "sb-connect" },
      h("div", { class: "sb-big" }, feather("sb-logo-l")),
      h("h3", { text: "Welcome to SupaBird" }),
      h("p", { text: opts.welcomeText ?? "Post and schedule to X, LinkedIn, Threads, Bluesky, Instagram and TikTok from any tab." }),
      opts.notice ? h("p", { class: "sb-notice", role: "alert", text: opts.notice }) : null,
      h("button", { class: "sb-card sb-path hot", style: "margin-top:14px", onclick: () => setup(true) },
        h("div", {}, h("b", { text: "I'm new to SupaBird" }), h("span", { text: "Start a free trial, then connect. Takes 2 minutes." })), h("i", { text: "›" })),
      h("button", { class: "sb-card sb-path", onclick: () => setup(false) },
        h("div", {}, h("b", { text: "I already have an account" }), h("span", { text: "Connect with your API key." })), h("i", { text: "›" })),
      h("p", { class: "sb-fine", text: `SupaBird is a paid tool with a free trial. This ${word} needs an active trial or plan.` }),
    ));
  }

  function setup(isNew) {
    const input = h("input", { class: "sb-field", type: "password", placeholder: "sb_live_…", autocomplete: "off", spellcheck: "false", "aria-label": "API key" });
    const msg = h("div", { class: "sb-msg", role: "alert" });
    const btn = h("button", { class: "sb-btn sb-full", disabled: true, text: "Connect" });
    const trialRow = h("div", { class: "sb-msg-trial" });
    const num = isNew ? 3 : 2;
    const stepKey = isNew
      ? h("div", { class: `sb-stp${trialOpened ? " done" : ""}`, "data-step": "trial" },
        h("span", { class: "sb-num" }, trialOpened ? icon("check", "sb-ico sb-ico-s") : "1"),
        h("div", {}, h("b", { text: "Start your free trial" }), h("span", { text: "Sign in with X on supabird.io and pick a plan." })),
        h("button", { class: "sb-ghost sb-go", onclick: () => { adapter.openUrl(SITE_URL); trialOpened = true; setup(true); } }, "Open ", icon("external", "sb-ico sb-ico-s")))
      : null;
    const step = (n, title, sub, go) => h("div", { class: "sb-stp" },
      h("span", { class: "sb-num", text: n }),
      h("div", {}, h("b", { text: title }), h("span", { text: sub })),
      go ?? null);
    const stepCreate = step(isNew ? "2" : "1", "Create an API key", "In SupaBird: Profile → API & Apps → New key.",
      h("button", { class: "sb-ghost sb-go", onclick: () => adapter.openUrl(APP_URL) }, "Open ", icon("external", "sb-ico sb-ico-s")));
    const stepPaste = h("div", { class: "sb-stp" },
      h("span", { class: "sb-num", text: String(num) }),
      h("div", { style: "flex:1;min-width:0" }, h("b", { text: "Paste it here" }), h("span", { text: "It stays on this device." }), h("div", { style: "margin-top:7px" }, input)));

    input.addEventListener("input", () => { btn.disabled = !input.value.trim(); msg.textContent = ""; trialRow.replaceChildren(); });
    input.addEventListener("keydown", (e) => { if (e.key === "Enter" && !btn.disabled) connect(); });
    btn.addEventListener("click", connect);

    async function connect() {
      const key = input.value.trim();
      if (!key) return;
      btn.disabled = true; btn.textContent = "Checking…"; msg.textContent = ""; trialRow.replaceChildren();
      try {
        const me = await api.me(key);
        await adapter.storage.set(KEYS.apiKey, key);
        await adapter.storage.set(KEYS.account, me);
        opts.onConnected(me);
      } catch (e) {
        btn.disabled = false; btn.textContent = "Connect";
        if (e instanceof ApiError && e.status === 402) {
          msg.textContent = "Start your trial to finish. Your key works, but the account needs an active trial or plan.";
          trialRow.append(h("button", { class: "sb-ghost", onclick: () => adapter.openUrl(SITE_URL), text: "Start free trial" }));
        } else if (e instanceof ApiError && e.status === 401) msg.textContent = "That key doesn't work. Check you copied all of it, and that it hasn't been revoked.";
        else msg.textContent = friendlyError(e);
      }
    }

    root.replaceChildren(
      h("div", { class: "sb-bar" },
        h("button", { class: "sb-ic sb-btnreset", "aria-label": "Back", onclick: welcome }, icon("left")),
        feather("sb-logo"), h("span", { class: "sb-wm", text: "supabird" })),
      h("div", { class: "sb-body" },
        h("h3", { class: "sb-h3", text: "Get set up" }),
        h("div", { class: "sb-card sb-steps" }, stepKey, stepCreate, stepPaste),
        btn, msg, trialRow,
        h("div", { class: "sb-links" }, "Need help? ", h("a", { href: HELP_URL, onclick: (e) => { e.preventDefault(); adapter.openUrl(HELP_URL); } }, "Visit supabird.io ↗")),
      ),
    );
    input.focus();
  }

  if (opts.startAt === "new") setup(true);
  else if (opts.startAt === "existing") setup(false);
  else welcome();
}
