// SupaBird REST API client for every host (browser extension, Figma, Framer, Webflow).
// Key auth only: `Authorization: Bearer sb_live_...`. The key is read through getKey() on every call,
// so each host decides where it is stored. Nothing here logs or exposes the key.

export const DEFAULT_BASE = "https://api.supabird.io";
export const SITE_URL = "https://supabird.io";
export const APP_URL = "https://x.supabird.io";

export class ApiError extends Error {
  constructor({ status = 0, code = "error", message = "", retryAfter = null, body = null }) {
    super(message || code);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
    this.body = body;
  }
}

// Plain-language text for any error, to show in the UI.
export function friendlyError(err) {
  if (!(err instanceof ApiError)) return "Something went wrong. Try again.";
  if (err.status === 0) return "Can't reach SupaBird. Check your connection and try again.";
  if (err.status === 401) return "This key no longer works. Connect again with a new key.";
  if (err.status === 402) return "SupaBird Pro or trial needed.";
  if (err.status === 429) return err.retryAfter ? `Too many requests. Try again in ${err.retryAfter}s.` : "Too many requests. Try again in a minute.";
  if (err.code === "social_set_required") return "Choose which account to post as.";
  if (err.code === "no_free_slot") return "No free slot in the next 8 days. Pick a time instead.";
  // X can't take the files (the whole call is refused); `networks` says why.
  if (err.code === "media_not_supported") {
    const why = (err.body?.networks ?? []).map((n) => n?.message).filter(Boolean).join(" ");
    return `${why || "X can't take these files."} Change the media or turn X off.`;
  }
  if (err.code === "media_too_many") return "A post holds up to 20 photos and videos. Remove some and try again.";
  return err.message || "Something went wrong. Try again.";
}

