const BTIH_REGEX = /xt=urn:bt(?:ih|mh):([A-Za-z0-9]+)/i;
const CONTROL_CHARS_REGEX = /[\u0000-\u001f\u007f]/;
const SHA256_REGEX = /^[a-fA-F0-9]{64}$/;
const KNOWN_MEDIA_HOST_REGEX =
  /(youtube\.com|youtu\.be|vimeo\.com|dailymotion\.com|twitch\.tv|tiktok\.com|soundcloud\.com|twitter\.com|x\.com|facebook\.com\/watch|instagram\.com\/(reel|p)|bilibili\.com|bandcamp\.com|\.m3u8(\?|$)|\.mpd(\?|$))/i;

export function hasControlCharacters(value: string): boolean {
  return CONTROL_CHARS_REGEX.test(value);
}

export function isMagnetUrl(url: string): boolean {
  if (!url || typeof url !== "string") return false;
  const raw = url.trim();
  if (hasControlCharacters(raw)) return false;
  return raw.toLowerCase().startsWith("magnet:?") && BTIH_REGEX.test(raw);
}

export function isTorrentUrl(url: string): boolean {
  if (isMagnetUrl(url)) return true;
  if (!url || typeof url !== "string") return false;
  const raw = url.trim();
  if (hasControlCharacters(raw)) return false;
  try {
    const parsed = new URL(raw);
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      parsed.pathname.toLowerCase().endsWith(".torrent")
    );
  } catch {
    return false;
  }
}

export function isLikelyMediaUrl(url: string): boolean {
  if (!url || typeof url !== "string") return false;
  return KNOWN_MEDIA_HOST_REGEX.test(url.trim());
}

export function validateDownloadUrl(url: string): {
  valid: boolean;
  reason?: string;
} {
  if (!url || typeof url !== "string") {
    return { valid: false, reason: "URL is required." };
  }
  const raw = url.trim();
  if (!raw) {
    return { valid: false, reason: "URL cannot be empty." };
  }
  if (raw.length > 4096) {
    return { valid: false, reason: "URL exceeds maximum allowed length." };
  }
  if (hasControlCharacters(raw)) {
    return { valid: false, reason: "URL contains invalid control characters." };
  }

  const lower = raw.toLowerCase();
  if (
    lower.startsWith("javascript:") ||
    lower.startsWith("data:") ||
    lower.startsWith("file:") ||
    lower.startsWith("vbscript:") ||
    lower.startsWith("blob:")
  ) {
    return { valid: false, reason: "Unsupported or unsafe URL scheme." };
  }

  if (lower.startsWith("magnet:?")) {
    if (!BTIH_REGEX.test(raw)) {
      return {
        valid: false,
        reason: "Invalid magnet URI: missing btih/btmh info hash.",
      };
    }
    return { valid: true };
  }

  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return {
        valid: false,
        reason: "Only http://, https://, and magnet:? links are supported.",
      };
    }
    if (!parsed.hostname) {
      return { valid: false, reason: "URL is missing a valid hostname." };
    }
    return { valid: true };
  } catch {
    return { valid: false, reason: "Malformed URL." };
  }
}

export function validateSha256(digest: string): boolean {
  const trimmed = digest.trim();
  if (!trimmed) return true;
  return SHA256_REGEX.test(trimmed);
}

export function normalizeServerUrl(rawUrl: string): string | null {
  if (!rawUrl || typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || hasControlCharacters(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    if (!parsed.hostname) {
      return null;
    }
    if (parsed.username || parsed.password) {
      return null;
    }
    const cleanPath = parsed.pathname.replace(/\/+$/, "");
    return `${parsed.protocol}//${parsed.host}${cleanPath}`;
  } catch {
    return null;
  }
}

export function isPrivateLanHost(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!lower) return false;
  if (lower === "localhost" || lower === "::1" || lower.endsWith(".local")) {
    return true;
  }
  // IPv4-mapped IPv6
  const mappedMatch = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  const candidate = mappedMatch ? mappedMatch[1] : lower;

  const ipv4Match = candidate.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!ipv4Match) {
    return false;
  }
  const octets = ipv4Match.slice(1).map((n) => Number(n));
  if (octets.some((o) => Number.isNaN(o) || o < 0 || o > 255)) {
    return false;
  }
  const [a, b] = octets;
  if (a === 127) return true; // loopback
  if (a === 10) return true; // RFC1918
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
  if (a === 192 && b === 168) return true; // RFC1918
  return false;
}
