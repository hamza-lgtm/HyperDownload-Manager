import * as Crypto from "expo-crypto";
import * as FileSystem from "expo-file-system";
import * as Sharing from "expo-sharing";
import type { DownloadItem } from "@shared/types";
import { mobileAuthService } from "./mobileAuthService";

export interface LocalSaveResult {
  localUri: string;
  sha256Verified: boolean;
  actualSha256?: string;
}

function sanitizeLocalName(name: string): string {
  const base = name.split(/[/\\]/).pop() || "download.bin";
  return base.replace(/[<>:"|?*\x00-\x1f]/g, "_").slice(0, 140) || "download.bin";
}

/**
 * Downloads a completed server file into the app's sandboxed document directory
 * using the authenticated `/api/downloads/{id}/file` stream endpoint, verifies SHA-256
 * when provided, and optionally opens the native OS Share Sheet.
 */
export async function saveAndShareDownloadToDevice(
  item: DownloadItem,
  options?: {
    onProgress?: (fraction: number) => void;
    shareAfterSave?: boolean;
  }
): Promise<LocalSaveResult> {
  const profile = await mobileAuthService.getServerProfile();
  if (!profile) {
    throw new Error("Not connected to a server.");
  }
  const token = await mobileAuthService.getValidAccessToken();
  if (!token) {
    throw new Error("Session expired. Please sign in again.");
  }

  const downloadsDir = `${FileSystem.documentDirectory}downloads/`;
  const dirInfo = await FileSystem.getInfoAsync(downloadsDir);
  if (!dirInfo.exists) {
    await FileSystem.makeDirectoryAsync(downloadsDir, { intermediates: true });
  }

  const safeName = sanitizeLocalName(item.filename);
  const localUri = `${downloadsDir}${safeName}`;
  const remoteUrl = `${profile.baseUrl}/api/downloads/${encodeURIComponent(item.id)}/file`;

  const resumable = FileSystem.createDownloadResumable(
    remoteUrl,
    localUri,
    {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    },
    (progressEvent) => {
      if (
        options?.onProgress &&
        progressEvent.totalBytesExpectedToWrite > 0
      ) {
        options.onProgress(
          Math.min(
            1,
            progressEvent.totalBytesWritten / progressEvent.totalBytesExpectedToWrite
          )
        );
      }
    }
  );

  const result = await resumable.downloadAsync();
  if (!result || result.status < 200 || result.status >= 300) {
    throw new Error(`Failed to fetch file from server (HTTP ${result?.status || 0})`);
  }

  let sha256Verified = false;
  let actualSha256: string | undefined;

  if (item.checksum_sha256) {
    const base64Content = await FileSystem.readAsStringAsync(result.uri, {
      encoding: FileSystem.EncodingType.Base64,
    });
    actualSha256 = await Crypto.digestStringAsync(
      Crypto.CryptoDigestAlgorithm.SHA256,
      base64Content,
      { encoding: Crypto.CryptoEncoding.HEX }
    );
    sha256Verified =
      actualSha256.toLowerCase() === item.checksum_sha256.toLowerCase();
  }

  if (options?.shareAfterSave !== false) {
    const canShare = await Sharing.isAvailableAsync();
    if (canShare) {
      await Sharing.shareAsync(result.uri, {
        mimeType: item.mime_type || undefined,
        dialogTitle: `Share ${safeName}`,
      });
    }
  }

  return {
    localUri: result.uri,
    sha256Verified,
    actualSha256,
  };
}
