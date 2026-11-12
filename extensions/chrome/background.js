/**
 * HyperDownload Manager - Chrome & Edge Manifest V3 Service Worker (background.js)
 *  - Native Messaging (com.hyperdownload.manager) + localhost HTTP bridge fallback
 *  - webRequest.onHeadersReceived MIME & stream manifest sniffing (M3U8, MPD, MP4, WEBM, etc.)
 *  - downloads.onCreated interception with domain & pattern exclusions (defexclist)
 *  - Cookie & Referer forwarding for authenticated downloads
 *  - SPA navigation detection via webNavigation.onHistoryStateUpdated
 *  - On-demand yt-dlp format & quality resolution for the floating "Download this video" panel
 */

const NATIVE_HOST_NAME = "com.hyperdownload.manager";
const DEFAULT_BACKEND_URL = "http://127.0.0.1:17650";

const INTERCEPT_EXTENSIONS = new Set([
  ".zip", ".rar", ".7z", ".tar", ".gz", ".bz2", ".xz", ".iso",
  ".exe", ".msi", ".msix", ".dmg", ".pkg", ".deb", ".rpm", ".apk",
  ".mp4", ".mkv", ".webm", ".avi", ".mov", ".flv", ".wmv", ".m4v",
  ".mp3", ".flac", ".wav", ".aac", ".ogg", ".m4a", ".opus",
  ".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".epub"
]);

// Modeled on IDM's Aa MIME-to-extension table in background.js
const STREAM_MIME_MAP = {
  "video/mp4": { ext: "mp4", type: "video", label: "MP4 Video" },
  "video/webm": { ext: "webm", type: "video", label: "WebM Video" },
  "video/x-matroska": { ext: "mkv", type: "video", label: "MKV Video" },
  "video/x-flv": { ext: "flv", type: "video", label: "FLV Video" },
  "video/flv": { ext: "flv", type: "video", label: "FLV Video" },
  "video/quicktime": { ext: "mov", type: "video", label: "MOV Video" },
  "video/mp2t": { ext: "ts", type: "hls_segment", label: "MPEG-TS Stream" },
  "application/vnd.apple.mpegurl": { ext: "m3u8", type: "manifest", label: "HLS Stream (M3U8)" },
  "application/x-mpegurl": { ext: "m3u8", type: "manifest", label: "HLS Stream (M3U8)" },
  "video/mpegurl": { ext: "m3u8", type: "manifest", label: "HLS Stream (M3U8)" },
  "audio/mpegurl": { ext: "m3u8", type: "manifest", label: "HLS Audio (M3U8)" },
  "application/dash+xml": { ext: "mpd", type: "manifest", label: "DASH Stream (MPD)" },
  "video/vnd.mpeg.dash.mpd": { ext: "mpd", type: "manifest", label: "DASH Stream (MPD)" },
  "audio/mpeg": { ext: "mp3", type: "audio", label: "MP3 Audio" },
  "audio/mp4": { ext: "m4a", type: "audio", label: "M4A Audio" },
  "audio/webm": { ext: "webm", type: "audio", label: "WebM Audio" },
  "audio/ogg": { ext: "ogg", type: "audio", label: "OGG Audio" },
  "audio/wav": { ext: "wav", type: "audio", label: "WAV Audio" }
};

// Modeled on IDM's defexclist.txt to avoid false-positive UI sounds / browser component updates
const DEFAULT_EXCLUSION_PATTERNS = [
  /\.gvt1\.com\/edgedl\/widevine-cdm\//i,
  /ciscobinary\.openh264\.org\//i,
  /web\.whatsapp\.com\/res\/.*\.mp3/i,
  /\.gstatic\.com\/.*\/sounds\/.*\.mp3/i,
  /youtube\.com\/s\/search\/audio\//i,
  /swx\.cdn\.skype\.com\/assets\/.*\/audio\//i,
  /\.download\.windowsupdate\.com\//i,
  /127\.0\.0\.1:17650/i
];

