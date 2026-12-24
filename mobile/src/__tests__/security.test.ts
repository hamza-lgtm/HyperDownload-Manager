import { validateDownloadUrl, validateSha256, isPrivateLanHost } from "@shared/utils/validators";
import { validateServerEndpoint, deriveWsBaseUrl } from "../security/tlsGuard";
import { parseIncomingDeepLink } from "../security/deepLinkValidator";

describe("TLS Guard", () => {
  it("allows HTTPS for both public and private hosts", () => {
    const pub = validateServerEndpoint("https://hdm.example.com/");
    expect(pub.valid).toBe(true);
    expect(pub.isSecureTls).toBe(true);
    expect(pub.normalizedUrl).toBe("https://hdm.example.com");
    expect(deriveWsBaseUrl("https://hdm.example.com")).toBe("wss://hdm.example.com");

    const priv = validateServerEndpoint("https://192.168.1.10:17650");
    expect(priv.valid).toBe(true);
    expect(priv.isSecureTls).toBe(true);
    expect(priv.isPrivateLan).toBe(true);
  });

  it("blocks plain HTTP on public hosts even if LAN opt-in is enabled", () => {
    const res = validateServerEndpoint("http://hdm.example.com:17650", true);
    expect(res.valid).toBe(false);
    expect(res.error).toMatch(/HTTPS is mandatory/i);
  });

  it("requires explicit opt-in for private LAN HTTP and emits warning", () => {
    const blocked = validateServerEndpoint("http://192.168.1.50:17650", false);
    expect(blocked.valid).toBe(false);
    expect(blocked.isPrivateLan).toBe(true);

    const allowed = validateServerEndpoint("http://192.168.1.50:17650", true);
    expect(allowed.valid).toBe(true);
    expect(allowed.isSecureTls).toBe(false);
    expect(allowed.warning).toBeTruthy();
    expect(deriveWsBaseUrl("http://192.168.1.50:17650")).toBe("ws://192.168.1.50:17650");
  });

  it("rejects credentials embedded in server URL", () => {
    const res = validateServerEndpoint("https://user:pass@hdm.example.com", true);
    expect(res.valid).toBe(false);
  });
});

describe("URL, SHA-256 & Deep Link Validators", () => {
  it("recognizes private LAN hosts accurately", () => {
    expect(isPrivateLanHost("127.0.0.1")).toBe(true);
    expect(isPrivateLanHost("10.0.0.5")).toBe(true);
    expect(isPrivateLanHost("172.16.1.1")).toBe(true);
    expect(isPrivateLanHost("192.168.0.10")).toBe(true);
    expect(isPrivateLanHost("localhost")).toBe(true);
    expect(isPrivateLanHost("8.8.8.8")).toBe(false);
    expect(isPrivateLanHost("172.32.0.1")).toBe(false);
  });

  it("validates download URLs and rejects unsafe schemes", () => {
    expect(validateDownloadUrl("https://cdn.example.com/file.zip").valid).toBe(true);
    expect(
      validateDownloadUrl("magnet:?xt=urn:btih:2A9353C5ED9DB8FA301396F8B86A39BF98C4B09B").valid
    ).toBe(true);
    expect(validateDownloadUrl("javascript:alert(1)").valid).toBe(false);
    expect(validateDownloadUrl("file:///etc/passwd").valid).toBe(false);
    expect(validateDownloadUrl("data:text/plain,hello").valid).toBe(false);
    expect(validateDownloadUrl("magnet:?dn=NoHash").valid).toBe(false);
  });

  it("validates optional SHA-256 digests", () => {
    expect(validateSha256("")).toBe(true);
    expect(validateSha256("a".repeat(64))).toBe(true);
    expect(validateSha256("zzzz")).toBe(false);
  });

  it("parses safe deep links into confirmation intents", () => {
    const addIntent = parseIncomingDeepLink(
      "hyperdownload://add?url=https%3A%2F%2Fexample.com%2Fapp.zip"
    );
    expect(addIntent).toEqual({
      type: "add",
      url: "https://example.com/app.zip",
      sourceScheme: "hyperdownload",
    });

    const videoIntent = parseIncomingDeepLink(
      "hyperdownload://video?url=https%3A%2F%2Fyoutube.com%2Fwatch%3Fv%3Dabc"
    );
    expect(videoIntent?.type).toBe("video");

    const magIntent = parseIncomingDeepLink(
      "magnet:?xt=urn:btih:2A9353C5ED9DB8FA301396F8B86A39BF98C4B09B"
    );
    expect(magIntent?.type).toBe("add");
    expect(magIntent?.sourceScheme).toBe("magnet");

    expect(
      parseIncomingDeepLink("hyperdownload://add?url=javascript%3Aalert(1)")
    ).toBeNull();
  });
});
