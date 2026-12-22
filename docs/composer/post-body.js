// Builds the request bodies for POST /v1/posts, POST /v1/drafts and POST /v1/posts/{id}/schedule, from the composer's state.

// state: { parts: string[], networks: string[], socialSetId?: string, mediaIds?: string[], mediaUrls?: string[],
//          tiktok?: { privacy: string, musicConsent: boolean, commercial?: string, aiGenerated?: boolean } }
// A draft has no time and no TikTok settings (POST /v1/drafts refuses both); they are chosen when it is scheduled.
export function buildDraftBody(state) {
  const parts = state.parts.map((p) => p.trim()).filter(Boolean);
  const body = {};
  if (parts.length > 1) body.thread = parts;
  else body.text = parts[0] ?? "";
  body.networks = state.networks;
  if (state.socialSetId) body.social_set = state.socialSetId;
  if (state.mediaIds?.length) body.media_ids = state.mediaIds;
  if (state.mediaUrls?.length) body.media_urls = state.mediaUrls;
  return body;
}

// The `tiktok` object for posting or scheduling. Only when TikTok is one of the networks.
export function tiktokBody(networks, t) {
  if (!networks.includes("tiktok") || !t) return undefined;
  const out = { privacy: t.privacy, music_consent: t.musicConsent === true };
  if (t.commercial) out.commercial = t.commercial;
  if (typeof t.aiGenerated === "boolean") out.ai_generated = t.aiGenerated;
  return out;
}

// timing: { mode: "now" } | { mode: "next_slot" } | { mode: "at", iso: string }
function addTiming(body, timing) {
  if (timing.mode === "now") body.post_now = true;
  else if (timing.mode === "at") body.scheduled_at = timing.iso;
  else body.next_slot = true;
  return body;
}

export function buildPostBody(state, timing) {
  const body = buildDraftBody(state);
  const tiktok = tiktokBody(state.networks, state.tiktok);
  if (tiktok) body.tiktok = tiktok;
  return addTiming(body, timing);
}

// Schedule a saved draft as it is. networks is optional (default: the ones saved with the draft).
// opts: { networks?: string[], tiktok?: {...} as above }. Without networks, tiktok is sent whenever it is given,
// since the draft's saved networks may include TikTok.
export function buildScheduleBody(opts, timing) {
  const body = {};
  if (opts.networks?.length) body.networks = opts.networks;
  const tiktok = tiktokBody(opts.networks?.length ? opts.networks : ["tiktok"], opts.tiktok);
  if (tiktok) body.tiktok = tiktok;
  return addTiming(body, timing);
}
