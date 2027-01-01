// ==UserScript==
// @name         Suno Instant Grabber
// @namespace    https://github.com/sentosango/browser-scripts
// @version      1.2.2
// @description  Save your Suno tracks in MP3 or M4A format.
// @author       sentosango (fork of rwhrsbh)
// @license      MIT
// @match        https://suno.com/*
// @match        https://www.suno.com/*
// @match        https://app.suno.ai/*
// @run-at       document-start
// @grant        GM_xmlhttpRequest
// @grant        GM.xmlHttpRequest
// @grant        GM_download
// @grant        unsafeWindow
// @connect      cloudfront.net
// @connect      suno.com
// @connect      suno.ai
// @connect      amazonaws.com
// @connect      audiopipe.suno.ai
// @connect      cdn1.suno.ai
// @connect      cdn.jsdelivr.net
// @noframes
// @downloadURL  https://raw.githubusercontent.com/sentosango/browser-scripts/main/suno-instant-grabber.user.js
// @updateURL    https://raw.githubusercontent.com/sentosango/browser-scripts/main/suno-instant-grabber.user.js
// ==/UserScript==

(function () {
  'use strict';

  /* ------------------------------------------------------------------ *
   * State
   * ------------------------------------------------------------------ */

  const AUDIO_RE = /\.(?:m4a|mp3|webm|ogg|opus)(?:\?|#|$)/i;
  // The player uses a bundled 100 ms silent file to unlock audio; never treat it
  // as a track.
  const SILENT_RE = /(?:^|[\/_-])sil(?:ence)?[-_.]?\d*\.(?:mp3|m4a|wav|ogg)(?:[?#]|$)/i;
  const UUID_RE = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;

  /** url -> { url, id, title, el, state } */
  const tracks = new Map();
  /** clip id -> title, harvested from API JSON responses */
  const titles = new Map();
  /** clip id -> cover art URL, harvested from API JSON responses */
  const images = new Map();
  /** clip id -> best media URL seen on the wire */
  const mediaUrls = new Map();
  /** clip id -> { keyBytes, counter } unwrapped playback license */
  const licenses = new Map();
  const pendingLicenses = new Map();
  const textEncoder = new TextEncoder();
  // Local security guard: do not send credentials outside Suno's HTTPS domain.
  function isTrustedSunoOrigin(value) {
    if (!value) return false;
    try {
      const u = new URL(value, location.href);
      return u.protocol === 'https:' &&
        (u.hostname === 'suno.com' || u.hostname.endsWith('.suno.com')) &&
        !u.username && !u.password;
    } catch { return false; }
  }

  let rightsUrl = 'https://suno.com/a/api/mango/rights';
  let authToken = '';
  let guestToken = '';

  let currentTrack = null;
  let pendingMeta = null;
  let lastMediaUrl = '';
  let lastMediaAt = 0;
  let suppressedUrl = '';

  let rootEl = null;
  let panelEl = null;
  let listEl = null;
  let badgeEl = null;
  let panelOpen = false;
  let prefFormat = (() => {
    try {
      return localStorage.getItem('smd-format') === 'mp3' ? 'mp3' : 'm4a';
    } catch {
      return 'm4a';
    }
  })();

  /* ------------------------------------------------------------------ *
   * Helpers
   * ------------------------------------------------------------------ */

  const clipId = (url) => {
    const m = String(url).match(UUID_RE);
    return m ? m[1].toLowerCase() : null;
  };

  const absolute = (url) => {
    try {
      return new URL(url, location.href).href;
    } catch {
      return String(url);
    }
  };

  const normalizeId = (value) => {
    const s = typeof value === 'string' ? value.trim().toLowerCase() : '';
    return UUID_RE.test(s) ? s : null;
  };

  // Remember the real, signed stream URL the player uses for a clip. The old
  // public cdn1.suno.ai/<id>.m4a path is now 403, so this is the only reliable
  // source of decryptable bytes.
  function registerMedia(id, rawUrl, fresh = false) {
    const cid = normalizeId(id);
    if (!cid) return;
    const url = absolute(rawUrl);
    if (SILENT_RE.test(url) || !AUDIO_RE.test(url)) return;
    if (fresh || !mediaUrls.has(cid)) mediaUrls.set(cid, url);
  }

  // Prefer the most recent signed URL seen on the wire (it cannot be stale).
  function urlForClip(id) {
    if (!id) return '';
    if (lastMediaUrl && clipId(lastMediaUrl) === id && Date.now() - lastMediaAt < 60000) {
      return lastMediaUrl;
    }
    return mediaUrls.get(id) || '';
  }

  const sanitize = (name) =>
    String(name)
      .replace(/[\\/:*?"<>|\x00-\x1f]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120) || 'suno-track';

  const fmtBytes = (n) => {
    if (!n && n !== 0) return '';
    const u = ['B', 'KB', 'MB', 'GB'];
    let i = 0;
    while (n >= 1024 && i < u.length - 1) {
      n /= 1024;
      i++;
    }
    return `${n.toFixed(i === 0 ? 0 : 1)} ${u[i]}`;
  };

  // Cross-origin capable GET. Falls back to plain fetch if the userscript
  // manager did not grant GM_xmlhttpRequest.
  const gmGet = (typeof GM_xmlhttpRequest === 'function')
    ? GM_xmlhttpRequest
    : (typeof GM !== 'undefined' && GM && typeof GM.xmlHttpRequest === 'function')
      ? GM.xmlHttpRequest.bind(GM)
      : null;

  /* ------------------------------------------------------------------ *
   * Title harvesting from Suno API JSON
   * ------------------------------------------------------------------ */

  function harvestTitles(node, depth = 0) {
    if (!node || depth > 6) return;
    if (Array.isArray(node)) {
      for (const v of node) harvestTitles(v, depth + 1);
      return;
    }
    if (typeof node !== 'object') return;

    const id = typeof node.id === 'string' ? node.id.toLowerCase() : null;
    if (id && UUID_RE.test(id)) {
      if (typeof node.title === 'string' && node.title.trim()) titles.set(id, node.title.trim());

      // Cover art sits either on the clip or under metadata.
      const metaNode = node.metadata && typeof node.metadata === 'object' ? node.metadata : null;
      for (const source of [node, metaNode]) {
        if (!source) continue;
        for (const key of ['image_url', 'imageUrl', 'image_large_url', 'cover_url', 'coverUrl', 'artwork_url', 'artworkUrl']) {
          const img = source[key];
          if (typeof img === 'string' && /^(https?:|\/)/i.test(img)) {
            images.set(id, absolute(img));
            break;
          }
        }
      }

      // Refresh the visible track when metadata for its clip arrives later.
      for (const t of tracks.values()) {
        if (t.id !== id) continue;
        const freshTitle = titles.get(id);
        if (freshTitle && !t.titleFromApi) {
          t.title = freshTitle;
          t.titleFromApi = true;
        }
        if (!t.image && images.has(id)) t.image = images.get(id);
        renderTrack(t);
      }
    }
    // Remember media URLs without listing every clip from the feed.
    for (const key of ['audio_url', 'audioUrl', 'stream_audio_url', 'source_audio_url']) {
      const v = node[key];
      if (typeof v === 'string' && AUDIO_RE.test(v)) registerMedia(id || clipId(v), v);
    }
    if (Array.isArray(node.media_urls)) {
      for (const item of node.media_urls) {
        if (item && typeof item.url === 'string' && AUDIO_RE.test(item.url)) {
          registerMedia(id || clipId(item.url), item.url);
        }
      }
    }
    for (const k in node) {
      const v = node[k];
      if (v && typeof v === 'object') harvestTitles(v, depth + 1);
    }
  }

  function titleFor(url) {
    const id = clipId(url);
    if (id && titles.has(id)) return titles.get(id);
    if (id) {
      // Try to read the title straight off the DOM (song links carry the id)
      const a = document.querySelector(`a[href*="${id}"]`);
      if (a) {
        const txt = (a.getAttribute('title') || a.textContent || '').trim();
        if (txt) return txt;
      }
    }
    return id ? `suno-${id.slice(0, 8)}` : 'suno-track';
  }

  function imageFor(url) {
    const id = clipId(url);
    if (id && images.has(id)) return images.get(id);
    if (id) {
      const a = document.querySelector(`a[href*="${id}"]`);
      const box = a && (a.closest('div') || a.parentElement);
      const img = box && box.querySelector('img');
      if (img && img.currentSrc) return img.currentSrc;
      if (img && img.src) return img.src;
    }
    return '';
  }

  function pageClipId() {
    const m = location.pathname.match(/\/song\/([0-9a-f-]{36})/i);
    return m ? m[1].toLowerCase() : null;
  }

  function clipIdForTitle(title) {
    const norm = (s) => String(s).replace(/\s+/g, ' ').trim().toLowerCase();
    const wanted = norm(title);
    if (!wanted) return null;

    const matches = [];
    for (const [id, name] of titles) {
      if (norm(name) === wanted) matches.push(id);
    }
    if (!matches.length) return null;
    if (matches.length === 1) return matches[0];

    // Duplicate titles are common; resolve with the freshest hint we have.
    const recent = lastMediaUrl && Date.now() - lastMediaAt < 60000 ? clipId(lastMediaUrl) : null;
    if (recent && matches.includes(recent)) return recent;
    const onPage = pageClipId();
    if (onPage && matches.includes(onPage)) return onPage;
    return null;
  }

  /* ------------------------------------------------------------------ *
   * Track registry / current-track selection
   * ------------------------------------------------------------------ */

  function addTrack(rawUrl) {
    const url = absolute(rawUrl);
    if (SILENT_RE.test(url) || !AUDIO_RE.test(url)) return null;
    if (tracks.has(url)) return tracks.get(url);
    const existingId = clipId(url);
    // Do not present incomplete placeholder records from a restored player.
    if (!existingId) return null;
    if (existingId) {
      for (const known of tracks.values()) {
        if (known.id === existingId) {
          known.url = url;
          return known;
        }
      }
    }

    const t = {
      url,
      id: existingId,
      title: titleFor(url),
      image: imageFor(url),
      state: 'idle', // idle | downloading | done | error
      loaded: 0,
      total: 0,
      el: null,
    };
    tracks.set(url, t);
    return t;
  }

  function applyMeta(t, meta) {
    if (!t || !meta) return;
    if (meta.title) {
      t.title = meta.title;
      t.titleFromApi = true;
    }
    if (meta.cover) t.image = meta.cover;
  }

  function readMediaMeta() {
    try {
      const md = W.navigator && W.navigator.mediaSession && W.navigator.mediaSession.metadata;
      if (!md) return null;
      const artwork = Array.isArray(md.artwork) ? md.artwork : [];
      const last = artwork[artwork.length - 1];
      return {
        title: String(md.title || '').trim(),
        cover: last && last.src ? String(last.src) : '',
      };
    } catch {
      return null;
    }
  }

  function setCurrent(rawUrl, meta) {
    const url = absolute(rawUrl);
    if (suppressedUrl && url === suppressedUrl) return;
    const t = addTrack(url);
    if (!t) return;

    const changed = currentTrack !== t;
    currentTrack = t;
    applyMeta(t, meta || readMediaMeta() || pendingMeta);

    // Keep a running list of everything played so older grabs stay available.
    if (!t.el || !t.el.isConnected) {
      t.el = null;
      renderTrack(t);
    }
    if (listEl && t.el && t.el.parentNode === listEl) listEl.prepend(t.el);
    renderTrack(t);
    updateBadge();
    flashButton();

    // Panel stays in whatever state user left it; don't force open on new track.
  }

  function syncFromMeta() {
    const meta = readMediaMeta();
    if (!meta || !meta.title) return;
    pendingMeta = meta;

    const metaId = clipIdForTitle(meta.title);
    if (metaId) {
      const metaUrl = urlForClip(metaId);
      if (metaUrl && metaUrl !== suppressedUrl) suppressedUrl = '';
      if (metaUrl && (!currentTrack || currentTrack.id !== metaId)) {
        setCurrent(metaUrl, meta);
        return;
      }
    }

    if (currentTrack) {
      applyMeta(currentTrack, meta);
      renderTrack(currentTrack);
      return;
    }

    const fallback = lastMediaUrl && Date.now() - lastMediaAt < 60000 ? lastMediaUrl : '';
    if (fallback) setCurrent(fallback, meta);
  }

  /* ------------------------------------------------------------------ *
   * Interception: fetch / XHR / PerformanceObserver / <audio>
   * ------------------------------------------------------------------ */

  // With @grant active the script runs in a sandbox whose `window` is a proxy:
  // patching it leaves the page's own fetch/XHR untouched. Patch the real page
  // window when the manager exposes it.
  const W = (typeof unsafeWindow !== 'undefined' && unsafeWindow) || window;

  /* ------------------------------------------------------------------ *
   * Playback license (AES-GCM unwrap -> AES-CTR content decryption)
   *
   * Suno now serves the progressive M4A encrypted. The player POSTs
   * /api/mango/rights and gets { key, iv } wrapped with
   * AES-256-GCM using SHA-256(current JWT) as the key and the clip id as
   * AAD. Unwrapped key = AES content key, unwrapped iv = 128-bit counter.
   * ------------------------------------------------------------------ */

  const subtle = () => (W.crypto && W.crypto.subtle) || (typeof crypto !== 'undefined' && crypto.subtle);

  function getHeader(headers, name) {
    const wanted = String(name).toLowerCase();
    if (!headers) return '';
    try {
      if (typeof headers.get === 'function') return String(headers.get(name) || '');
      if (Array.isArray(headers)) {
        for (const pair of headers) {
          if (pair && String(pair[0]).toLowerCase() === wanted) return String(pair[1] == null ? '' : pair[1]);
        }
      } else if (typeof headers === 'object') {
        for (const k in headers) {
          if (String(k).toLowerCase() === wanted) return String(headers[k] == null ? '' : headers[k]);
        }
      }
    } catch { /* ignore */ }
    return '';
  }

  function captureAuth(input, init) {
    try {
      const headers = init && init.headers !== undefined
        ? init.headers
        : (input && typeof input === 'object' ? input.headers : undefined);
      const m = getHeader(headers, 'authorization').match(/^Bearer\s+(.+)$/i);
      if (m) authToken = m[1].trim();
    } catch { /* ignore */ }
  }

  const b64Bytes = (value) => {
    const bin = atob(String(value).replace(/\s+/g, ''));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  };

  async function unwrapField(value, id, userKey) {
    const wrapped = b64Bytes(value);
    if (wrapped.length < 12 + 16 + 1) throw new Error('bad wrapped license field');
    const key = await subtle().importKey('raw', userKey, 'AES-GCM', false, ['decrypt']);
    const plain = await subtle().decrypt(
      { name: 'AES-GCM', iv: wrapped.subarray(0, 12), additionalData: textEncoder.encode(id) },
      key,
      wrapped.subarray(12),
    );
    return new Uint8Array(plain);
  }

  async function storeLicense(data, token, id) {
    const cid = normalizeId(data && data.content_id) || id;
    if (cid !== id) throw new Error('license does not match clip');
    const material = typeof token === 'string' && token ? token : (data && data.glt);
    if (!material) throw new Error('license has no user key material');
    const userKey = new Uint8Array(await subtle().digest('SHA-256', textEncoder.encode(material)));
    const [keyBytes, counter] = await Promise.all([
      unwrapField(data.key, id, userKey),
      unwrapField(data.iv, id, userKey),
    ]);
    if (![16, 24, 32].includes(keyBytes.length) || counter.length !== 16) {
      throw new Error('unsupported license key or counter');
    }
    licenses.set(id, { keyBytes, counter });
    for (const t of tracks.values()) if (t.id === id) renderTrack(t);
  }

  async function consumeLicense(payload, infoPromise) {
    try {
      const info = await infoPromise;
      if (!info) return;
      const data = (payload && payload.data) || payload;
      if (!data || !data.key || !data.iv) return;
      if (!info.token && typeof data.glt === 'string') guestToken = data.glt;
      await storeLicense(data, info.token || data.glt, info.id);
    } catch { /* the download path will report it */ }
  }

  // Read the rights request without consuming the page's own body.
  async function readRightsRequest(input, init) {
    const headers = init && init.headers !== undefined
      ? init.headers
      : (input && typeof input === 'object' ? input.headers : undefined);
    let body = init && init.body;
    if (body === undefined && input && typeof input === 'object' && typeof input.clone === 'function') {
      try { body = await input.clone().text(); } catch { return null; }
    }
    if (typeof body !== 'string') return null;
    let parsed;
    try { parsed = JSON.parse(body); } catch { return null; }
    const params = parsed && parsed.content_params;
    const id = normalizeId(params && params.content_id);
    if (!id) return null;
    return { id, token: getHeader(headers, 'authorization').replace(/^Bearer\s+/i, '').trim() };
  }

  function postJson(url, headers, body) {
    const req = origFetch || fetch;
    return req.call(W, url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      credentials: 'omit',
      mode: 'cors',
      cache: 'no-store',
    }).then(async (res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    });
  }

  function gmPostJson(url, headers, body) {
    if (!isTrustedSunoOrigin(url)) return Promise.reject(new Error('Blocked authorization request outside Suno'));
    return new Promise((resolve, reject) => {
      const viaGm = () => {
        if (!gmGet) { reject(new Error('network error')); return; }
        gmGet({
          method: 'POST',
          url,
          headers,
          data: JSON.stringify(body),
          responseType: 'json',
          onload: (res) => {
            if (res.status >= 200 && res.status < 300) resolve(res.response);
            else reject(new Error(`HTTP ${res.status}`));
          },
          onerror: (e) => reject(new Error((e && e.error) || 'network error')),
          ontimeout: () => reject(new Error('timeout')),
        });
      };
      postJson(url, headers, body).then(resolve, viaGm);
    });
  }

  async function requestLicense(id) {
    if (!authToken && !guestToken) throw new Error('no playback authorization yet — press Play once');
    const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
    if (authToken) headers.Authorization = `Bearer ${authToken}`;
    const payload = await gmPostJson(rightsUrl, headers, {
      content_params: { content_id: id, content_type: 'clip' },
    });
    let parsed = payload;
    if (typeof parsed === 'string') {
      try { parsed = JSON.parse(parsed); } catch { /* keep as-is */ }
    }
    const data = (parsed && parsed.data) || parsed;
    if (!data || !data.key || !data.iv) throw new Error('license response has no key');
    const token = authToken || data.glt || guestToken;
    if (!authToken && typeof data.glt === 'string') guestToken = data.glt;
    await storeLicense(data, token, id);
    return licenses.get(id);
  }

  function getLicense(id) {
    if (licenses.has(id)) return Promise.resolve(licenses.get(id));
    let pending = pendingLicenses.get(id);
    if (!pending) {
      pending = requestLicense(id);
      pendingLicenses.set(id, pending);
      pending.then(
        () => pendingLicenses.delete(id),
        () => pendingLicenses.delete(id),
      );
    }
    return pending;
  }

  /* ------------------------------------------------------------------ *
   * Interception
   * ------------------------------------------------------------------ */

  // Register media found on the wire, but do not list it until it is actually
  // played. The feed contains dozens of clips; the panel should show one.
  function noteMedia(url) {
    if (!url || SILENT_RE.test(url) || !AUDIO_RE.test(url)) return;
    const abs = absolute(url);
    lastMediaUrl = abs;
    lastMediaAt = Date.now();
    registerMedia(clipId(abs), abs, true);
  }

  function playbackUrl() {
    const meta = readMediaMeta();
    const metaId = meta && meta.title ? clipIdForTitle(meta.title) : null;
    if (metaId) {
      const known = urlForClip(metaId);
      if (known) return { url: known, meta };
    }

    const el = document.querySelector('audio, video');
    const src = el && (el.currentSrc || el.src);
    if (src && AUDIO_RE.test(src)) return { url: src, meta };

    if (lastMediaUrl && Date.now() - lastMediaAt < 60000) return { url: lastMediaUrl, meta };
    return null;
  }

  function setCurrentFromPlayback() {
    const found = playbackUrl();
    if (found) setCurrent(found.url, found.meta);
    else syncFromMeta();
  }

  const origFetch = W.fetch;
  if (typeof origFetch === 'function') {
    W.fetch = function (input, init) {
      let url = null;
      try {
        const raw = typeof input === 'string' || (typeof URL !== 'undefined' && input instanceof URL)
          ? String(input)
          : (input && input.url) || '';
        if (raw) url = new URL(raw, location.href);
      } catch { /* ignore */ }

      if (url && isTrustedSunoOrigin(url)) captureAuth(input, init);

      let infoPromise = null;
      if (url && isTrustedSunoOrigin(url) && /\/api\/mango\/rights\/?$/i.test(url.pathname)) {
        rightsUrl = url.origin + url.pathname.replace(/\/+$/, '');
        infoPromise = readRightsRequest(input, init).catch(() => null);
      }

      if (url) noteMedia(url.href);

      const result = origFetch.apply(this, arguments);

      if (infoPromise) {
        result.then((res) => {
          try {
            const copy = res.clone();
            copy.json().then((payload) => consumeLicense(payload, infoPromise)).catch(() => {});
          } catch { /* ignore */ }
        }).catch(() => {});
      }

      return result.then((res) => {
        try {
          if (res && res.url) noteMedia(res.url);
          const ct = res && res.headers && res.headers.get('content-type');
          if (res && res.ok && ct && ct.includes('json')) {
            res.clone().json().then(harvestTitles).catch(() => {});
          }
        } catch { /* ignore */ }
        return res;
      });
    };
  }

  const XHR = W.XMLHttpRequest.prototype;
  const origOpen = XHR.open;
  const origSend = XHR.send;
  const origSetHeader = XHR.setRequestHeader;
  XHR.setRequestHeader = function (name, value) {
    try {
      const m = String(name).match(/^authorization$/i) && String(value).match(/^Bearer\s+(.+)$/i);
      if (m && isTrustedSunoOrigin(this.__sunoUrl)) authToken = m[1].trim();
    } catch { /* ignore */ }
    return origSetHeader.apply(this, arguments);
  };
  XHR.open = function (method, url) {
    this.__sunoUrl = url;
    noteMedia(String(url));
    return origOpen.apply(this, arguments);
  };
  XHR.send = function (body) {
    this.__sunoBody = body;
    this.addEventListener('load', () => {
      try {
        const u = this.responseURL || this.__sunoUrl || '';
        noteMedia(u);
        const ct = this.getResponseHeader('content-type') || '';
        if (ct.includes('json') && typeof this.responseText === 'string' && this.responseText.length < 4e6) {
          const parsed = JSON.parse(this.responseText);
          harvestTitles(parsed);
          if (/\/api\/mango\/rights\/?$/i.test(String(u).split('?')[0])) {
            let req = null;
            try { req = JSON.parse(String(this.__sunoBody)); } catch { /* ignore */ }
            const id = normalizeId(req && req.content_params && req.content_params.content_id);
            if (id) consumeLicense(parsed, Promise.resolve({ id, token: authToken }));
          }
        }
      } catch { /* ignore */ }
    });
    return origSend.apply(this, arguments);
  };

  // Catches every network resource the page pulls, including <audio src>,
  // preloads and requests made before this script hooked fetch/XHR.
  try {
    const po = new PerformanceObserver((list) => {
      for (const e of list.getEntries()) noteMedia(e.name);
    });
    po.observe({ type: 'resource', buffered: true });
  } catch { /* ignore */ }

  // Direct <audio>/<video> src assignment (does not always hit the observer
  // synchronously, and covers currentSrc after a source switch).
  function scanMedia() {
    for (const el of document.querySelectorAll('audio, video, source')) {
      for (const u of [el.currentSrc, el.src, el.getAttribute && el.getAttribute('src')]) {
        noteMedia(u);
      }
    }
  }

  // `src` is defined on HTMLMediaElement.prototype, not on the Audio/Video
  // subclasses, so patch it there — that covers both element types at once.
  const mediaProto = W.HTMLMediaElement && W.HTMLMediaElement.prototype;
  const srcDesc = mediaProto && Object.getOwnPropertyDescriptor(mediaProto, 'src');
  if (srcDesc && srcDesc.set) {
    try {
      Object.defineProperty(mediaProto, 'src', {
        configurable: true,
        enumerable: srcDesc.enumerable,
        get() { return srcDesc.get.call(this); },
        set(v) {
          noteMedia(v && String(v));
          if (this.isConnected) setCurrentFromPlayback();
          return srcDesc.set.call(this, v);
        },
      });
    } catch { /* ignore */ }
  }

  // Frameworks often write the attribute instead of the property. Suno (or an
  // extension) can lock this down, so never let a failed patch abort setup.
  try {
    const grid = W.Element && W.Element.prototype;
    const origSetAttr = grid && grid.setAttribute;
    if (typeof origSetAttr === 'function') {
      Object.defineProperty(grid, 'setAttribute', {
        configurable: true,
        writable: true,
        value: function (name, value) {
          if (value && /^(src|href)$/i.test(String(name))) noteMedia(String(value));
          return origSetAttr.apply(this, arguments);
        },
      });
    }
  } catch { /* attribute writes are only a fallback signal */ }

  // The player swaps tracks by starting a new media element or new source.
  function onPlayback() {
    setCurrentFromPlayback();
  }
  document.addEventListener('play', onPlayback, true);
  document.addEventListener('playing', onPlayback, true);

  // MediaSession carries the exact title and cover art the player shows and
  // updates them the moment a track is selected.
  try {
    const MS = W.MediaSession && W.MediaSession.prototype;
    const metaDesc = MS && Object.getOwnPropertyDescriptor(MS, 'metadata');
    if (metaDesc && metaDesc.set) {
      Object.defineProperty(MS, 'metadata', {
        configurable: true,
        enumerable: metaDesc.enumerable,
        get() { return metaDesc.get.call(this); },
        set(v) {
          const result = metaDesc.set.call(this, v);
          setTimeout(syncFromMeta, 0);
          return result;
        },
      });
    }
  } catch { /* ignore */ }

  /* ------------------------------------------------------------------ *
   * Download
   * ------------------------------------------------------------------ */

  function saveBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      a.remove();
      URL.revokeObjectURL(url);
    }, 60000);
  }

  // The signed CloudFront URL the player streams from is the only reliable
  // source. cdn1.suno.ai/<id> now answers 403, so keep it as a last resort.
  function sources(t) {
    const list = [];
    const seen = new Set();
    const add = (url, ext) => {
      if (!url) return;
      const key = String(url);
      if (seen.has(key)) return;
      seen.add(key);
      list.push({ url: key, ext: ext || 'm4a' });
    };

    add(t.url, 'm4a');
    if (t.id) add(mediaUrls.get(t.id), 'm4a');
    if (t.id) {
      const fmt = prefFormat === 'mp3' ? ['mp3', 'm4a'] : ['m4a', 'mp3'];
      for (const ext of fmt) add(`https://cdn1.suno.ai/${t.id}.${ext}`, ext);
    }
    return list;
  }

  // Identify a real audio container. A real MP4 carries `ftyp` at offset 4,
  // MP3 starts with ID3 or a frame sync, etc. null means ciphertext.
  function sniff(buffer) {
    if (!buffer || buffer.byteLength < 16) return null;
    const head = new Uint8Array(buffer, 0, Math.min(16, buffer.byteLength));
    const ascii = (o, s) => String.fromCharCode(...head.slice(o, o + s.length)) === s;
    if (ascii(4, 'ftyp') || ascii(4, 'styp')) return 'm4a'; // MP4 / fragmented MP4
    if (ascii(0, 'ID3')) return 'mp3';                      // MP3 with tag
    if (head[0] === 0xff && (head[1] & 0xe0) === 0xe0) return 'mp3'; // MPEG frame sync
    if (ascii(0, 'OggS')) return 'ogg';
    if (ascii(0, 'RIFF')) return 'wav';
    if (ascii(0, 'fLaC')) return 'flac';
    if (head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) return 'webm';
    return null;
  }

  // Page-context fetch, exactly like the player's own request. Used as a
  // fallback when GM_xmlhttpRequest is missing or rejected by the CDN.
  function pageFetchBuffer(url, onProgress) {
    const req = origFetch || fetch;
    return req.call(W, url, { credentials: 'omit', mode: 'cors', cache: 'no-store' })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const total = Number(res.headers.get('content-length')) || 0;
        if (!res.body || !res.body.getReader) {
          const ab = await res.arrayBuffer();
          onProgress({ loaded: ab.byteLength, total: ab.byteLength || total });
          return ab;
        }
        const reader = res.body.getReader();
        const chunks = [];
        let loaded = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          chunks.push(value);
          loaded += value.length;
          onProgress({ loaded, total });
        }
        const out = new Uint8Array(loaded);
        let offset = 0;
        for (const chunk of chunks) {
          out.set(chunk, offset);
          offset += chunk.length;
        }
        return out.buffer;
      });
  }

  function fetchBuffer(url, onProgress) {
    return new Promise((resolve, reject) => {
      const viaGm = () => {
        if (!gmGet) { reject(new Error('network error')); return; }
        gmGet({
          method: 'GET',
          url,
          responseType: 'arraybuffer',
          headers: { Accept: 'audio/mp4,audio/mpeg,audio/*;q=0.9,*/*;q=0.8' },
          onprogress: (e) => onProgress({ loaded: e.loaded || 0, total: e.total || e.totalSize || 0 }),
          onload: (res) => {
            if (res.status < 200 || res.status >= 300) {
              reject(new Error(`HTTP ${res.status}`));
              return;
            }
            const r = res.response;
            if (r instanceof ArrayBuffer) resolve(r);
            else if (r && r.buffer instanceof ArrayBuffer) resolve(r.buffer);
            else if (r && typeof r.arrayBuffer === 'function') r.arrayBuffer().then(resolve, reject);
            else reject(new Error('unexpected response'));
          },
          onerror: (e) => reject(new Error((e && e.error) || 'network error')),
          ontimeout: () => reject(new Error('timeout')),
        });
      };

      // The player's own request sends the Referer CloudFront expects.
      pageFetchBuffer(url, onProgress).then(resolve, viaGm);
    });
  }

  async function decryptBuffer(buffer, id) {
    const license = await getLicense(id);
    const key = await subtle().importKey('raw', license.keyBytes, 'AES-CTR', false, ['decrypt']);
    return subtle().decrypt(
      { name: 'AES-CTR', counter: license.counter, length: 128 },
      key,
      buffer,
    );
  }

  let lamePromise = null;

  function loadLame() {
    if (lamePromise) return lamePromise;
    const url = 'https://cdn.jsdelivr.net/npm/lamejs@1.2.1/lame.min.js';
    const viaPage = () => (origFetch || fetch).call(W, url, { cache: 'force-cache' }).then((res) => {
      if (!res.ok) throw new Error(`encoder HTTP ${res.status}`);
      return res.text();
    });
    const viaGm = () => new Promise((resolve, reject) => {
      if (!gmGet) { reject(new Error('MP3 encoder unavailable')); return; }
      gmGet({
        method: 'GET',
        url,
        onload: (r) => (r.status >= 200 && r.status < 300 ? resolve(r.responseText) : reject(new Error(`HTTP ${r.status}`))),
        onerror: (e) => reject(new Error((e && e.error) || 'network error')),
        ontimeout: () => reject(new Error('timeout')),
      });
    });
    lamePromise = viaPage().catch(viaGm).then((src) => {
      const factory = new Function(`${src}\nreturn typeof lamejs !== 'undefined' ? lamejs : null;`);
      const lib = factory();
      if (!lib || !lib.Mp3Encoder) throw new Error('MP3 encoder unavailable');
      return lib;
    });
    lamePromise.catch(() => { lamePromise = null; });
    return lamePromise;
  }

  async function encodeMp3(buffer) {
    const AC = W.AudioContext || W.webkitAudioContext;
    if (!AC) throw new Error('MP3 conversion needs Web Audio');
    const ctx = new AC();
    let decoded;
    try {
      decoded = await new Promise((resolve, reject) => {
        const maybe = ctx.decodeAudioData(buffer.slice(0), resolve, reject);
        if (maybe && typeof maybe.then === 'function') maybe.then(resolve, reject);
      });
    } finally {
      try { ctx.close(); } catch { /* ignore */ }
    }
    if (!decoded) throw new Error('could not decode audio');

    const lib = await loadLame();
    const channels = Math.min(2, decoded.numberOfChannels || 1);
    const left = decoded.getChannelData(0);
    const right = channels > 1 ? decoded.getChannelData(1) : left;
    const toPcm = (data) => {
      const out = new Int16Array(data.length);
      for (let i = 0; i < data.length; i++) {
        const s = Math.max(-1, Math.min(1, data[i]));
        out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
      }
      return out;
    };
    const l = toPcm(left);
    const r = toPcm(right);
    const encoder = new lib.Mp3Encoder(channels, decoded.sampleRate, 192);
    const parts = [];
    const block = 1152;
    for (let i = 0; i < l.length; i += block) {
      const chunk = channels > 1
        ? encoder.encodeBuffer(l.subarray(i, i + block), r.subarray(i, i + block))
        : encoder.encodeBuffer(l.subarray(i, i + block));
      if (chunk.length) parts.push(new Uint8Array(chunk));
    }
    const tail = encoder.flush();
    if (tail.length) parts.push(new Uint8Array(tail));
    return new Blob(parts, { type: 'audio/mpeg' });
  }

  async function download(t) {
    if (t.state === 'downloading') return;
    t.state = 'downloading';
    t.loaded = 0;
    t.total = 0;
    t.converting = false;
    t.warn = '';
    renderTrack(t);

    const onProgress = (e) => {
      t.loaded = e.loaded || 0;
      t.total = e.total || e.totalSize || 0;
      renderTrack(t);
    };

    let lastErr = 'no source';
    for (const src of sources(t)) {
      try {
        const buffer = await fetchBuffer(src.url, onProgress);
        if (!buffer || !buffer.byteLength) { lastErr = 'empty response'; continue; }

        let ext = sniff(buffer);
        let out = buffer;
        if (!ext) {
          // Ciphertext: unwrap the playback license and decrypt with AES-CTR.
          const id = t.id || clipId(src.url);
          if (!id) { lastErr = 'encrypted stream (no clip id)'; continue; }
          t.error = 'decrypting…';
          renderTrack(t);
          try {
            out = await decryptBuffer(buffer, id);
          } catch (e) {
            lastErr = `decrypt failed: ${(e && e.message) || e}`;
            continue;
          }
          ext = sniff(out);
          if (!ext) { lastErr = 'decrypted data is not audio'; continue; }
        }

        const mime = ext === 'mp3' ? 'audio/mpeg'
          : ext === 'webm' ? 'audio/webm'
            : ext === 'ogg' ? 'audio/ogg'
              : ext === 'wav' ? 'audio/wav'
                : ext === 'flac' ? 'audio/flac'
                  : 'audio/mp4';

        let blob;
        let outExt = ext;
        if (prefFormat === 'mp3' && ext !== 'mp3') {
          t.converting = true;
          t.loaded = t.total = out.byteLength;
          renderTrack(t);
          try {
            blob = await encodeMp3(out);
            outExt = 'mp3';
          } catch (e) {
            blob = new Blob([out], { type: mime });
            outExt = ext;
            t.warn = `MP3 conversion failed: ${(e && e.message) || e}`;
          }
          t.converting = false;
        } else {
          blob = new Blob([out], { type: mime });
        }

        t.state = 'done';
        t.error = '';
        t.doneFormat = outExt.toUpperCase();
        t.total = t.loaded = blob.size;
        renderTrack(t);
        saveBlob(blob, `${sanitize(t.title)}.${outExt}`);
        return;
      } catch (e) {
        lastErr = String((e && e.message) || e);
      }
    }

    t.state = 'error';
    t.error = lastErr;
    renderTrack(t);
  }

  function downloadAll() {
    const pending = [...tracks.values()].filter((t) => t.state === 'idle' || t.state === 'error');
    pending.forEach((t, i) => setTimeout(() => download(t), i * 400));
  }

  /* ------------------------------------------------------------------ *
   * Overlay UI
   * ------------------------------------------------------------------ */

  const CSS = `
  #smd-root { position: fixed; right: 18px; top: 18px; z-index: 2147483647;
    display: flex; flex-direction: column; align-items: flex-end;
    font: 13px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    color: #eaeaea; }
  #smd-btn { display: flex; align-items: center; gap: 8px; cursor: pointer;
    background: #1b1b1f; border: 1px solid #34343c; border-radius: 999px;
    padding: 10px 16px; box-shadow: 0 6px 24px rgba(0,0,0,.45);
    user-select: none; transition: transform .12s ease, border-color .2s ease; }
  #smd-btn:hover { transform: translateY(-1px); border-color: #6c5cff; }
  #smd-btn.smd-flash { animation: smd-pulse .8s ease; }
  @keyframes smd-pulse { 0%,100% { box-shadow: 0 6px 24px rgba(0,0,0,.45); }
    50% { box-shadow: 0 0 0 6px rgba(108,92,255,.35), 0 6px 24px rgba(0,0,0,.45); } }
  #smd-badge { background: #6c5cff; color: #fff; border-radius: 999px;
    min-width: 20px; text-align: center; padding: 1px 7px; font-size: 12px; font-weight: 600; }
  #smd-panel { display: none; width: 380px; max-height: 60vh; margin-top: 10px;
    background: #131317; border: 1px solid #2c2c34; border-radius: 12px;
    box-shadow: 0 12px 40px rgba(0,0,0,.55); overflow: hidden; flex-direction: column; }
  #smd-panel.smd-open { display: flex; }
  #smd-head { display: flex; flex-direction: column; gap: 9px;
    padding: 10px 12px; border-bottom: 1px solid #2c2c34; background: #17171d; }
  .smd-headtop { display: flex; align-items: center; justify-content: space-between; }
  #smd-head b { flex: 1; min-width: 0; font-size: 13px; font-weight: 600; }
  #smd-btn, #smd-head b { cursor: grab; user-select: none; touch-action: none; }
  #smd-root.smd-dragging #smd-btn, #smd-root.smd-dragging #smd-head b { cursor: grabbing; }
  #smd-panel { max-width: calc(100vw - 16px); }
  #smd-head .smd-actions { display: flex; gap: 6px; }
  .smd-mini { background: #24242c; border: 1px solid #34343c; color: #d6d6e0;
    border-radius: 6px; padding: 4px 9px; font-size: 12px; cursor: pointer; }
  .smd-mini:hover { background: #2e2e39; border-color: #6c5cff; }
  .smd-format { display: flex; align-items: center; gap: 9px; }
  .smd-format-label { color: #8b8b98; font-size: 10.5px; font-weight: 600;
    text-transform: uppercase; letter-spacing: .06em; }
  .smd-seg { display: flex; gap: 2px; padding: 2px; border-radius: 7px;
    background: #0e0e12; border: 1px solid #2c2c34; }
  .smd-segbtn { display: flex; align-items: center; gap: 5px; cursor: pointer;
    border: 0; border-radius: 5px; background: transparent; color: #9a9aa8;
    padding: 4px 11px; font-size: 11.5px; font-weight: 600; }
  .smd-segbtn small { font-size: 10px; font-weight: 400; opacity: .7; }
  .smd-segbtn:hover { color: #ececf4; }
  .smd-segbtn.smd-on { background: #6c5cff; color: #fff; }
  .smd-segbtn.smd-on small { opacity: .85; }
  #smd-hint { display: none; color: #8b8b98; font-size: 11px; line-height: 1.4; }
  #smd-hint.smd-show { display: block; }
  #smd-list { overflow-y: auto; padding: 6px; }
  #smd-empty { padding: 18px 12px; color: #8b8b98; text-align: center; font-size: 12px; }
  #smd-playback-status { padding: 7px 12px; color: #b8b8c8; font-size: 12px; }
  .smd-item { padding: 8px 9px; border-radius: 8px; background: #1a1a20;
    margin-bottom: 6px; border: 1px solid #26262e; }
  .smd-item.smd-current { border-color: #4a4a52; background: #1b1b22; }
  .smd-item.smd-current .smd-title::before { content: "▶ "; color: #b8b8c8; }
  .smd-row { display: flex; align-items: center; gap: 8px; }
  .smd-cover { cursor: pointer; width: 42px; height: 42px; flex: 0 0 auto; border-radius: 6px;
    object-fit: cover; background: #24242c; display: none; }
  .smd-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis;
    white-space: nowrap; font-size: 12.5px; }
  .smd-sub { color: #7d7d8c; font-size: 11px; margin-top: 3px; }
  .smd-dl { background: #6c5cff; border: 0; color: #fff; border-radius: 6px;
    padding: 5px 11px; font-size: 12px; cursor: pointer; white-space: nowrap; }
  .smd-dl:hover { background: #7d6fff; }
  .smd-dl[disabled] { background: #3a3a46; cursor: default; }
  .smd-dl.smd-done { background: #2c8a4b; }
  .smd-dl.smd-err { background: #a83a3a; }
  .smd-bar { height: 3px; background: #2a2a33; border-radius: 2px; margin-top: 7px; overflow: hidden; }
  .smd-bar > i { display: block; height: 100%; width: 0; background: #6c5cff; transition: width .15s linear; }
  `;

  function injectStyle() {
    if (document.getElementById('smd-style')) return;
    const s = document.createElement('style');
    s.id = 'smd-style';
    s.textContent = CSS;
    (document.head || document.documentElement).appendChild(s);
  }

  // Keep the floating UI movable without tying it to any track operations.
  function makeOverlayDraggable(root, toggle, heading) {
    const positionKey = 'smd-panel-position-v1';
    let drag = null;
    let skipClick = false;

    function clampPosition(right, top) {
      const rect = root.getBoundingClientRect();
      const maxRight = Math.max(0, window.innerWidth - rect.width - 8);
      const maxTop = Math.max(0, window.innerHeight - rect.height - 8);
      root.style.right = Math.max(0, Math.min(right, maxRight)) + 'px';
      root.style.top = Math.max(0, Math.min(top, maxTop)) + 'px';
    }

    function keepInView() {
      const rect = root.getBoundingClientRect();
      clampPosition(window.innerWidth - rect.right, rect.top);
    }

    function savePosition() {
      try {
        const rect = root.getBoundingClientRect();
        localStorage.setItem(positionKey, JSON.stringify({
          right: window.innerWidth - rect.right, top: rect.top,
        }));
      } catch { /* storage unavailable */ }
    }

    function startDrag(event, handle) {
      if (event.button !== 0 || !event.isPrimary || drag) return;
      skipClick = false;
      const rect = root.getBoundingClientRect();
      drag = {
        id: event.pointerId, x: event.clientX, y: event.clientY,
        right: window.innerWidth - rect.right, top: rect.top,
        handle, moved: false,
      };
      handle.setPointerCapture(event.pointerId);
      event.stopPropagation();
    }

    function moveDrag(event) {
      if (!drag || drag.id !== event.pointerId) return;
      const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) < 4) return;
      drag.moved = true;
      root.classList.add('smd-dragging');
      clampPosition(drag.right - dx, drag.top + dy);
      event.preventDefault();
      event.stopPropagation();
    }

    function endDrag(event) {
      if (!drag || drag.id !== event.pointerId) return;
      skipClick = event.type === 'pointerup' && drag.moved && drag.handle === toggle;
      if (drag.moved) savePosition();
      drag = null;
      root.classList.remove('smd-dragging');
      event.stopPropagation();
    }

    for (const handle of [toggle, heading]) {
      handle.addEventListener('pointerdown', event => startDrag(event, handle));
      handle.addEventListener('pointermove', moveDrag);
      for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) {
        handle.addEventListener(name, endDrag);
      }
    }

    try {
      const saved = JSON.parse(localStorage.getItem(positionKey) || 'null');
      if (saved && Number.isFinite(saved.right) && Number.isFinite(saved.top)) {
        clampPosition(saved.right, saved.top);
      }
    } catch { /* storage unavailable or invalid */ }
    window.addEventListener('resize', keepInView);

    return {
      keepInView,
      consumeDragClick() {
        const value = skipClick;
        skipClick = false;
        return value;
      },
    };
  }

  // Playback state is informational; it never creates an available track.
  function bindPlaybackIndicator(status, eventTarget, getTitle) {
    let active = null;
    eventTarget.addEventListener('playing', event => {
      const media = event.target;
      if (!media || media.localName !== 'audio' || media.paused || media.ended) return;
      active = media;
      const title = getTitle();
      status.textContent = title ? 'Playing: ' + title : 'Playback started';
      status.hidden = false;
    }, true);
    for (const type of ['pause', 'ended', 'emptied']) {
      eventTarget.addEventListener(type, event => {
        if (event.target !== active) return;
        active = null;
        status.hidden = true;
        status.textContent = '';
      }, true);
    }
  }

  function buildUI() {
    if (panelEl) return;
    injectStyle();

    const root = document.createElement('div');
    root.id = 'smd-root';
    root.innerHTML = `
      <div id="smd-btn">⬇ <span>Suno</span> <span id="smd-badge">0</span></div>
      <div id="smd-panel">
        <div id="smd-head">
          <div class="smd-headtop">
            <b>Suno Grabber</b>
            <div class="smd-actions">
              <button class="smd-mini" id="smd-all">Download all</button>
              <button class="smd-mini" id="smd-clear">Clear</button>
            </div>
          </div>
          <div class="smd-format">
            <span class="smd-format-label">Format</span>
            <div class="smd-seg" id="smd-fmt" role="group" aria-label="Download format">
              <button class="smd-segbtn" type="button" data-fmt="m4a">M4A <small>original</small></button>
              <button class="smd-segbtn" type="button" data-fmt="mp3">MP3 <small>converts</small></button>
            </div>
          </div>
          <div id="smd-hint">MP3 is converted in your browser after the track downloads - usually a few seconds.</div>
        </div>
        <div id="smd-playback-status" role="status" hidden></div>
        <div id="smd-list"><div id="smd-empty">Play a track - it will show up here.</div></div>
      </div>
        </div>
        <div id="smd-list"><div id="smd-empty">Play a track — it will show up here.</div></div>
      </div>
    `;
    (document.body || document.documentElement).appendChild(root);
    rootEl = root;

    panelEl = root.querySelector('#smd-panel');
    listEl = root.querySelector('#smd-list');
    badgeEl = root.querySelector('#smd-badge');
    bindPlaybackIndicator(root.querySelector('#smd-playback-status'), document, () => {
      const meta = readMediaMeta();
      return meta ? meta.title : '';
    });

    const toggleEl = root.querySelector('#smd-btn');
    const position = makeOverlayDraggable(root, toggleEl, root.querySelector('#smd-head b'));
    toggleEl.addEventListener('click', () => {
      if (position.consumeDragClick()) return;
      panelOpen = !panelOpen;
      panelEl.classList.toggle('smd-open', panelOpen);
      position.keepInView();
    });
    const fmtWrap = root.querySelector('#smd-fmt');
    const hintEl = root.querySelector('#smd-hint');
    const setFormat = (value, save) => {
      prefFormat = value === 'mp3' ? 'mp3' : 'm4a';
      if (save !== false) {
        try { localStorage.setItem('smd-format', prefFormat); } catch { /* ignore */ }
      }
      fmtWrap.querySelectorAll('.smd-segbtn').forEach((b) => {
        const on = b.dataset.fmt === prefFormat;
        b.classList.toggle('smd-on', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      if (hintEl) hintEl.classList.toggle('smd-show', prefFormat === 'mp3');
      for (const t of tracks.values()) renderTrack(t);
    };
    fmtWrap.querySelectorAll('.smd-segbtn').forEach((b) => {
      b.addEventListener('click', () => setFormat(b.dataset.fmt));
    });
    setFormat(prefFormat, false);
    root.querySelector('#smd-all').addEventListener('click', downloadAll);
    root.querySelector('#smd-clear').addEventListener('click', () => {
      suppressedUrl = currentTrack ? currentTrack.url : '';
      tracks.clear();
      currentTrack = null;
      pendingMeta = null;
      listEl.innerHTML = '<div id="smd-empty">Play a track — it will show up here.</div>';
      updateBadge();
    });

    // Render tracks discovered before the DOM was ready.
    renderAllTracks();
    updateBadge();
  }

  function updateBadge() {
    if (badgeEl) badgeEl.textContent = String(tracks.size);
  }

  function flashButton() {
    const b = document.getElementById('smd-btn');
    if (!b) return;
    b.classList.remove('smd-flash');
    void b.offsetWidth;
    b.classList.add('smd-flash');
  }

  function renderAllTracks() {
    if (!listEl) return;
    listEl.innerHTML = '';
    const list = [...tracks.values()];
    if (!list.length) {
      listEl.innerHTML = '<div id="smd-empty">Play a track - it will show up here.</div>';
      return;
    }
    // Newest first: append in reverse insertion order.
    for (let i = list.length - 1; i >= 0; i--) {
      const t = list[i];
      t.el = null;
      renderTrack(t);
    }
  }

  function saveCoverImage(track, coverEl) {
    if (!track.image || !gmGet) return;
    let url;
    try { url = new URL(track.image, location.href); } catch { return; }
    if (url.protocol !== 'https:' || url.username || url.password) return;
    const formats = {
      'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp',
      'image/gif': 'gif', 'image/avif': 'avif',
    };
    const base = String(track.title || 'cover').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim().slice(0, 150) || 'cover';
    const fail = () => { coverEl.title = 'Could not save cover image'; };
    gmGet({
      method: 'GET', url: url.href, responseType: 'blob', anonymous: true,
      onload(response) {
        const blob = response.response;
        const ext = blob instanceof Blob && formats[blob.type.split(';')[0].toLowerCase()];
        if (response.status < 200 || response.status >= 300 || !ext || !blob.size) {
          fail();
          return;
        }
        saveBlob(blob, base + '.' + ext);
        coverEl.title = 'Download cover';
      },
      onerror: fail, ontimeout: fail,
    });
  }

  function renderTrack(t) {
    if (!listEl) return;
    const empty = listEl.querySelector('#smd-empty');
    if (empty) empty.remove();

    if (!t.el) {
      t.el = document.createElement('div');
      t.el.className = 'smd-item';
      t.el.innerHTML = `
        <div class="smd-row">
          <img class="smd-cover" alt="Cover" title="Download cover" role="button" tabindex="0">
          <div class="smd-title"></div>
          <button class="smd-dl">Download</button>
        </div>
        <div class="smd-sub"></div>
        <div class="smd-bar"><i></i></div>
      `;
      const cover = t.el.querySelector('.smd-cover');
      cover.addEventListener('click', event => {
        event.stopPropagation();
        saveCoverImage(t, cover);
      });
      cover.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          saveCoverImage(t, cover);
        }
      });
      t.el.querySelector('.smd-dl').addEventListener('click', () => download(t));
      listEl.appendChild(t.el);
    }

    // Title and cover may arrive from the API after the track was registered.
    if (!t.titleFromApi) {
      const fresh = titleFor(t.url);
      if (fresh && !/^suno-/.test(fresh)) t.title = fresh;
    }
    if (!t.image) {
      const fresh = imageFor(t.url);
      if (fresh) t.image = fresh;
    }

    const coverEl = t.el.querySelector('.smd-cover');
    const titleEl = t.el.querySelector('.smd-title');
    const subEl = t.el.querySelector('.smd-sub');
    const btn = t.el.querySelector('.smd-dl');
    const bar = t.el.querySelector('.smd-bar > i');

    if (t.image) {
      if (coverEl.getAttribute('src') !== t.image) coverEl.src = t.image;
      coverEl.style.display = 'block';
    } else {
      coverEl.removeAttribute('src');
      coverEl.style.display = 'none';
    }
    titleEl.textContent = t.title;
    titleEl.title = t.url;
    t.el.classList.toggle('smd-current', t === currentTrack);

    btn.classList.toggle('smd-done', t.state === 'done');
    btn.classList.toggle('smd-err', t.state === 'error');
    btn.disabled = t.state === 'downloading';

    if (t.state === 'downloading') {
      if (t.converting) {
        btn.textContent = 'MP3…';
        bar.style.width = '100%';
        subEl.textContent = `Converting to MP3… ${fmtBytes(t.total)}`;
      } else {
        const pct = t.total ? Math.round((t.loaded / t.total) * 100) : 0;
        btn.textContent = t.total ? `${pct}%` : '...';
        bar.style.width = `${pct}%`;
        subEl.textContent = `${fmtBytes(t.loaded)}${t.total ? ` / ${fmtBytes(t.total)}` : ''}`;
      }
    } else if (t.state === 'done') {
      btn.textContent = '✓ Done';
      bar.style.width = '100%';
      subEl.textContent = `${fmtBytes(t.total)} · ${t.doneFormat || ''}${t.warn ? ` · ${t.warn}` : ''}`.trim();
    } else if (t.state === 'error') {
      btn.textContent = 'Retry';
      bar.style.width = '0';
      subEl.textContent = `Error: ${t.error}`;
    } else {
      btn.textContent = prefFormat === 'mp3' ? 'Download MP3' : 'Download M4A';
      bar.style.width = '0';
      subEl.textContent = t.id ? t.id.slice(0, 8) : '';
    }
  }

  /* ------------------------------------------------------------------ *
   * Boot
   * ------------------------------------------------------------------ */

  if (document.body) {
    buildUI();
  } else {
    document.addEventListener('DOMContentLoaded', buildUI, { once: true });
    const docRoot = document.documentElement;
    if (docRoot) {
      const obs = new MutationObserver((_, o) => {
        if (document.body) {
          buildUI();
          o.disconnect();
        }
      });
      obs.observe(docRoot, { childList: true });
    }
  }

  setInterval(() => {
    scanMedia();
    syncFromMeta();
    // The app's router can wipe the node we mounted into; remount if detached.
    if (rootEl && !rootEl.isConnected && document.body) {
      document.body.appendChild(rootEl);
    }
    injectStyle();
  }, 1500);
})();
