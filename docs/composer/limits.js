// Media and text limits per network. THE ONE PLACE these numbers live.
// Source: the API docs' Media page (https://api.supabird.io/v1/docs/media, spec of 2026-12-05):
//   X up to 20 photos, GIFs and videos, at most one video (mixing ok); LinkedIn 20 images or 1 video, not both;
//   Threads 20 photos and videos, mixed; Bluesky 4 images or 1 video, not both; Instagram 1 to 10 photos and
//   videos, mixed, no GIFs; TikTok one video or photos, not both, no GIFs. Up to 20 files per post in all.
// What the API does when a network can't take the post: X selected and X's limit fails -> the whole call answers
// 422 media_not_supported (`blocking` below). Any other network is skipped (cross_post.skipped), the rest post.
// Text over a network's limit works the same way.

const MB = 1024 * 1024;

// A post or draft holds up to 20 files in all (uploads first, then URLs). Over that, the call answers 422 media_too_many.
export const MAX_FILES = 20;

// maxImageBytes / imageTypes: each network's own file rules (plans/2026-12-03-plugins/research-media-limits.md).
// SupaBird converts files for the networks, so the composer doesn't warn about them; a host that can make another
// version of a file (Figma re-exports a frame as JPG or smaller) uses them to pick the version most likely to fit.
export const NETWORK_LIMITS = {
  x: {
    label: "X", maxItems: 20, maxImages: 20, maxVideos: 1, mix: true, gif: true, mediaRequired: false, blocking: true,
    maxImageBytes: 5 * MB, imageTypes: ["image/jpeg", "image/png", "image/gif", "image/webp"], textLimit: 280,
  },
  linkedin: {
    label: "LinkedIn", maxItems: 20, maxImages: 20, maxVideos: 1, mix: false, gif: true, mediaRequired: false, blocking: false,
    maxImageBytes: null, imageTypes: ["image/jpeg", "image/png", "image/gif"], textLimit: 3000,
  },
  threads: {
    label: "Threads", maxItems: 20, maxImages: 20, maxVideos: 20, mix: true, gif: true, mediaRequired: false, blocking: false,
    maxImageBytes: 8 * MB, imageTypes: ["image/jpeg", "image/png"], textLimit: 500,
  },
  bluesky: {
    label: "Bluesky", maxItems: 20, maxImages: 4, maxVideos: 1, mix: false, gif: true, mediaRequired: false, blocking: false,
    maxImageBytes: 1 * MB, imageTypes: null, textLimit: 300,
  },
  instagram: {
    label: "Instagram", maxItems: 10, maxImages: 10, maxVideos: 10, mix: true, gif: false, mediaRequired: true, blocking: false,
    maxImageBytes: 8 * MB, imageTypes: ["image/jpeg"], textLimit: 2200,
  },
  tiktok: {
    // The docs give no photo count for TikTok: the 20-file cap of every post applies.
    label: "TikTok", maxItems: 20, maxImages: 20, maxVideos: 1, mix: false, gif: false, mediaRequired: true, blocking: false,
    maxImageBytes: 20 * MB, imageTypes: ["image/jpeg", "image/webp"], textLimit: 2200,
  },
};

// Networks the composer offers. TikTok needs the TikTok settings (privacy, music consent) on every post and schedule.
export const OFFERED_NETWORKS = ["x", "linkedin", "threads", "bluesky", "instagram", "tiktok"];

export const NETWORK_ORDER = ["x", "linkedin", "threads", "bluesky", "instagram", "tiktok"];

export function networkLabel(id) {
  return NETWORK_LIMITS[id]?.label ?? id;
}

// True when a problem on this network makes the API refuse the whole call (X), not just skip the network.
export const blocksSend = (network) => !!NETWORK_LIMITS[network]?.blocking;

// TikTok settings: privacy has no default (the API says to ask the user, never to choose for them).
export const TIKTOK_PRIVACY = [
  ["PUBLIC_TO_EVERYONE", "Everyone"],
  ["MUTUAL_FOLLOW_FRIENDS", "Friends"],
  ["FOLLOWER_OF_CREATOR", "Followers"],
  ["SELF_ONLY", "Only me"],
];
export const TIKTOK_COMMERCIAL = [
  ["none", "Not promotional"],
  ["your_brand", "Promotes my own brand"],
  ["branded_content", "Branded content (paid partnership)"],
];
export const TIKTOK_MUSIC_URL = "https://www.tiktok.com/legal/page/global/music-usage-confirmation/en";
export const TIKTOK_BRANDED_URL = "https://www.tiktok.com/legal/page/global/bc-policy/en";

function plural(n, one, many) {
  return `${n} ${n === 1 ? one : many}`;
}

export const isGif = (m) => m.type === "image/gif" || (!m.type && /\.gif(\?|#|$)/i.test(m.url ?? m.name ?? ""));

// The fix for a problem: X has to be fixed or turned off; any other network is skipped and the rest still post.
export function fix(lim, what) {
  if (lim.blocking) return `${what ? `${what} or turn` : "Turn"} ${lim.label} off.`;
  return what ? `${what}, or ${lim.label} will be skipped.` : `${lim.label} will be skipped.`;
}

// media: [{ kind: "image" | "video", size?: bytes, type?: mime, name?: string, url?: string }]
// Returns plain sentences that continue "<Network>: ...", empty when the media fits the network.
export function checkMedia(network, media) {
  const lim = NETWORK_LIMITS[network];
  if (!lim) return [];
  const images = media.filter((m) => m.kind === "image");
  const videos = media.filter((m) => m.kind === "video");
  const issues = [];

  if (lim.mediaRequired && media.length === 0) {
    issues.push(`needs a photo or video. ${fix(lim, "Add one")}`);
    return issues;
  }
  if (!lim.mix && images.length && videos.length) {
    issues.push(`can't mix images and a video. ${fix(lim, "Keep one kind")}`);
  }
  if (media.length > lim.maxItems) {
    const over = media.length - lim.maxItems;
    issues.push(`takes up to ${plural(lim.maxItems, "item", "items")}, you have ${media.length}. ${fix(lim, `Remove ${over}`)}`);
  } else {
    if (images.length > lim.maxImages) {
      issues.push(`takes up to ${plural(lim.maxImages, "image", "images")}, you have ${images.length}. ${fix(lim, `Remove ${images.length - lim.maxImages}`)}`);
    }
    if (videos.length > lim.maxVideos) {
      issues.push(`takes ${plural(lim.maxVideos, "video", "videos")}, you have ${videos.length}. ${fix(lim, `Remove ${videos.length - lim.maxVideos}`)}`);
    }
  }
  if (!lim.gif) {
    const gifs = images.filter(isGif).length;
    if (gifs) issues.push(`doesn't take GIFs. ${fix(lim, `Remove ${gifs === 1 ? "the GIF" : `the ${gifs} GIFs`}`)}`);
  }
  return issues;
}

// X counts every link as 23 characters, whatever its length.
const URL_RE = /https?:\/\/\S+/g;

export function textLength(text, network) {
  if (network === "x") return [...text.replace(URL_RE, "x".repeat(23))].length;
  return [...text].length;
}