// Supported media provider URL patterns
const SUPPORTED_PROVIDER_RE =
  /^(https?:\/\/)?(www\.|m\.|music\.|player\.)?(youtube\.com\/(watch|shorts|live|embed)|youtu\.be\/|vimeo\.com\/\d+|player\.vimeo\.com\/video\/|dailymotion\.com\/video\/|twitch\.tv\/|tiktok\.com\/.*\/video\/|facebook\.com\/(watch|reel|.*\/videos\/)|instagram\.com\/(reel|p|tv)\/|x\.com\/.*\/status\/|twitter\.com\/.*\/status\/|soundcloud\.com\/|bilibili\.com\/video\/)/i;

// Per-tab detected network streams and format cache
const WORKER_BOOT_TIME = Date.now();
const tabStreams = new Map(); // tabId -> Map<url, StreamEntry>
const formatCache = new Map(); // url -> { timestamp, mediaInfo }

function isDefaultExcludedUrl(url) {
  return DEFAULT_EXCLUSION_PATTERNS.some((re) => re.test(url));
}

function isDomainExcluded(hostname, excludedDomains) {
  if (!hostname || !Array.isArray(excludedDomains)) return false;
  const host = hostname.toLowerCase();
  return excludedDomains.some((pattern) => {
    const clean = String(pattern || "").trim().toLowerCase();
    if (!clean) return false;
    return host === clean || host.endsWith(`.${clean}`);
  });
}

async function getExtensionConfig() {
  const cfg = await chrome.storage.local.get({
    backendUrl: DEFAULT_BACKEND_URL,
    interceptDownloads: true,
    showFloatingPanel: true,
    excludedDomains: []
  });
  return cfg;
}

async function getCookieHeaderForUrl(targetUrl) {
  try {
    if (!chrome.cookies || !targetUrl.startsWith("http")) return "";
    const cookies = await chrome.cookies.getAll({ url: targetUrl });
    if (!cookies || cookies.length === 0) return "";
    return cookies.map((c) => `${c.name}=${c.value}`).join("; ");
  } catch (_) {
    return "";
  }
}

async function resolveActiveBackendBaseUrl(preferredUrl) {
  const candidates = [
    preferredUrl.replace(/\/$/, ""),
    "http://127.0.0.1:17650",
    "http://127.0.0.1:17651",
    "http://127.0.0.1:17652",
    "http://127.0.0.1:17653",
    "http://127.0.0.1:17654",
    "http://127.0.0.1:17655"
  ];
  const unique = Array.from(new Set(candidates));
  for (const base of unique) {
    try {
      const resp = await fetch(`${base}/api/health`);
      if (resp.ok) {
        const data = await resp.json().catch(() => ({}));
        if (data && data.service === "hyperdownload-backend") {
          if (base !== preferredUrl) {
            chrome.storage.local.set({ backendUrl: base });
          }
          return base;
        }
      }
    } catch (_) { }
  }
  return preferredUrl.replace(/\/$/, "");
}

