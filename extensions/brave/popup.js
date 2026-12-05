const IS_FIREFOX = typeof browser !== "undefined";
const EXT = IS_FIREFOX ? browser : chrome;
const DEFAULT_BACKEND_URL = "http://127.0.0.1:17650";

const statusBadge = document.getElementById("statusBadge");
const showFloatingPanelEl = document.getElementById("showFloatingPanel");
const interceptDownloadsEl = document.getElementById("interceptDownloads");
const excludeCurrentDomainEl = document.getElementById("excludeCurrentDomain");
const currentDomainLabel = document.getElementById("currentDomainLabel");
const excludedDomainsContainer = document.getElementById("excludedDomainsContainer");
const streamsCard = document.getElementById("streamsCard");
const streamList = document.getElementById("streamList");
const downloadPageMediaBtn = document.getElementById("downloadPageMediaBtn");
const feedbackMsg = document.getElementById("feedbackMsg");

let activeTab = null;
let activeHostname = "";
let excludedDomains = [];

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

async function checkBackendHealth(baseUrl) {
  try {
    const pingReply = await sendRuntimeMessage({ type: "HDM_PING" });
    if (pingReply && pingReply.ok) {
      statusBadge.textContent = "Engine Online";
      statusBadge.classList.add("online");
      return true;
    }
  } catch (_) {}

  try {
    const resp = await fetch(`${baseUrl.replace(/\/$/, "")}/api/health`);
    if (resp.ok) {
      statusBadge.textContent = "Engine Online";
      statusBadge.classList.add("online");
      return true;
    }
  } catch (_) {}
  statusBadge.textContent = "Offline";
  statusBadge.classList.remove("online");
  return false;
}

function renderExcludedTags() {
  excludedDomainsContainer.textContent = "";
  for (const dom of excludedDomains) {
    const tag = document.createElement("span");
    tag.className = "tag";

    const labelSpan = document.createElement("span");
    labelSpan.textContent = dom;

    const removeBtn = document.createElement("button");
    removeBtn.title = "Remove exclusion";
    removeBtn.textContent = "×";
    removeBtn.addEventListener("click", async () => {
      excludedDomains = excludedDomains.filter((d) => d !== dom);
      excludeCurrentDomainEl.checked = isHostExcluded(activeHostname);
      await saveSettings();
      renderExcludedTags();
    });

    tag.appendChild(labelSpan);
    tag.appendChild(removeBtn);
    excludedDomainsContainer.appendChild(tag);
  }
}

function isHostExcluded(host) {
  if (!host) return false;
  const h = host.toLowerCase();
  return excludedDomains.some((d) => h === d || h.endsWith(`.${d}`));
}

async function saveSettings() {
  await EXT.storage.local.set({
    showFloatingPanel: showFloatingPanelEl.checked,
    interceptDownloads: interceptDownloadsEl.checked,
    excludedDomains
  });
  await sendRuntimeMessage({ type: "HDM_SYNC_CONFIG" });
}

document.addEventListener("DOMContentLoaded", async () => {
  const tabs = await EXT.tabs.query({ active: true, currentWindow: true });
  activeTab = tabs && tabs[0] ? tabs[0] : null;
  if (activeTab && activeTab.url && activeTab.url.startsWith("http")) {
    try {
      activeHostname = new URL(activeTab.url).hostname.toLowerCase();
      currentDomainLabel.textContent = `Exclude ${activeHostname}`;
    } catch (_) {}
  } else {
    excludeCurrentDomainEl.disabled = true;
  }

  const cfg = await EXT.storage.local.get({
    backendUrl: DEFAULT_BACKEND_URL,
    showFloatingPanel: true,
    interceptDownloads: true,
    excludedDomains: []
  });

  showFloatingPanelEl.checked = Boolean(cfg.showFloatingPanel);
  interceptDownloadsEl.checked = Boolean(cfg.interceptDownloads);
  excludedDomains = Array.isArray(cfg.excludedDomains) ? cfg.excludedDomains : [];
  excludeCurrentDomainEl.checked = isHostExcluded(activeHostname);
  renderExcludedTags();

  checkBackendHealth(cfg.backendUrl || DEFAULT_BACKEND_URL);

  // Load detected streams for current tab
  if (activeTab && activeTab.id) {
    const reply = await sendRuntimeMessage({
      type: "HDM_GET_TAB_STREAMS",
      tabId: activeTab.id
    });
    if (reply && Array.isArray(reply.streams) && reply.streams.length > 0) {
      streamsCard.style.display = "block";
      streamList.textContent = "";
      for (const s of reply.streams) {
        const row = document.createElement("div");
        row.className = "stream-item";

        const labelSpan = document.createElement("span");
        labelSpan.style.overflow = "hidden";
        labelSpan.style.textOverflow = "ellipsis";
        labelSpan.style.whiteSpace = "nowrap";
        labelSpan.style.maxWidth = "210px";
        labelSpan.textContent = `[${(s.ext || "MP4").toUpperCase()}] ${s.label || s.url}`;

        const dlBtn = document.createElement("button");
        dlBtn.textContent = "Download";
        dlBtn.addEventListener("click", async () => {
          const res = await sendRuntimeMessage({
            type: "HDM_DOWNLOAD",
            url: s.url,
            referrer: activeTab.url || "",
            is_media: s.ext === "m3u8" || s.ext === "mpd"
          });
          feedbackMsg.textContent =
            res && res.ok ? "Stream sent to HDM!" : "Failed to contact HDM.";
        });

        row.appendChild(labelSpan);
        row.appendChild(dlBtn);
        streamList.appendChild(row);
      }
    }
  }
});

showFloatingPanelEl.addEventListener("change", async () => {
  await saveSettings();
  feedbackMsg.textContent = showFloatingPanelEl.checked
    ? "Floating video panel enabled."
    : "Floating video panel disabled.";
});

interceptDownloadsEl.addEventListener("change", async () => {
  await saveSettings();
  feedbackMsg.textContent = interceptDownloadsEl.checked
    ? "Download interception enabled."
    : "Download interception disabled.";
});

excludeCurrentDomainEl.addEventListener("change", async () => {
  if (!activeHostname) return;
  if (excludeCurrentDomainEl.checked) {
    if (!excludedDomains.includes(activeHostname)) {
      excludedDomains.push(activeHostname);
    }
  } else {
    excludedDomains = excludedDomains.filter(
      (d) => d !== activeHostname && !activeHostname.endsWith(`.${d}`)
    );
  }
  await saveSettings();
  renderExcludedTags();
});

downloadPageMediaBtn.addEventListener("click", async () => {
  if (!activeTab || !activeTab.url) return;
  feedbackMsg.textContent = "Sending to HyperDownload Manager...";
  const res = await sendRuntimeMessage({
    type: "HDM_DOWNLOAD",
    url: activeTab.url,
    filename: `${(activeTab.title || "video").replace(/[<>:"/\\|?*]/g, "_")}.mp4`,
    referrer: activeTab.url,
    is_media: true,
    format_id: "best"
  });
  feedbackMsg.textContent =
    res && res.ok ? "Added to HyperDownload Manager ✓" : "Error: Is HDM running?";
});
