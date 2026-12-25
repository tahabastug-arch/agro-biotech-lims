import type { DesktopLifecyclePhase, DesktopStatusSnapshot } from './orchestrator.js';

export interface PublicRendererStatus {
  phase: DesktopLifecyclePhase;
  message: string;
  errorCode: string | null;
  canRetry: boolean;
}

/**
 * Strips internal loopback ports and URLs before sending status snapshots over IPC
 * to the sandboxed splash screen renderer.
 */
export function toPublicRendererStatus(snapshot: DesktopStatusSnapshot): PublicRendererStatus {
  return {
    phase: snapshot.phase,
    message: snapshot.message,
    errorCode: snapshot.errorCode,
    canRetry: snapshot.canRetry,
  };
}

/**
 * Strict origin allowlist for privileged desktop IPC channels (offline update verifier):
 * permits ONLY the active local backend origin http://127.0.0.1:<backendPort> (never splash.html).
 */
export function isAllowedBackendOriginUrl(
  targetUrl: string,
  allowedBackendUrl: string | null
): boolean {
  if (!allowedBackendUrl) {
    return false;
  }
  try {
    const parsedTarget = new URL(targetUrl);
    const parsedAllowed = new URL(allowedBackendUrl);
    return (
      parsedTarget.protocol === 'http:' &&
      parsedTarget.hostname === '127.0.0.1' &&
      parsedTarget.origin === parsedAllowed.origin
    );
  } catch {
    return false;
  }
}

/**
 * Strict navigation & redirect allowlist for Electron BrowserWindow:
 * permits ONLY the exact bundled splash.html file:// URL and the exact 127.0.0.1:<backendPort> origin.
 * Blocks all other file:// paths, localhost, [::1], LAN IPs, and external http(s) URLs.
 */
export function isAllowedWindowNavigationUrl(
  targetUrl: string,
  allowedSplashFileUrl: string,
  allowedBackendUrl: string | null
): boolean {
  if (targetUrl === allowedSplashFileUrl) {
    return true;
  }
  return isAllowedBackendOriginUrl(targetUrl, allowedBackendUrl);
}