const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function createApi({ getKey, baseUrl = DEFAULT_BASE, fetchImpl, sleep = defaultSleep, maxRetryWaitMs = 30000 }) {
  const doFetch = (...a) => (fetchImpl ?? globalThis.fetch)(...a);

  // retry: wait out one 429 and try again. Only for reads and deletes, never for a post request,
  // because the API can't detect a repeated request and a retry could publish twice.
  async function request(method, path, { query, body, key, retry = method === "GET" || method === "DELETE", _retried = false } = {}) {
    const k = key ?? (await getKey());
    if (!k) throw new ApiError({ status: 401, code: "missing_credentials", message: "No API key." });
    const url = new URL(baseUrl + path);
    for (const [name, value] of Object.entries(query ?? {})) {
      if (value !== undefined && value !== null && value !== "") url.searchParams.set(name, String(value));
    }
    const headers = { Authorization: `Bearer ${k}`, Accept: "application/json" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    let res;
    try {
      res = await doFetch(url.toString(), { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch {
      throw new ApiError({ status: 0, code: "network", message: "Can't reach SupaBird." });
    }
    let data = null;
    const text = await res.text();
    if (text) {
      try { data = JSON.parse(text); } catch { data = null; }
    }
    if (res.status === 429) {
      const retryAfter = Number(res.headers.get("Retry-After")) || null;
      if (retry && !_retried && retryAfter && retryAfter * 1000 <= maxRetryWaitMs) {
        await sleep(retryAfter * 1000);
        return request(method, path, { query, body, key: k, retry, _retried: true });
      }
      throw new ApiError({ status: 429, code: "rate_limited", message: data?.message ?? "Too many requests.", retryAfter, body: data });
    }
    if (!res.ok) {
      throw new ApiError({ status: res.status, code: data?.error ?? "error", message: data?.message ?? `Request failed (${res.status}).`, body: data });
    }
    return { status: res.status, data };
  }

  const get = async (path, query) => (await request("GET", path, { query })).data;

  // Length of a video in seconds from the MP4/MOV header (mvhd box), looked for in the first and last 512 KB.
  // The fallback for files the browser can't decode (HEVC .mov, or a browser without H.264); 0 when not found.
  async function mp4Duration(file) {
    try {
      const chunks = [file.slice(0, 524288), file.size > 1048576 ? file.slice(file.size - 524288) : null].filter(Boolean);
      for (const c of chunks) {
        const b = new Uint8Array(await c.arrayBuffer());
        const dv = new DataView(b.buffer);
        for (let i = 4; i + 32 < b.length; i++) {
          if (b[i] === 0x6d && b[i + 1] === 0x76 && b[i + 2] === 0x68 && b[i + 3] === 0x64) { // "mvhd"
            const v1 = b[i + 4] === 1;
            const timescale = dv.getUint32(i + (v1 ? 24 : 16));
            const dur = v1 ? Number(dv.getBigUint64(i + 28)) : dv.getUint32(i + 20);
            if (timescale && dur && dur < 0xffffffff) return Math.round((dur / timescale) * 100) / 100;
          }
        }
      }
    } catch { /* the header isn't readable: 0 */ }
    return 0;
  }

  // Length of a video in seconds, read from the file itself (the browser first, the MP4 header second); 0 when unreadable.
  async function videoDuration(file) {
    const fromBrowser = await new Promise((resolve) => {
      try {
        const v = document.createElement("video");
        const url = URL.createObjectURL(file);
        const done = (d) => { URL.revokeObjectURL(url); resolve(Number.isFinite(d) ? Math.round(d * 100) / 100 : 0); };
        v.preload = "metadata";
        // Recordings (MediaRecorder, screen capture) report Infinity until the end is reached: seek far past it to get the real length.
        v.onloadedmetadata = () => {
          if (v.duration === Infinity) { v.ontimeupdate = () => done(v.duration); v.currentTime = 1e101; } else done(v.duration);
        };
        v.onerror = () => done(0);
        setTimeout(() => done(0), 4000);
        v.src = url;
      } catch { resolve(0); }
    });
    return fromBrowser > 0 ? fromBrowser : mp4Duration(file);
  }

  // One upload: create it, send the files to its upload_url, wait until it's ready. Resolves to its id.
  // Images: one multipart POST to upload_url, field `images`. A video (checked against the live API 2026-12-06):
  // POST JSON {filename, mimeType, size, duration} to upload_url + "/video-url" (no key needed), PUT the bytes to the
  // returned `uploadUrl` (signed storage link), then one multipart POST to upload_url with a `video_r2_key` field
  // (the `r2_key` the /video-url answer gave).
  async function uploadGroup({ video, files }, onStatus) {
    const first = files[0];
    onStatus?.("creating");
    const created = (await request("POST", "/v1/media", {
      body: { type: video ? "video" : "image", filename: first.name, content_type: first.type },
      retry: false,
    })).data;
    if (!created?.id || !created?.upload_url) throw new ApiError({ status: 502, code: "upload_unavailable", message: "Couldn't start the upload. Try again." });
    const form = new FormData();
    const headers = { Accept: "application/json" };
    // Only send the key to SupaBird's own host, never to a third-party storage host.
    if (new URL(created.upload_url, baseUrl).origin === new URL(baseUrl).origin) headers.Authorization = `Bearer ${await getKey()}`;
    onStatus?.("uploading");
    let up;
    try {
      if (video) {
        const f = files[0];
        const slot = await doFetch(`${created.upload_url}/video-url`, {
          method: "POST",
          headers: { ...headers, "Content-Type": "application/json" },
          body: JSON.stringify({ filename: f.name, mimeType: f.type, size: f.size, duration: await videoDuration(f) }),
        });
        const slotData = await slot.json().catch(() => null);
        if (!slot.ok || !slotData?.uploadUrl || !slotData?.r2_key || slotData.multipart) {
          throw new ApiError({ status: slot.ok ? 422 : slot.status, code: "upload_failed", message: slotData?.multipart ? "This video is too large to upload from here. Use a smaller file." : /video length/i.test(slotData?.error ?? "") ? "SupaBird couldn't read this video. Try another file or format (MP4 or MOV)." : "The upload didn't go through. Try again." });
        }
        const put = await doFetch(slotData.uploadUrl, { method: slotData.method || "PUT", headers: slotData.headers ?? { "Content-Type": f.type }, body: f });
        if (!put.ok) throw new ApiError({ status: put.status, code: "upload_failed", message: "The upload didn't go through. Try again." });
        form.append("video_r2_key", slotData.r2_key);
      } else {
        for (const f of files) form.append("images", f, f.name);
      }
      up = await doFetch(created.upload_url, { method: "POST", headers, body: form });
    } catch (e) {
      if (e instanceof ApiError) throw e;
      throw new ApiError({ status: 0, code: "network", message: "Can't reach SupaBird." });
    }
    if (!up.ok) throw new ApiError({ status: up.status, code: "upload_failed", message: "The upload didn't go through. Try again." });
    for (let i = 0; i < 30; i++) {
      const m = await get(`/v1/media/${encodeURIComponent(created.id)}`);
      if (m.status === "ready") return created.id;
      if (m.status !== "pending" && m.status !== "uploading") break;
      await sleep(1000);
    }
    throw new ApiError({ status: 422, code: "upload_not_ready", message: "The upload isn't ready. Try again." });
  }

  const api = {
    request,

    // --- account ---
    // Connection test. Pass `key` to test a key before it is stored.
    me: async (key) => (await request("GET", "/v1/me", { key })).data,
    socialSets: () => get("/v1/social-sets"),
    socials: (socialSet) => get("/v1/socials", { social_set: socialSet }),

    // --- posts ---
    // Resolves to { kind: "done", post } (201) or { kind: "job", jobId } (202, poll with waitForJob).
    async createPost(body) {
      const { status, data } = await request("POST", "/v1/posts", { body, retry: false });
      if (status === 202 && data?.job_id) return { kind: "job", jobId: data.job_id };
      return { kind: "done", post: data };
    },
    getPost: (id) => get(`/v1/posts/${encodeURIComponent(id)}`),
    unschedule: async (id) => (await request("DELETE", `/v1/posts/${encodeURIComponent(id)}`)).data,
    scheduledPosts: (q = {}) => get("/v1/posts/scheduled", q),
    publishedPosts: (q = {}) => get("/v1/posts/published", q),

    // --- library ---
    drafts: (q = {}) => get("/v1/drafts", q),
    savedPosts: (q = {}) => get("/v1/saved-posts", q),

    // Save to drafts: POST /v1/drafts. The body is the post body without a time or TikTok settings
    // (text or thread, media_ids, media_urls, platform_texts, networks, social_set). Answers 201 with the draft;
    // its `warnings` list the chosen networks that couldn't take the files once it's scheduled.
    async saveDraft(body) {
      const { data } = await request("POST", "/v1/drafts", { body, retry: false });
      return data;
    },

    // Schedule a draft or saved post as it is: POST /v1/posts/{id}/schedule with one of scheduled_at, post_now,
    // next_slot, and optional networks, platform_texts, threads_topic_tag, tiktok. Same answers as createPost.
    async scheduleDraft(id, body) {
      const { status, data } = await request("POST", `/v1/posts/${encodeURIComponent(id)}/schedule`, { body, retry: false });
      if (status === 202 && data?.job_id) return { kind: "job", jobId: data.job_id };
      return { kind: "done", post: data };
    },

    // --- posting slots ---
    postingSlots: (q = {}) => get("/v1/posting-slots", q),

    // --- jobs ---
    getJob: (id) => get(`/v1/jobs/${encodeURIComponent(id)}`),

    // Polls a 202 job until it completes. Resolves to the job's result (for posts: the created post).
    async waitForJob(jobId, { intervalMs = 2000, timeoutMs = 120000, onTick } = {}) {
      const started = Date.now();
      for (;;) {
        const job = await api.getJob(jobId);
        if (job.status === "completed") return job.result ?? job;
        if (job.status === "failed") {
          const e = job.error;
          throw new ApiError({
            status: job.http_status ?? 422,
            code: (typeof e === "object" && e?.error) || "request_failed",
            message: (typeof e === "string" ? e : e?.message) || "The post could not be sent.",
            body: job,
          });
        }
        if (Date.now() - started > timeoutMs) throw new ApiError({ status: 0, code: "job_timeout", message: "Still working. Check Calendar or SupaBird before you try again." });
        onTick?.(job);
        await sleep(intervalMs);
      }
    },

    // Uploads files for a post and resolves to the upload ids to send as media_ids, in the files' order.
    // One upload (POST /v1/media) holds up to 20 images and videos but at most one video, and a post takes several
    // ids: so each run of images goes in one upload under multipart field `images`, and each video in its own upload.
    async uploadMedia(files, { onStatus } = {}) {
      const groups = [];
      for (const f of files) {
        const video = f.type.startsWith("video/");
        const last = groups.at(-1);
        if (!video && last && !last.video) last.files.push(f);
        else groups.push({ video, files: [f] });
      }
      const ids = [];
      for (const g of groups) ids.push(await uploadGroup(g, onStatus));
      return ids;
    },
  };
  return api;
}
