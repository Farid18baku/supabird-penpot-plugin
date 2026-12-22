// The host adapter: the small interface each host (extension, Figma, Framer, Webflow) supplies.
// assertAdapter() fails early, with a clear message, when a host forgets a part.

/**
 * @typedef {Object} Prefill
 * @property {string} [text]          Text for the first post.
 * @property {string[]} [parts]       Or several parts, for a thread.
 * @property {string[]} [mediaUrls]   Public image URLs to attach.
 * @property {File[]} [files]         Files to upload (Figma frames, for example).
 * @property {{title?: string, url?: string, thumb?: string}} [source]  Shown as a card on top (Framer, Webflow).
 *
 * @typedef {Object} HostAdapter
 * @property {string} id                       "extension", "figma", "framer", "webflow".
 * @property {string} hostWord                 How copy refers to the host: "extension" or "plugin".
 * @property {{get(key:string):Promise<any>, set(key:string, value:any):Promise<void>, remove(key:string):Promise<void>}} storage
 * @property {(url:string)=>void} openUrl      Opens a link outside the host.
 * @property {()=>Promise<Prefill|null>} [getPrefill]    What the user is looking at, if anything.
 * @property {()=>Promise<void>} [clearPrefill]          Called once the prefill is in the composer.
 * @property {{video?: boolean}} [capabilities]          What the host can do. video (default true): false = photos only, no video upload offered.
 */

export function assertAdapter(a) {
  const miss = [];
  if (!a || typeof a !== "object") throw new Error("SupaBird composer: adapter is missing.");
  if (!a.storage || ["get", "set", "remove"].some((m) => typeof a.storage[m] !== "function")) miss.push("storage.get/set/remove");
  if (typeof a.openUrl !== "function") miss.push("openUrl");
  if (miss.length) throw new Error(`SupaBird composer: adapter needs ${miss.join(", ")}.`);
  return { id: "host", hostWord: "plugin", ...a, capabilities: { video: true, ...a.capabilities } };
}

// Storage keys the composer uses.
export const KEYS = {
  apiKey: "apiKey",
  draft: "draft",
  networks: "networks",
  socialSetId: "socialSetId",
  account: "account",
};