async function dispatchToDesktopApp(payload) {
  // 1. Try Native Messaging host (com.hyperdownload.manager) — 100% portless stdio + ipc_bus
  try {
    const nativeReply = await new Promise((resolve, reject) => {
      chrome.runtime.sendNativeMessage(NATIVE_HOST_NAME, payload, (response) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
        } else {
          resolve(response);
        }
      });
    });
    if (nativeReply && nativeReply.ok) {
      return nativeReply;
    }
  } catch (_) {
    // Fall back to localhost HTTP API with dynamic port discovery
  }

  // 2. Fallback to direct HTTP API (auto-discovers fallback port if 17650 is occupied)
  const cfg = await getExtensionConfig();
  const baseUrl = await resolveActiveBackendBaseUrl(cfg.backendUrl || DEFAULT_BACKEND_URL);
  const action = payload.action || "add_download";

  if (action === "ping") {
    try {
      const resp = await fetch(`${baseUrl}/api/health`);
      const data = await resp.json();
      return { ok: Boolean(resp.ok && data.ok), ...data };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  let endpoint = `${baseUrl}/api/browser/intercept`;
  if (action === "extract_media") {
    endpoint = `${baseUrl}/api/browser/extract-media`;
  } else if (action === "update_config") {
    endpoint = `${baseUrl}/api/browser/config`;
  }

  try {
    const resp = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    return await resp.json();
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

// -------------------- Setup & Context Menus --------------------

chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.local.get(
    ["backendUrl", "interceptDownloads", "showFloatingPanel", "excludedDomains"],
    (existing) => {
      chrome.storage.local.set({
        backendUrl: existing.backendUrl || DEFAULT_BACKEND_URL,
        interceptDownloads:
          existing.interceptDownloads !== undefined ? existing.interceptDownloads : true,
        showFloatingPanel:
          existing.showFloatingPanel !== undefined ? existing.showFloatingPanel : true,
        excludedDomains: Array.isArray(existing.excludedDomains) ? existing.excludedDomains : []
      });
    }
  );

  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: "hdm-download-link",
      title: "Download with HyperDownload Manager",
      contexts: ["link", "video", "audio", "image"]
    });

    chrome.contextMenus.create({
      id: "hdm-download-page-media",
      title: "Download page video with HyperDownload Manager",
      contexts: ["page", "frame"]
    });
  });
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === "hdm-download-link") {
    const targetUrl = info.linkUrl || info.srcUrl || info.pageUrl;
    if (!targetUrl) return;
    const isMedia =
      info.mediaType === "video" ||
      info.mediaType === "audio" ||
      SUPPORTED_PROVIDER_RE.test(targetUrl);
    const cookies = await getCookieHeaderForUrl(targetUrl);
    await dispatchToDesktopApp({
      action: "add_download",
      url: targetUrl,
      referrer: info.pageUrl || (tab && tab.url) || "",
      user_agent: navigator.userAgent,
      cookies,
      is_media: isMedia
    });
  } else if (info.menuItemId === "hdm-download-page-media" && tab && tab.id) {
    const pageUrl = info.frameUrl || info.pageUrl || tab.url || "";
    if (!pageUrl) return;
    const cookies = await getCookieHeaderForUrl(pageUrl);
    await dispatchToDesktopApp({
      action: "add_download",
      url: pageUrl,
      referrer: tab.url || "",
      user_agent: navigator.userAgent,
      cookies,
      is_media: true,
      format_id: "best"
    });
  }
});

// -------------------- webRequest Media Stream Sniffing --------------------

function getHeaderValue(headers, name) {
  if (!Array.isArray(headers)) return "";
  const lower = name.toLowerCase();
  const found = headers.find((h) => h.name && h.name.toLowerCase() === lower);
  return found && found.value ? found.value : "";
}

