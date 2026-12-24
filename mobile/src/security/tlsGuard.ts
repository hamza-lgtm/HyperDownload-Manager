import { isPrivateLanHost, normalizeServerUrl } from "@shared/utils/validators";

export interface EndpointValidationResult {
  valid: boolean;
  normalizedUrl?: string;
  isSecureTls: boolean;
  isPrivateLan: boolean;
  warning?: string;
  error?: string;
}

/**
 * Enforce TLS for remote endpoints.
 * Plain HTTP is strictly blocked for public/remote hosts and only allowed for private LAN
 * hosts when the user explicitly opts into `allowInsecureLan`.
 */
export function validateServerEndpoint(
  rawUrl: string,
  allowInsecureLan = false
): EndpointValidationResult {
  const normalized = normalizeServerUrl(rawUrl);
  if (!normalized) {
    return {
      valid: false,
      isSecureTls: false,
      isPrivateLan: false,
      error: "Enter a valid server URL starting with https:// (e.g. https://hdm.example.com).",
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    return {
      valid: false,
      isSecureTls: false,
      isPrivateLan: false,
      error: "Malformed server URL.",
    };
  }

  const isHttps = parsed.protocol === "https:";
  const isPrivate = isPrivateLanHost(parsed.hostname);

  if (isHttps) {
    return {
      valid: true,
      normalizedUrl: normalized,
      isSecureTls: true,
      isPrivateLan: isPrivate,
    };
  }

  if (!isPrivate) {
    return {
      valid: false,
      isSecureTls: false,
      isPrivateLan: false,
      error:
        "HTTPS is mandatory for remote/public servers to protect tokens and downloads in transit.",
    };
  }

  if (!allowInsecureLan) {
    return {
      valid: false,
      isSecureTls: false,
      isPrivateLan: true,
      error:
        "Plain HTTP on a private LAN is disabled by default. Enable 'Allow local LAN HTTP' only on a trusted network.",
    };
  }

  return {
    valid: true,
    normalizedUrl: normalized,
    isSecureTls: false,
    isPrivateLan: true,
    warning:
      "Connected over unencrypted LAN HTTP. Enable TLS (--ssl-cert / --ssl-key) on the backend for full transport security.",
  };
}

export function deriveWsBaseUrl(httpBaseUrl: string): string {
  const normalized = normalizeServerUrl(httpBaseUrl);
  if (!normalized) {
    throw new Error("Invalid server URL for WebSocket derivation.");
  }
  if (normalized.startsWith("https://")) {
    return "wss://" + normalized.slice("https://".length);
  }
  return "ws://" + normalized.slice("http://".length);
}
