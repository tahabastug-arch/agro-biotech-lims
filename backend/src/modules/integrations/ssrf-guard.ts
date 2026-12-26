import net from 'node:net';
import { AppError } from '../../security/errors.js';

const METADATA_HOSTNAMES = new Set([
  'metadata.google.internal',
  'metadata.goog',
  'instance-data',
  'metadata',
]);

function isIpv4BlockedAlways(ip: string): boolean {
  const parts = ip.split('.').map((n) => Number.parseInt(n, 10));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts as [number, number, number, number];
  // 0.0.0.0/8 (unspecified), 169.254.0.0/16 (link-local & cloud metadata 169.254.169.254),
  // 100.64.0.0/10 (CGNAT / cloud internal metadata), 224.0.0.0/4+ (multicast/reserved)
  if (a === 0) return true;
  if (a === 169 && b === 254) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  return false;
}

function isIpv4Loopback(ip: string): boolean {
  const parts = ip.split('.').map((n) => Number.parseInt(n, 10));
  return parts.length === 4 && parts[0] === 127;
}

function isIpv4PrivateLan(ip: string): boolean {
  const parts = ip.split('.').map((n) => Number.parseInt(n, 10));
  if (parts.length !== 4) return false;
  const [a, b] = parts as [number, number, number, number];
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

function isIpv6BlockedAlways(rawHost: string): boolean {
  const normalized = rawHost.replace(/^\[|\]$/g, '').toLowerCase();
  if (normalized === '::' || normalized === '0:0:0:0:0:0:0:0') return true;
  // Link-local fe80::/10, multicast ff00::/8
  if (/^fe[89ab]/.test(normalized)) return true;
  if (normalized.startsWith('ff')) return true;
  // IPv4-mapped IPv6 (::ffff:169.254.169.254 or hex)
  if (normalized.startsWith('::ffff:')) {
    const mapped = normalized.slice('::ffff:'.length);
    if (net.isIP(mapped) === 4) {
      return isIpv4BlockedAlways(mapped);
    }
    // Hex form of 169.254.x.x is a9fe:xxxx
    if (mapped.startsWith('a9fe:')) return true;
  }
  return false;
}

function isLoopbackHost(hostname: string): boolean {
  const clean = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return clean === 'localhost' || clean === '::1' || (net.isIP(clean) === 4 && isIpv4Loopback(clean));
}

function isPrivateLanHost(hostname: string): boolean {
  const clean = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (net.isIP(clean) === 4) {
    return isIpv4PrivateLan(clean);
  }
  if (clean.endsWith('.local') || clean.endsWith('.internal')) {
    return !METADATA_HOSTNAMES.has(clean);
  }
  return false;
}

/**
 * Validates an outgoing webhook target URL with SSRF protection:
 * - Blocks non-HTTP(S) schemes and embedded credentials.
 * - Permanently blocks link-local / cloud metadata IPs (169.254.169.254, fe80::/10, 0.0.0.0/8, metadata.google.internal).
 * - Requires HTTPS by default; permits HTTP only for explicitly allowed local/intranet endpoints
 *   when `WEBHOOK_ALLOW_LOCAL_HTTP=true` or in test environment for loopback addresses.
 */
export function assertSafeWebhookTargetUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new AppError(400, 'INVALID_WEBHOOK_URL', 'Geçerli bir webhook hedef URL adresi giriniz.');
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new AppError(
      400,
      'UNSAFE_WEBHOOK_URL',
      'Webhook hedef URL yalnızca HTTPS (veya izinli yerel HTTP) protokolünü kullanabilir.'
    );
  }

  if (parsed.username || parsed.password) {
    throw new AppError(400, 'UNSAFE_WEBHOOK_URL', 'Webhook URL içinde gömülü kullanıcı adı/parola bulunamaz.');
  }

  const hostLower = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!hostLower) {
    throw new AppError(400, 'INVALID_WEBHOOK_URL', 'Webhook hedef sunucu adı boş olamaz.');
  }

  if (METADATA_HOSTNAMES.has(hostLower)) {
    throw new AppError(
      400,
      'SSRF_BLOCKED_URL',
      'Bulut metadata ve bağlantı-yerel (link-local) hedefleri güvenlik nedeniyle engellenmiştir.'
    );
  }

  const ipVersion = net.isIP(hostLower);
  if (ipVersion === 4 && isIpv4BlockedAlways(hostLower)) {
    throw new AppError(
      400,
      'SSRF_BLOCKED_URL',
      'Link-local, metadata (169.254.x.x) veya ayrılmış IP adreslerine webhook gönderimi yasaktır.'
    );
  }
  if (ipVersion === 6 && isIpv6BlockedAlways(hostLower)) {
    throw new AppError(
      400,
      'SSRF_BLOCKED_URL',
      'Link-local veya ayrılmış IPv6 adreslerine webhook gönderimi yasaktır.'
    );
  }

  const allowLocalHttp =
    process.env.WEBHOOK_ALLOW_LOCAL_HTTP === 'true' || process.env.NODE_ENV === 'test';
  const allowIntranet = process.env.WEBHOOK_ALLOW_INTRANET === 'true';

  if (parsed.protocol === 'http:') {
    const allowedLocal = allowLocalHttp && isLoopbackHost(hostLower);
    const allowedLan = allowIntranet && isPrivateLanHost(hostLower);
    if (!allowedLocal && !allowedLan) {
      throw new AppError(
        400,
        'SSRF_HTTPS_REQUIRED',
        'Güvenlik gereği webhook hedef URL yalnızca HTTPS olabilir (yerel/kurum içi HTTP yalnızca açıkça izinli adreslerde kullanılabilir).'
      );
    }
  } else {
    // Even for https://, block loopback/private unless explicitly enabled
    if (isLoopbackHost(hostLower) && !allowLocalHttp) {
      throw new AppError(
        400,
        'SSRF_BLOCKED_URL',
        'Yerel loopback adreslerine webhook gönderimi varsayılan olarak kapalıdır.'
      );
    }
    if (isPrivateLanHost(hostLower) && !allowIntranet && !allowLocalHttp) {
      throw new AppError(
        400,
        'SSRF_BLOCKED_URL',
        'İç ağ IP adreslerine webhook gönderimi için WEBHOOK_ALLOW_INTRANET=true ayarı gereklidir.'
      );
    }
  }

  return parsed;
}