chrome.webRequest.onHeadersReceived.addListener(
  (details) => {
    if (details.tabId < 0) return;
    if (details.statusCode !== 200 && details.statusCode !== 206) return;
    if (isDefaultExcludedUrl(details.url)) return;

    // Ignore raw YouTube/GoogleVideo byte-range chunks since yt-dlp extracts full streams cleanly
    if (/googlevideo\.com\/videoplayback/i.test(details.url)) return;

    const rawContentType = getHeaderValue(details.responseHeaders, "content-type");
    const mime = rawContentType.split(";")[0].trim().toLowerCase();
    const contentLengthStr = getHeaderValue(details.responseHeaders, "content-length");
    const contentLength = contentLengthStr ? parseInt(contentLengthStr, 10) : 0;

    let streamMeta = STREAM_MIME_MAP[mime] || null;
    if (!streamMeta) {
      try {
        const pathname = new URL(details.url).pathname.toLowerCase();
        if (pathname.endsWith(".m3u8")) {
          streamMeta = STREAM_MIME_MAP["application/vnd.apple.mpegurl"];
        } else if (pathname.endsWith(".mpd")) {
          streamMeta = STREAM_MIME_MAP["application/dash+xml"];
        } else if (pathname.endsWith(".mp4")) {
          streamMeta = STREAM_MIME_MAP["video/mp4"];
        } else if (pathname.endsWith(".webm")) {
          streamMeta = STREAM_MIME_MAP["video/webm"];
        }
      } catch (_) { }
    }

    if (!streamMeta) return;
    // Skip MPEG-TS segments and tiny <120KB binary snippets (ads / UI sounds)
    if (streamMeta.type === "hls_segment") return;
    if (streamMeta.type !== "manifest" && contentLength > 0 && contentLength < 120 * 1024) {
      return;
    }

    let tabMap = tabStreams.get(details.tabId);
    if (!tabMap) {
      tabMap = new Map();
      tabStreams.set(details.tabId, tabMap);
    }

    const entry = {
      url: details.url,
      mime,
      ext: streamMeta.ext,
      streamType: streamMeta.type,
      label: streamMeta.label,
      size: contentLength > 0 ? contentLength : null,
      frameId: details.frameId,
      timestamp: Date.now()
    };
    tabMap.set(details.url, entry);

    // Keep at most 25 recent streams per tab
    if (tabMap.size > 25) {
      const oldestKey = tabMap.keys().next().value;
      tabMap.delete(oldestKey);
    }

    chrome.tabs
      .sendMessage(
        details.tabId,
        {
          type: "HDM_NETWORK_STREAM",
          stream: entry
        },
        { frameId: details.frameId }
      )
      .catch(() => { });
  },
  {
    urls: ["*://*/*"],
    types: ["media", "xmlhttprequest", "other"]
  },
  ["responseHeaders"]
);

// -------------------- SPA & Tab Navigation Tracking --------------------

chrome.webNavigation.onHistoryStateUpdated.addListener((details) => {
  if (details.tabId < 0) return;
  chrome.tabs
    .sendMessage(
      details.tabId,
      {
        type: "HDM_SPA_NAVIGATION",
        url: details.url
      },
      { frameId: details.frameId }
    )
    .catch(() => { });
});

