/**
 * HyperDownload Manager - MAIN World Page Hook (document.js)
 * Modeled after IDM's document.js (magic postMessage bridge + XHR/fetch/SPA/player hooks).
 * Runs in the webpage MAIN world to observe:
 *  - XMLHttpRequest & fetch requests for HLS (.m3u8), DASH (.mpd), and direct video/audio streams
 *  - Player metadata responses (e.g. YouTube ytInitialPlayerResponse / Vimeo config)
 *  - History API (pushState / replaceState) SPA navigation events
 */
(function () {
  if (window.__hdm_doc_hooked__) return;
  window.__hdm_doc_hooked__ = true;

  const BRIDGE_PREFIX = "HDM_MAIN_BRIDGE";
  const STREAM_URL_RE =
    /\.(m3u8|mpd|f4m|mp4|webm|m4v|mov|flv|mp3|m4a|aac|opus)(\?|#|$)|\/videoplayback\?|\/manifest\/|mime=video|mime=audio/i;

  function emitToContentScript(type, payload) {
    try {
      window.postMessage(
        {
          source: BRIDGE_PREFIX,
          type,
          payload,
        },
        "*"
      );
    } catch (_) {
      // Ignore postMessage errors in restricted frames
    }
  }

  // 1. Hook History.pushState and History.replaceState for SPA route detection
  const origPushState = history.pushState;
  const origReplaceState = history.replaceState;

  history.pushState = function (...args) {
    const res = origPushState.apply(this, args);
    emitToContentScript("SPA_NAVIGATION", { url: location.href, title: document.title });
    return res;
  };

  history.replaceState = function (...args) {
    const res = origReplaceState.apply(this, args);
    emitToContentScript("SPA_NAVIGATION", { url: location.href, title: document.title });
    return res;
  };

  window.addEventListener("popstate", () => {
    emitToContentScript("SPA_NAVIGATION", { url: location.href, title: document.title });
  });

  window.addEventListener("yt-navigate-finish", () => {
    emitToContentScript("SPA_NAVIGATION", { url: location.href, title: document.title });
    setTimeout(inspectPagePlayerGlobals, 150);
  });

  window.addEventListener("yt-page-data-updated", () => {
    setTimeout(inspectPagePlayerGlobals, 150);
  });

  // 2. Hook XMLHttpRequest.prototype.open & send to detect media manifests and streams
  const origXhrOpen = XMLHttpRequest.prototype.open;
  const origXhrSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    try {
      this.__hdm_url = typeof url === "string" ? url : String(url || "");
    } catch (_) {}
    return origXhrOpen.call(this, method, url, ...rest);
  };

  XMLHttpRequest.prototype.send = function (...args) {
    try {
      const reqUrl = this.__hdm_url;
      if (reqUrl && STREAM_URL_RE.test(reqUrl)) {
        this.addEventListener("load", function () {
          try {
            const finalUrl = this.responseURL || reqUrl;
            const contentType = (this.getResponseHeader("content-type") || "").toLowerCase();
            if (
              STREAM_URL_RE.test(finalUrl) ||
              contentType.includes("video/") ||
              contentType.includes("audio/") ||
              contentType.includes("mpegurl") ||
              contentType.includes("dash+xml")
            ) {
              emitToContentScript("MEDIA_NETWORK_STREAM", {
                url: finalUrl,
                contentType,
                pageUrl: location.href,
              });
            }
          } catch (_) {}
        });
      }
    } catch (_) {}
    return origXhrSend.apply(this, args);
  };

  // 3. Hook window.fetch to detect media manifests and player API responses
  if (typeof window.fetch === "function") {
    const origFetch = window.fetch;
    window.fetch = function (input, init) {
      let reqUrl = "";
      try {
        reqUrl =
          typeof input === "string"
            ? input
            : input instanceof URL
            ? input.href
            : input && input.url
            ? input.url
            : "";
      } catch (_) {}

      const promise = origFetch.apply(this, arguments);
      if (reqUrl && STREAM_URL_RE.test(reqUrl)) {
        promise
          .then((resp) => {
            try {
              const finalUrl = resp.url || reqUrl;
              const contentType = (resp.headers.get("content-type") || "").toLowerCase();
              emitToContentScript("MEDIA_NETWORK_STREAM", {
                url: finalUrl,
                contentType,
                pageUrl: location.href,
              });
            } catch (_) {}
          })
          .catch(() => {});
      }
      return promise;
    };
  }

  // 4. Inspect page globals (e.g. YouTube #movie_player.getPlayerResponse() or ytInitialPlayerResponse)
  function inspectPagePlayerGlobals() {
    try {
      const moviePlayer = document.getElementById("movie_player");
      const liveResp =
        moviePlayer && typeof moviePlayer.getPlayerResponse === "function"
          ? moviePlayer.getPlayerResponse()
          : null;
      const ytResp = liveResp || window.ytInitialPlayerResponse;

      if (ytResp && ytResp.streamingData && ytResp.videoDetails) {
        const videoId = ytResp.videoDetails.videoId;
        // Verify videoId matches current URL so stale ytInitialPlayerResponse from an earlier SPA route is ignored
        try {
          const u = new URL(location.href);
          const urlVid = u.searchParams.get("v");
          if (urlVid && videoId && urlVid !== videoId) {
            return;
          }
        } catch (_) {}

        const formats = [
          ...(ytResp.streamingData.formats || []),
          ...(ytResp.streamingData.adaptiveFormats || []),
        ];
        const parsed = formats
          .filter((f) => f && f.itag && f.mimeType)
          .slice(0, 16)
          .map((f) => ({
            format_id: String(f.itag),
            ext: f.mimeType.includes("webm") ? "webm" : f.mimeType.includes("audio/mp4") ? "m4a" : "mp4",
            resolution: f.qualityLabel || (f.height ? `${f.height}p` : "Audio"),
            filesize: f.contentLength ? Number(f.contentLength) : null,
            stream_type:
              f.mimeType.startsWith("audio/")
                ? "audio_only"
                : f.audioQuality
                ? "combined"
                : "video_only",
          }));

        if (parsed.length > 0) {
          emitToContentScript("PAGE_PLAYER_METADATA", {
            pageUrl: location.href,
            videoId: videoId || null,
            title: ytResp.videoDetails.title || document.title,
            formats: parsed,
          });
        }
      }
    } catch (_) {}
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", inspectPagePlayerGlobals);
  } else {
    inspectPagePlayerGlobals();
  }
})();
