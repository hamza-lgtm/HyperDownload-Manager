/**
 * HyperDownload Manager - Content Script (content.js)
 *  - Runs at document_start across all frames with single-init guard
 *  - Injects document.js into MAIN world for XHR/fetch/SPA/player metadata capture
 *  - Detects HTML5 <video> elements and embedded provider <iframe> players
 *  - Supports multiple video players per page without duplicate panels
 *  - Computes clipped bounding rectangles and sticky-header offsets (like IDM's h.P & h.Yb)
 *  - Injects a Shadow DOM floating "Download this video" panel with format/quality selection
 *  - Handles ResizeObserver, IntersectionObserver, MutationObserver, scroll, fullscreen, and SPA navigation
 */

(function () {
  if (window.__hdm_content_init__) return;
  window.__hdm_content_init__ = true;

  const IS_FIREFOX = typeof browser !== "undefined";
  const EXT = IS_FIREFOX ? browser : chrome;

  function sendRuntimeMessage(msg) {
    if (IS_FIREFOX && browser.runtime && browser.runtime.sendMessage) {
      return browser.runtime.sendMessage(msg).catch(() => null);
    }
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(msg, (res) => {
          if (chrome.runtime.lastError) {
            resolve(null);
          } else {
            resolve(res);
          }
        });
      } catch (_) {
        resolve(null);
      }
    });
  }

  const SUPPORTED_PROVIDER_PAGE_RE =
    /^(https?:\/\/)?(www\.|m\.|music\.|player\.)?(youtube\.com\/(watch|shorts|live|embed)|youtu\.be\/|vimeo\.com\/\d+|player\.vimeo\.com\/video\/|dailymotion\.com\/(video|embed)\/|twitch\.tv\/|tiktok\.com\/.*\/video\/|facebook\.com\/(watch|reel|.*\/videos\/)|instagram\.com\/(reel|p|tv)\/|x\.com\/.*\/status\/|twitter\.com\/.*\/status\/|bilibili\.com\/video\/)/i;

  const EMBED_IFRAME_SRC_RE =
    /^https?:\/\/(www\.|player\.)?(youtube\.com\/embed\/|youtube-nocookie\.com\/embed\/|player\.vimeo\.com\/video\/|dailymotion\.com\/embed\/video\/|player\.twitch\.tv\/)/i;

  const MIN_PLAYER_WIDTH = 160;
  const MIN_PLAYER_HEIGHT = 90;

  let nextPlayerId = 1;
  let lastPageUrl = location.href;
  let rafScheduled = false;

  // Extension settings state
  let settings = {
    showFloatingPanel: true,
    interceptDownloads: true,
    excludedDomains: []
  };

  // Detected network streams and page metadata for current page
  const detectedStreams = new Map(); // url -> { url, label, ext, size, streamType }
  let pagePlayerMetadata = null; // { pageUrl, title, formats }
  const dismissedPlayerIds = new Set();

  // Map<Element, PlayerController>
  const trackedPlayers = new Map();

  // -------------------- Initialization & Settings Sync --------------------

  function isDomainExcluded() {
    const host = (location.hostname || "").toLowerCase();
    if (!host) return false;
    return (settings.excludedDomains || []).some((d) => {
      const clean = String(d || "").trim().toLowerCase();
      return clean && (host === clean || host.endsWith(`.${clean}`));
    });
  }

  function isCurrentSiteExcluded() {
    if (!settings.showFloatingPanel) return true;
    return isDomainExcluded();
  }

  function isMagnetInterceptionEnabled() {
    return Boolean(settings.interceptDownloads) && !isDomainExcluded();
  }

  function loadSettings() {
    const defaults = {
      showFloatingPanel: true,
      interceptDownloads: true,
      excludedDomains: []
    };
    const apply = (res) => {
      if (!res) return;
      settings.showFloatingPanel = Boolean(res.showFloatingPanel);
      settings.interceptDownloads =
        res.interceptDownloads !== undefined ? Boolean(res.interceptDownloads) : true;
      settings.excludedDomains = Array.isArray(res.excludedDomains)
        ? res.excludedDomains
        : [];
      syncAllPanelsVisibility();
    };
    try {
      if (IS_FIREFOX) {
        browser.storage.local.get(defaults).then(apply).catch(() => { });
      } else {
        chrome.storage.local.get(defaults, (res) => {
          if (chrome.runtime.lastError) return;
          apply(res);
        });
      }
    } catch (_) { }
  }

  try {
    EXT.storage.onChanged.addListener((changes, area) => {
      if (area !== "local") return;
      if (changes.showFloatingPanel !== undefined) {
        settings.showFloatingPanel = Boolean(changes.showFloatingPanel.newValue);
      }
      if (changes.interceptDownloads !== undefined) {
        settings.interceptDownloads = Boolean(changes.interceptDownloads.newValue);
      }
      if (changes.excludedDomains !== undefined) {
        settings.excludedDomains = Array.isArray(changes.excludedDomains.newValue)
          ? changes.excludedDomains.newValue
          : [];
      }
      syncAllPanelsVisibility();
    });
  } catch (_) { }

  // MAIN-world hook script (document.js) is injected directly via manifest.json ("world": "MAIN")
  // to avoid Content Security Policy (CSP) script-src errors on strict sites.

  // Listen to MAIN-world bridge messages from document.js
  window.addEventListener("message", (event) => {
    if (event.source !== window || !event.data || event.data.source !== "HDM_MAIN_BRIDGE") {
      return;
    }
    const { type, payload } = event.data;
    if (type === "SPA_NAVIGATION") {
      handlePageNavigation(payload && payload.url ? payload.url : location.href);
    } else if (type === "MEDIA_NETWORK_STREAM" && payload && payload.url) {
      registerDetectedStream({
        url: payload.url,
        ext: guessExtensionFromUrl(payload.url, payload.contentType),
        label: formatStreamLabel(payload.url, payload.contentType),
        streamType: "stream",
        size: null
      });
    } else if (type === "PAGE_PLAYER_METADATA" && payload) {
      pagePlayerMetadata = payload;
      scheduleLayoutUpdate();
    }
  });

  // Listen to background service worker messages
  try {
    EXT.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (!msg || typeof msg !== "object") return false;
      if (msg.type === "HDM_NETWORK_STREAM" && msg.stream) {
        registerDetectedStream(msg.stream);
      } else if (msg.type === "HDM_SPA_NAVIGATION") {
        handlePageNavigation(msg.url || location.href);
      } else if (msg.type === "HDM_GET_PAGE_MEDIA_SUMMARY") {
        const summary = {
          playerCount: trackedPlayers.size,
          streams: Array.from(detectedStreams.values())
        };
        if (IS_FIREFOX) {
          return Promise.resolve(summary);
        }
        sendResponse(summary);
      }
      return false;
    });
  } catch (_) { }

  function registerDetectedStream(stream) {
    if (!stream || !stream.url) return;
    detectedStreams.set(stream.url, stream);
    scheduleScanAndLayout();
  }

  function guessExtensionFromUrl(url, contentType = "") {
    const ct = contentType.toLowerCase();
    if (ct.includes("mpegurl") || /\.m3u8(\?|#|$)/i.test(url)) return "m3u8";
    if (ct.includes("dash+xml") || /\.mpd(\?|#|$)/i.test(url)) return "mpd";
    if (ct.includes("webm") || /\.webm(\?|#|$)/i.test(url)) return "webm";
    if (ct.includes("audio/mp4") || /\.m4a(\?|#|$)/i.test(url)) return "m4a";
    if (ct.includes("audio/mpeg") || /\.mp3(\?|#|$)/i.test(url)) return "mp3";
    return "mp4";
  }

  function formatStreamLabel(url, contentType = "") {
    const ext = guessExtensionFromUrl(url, contentType).toUpperCase();
    if (ext === "M3U8") return "HLS Stream (M3U8 -> MP4)";
    if (ext === "MPD") return "DASH Stream (MPD -> MP4)";
    return `${ext} Media Stream`;
  }

  function formatBytes(bytes) {
    if (!bytes || bytes <= 0) return "";
    const units = ["B", "KB", "MB", "GB"];
    let val = bytes;
    let idx = 0;
    while (val >= 1024 && idx < units.length - 1) {
      val /= 1024;
      idx++;
    }
    return `${val.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
  }

  // -------------------- Geometry, Clipping & Sticky Header Detection --------------------

  function isFullscreenActive() {
    return Boolean(
      document.fullscreenElement ||
      document.webkitFullscreenElement ||
      document.mozFullScreenElement
    );
  }

  /**
   * Detect the bottom Y coordinate of any opaque fixed/sticky site header at the top of the viewport
   * (modeled on IDM content.js h.Yb).
   */
  function getStickyHeaderBottom(targetX, targetTop) {
    try {
      if (!document.elementsFromPoint) return 0;
      const sampleX = Math.max(20, Math.min(window.innerWidth - 20, targetX));
      const sampleY = Math.max(4, Math.min(120, targetTop > 8 ? targetTop : 16));
      const elements = document.elementsFromPoint(sampleX, sampleY);
      let maxHeaderBottom = 0;
      for (const el of elements) {
        if (!(el instanceof HTMLElement)) continue;
        if (el.hasAttribute("data-hdm-panel-host")) continue;
        const style = window.getComputedStyle(el);
        if (
          (style.position === "fixed" || style.position === "sticky") &&
          parseFloat(style.opacity || "1") >= 0.85
        ) {
          const r = el.getBoundingClientRect();
          if (r.top <= 10 && r.height >= 32 && r.height <= window.innerHeight * 0.25) {
            maxHeaderBottom = Math.max(maxHeaderBottom, r.bottom);
          }
        }
      }
      return maxHeaderBottom;
    } catch (_) {
      return 0;
    }
  }

  /**
   * Compute the visible clipped bounding rectangle of a video player element
   * (modeled on IDM content.js h.P).
   */
  function getClippedPlayerBounds(el) {
    if (!el || !el.isConnected) return null;
    const style = window.getComputedStyle(el);
    if (
      style.display === "none" ||
      style.visibility === "hidden" ||
      parseFloat(style.opacity || "1") < 0.05
    ) {
      return null;
    }

    const rect = el.getBoundingClientRect();
    if (rect.width < MIN_PLAYER_WIDTH || rect.height < MIN_PLAYER_HEIGHT) {
      return null;
    }

    let left = rect.left;
    let top = rect.top;
    let right = rect.right;
    let bottom = rect.bottom;

    // Walk up ancestor containers to clip against overflow: hidden / clip
    let parent = el.parentElement;
    let depth = 0;
    while (parent && parent !== document.body && depth < 6) {
      const pStyle = window.getComputedStyle(parent);
      if (
        pStyle.overflowX === "hidden" ||
        pStyle.overflowX === "clip" ||
        pStyle.overflowY === "hidden" ||
        pStyle.overflowY === "clip"
      ) {
        const pRect = parent.getBoundingClientRect();
        if (pRect.width > 0 && pRect.height > 0) {
          left = Math.max(left, pRect.left);
          top = Math.max(top, pRect.top);
          right = Math.min(right, pRect.right);
          bottom = Math.min(bottom, pRect.bottom);
        }
      }
      parent = parent.parentElement;
      depth++;
    }

    const visibleWidth = right - left;
    const visibleHeight = bottom - top;
    if (visibleWidth < MIN_PLAYER_WIDTH * 0.6 || visibleHeight < MIN_PLAYER_HEIGHT * 0.6) {
      return null;
    }

    // Check viewport intersection
    if (
      bottom <= 24 ||
      top >= window.innerHeight - 24 ||
      right <= 24 ||
      left >= window.innerWidth - 24
    ) {
      return null;
    }

    return { left, top, right, bottom, width: visibleWidth, height: visibleHeight };
  }

  /**
   * Normalize a video URL so playlist/radio/tracking query params on YouTube watch URLs
   * never cause yt-dlp or format caches to resolve a different video.
   */
  function getCanonicalVideoUrl(rawUrl) {
    try {
      const u = new URL(rawUrl, location.href);
      const host = u.hostname.toLowerCase();
      if (
        (host === "youtube.com" ||
          host === "www.youtube.com" ||
          host === "m.youtube.com" ||
          host === "music.youtube.com") &&
        u.pathname === "/watch"
      ) {
        const v = u.searchParams.get("v");
        if (v) {
          return `https://www.youtube.com/watch?v=${v}`;
        }
      }
      return u.href;
    } catch (_) {
      return rawUrl;
    }
  }

  /**
   * Resolve downloadable media descriptor for a player element (<video> or <iframe>).
   */
  function resolveDownloadableMediaForPlayer(el) {
    const pageUrl = location.href;
    const isProviderPage = SUPPORTED_PROVIDER_PAGE_RE.test(pageUrl);

    if (el.localName === "iframe") {
      const src = el.getAttribute("src") || "";
      if (EMBED_IFRAME_SRC_RE.test(src)) {
        return {
          url: src.startsWith("//") ? `${location.protocol}${src}` : src,
          isMedia: true,
          title: el.getAttribute("title") || cleanPageTitle(document.title) || "embedded_video"
        };
      }
      return null;
    }

    // HTML5 <video> element
    let src = el.currentSrc || el.src || "";
    if (!src) {
      const sourceEl = el.querySelector("source[src]");
      if (sourceEl) {
        src = sourceEl.getAttribute("src") || "";
      }
    }

    // 1. Check if this <video> is an inline preview inside a multi-video feed card
    // (NOT the primary watch player #movie_player / #ytd-player).
    const feedCardInfo = findFeedCardVideoInfo(el);
    if (feedCardInfo) {
      return {
        url: getCanonicalVideoUrl(feedCardInfo.url),
        isMedia: true,
        title: feedCardInfo.title || cleanPageTitle(document.title) || "video"
      };
    }

    // 2. Supported media provider watch page (YouTube, Vimeo, TikTok, Twitch, Facebook, Instagram, X, etc.)
    if (isProviderPage) {
      return {
        url: getCanonicalVideoUrl(pageUrl),
        isMedia: true,
        title: getActiveWatchPageTitle() || cleanPageTitle(document.title) || "video"
      };
    }

    // 3. Direct HTTP/HTTPS video source on the <video> element
    if (src && /^https?:\/\//i.test(src)) {
      const isStreamManifest = /\.(m3u8|mpd)(\?|#|$)/i.test(src);
      return {
        url: src,
        isMedia: isStreamManifest,
        title: cleanPageTitle(document.title) || "video"
      };
    }

    // 4. MSE blob: source backed by network-captured streams on a generic page
    if (src && src.startsWith("blob:") && detectedStreams.size > 0) {
      const latestStream = Array.from(detectedStreams.values()).pop();
      if (latestStream) {
        return {
          url: latestStream.url,
          isMedia:
            latestStream.ext === "m3u8" ||
            latestStream.ext === "mpd" ||
            SUPPORTED_PROVIDER_PAGE_RE.test(pageUrl),
          title: cleanPageTitle(document.title) || "video"
        };
      }
    }

    // 5. Network stream detected on a single-player generic page
    if (detectedStreams.size > 0 && document.querySelectorAll("video").length === 1) {
      const latestStream = Array.from(detectedStreams.values()).pop();
      if (latestStream) {
        return {
          url: latestStream.url,
          isMedia: latestStream.ext === "m3u8" || latestStream.ext === "mpd",
          title: cleanPageTitle(document.title) || "video"
        };
      }
    }

    return null;
  }

  /**
   * Read the primary watch page heading if present (more accurate than document.title during SPA transitions).
   */
  function getActiveWatchPageTitle() {
    try {
      const ytHeading = document.querySelector(
        "ytd-watch-metadata h1 yt-formatted-string, #above-the-fold #title h1"
      );
      if (ytHeading && ytHeading.textContent && ytHeading.textContent.trim()) {
        return ytHeading.textContent.trim();
      }
    } catch (_) { }
    return cleanPageTitle(document.title);
  }

  /**
   * Only resolve a feed-card permalink when the <video> is inside a multi-video feed card
   * (e.g. YouTube homepage inline preview, Facebook/Instagram/X timeline post) and NEVER inside
   * the main watch player (#movie_player, #ytd-player, ytd-watch-flexy #player) where
   * `.ytp-next-button` or endscreen links point to a DIFFERENT recommended video.
   */
  function findFeedCardVideoInfo(videoEl) {
    try {
      if (!videoEl || !videoEl.closest) return null;
      // Never treat the main watch player as a feed card
      if (
        videoEl.closest(
          "#movie_player, #ytd-player, ytd-watch-flexy #player, ytd-reel-video-renderer[is-active]"
        )
      ) {
        return null;
      }

      const card = videoEl.closest(
        "ytd-rich-item-renderer, ytd-video-renderer, ytd-grid-video-renderer, ytd-compact-video-renderer, ytd-reel-item-renderer, article, [role='article']"
      );
      if (!card) return null;

      const links = card.querySelectorAll(
        'a#video-title-link[href], a#video-title[href], a#thumbnail[href*="/watch"], a[href*="/watch?v="], a[href*="/shorts/"], a[href*="/videos/"], a[href*="/reel/"], a[href*="/status/"]'
      );
      for (const link of links) {
        if (
          link.closest(
            ".ytp-chrome-bottom, .ytp-ce-element, .ytp-endscreen-content, .ytp-suggestion-set"
          )
        ) {
          continue;
        }
        if (link.href) {
          const titleEl = card.querySelector("#video-title, h3, [aria-label]");
          const cardTitle =
            (titleEl && (titleEl.textContent || titleEl.getAttribute("aria-label") || "").trim()) ||
            (link.getAttribute("title") || link.textContent || "").trim();
          return {
            url: link.href,
            title: cleanPageTitle(cardTitle)
          };
        }
      }
    } catch (_) { }
    return null;
  }

  function cleanPageTitle(rawTitle) {
    if (!rawTitle) return "video";
    return rawTitle
      .replace(/^\(\d+\)\s*/, "")
      .replace(/\s*[-|•]\s*(YouTube|Vimeo|Dailymotion|Twitch|TikTok|Facebook|Instagram|X)$/i, "")
      .trim();
  }

  // -------------------- Floating "Download this video" Panel Controller --------------------

  class PlayerPanelController {
    constructor(playerEl, playerId) {
      this.playerEl = playerEl;
      this.playerId = playerId;
      this.mediaDescriptor = null;
      this.dropdownOpen = false;
      this.loadingFormats = false;
      this.formatsLoadedForUrl = null;
      this.availableFormats = [];
      this.statusMessage = null;

      this.hostEl = document.createElement("div");
      this.hostEl.setAttribute("data-hdm-panel-host", String(playerId));
      Object.assign(this.hostEl.style, {
        position: "fixed",
        top: "0px",
        left: "0px",
        zIndex: "2147483646",
        pointerEvents: "none",
        display: "none"
      });

      this.shadow = this.hostEl.attachShadow({ mode: "open" });
      this.renderShadowDom();
      (document.body || document.documentElement).appendChild(this.hostEl);

      // Attach per-element ResizeObserver & IntersectionObserver
      this.resizeObserver = new ResizeObserver(() => scheduleLayoutUpdate());
      this.resizeObserver.observe(this.playerEl);

      this.intersectionObserver = new IntersectionObserver(
        () => scheduleLayoutUpdate(),
        { threshold: [0, 0.15, 0.5, 1.0] }
      );
      this.intersectionObserver.observe(this.playerEl);

      // Media lifecycle events on <video>
      this.boundMediaEvent = () => scheduleLayoutUpdate();
      if (this.playerEl.localName === "video") {
        for (const evt of ["loadedmetadata", "play", "playing", "emptied", "loadstart"]) {
          this.playerEl.addEventListener(evt, this.boundMediaEvent, { passive: true });
        }
      }
    }

    renderShadowDom() {
      const iconUrl = (() => {
        try {
          return EXT.runtime.getURL("icon16.png");
        } catch (_) {
          return "";
        }
      })();

      this.shadow.innerHTML = `
        <style>
          :host {
            all: initial;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
          }
          .hdm-wrapper {
            pointer-events: auto;
            position: relative;
            display: inline-flex;
            align-items: center;
            background: linear-gradient(135deg, rgba(12, 19, 34, 0.95), rgba(15, 23, 42, 0.96));
            border: 1px solid rgba(56, 189, 248, 0.45);
            border-radius: 8px;
            box-shadow: 0 6px 20px rgba(2, 6, 23, 0.65), 0 0 0 1px rgba(14, 165, 233, 0.15);
            backdrop-filter: blur(8px);
            color: #f8fafc;
            font-size: 12px;
            line-height: 1;
            user-select: none;
            transition: opacity 0.15s ease, transform 0.15s ease, border-color 0.15s ease;
            opacity: 0.92;
          }
          .hdm-wrapper:hover {
            opacity: 1;
            border-color: rgba(56, 189, 248, 0.85);
          }
          .hdm-main-btn {
            all: unset;
            cursor: pointer;
            display: inline-flex;
            align-items: center;
            gap: 7px;
            padding: 6px 10px;
            font-weight: 600;
            font-size: 12px;
            color: #f8fafc;
            border-radius: 7px 0 0 7px;
            transition: background 0.15s ease;
            white-space: nowrap;
          }
          .hdm-main-btn:hover {
            background: rgba(14, 165, 233, 0.22);
          }
          .hdm-icon {
            width: 15px;
            height: 15px;
            border-radius: 3px;
            flex-shrink: 0;
          }
          .hdm-arrow-svg {
            width: 14px;
            height: 14px;
            stroke: #38bdf8;
            stroke-width: 2.2;
            fill: none;
            flex-shrink: 0;
          }
          .hdm-divider {
            width: 1px;
            height: 18px;
            background: rgba(148, 163, 184, 0.22);
          }
          .hdm-dropdown-btn {
            all: unset;
            cursor: pointer;
            padding: 6px 7px;
            color: #38bdf8;
            font-size: 10px;
            display: inline-flex;
            align-items: center;
            justify-content: center;
            transition: background 0.15s ease;
          }
          .hdm-dropdown-btn:hover {
            background: rgba(14, 165, 233, 0.22);
          }
          .hdm-close-btn {
            all: unset;
            cursor: pointer;
            padding: 6px 8px;
            color: #94a3b8;
            font-size: 13px;
            font-weight: 700;
            border-radius: 0 7px 7px 0;
            display: inline-flex;
            align-items: center;
            justify-content: center;
            transition: background 0.15s ease, color 0.15s ease;
          }
          .hdm-close-btn:hover {
            background: rgba(244, 63, 94, 0.25);
            color: #fda4af;
          }
          .hdm-menu {
            position: absolute;
            top: calc(100% + 5px);
            right: 0;
            width: 280px;
            max-height: 290px;
            overflow-y: auto;
            background: rgba(11, 17, 30, 0.98);
            border: 1px solid rgba(56, 189, 248, 0.4);
            border-radius: 9px;
            box-shadow: 0 12px 28px rgba(2, 6, 23, 0.85);
            padding: 5px;
            display: none;
            z-index: 2147483647;
          }
          .hdm-menu.open {
            display: block;
          }
          .hdm-menu-header {
            padding: 6px 8px;
            font-size: 10px;
            font-weight: 700;
            text-transform: uppercase;
            letter-spacing: 0.05em;
            color: #38bdf8;
            border-bottom: 1px solid rgba(51, 65, 85, 0.6);
            margin-bottom: 4px;
            display: flex;
            align-items: center;
            justify-content: space-between;
          }
          .hdm-fmt-item {
            all: unset;
            box-sizing: border-box;
            width: 100%;
            cursor: pointer;
            display: flex;
            align-items: center;
            justify-content: space-between;
            padding: 6px 8px;
            border-radius: 6px;
            font-size: 11px;
            color: #e2e8f0;
            transition: background 0.12s ease;
          }
          .hdm-fmt-item:hover {
            background: rgba(14, 165, 233, 0.2);
            color: #ffffff;
          }
          .hdm-fmt-left {
            display: flex;
            align-items: center;
            gap: 6px;
            min-width: 0;
          }
          .hdm-badge {
            padding: 2px 5px;
            border-radius: 4px;
            font-size: 9px;
            font-weight: 700;
            text-transform: uppercase;
            background: rgba(14, 165, 233, 0.2);
            color: #38bdf8;
            border: 1px solid rgba(56, 189, 248, 0.3);
          }
          .hdm-badge.audio {
            background: rgba(236, 72, 153, 0.18);
            color: #f472b6;
            border-color: rgba(244, 114, 182, 0.3);
          }
          .hdm-fmt-size {
            font-size: 10px;
            color: #94a3b8;
            font-family: ui-monospace, monospace;
            margin-left: 8px;
            flex-shrink: 0;
          }
          .hdm-menu-footer {
            margin-top: 4px;
            padding-top: 4px;
            border-top: 1px solid rgba(51, 65, 85, 0.6);
            display: flex;
            justify-content: space-between;
          }
          .hdm-footer-btn {
            all: unset;
            cursor: pointer;
            padding: 4px 7px;
            font-size: 10px;
            color: #94a3b8;
            border-radius: 4px;
          }
          .hdm-footer-btn:hover {
            color: #f8fafc;
            background: rgba(51, 65, 85, 0.5);
          }
        </style>
        <div class="hdm-wrapper" id="wrapper">
          <button class="hdm-main-btn" id="mainDownloadBtn" title="Send video to HyperDownload Manager">
            ${iconUrl
          ? `<img class="hdm-icon" src="${iconUrl}" alt="" />`
          : `<svg class="hdm-arrow-svg" viewBox="0 0 24 24"><path d="M12 3v12m0 0l-4-4m4 4l4-4M4 19h16" stroke-linecap="round" stroke-linejoin="round"/></svg>`
        }
            <span id="btnLabel">Download this video</span>
          </button>
          <div class="hdm-divider"></div>
          <button class="hdm-dropdown-btn" id="dropdownBtn" title="Select video quality / format">
            ▾
          </button>
          <div class="hdm-divider"></div>
          <button class="hdm-close-btn" id="dismissBtn" title="Dismiss panel">
            ×
          </button>
          <div class="hdm-menu" id="formatMenu">
            <div class="hdm-menu-header">
              <span>Available Streams & Qualities</span>
              <span id="menuStatus"></span>
            </div>
            <div id="formatList"></div>
            <div class="hdm-menu-footer">
              <button class="hdm-footer-btn" id="excludeSiteBtn">Don't show on this site</button>
            </div>
          </div>
        </div>
      `;

      this.mainBtn = this.shadow.getElementById("mainDownloadBtn");
      this.btnLabel = this.shadow.getElementById("btnLabel");
      this.dropdownBtn = this.shadow.getElementById("dropdownBtn");
      this.dismissBtn = this.shadow.getElementById("dismissBtn");
      this.formatMenu = this.shadow.getElementById("formatMenu");
      this.formatList = this.shadow.getElementById("formatList");
      this.menuStatus = this.shadow.getElementById("menuStatus");
      this.excludeSiteBtn = this.shadow.getElementById("excludeSiteBtn");

      this.mainBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        e.preventDefault();
        this.triggerDownload("best", "mp4", false);
      });

      this.dropdownBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        e.preventDefault();
        this.toggleDropdown();
      });

      this.dismissBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        e.preventDefault();
        dismissedPlayerIds.add(this.playerId);
        this.hide();
      });

      this.excludeSiteBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        e.preventDefault();
        const domain = location.hostname;
        if (!domain) return;
        sendRuntimeMessage({ type: "HDM_EXCLUDE_DOMAIN", domain }).then(() => {
          settings.excludedDomains.push(domain);
          syncAllPanelsVisibility();
        });
      });
    }

    toggleDropdown() {
      this.dropdownOpen = !this.dropdownOpen;
      if (this.dropdownOpen) {
        this.formatMenu.classList.add("open");
        this.populateFormatsMenu();
      } else {
        this.formatMenu.classList.remove("open");
      }
    }

    populateFormatsMenu() {
      const freshMedia = resolveDownloadableMediaForPlayer(this.playerEl);
      if (freshMedia) {
        if (this.mediaDescriptor && this.mediaDescriptor.url !== freshMedia.url) {
          this.formatsLoadedForUrl = null;
          this.availableFormats = [];
          this.extractedTitle = null;
        }
        this.mediaDescriptor = freshMedia;
      }
      if (!this.mediaDescriptor) return;
      const targetUrl = getCanonicalVideoUrl(this.mediaDescriptor.url);

      // Render immediate presets + any already loaded formats
      this.renderFormatItems();

      if (this.loadingFormats || this.formatsLoadedForUrl === targetUrl) {
        return;
      }

      // Check if MAIN world hook captured matching player metadata for this exact canonical URL
      if (
        pagePlayerMetadata &&
        getCanonicalVideoUrl(pagePlayerMetadata.pageUrl) === targetUrl &&
        Array.isArray(pagePlayerMetadata.formats) &&
        pagePlayerMetadata.formats.length > 0
      ) {
        this.availableFormats = pagePlayerMetadata.formats;
        if (pagePlayerMetadata.title) {
          this.extractedTitle = pagePlayerMetadata.title;
        }
        this.renderFormatItems();
      }

      // Query backend yt-dlp for authoritative format list and title
      this.loadingFormats = true;
      this.menuStatus.textContent = "Probing...";
      sendRuntimeMessage({ type: "HDM_EXTRACT_FORMATS", url: targetUrl })
        .then((reply) => {
          this.loadingFormats = false;
          if (!reply || !reply.ok || !reply.media_info) {
            this.menuStatus.textContent = "";
            return;
          }
          this.menuStatus.textContent = reply.media_info.extractor || "";
          this.formatsLoadedForUrl = targetUrl;
          this.availableFormats = Array.isArray(reply.media_info.formats)
            ? reply.media_info.formats
            : [];
          if (reply.media_info.title) {
            this.extractedTitle = reply.media_info.title;
            if (this.mediaDescriptor) {
              this.mediaDescriptor.title = reply.media_info.title;
            }
          }
          this.renderFormatItems();
        })
        .catch(() => {
          this.loadingFormats = false;
          this.menuStatus.textContent = "";
        });
    }

    renderFormatItems() {
      this.formatList.textContent = "";

      const defaultOptions = [
        {
          format_id: "best",
          ext: "mp4",
          resolution: "Highest Available Quality (Auto Merge)",
          stream_type: "combined",
          filesize: null
        },
        {
          format_id: "bestaudio/best",
          ext: "m4a",
          resolution: "Audio Only (Best M4A Track)",
          stream_type: "audio_only",
          filesize: null
        }
      ];

      // Deduplicate resolutions from availableFormats for a clean, IDM-like quality menu
      const seenRes = new Set();
      const dynamicOptions = [];
      for (const f of this.availableFormats) {
        if (!f || f.format_id === "best" || f.format_id === "bestaudio/best") continue;
        const key = `${f.resolution}-${f.stream_type}`;
        if (seenRes.has(key)) continue;
        seenRes.add(key);
        dynamicOptions.push(f);
        if (dynamicOptions.length >= 8) break;
      }

      // Include network-captured streams only on non-provider pages so ad/background streams on YouTube are never mixed in
      if (!SUPPORTED_PROVIDER_PAGE_RE.test(location.href)) {
        for (const s of detectedStreams.values()) {
          dynamicOptions.push({
            format_id: "best",
            directUrl: s.url,
            ext: s.ext || "mp4",
            resolution: s.label || "Captured Stream",
            stream_type: s.streamType === "audio" ? "audio_only" : "combined",
            filesize: s.size
          });
        }
      }

      const allItems = [...defaultOptions, ...dynamicOptions];
      for (const item of allItems) {
        const btn = document.createElement("button");
        btn.className = "hdm-fmt-item";
        const isAudio = item.stream_type === "audio_only";
        const sizeLabel = item.filesize ? formatBytes(item.filesize) : "";

        const leftDiv = document.createElement("div");
        leftDiv.className = "hdm-fmt-left";

        const badgeSpan = document.createElement("span");
        badgeSpan.className = isAudio ? "hdm-badge audio" : "hdm-badge";
        badgeSpan.textContent = (item.ext || "mp4").toUpperCase();

        const resSpan = document.createElement("span");
        resSpan.textContent = item.resolution || item.format_id || "";

        leftDiv.appendChild(badgeSpan);
        leftDiv.appendChild(resSpan);

        const sizeSpan = document.createElement("span");
        sizeSpan.className = "hdm-fmt-size";
        sizeSpan.textContent = sizeLabel;

        btn.appendChild(leftDiv);
        btn.appendChild(sizeSpan);

        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          e.preventDefault();
          this.dropdownOpen = false;
          this.formatMenu.classList.remove("open");
          this.triggerDownload(
            item.format_id || "best",
            isAudio ? item.ext || "m4a" : "mp4",
            isAudio,
            item.resolution,
            item.directUrl
          );
        });
        this.formatList.appendChild(btn);
      }
    }

    triggerDownload(formatId, ext, isAudioOnly, resolutionLabel = "", overrideUrl = "") {
      const freshMedia = resolveDownloadableMediaForPlayer(this.playerEl);
      if (freshMedia) {
        this.mediaDescriptor = freshMedia;
      }
      if (!this.mediaDescriptor) return;
      const targetUrl = getCanonicalVideoUrl(overrideUrl || this.mediaDescriptor.url);
      const baseTitle = cleanPageTitle(
        this.extractedTitle || this.mediaDescriptor.title || document.title || "video"
      );
      const resSuffix =
        resolutionLabel &&
          formatId !== "best" &&
          formatId !== "bestaudio/best" &&
          !resolutionLabel.includes("Highest")
          ? ` [${resolutionLabel}]`
          : "";

      this.btnLabel.textContent = "Sending to HDM...";
      sendRuntimeMessage({
        type: "HDM_DOWNLOAD",
        url: targetUrl,
        filename: `${baseTitle}${resSuffix}.${ext}`,
        category: isAudioOnly ? "Music" : "Videos",
        referrer: location.href,
        is_media: Boolean(this.mediaDescriptor.isMedia || formatId !== "best"),
        format_id: formatId
      })
        .then((reply) => {
          if (reply && reply.ok) {
            this.btnLabel.textContent = "Added to HDM ✓";
          } else {
            this.btnLabel.textContent = "HDM Offline!";
          }
          setTimeout(() => {
            if (this.btnLabel) {
              this.btnLabel.textContent = "Download this video";
            }
          }, 2200);
        })
        .catch(() => {
          this.btnLabel.textContent = "Download this video";
        });
    }

    updatePosition() {
      if (
        dismissedPlayerIds.has(this.playerId) ||
        isCurrentSiteExcluded() ||
        isFullscreenActive()
      ) {
        this.hide();
        return;
      }

      const bounds = getClippedPlayerBounds(this.playerEl);
      if (!bounds) {
        this.hide();
        return;
      }

      const media = resolveDownloadableMediaForPlayer(this.playerEl);
      if (!media) {
        this.hide();
        return;
      }
      if (this.mediaDescriptor && this.mediaDescriptor.url !== media.url) {
        this.formatsLoadedForUrl = null;
        this.availableFormats = [];
        this.extractedTitle = null;
      }
      this.mediaDescriptor = media;

      // Show host element to measure its width
      if (this.hostEl.style.display === "none") {
        this.hostEl.style.display = "block";
      }

      const panelWidth = 205;
      const panelHeight = 30;
      const stickyBottom = getStickyHeaderBottom(bounds.right - panelWidth / 2, bounds.top);

      // Prefer positioning just above the top-right edge of the player if unobstructed by sticky headers
      let top;
      if (bounds.top - panelHeight - 6 >= Math.max(6, stickyBottom + 4)) {
        top = Math.round(bounds.top - panelHeight - 6);
      } else {
        // Place inside the top-right corner of the player, safely below any sticky header and far from bottom playback controls
        top = Math.round(Math.max(bounds.top + 10, stickyBottom + 8));
      }

      // Clamp so panel never overlaps the bottom 56px of the player (where playback controls live)
      if (top + panelHeight > bounds.bottom - 56) {
        this.hide();
        return;
      }

      const left = Math.round(
        Math.max(bounds.left + 8, Math.min(window.innerWidth - panelWidth - 12, bounds.right - panelWidth - 8))
      );

      this.hostEl.style.transform = `translate3d(${left}px, ${top}px, 0)`;
    }

    hide() {
      this.dropdownOpen = false;
      if (this.formatMenu) {
        this.formatMenu.classList.remove("open");
      }
      this.hostEl.style.display = "none";
    }

    destroy() {
      try {
        this.resizeObserver.disconnect();
        this.intersectionObserver.disconnect();
        if (this.playerEl && this.playerEl.localName === "video") {
          for (const evt of ["loadedmetadata", "play", "playing", "emptied", "loadstart"]) {
            this.playerEl.removeEventListener(evt, this.boundMediaEvent);
          }
        }
        this.hostEl.remove();
      } catch (_) { }
    }
  }

  // -------------------- DOM Scanning & Lifecycle Coordination --------------------

  function scanForVideoPlayers() {
    // 1. Prune disconnected players
    for (const [el, ctrl] of trackedPlayers.entries()) {
      if (!el.isConnected || !document.contains(el)) {
        ctrl.destroy();
        trackedPlayers.delete(el);
      }
    }

    if (isCurrentSiteExcluded()) {
      return;
    }

    // 2. Discover <video> and embedded provider <iframe> elements
    const candidates = document.querySelectorAll("video, iframe");
    for (const el of candidates) {
      if (trackedPlayers.has(el)) continue;
      if (el.localName === "iframe") {
        const src = el.getAttribute("src") || "";
        if (!EMBED_IFRAME_SRC_RE.test(src)) continue;
      }

      let pid = Number(el.getAttribute("data-hdm-player-id") || 0);
      if (!pid) {
        pid = nextPlayerId++;
        el.setAttribute("data-hdm-player-id", String(pid));
      }

      const controller = new PlayerPanelController(el, pid);
      trackedPlayers.set(el, controller);
    }
  }

  function updateAllPanelsLayout() {
    rafScheduled = false;
    for (const [el, ctrl] of trackedPlayers.entries()) {
      if (!el.isConnected) {
        ctrl.destroy();
        trackedPlayers.delete(el);
      } else {
        ctrl.updatePosition();
      }
    }
  }

  function scheduleLayoutUpdate() {
    if (rafScheduled) return;
    rafScheduled = true;
    requestAnimationFrame(updateAllPanelsLayout);
  }

  function scheduleScanAndLayout() {
    scanForVideoPlayers();
    scheduleLayoutUpdate();
  }

  function syncAllPanelsVisibility() {
    if (isCurrentSiteExcluded()) {
      for (const ctrl of trackedPlayers.values()) {
        ctrl.hide();
      }
    } else {
      scheduleScanAndLayout();
    }
  }

  function handlePageNavigation(newUrl) {
    if (newUrl && newUrl !== lastPageUrl) {
      lastPageUrl = newUrl;
      detectedStreams.clear();
      pagePlayerMetadata = null;
      dismissedPlayerIds.clear();
      for (const ctrl of trackedPlayers.values()) {
        ctrl.formatsLoadedForUrl = null;
        ctrl.availableFormats = [];
      }
      setTimeout(scheduleScanAndLayout, 350);
      setTimeout(scheduleScanAndLayout, 1200);
    }
  }

  // -------------------- Global Event Listeners & Observers --------------------

  function setupObserversAndEvents() {
    // Capture-phase media events to immediately catch dynamically created <video> elements starting playback
    for (const evt of ["loadedmetadata", "play", "playing", "canplay", "emptied"]) {
      document.addEventListener(
        evt,
        (e) => {
          if (e.target && e.target.localName === "video") {
            scheduleScanAndLayout();
          }
        },
        true
      );
    }

    // Window scroll (capture phase to catch nested scrollable containers), resize, and fullscreen
    window.addEventListener("scroll", scheduleLayoutUpdate, { capture: true, passive: true });
    window.addEventListener("resize", scheduleLayoutUpdate, { passive: true });
    document.addEventListener("fullscreenchange", scheduleLayoutUpdate);
    document.addEventListener("webkitfullscreenchange", scheduleLayoutUpdate);
    document.addEventListener("mozfullscreenchange", scheduleLayoutUpdate);

    // Close open format dropdown when clicking outside & intercept magnet:? link clicks
    document.addEventListener(
      "click",
      (e) => {
        for (const ctrl of trackedPlayers.values()) {
          if (ctrl.dropdownOpen) {
            ctrl.dropdownOpen = false;
            ctrl.formatMenu.classList.remove("open");
          }
        }
        if (!isMagnetInterceptionEnabled()) return;
        const anchor =
          e.target && e.target.closest ? e.target.closest("a[href]") : null;
        if (!anchor) return;
        const href = (anchor.getAttribute("href") || "").trim();
        if (href.toLowerCase().startsWith("magnet:?")) {
          e.preventDefault();
          e.stopPropagation();
          sendRuntimeMessage({
            type: "HDM_DOWNLOAD",
            url: href,
            is_media: false,
            prompt_user: true,
            referrer: location.href
          });
        }
      },
      true
    );

    // MutationObserver for dynamically injected players and SPA <title> updates
    const domObserver = new MutationObserver((mutations) => {
      if (location.href !== lastPageUrl) {
        handlePageNavigation(location.href);
        return;
      }
      let shouldRescan = false;
      for (const m of mutations) {
        if (m.type === "attributes") {
          shouldRescan = true;
          break;
        }
        for (const node of m.addedNodes) {
          if (node.nodeType === 1) {
            if (
              node.localName === "video" ||
              node.localName === "iframe" ||
              (node.querySelector && node.querySelector("video, iframe"))
            ) {
              shouldRescan = true;
              break;
            }
          }
        }
        if (shouldRescan) break;
      }
      if (shouldRescan) {
        scheduleScanAndLayout();
      }
    });

    domObserver.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["src", "style", "class"]
    });
  }

  // Bootstrap
  loadSettings();
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => {
      setupObserversAndEvents();
      scheduleScanAndLayout();
    });
  } else {
    setupObserversAndEvents();
    scheduleScanAndLayout();
  }
})();