chrome.webNavigation.onCommitted.addListener((details) => {
  if (details.tabId >= 0 && details.frameId === 0) {
    tabStreams.delete(details.tabId);
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  tabStreams.delete(tabId);
});

// -------------------- Browser Download Interception --------------------

function shouldInterceptDownloadUrl(url, mime) {
  try {
    if (isDefaultExcludedUrl(url)) return false;
    const parsed = new URL(url);
    if (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost") {
      return false;
    }
    const pathname = parsed.pathname.toLowerCase();
    for (const ext of INTERCEPT_EXTENSIONS) {
      if (pathname.endsWith(ext)) return true;
    }
    if (mime) {
      const m = mime.toLowerCase();
      if (
        m.startsWith("application/zip") ||
        m.startsWith("application/x-rar") ||
        m.startsWith("application/x-7z") ||
        m.startsWith("application/x-msdownload") ||
        m.startsWith("application/x-msi")
      ) {
        return true;
      }
    }
  } catch (_) { }
  return false;
}

chrome.downloads.onCreated.addListener(async (downloadItem) => {
  // CRITICAL: Chrome fires downloads.onCreated for historical items in chrome://downloads
  // when the extension is first loaded or browser starts. Only intercept brand-new active downloads!
  if (downloadItem.state && downloadItem.state !== "in_progress") {
    return;
  }
  const startMs = Date.parse(downloadItem.startTime || "");
  if (!Number.isFinite(startMs)) {
    return;
  }
  // Ignore any download from before the extension service worker started or older than 6 seconds
  if (startMs < WORKER_BOOT_TIME - 1000 || Math.abs(Date.now() - startMs) > 6000) {
    return;
  }

  const cfg = await getExtensionConfig();
  if (!cfg.interceptDownloads) return;

  const targetUrl = downloadItem.finalUrl || downloadItem.url;
  if (!targetUrl || !targetUrl.startsWith("http")) return;

  try {
    const host = new URL(targetUrl).hostname;
    if (isDomainExcluded(host, cfg.excludedDomains)) return;
  } catch (_) { }

  if (!shouldInterceptDownloadUrl(targetUrl, downloadItem.mime)) return;

  try {
    await chrome.downloads.pause(downloadItem.id);
  } catch (_) { }

  const cookies = await getCookieHeaderForUrl(targetUrl);
  const reply = await dispatchToDesktopApp({
    action: "add_download",
    url: targetUrl,
    filename: downloadItem.filename ? downloadItem.filename.split(/[\\/]/).pop() : undefined,
    referrer: downloadItem.referrer || "",
    user_agent: navigator.userAgent,
    cookies,
    is_media: false,
    prompt_user: true
  });

  if (reply && reply.ok) {
    try {
      await chrome.downloads.cancel(downloadItem.id);
      await chrome.downloads.erase({ id: downloadItem.id });
    } catch (_) { }
  } else {
    try {
      await chrome.downloads.resume(downloadItem.id);
    } catch (_) { }
  }
});

// -------------------- Message Handling (Content Script & Popup) --------------------

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== "object") return false;

  if (msg.type === "HDM_PING") {
    (async () => {
      const reply = await dispatchToDesktopApp({ action: "ping" });
      sendResponse(reply);
    })();
    return true;
  }

  if (msg.type === "HDM_DOWNLOAD") {
    (async () => {
      const targetUrl = msg.url || "";
      const cookies = await getCookieHeaderForUrl(targetUrl);
      const reply = await dispatchToDesktopApp({
        action: "add_download",
        url: targetUrl,
        filename: msg.filename,
        category: msg.category,
        referrer: msg.referrer || (sender.tab && sender.tab.url) || "",
        user_agent: navigator.userAgent,
        cookies,
        is_media: Boolean(msg.is_media),
        format_id: msg.format_id || (msg.is_media ? "best" : undefined),
        prompt_user: false
      });
      sendResponse(reply);
    })();
    return true;
  }

  if (msg.type === "HDM_EXTRACT_FORMATS") {
    (async () => {
      const targetUrl = (msg.url || "").trim();
      if (!targetUrl) {
        sendResponse({ ok: false, error: "Empty URL" });
        return;
      }

      const cached = formatCache.get(targetUrl);
      if (cached && Date.now() - cached.timestamp < 5 * 60 * 1000) {
        sendResponse({ ok: true, media_info: cached.mediaInfo });
        return;
      }

      const reply = await dispatchToDesktopApp({
        action: "extract_media",
        url: targetUrl
      });
      if (reply && reply.ok && reply.media_info) {
        formatCache.set(targetUrl, {
          timestamp: Date.now(),
          mediaInfo: reply.media_info
        });
      }
      sendResponse(reply);
    })();
    return true;
  }

  if (msg.type === "HDM_GET_TAB_STREAMS") {
    const tabId = (sender.tab && sender.tab.id) || msg.tabId;
    const map = tabId ? tabStreams.get(tabId) : null;
    const list = map ? Array.from(map.values()) : [];
    sendResponse({ ok: true, streams: list });
    return false;
  }

  if (msg.type === "HDM_EXCLUDE_DOMAIN") {
    (async () => {
      const domain = String(msg.domain || "").trim().toLowerCase();
      if (!domain) {
        sendResponse({ ok: false });
        return;
      }
      const cfg = await getExtensionConfig();
      const updated = Array.from(new Set([...(cfg.excludedDomains || []), domain]));
      await chrome.storage.local.set({ excludedDomains: updated });
      await dispatchToDesktopApp({
        action: "update_config",
        excluded_domains: updated
      });
      sendResponse({ ok: true, excludedDomains: updated });
    })();
    return true;
  }

  if (msg.type === "HDM_SYNC_CONFIG") {
    (async () => {
      const cfg = await getExtensionConfig();
      await dispatchToDesktopApp({
        action: "update_config",
        browser_integration_enabled: cfg.interceptDownloads,
        show_floating_video_panel: cfg.showFloatingPanel,
        excluded_domains: cfg.excludedDomains
      });
      sendResponse({ ok: true });
    })();
    return true;
  }

  return false;
});
