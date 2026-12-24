import { hasControlCharacters, isLikelyMediaUrl, validateDownloadUrl } from "@shared/utils/validators";

export interface PendingDeepLinkIntent {
  type: "add" | "video";
  url: string;
  sourceScheme: string;
}

/**
 * Strictly parses and validates incoming deep links (`hyperdownload://add?url=...`,
 * `hyperdownload://video?url=...`, or `magnet:?xt=urn:btih:...`).
 * Always returns an intent for user confirmation — never triggers an auto-download.
 */
export function parseIncomingDeepLink(rawUrl: string): PendingDeepLinkIntent | null {
  if (!rawUrl || typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 4096 || hasControlCharacters(trimmed)) {
    return null;
  }

  const lower = trimmed.toLowerCase();
  if (lower.startsWith("magnet:?")) {
    const check = validateDownloadUrl(trimmed);
    if (!check.valid) return null;
    return {
      type: "add",
      url: trimmed,
      sourceScheme: "magnet",
    };
  }

  if (!lower.startsWith("hyperdownload://")) {
    return null;
  }

  try {
    const parsed = new URL(trimmed);
    const action = (parsed.hostname || parsed.pathname.replace(/^\/+/, "")).toLowerCase();
    const targetUrl = parsed.searchParams.get("url")?.trim() || "";
    if (!targetUrl) return null;

    const check = validateDownloadUrl(targetUrl);
    if (!check.valid) return null;

    if (action === "video" || action === "extract" || isLikelyMediaUrl(targetUrl)) {
      return {
        type: "video",
        url: targetUrl,
        sourceScheme: "hyperdownload",
      };
    }

    if (action === "add" || action === "download" || action === "") {
      return {
        type: "add",
        url: targetUrl,
        sourceScheme: "hyperdownload",
      };
    }
    return null;
  } catch {
    return null;
  }
}
