import dns from 'node:dns/promises';
import net from 'node:net';
import type { CalendarSourceAdapter } from '../types.js';

export interface UrlCalendarSourceOptions {
  allowedHostnames?: string[];
  timeoutMs?: number; // default: 10000 (10s)
  maxBytes?: number; // default: 5MB
}

/**
 * Checks whether an IP address belongs to a private, loopback, link-local,
 * carrier-grade NAT, or multicast/reserved network range.
 */
export function isPrivateOrReservedIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map((p) => parseInt(p, 10));
    if (parts.length !== 4 || parts.some((p) => isNaN(p) || p < 0 || p > 255)) {
      return true;
    }
    const b0 = parts[0];
    const b1 = parts[1];
    const b2 = parts[2];
    if (b0 === undefined || b1 === undefined) return true;
    if (b0 === 0) return true; // 0.0.0.0/8 (current network)
    if (b0 === 10) return true; // 10.0.0.0/8 (private)
    if (b0 === 127) return true; // 127.0.0.0/8 (loopback)
    if (b0 === 169 && b1 === 254) return true; // 169.254.0.0/16 (link-local / AWS metadata)
    if (b0 === 172 && b1 >= 16 && b1 <= 31) return true; // 172.16.0.0/12 (private)
    if (b0 === 192 && b1 === 168) return true; // 192.168.0.0/16 (private)
    if (b0 === 100 && b1 >= 64 && b1 <= 127) return true; // 100.64.0.0/10 (carrier-grade NAT)
    if (b0 === 192 && b1 === 0 && b2 === 2) return true; // 192.0.2.0/24 (TEST-NET-1)
    if (b0 === 198 && b1 === 51 && b2 === 100) return true; // 198.51.100.0/24 (TEST-NET-2)
    if (b0 === 203 && b1 === 0 && b2 === 113) return true; // 203.0.113.0/24 (TEST-NET-3)
    if (b0 >= 224) return true; // 224.0.0.0/4 (multicast & reserved)
    return false;
  }

  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    if (lower === '::1' || lower === '::') return true; // loopback & unspecified
    if (lower.startsWith('fe80:')) return true; // link-local
    if (lower.startsWith('fc') || lower.startsWith('fd')) return true; // unique local (fc00::/7)
    if (lower.startsWith('ff')) return true; // multicast
    if (lower.startsWith('::ffff:')) {
      const v4Part = lower.slice(7);
      if (net.isIPv4(v4Part)) {
        return isPrivateOrReservedIp(v4Part);
      }
    }
    return false;
  }

  return true; // Unrecognized format -> reject safely
}

/**
 * Universal secret redaction for calendar URLs, query parameters, basic auth,
 * and error messages containing sensitive credentials.
 */
export function redactSensitiveUrl(text: string): string {
  if (!text) return text;
  let sanitized = text;
  // Redact basic auth: https://user:pass@host
  sanitized = sanitized.replace(/(https?:\/\/)([^:\s/@]+):([^@\s/]+)@/gi, '$1[REDACTED]:[REDACTED]@');
  // Redact sensitive query parameters
  sanitized = sanitized.replace(
    /([?&](?:authtoken|token|key|secret|pass|password|auth|sig|signature)=)([^&\s#]+)/gi,
    '$1[REDACTED]',
  );
  return sanitized;
}

export class UrlCalendarSourceAdapter implements CalendarSourceAdapter {
  private readonly allowedHostnames: string[];
  private readonly timeoutMs: number;
  private readonly maxBytes: number;

  constructor(
    private readonly rawUrl: string,
    options?: UrlCalendarSourceOptions,
  ) {
    this.allowedHostnames = (options?.allowedHostnames ?? ['iitjodhpurbsc.futurense.com']).map((h) =>
      h.toLowerCase().trim(),
    );
    this.timeoutMs = options?.timeoutMs ?? 10000;
    this.maxBytes = options?.maxBytes ?? 5 * 1024 * 1024; // 5 MB

    // Validate URL syntax and security constraints on creation
    this.validateUrl(rawUrl);
  }

  private validateUrl(urlStr: string): URL {
    let parsed: URL;
    try {
      parsed = new URL(urlStr);
    } catch {
      throw new Error('Invalid calendar feed URL format.');
    }

    // Must be HTTPS
    if (parsed.protocol !== 'https:') {
      throw new Error(`Insecure calendar feed protocol: "${parsed.protocol}". HTTPS is strictly required.`);
    }

    // Must match allowlist
    const hostname = parsed.hostname.toLowerCase();
    const isAllowed = this.allowedHostnames.some(
      (allowed) => hostname === allowed || hostname.endsWith(`.${allowed}`),
    );

    if (!isAllowed) {
      throw new Error(
        `Calendar feed host "${hostname}" is not authorized. Must match: ${this.allowedHostnames.join(', ')}`,
      );
    }

    return parsed;
  }

  /**
   * Resolves the target hostname and asserts that no resolved IP addresses
   * fall within private or reserved networks (SSRF defense).
   */
  async resolveAndValidateHost(hostname: string): Promise<void> {
    if (net.isIP(hostname)) {
      if (isPrivateOrReservedIp(hostname)) {
        throw new Error(`SSRF validation failed: IP address "${hostname}" is private or reserved.`);
      }
      return;
    }

    try {
      const addresses = await dns.lookup(hostname, { all: true });
      if (!addresses || addresses.length === 0) {
        throw new Error(`DNS resolution failed for hostname "${hostname}".`);
      }
      for (const record of addresses) {
        if (isPrivateOrReservedIp(record.address)) {
          throw new Error(
            `SSRF validation failed: Hostname "${hostname}" resolved to private/reserved IP "${record.address}".`,
          );
        }
      }
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('SSRF validation failed')) {
        throw err;
      }
      throw new Error(
        `Failed to resolve calendar feed hostname "${hostname}": ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async getCalendarContent(): Promise<string> {
    const targetUrl = this.validateUrl(this.rawUrl);
    await this.resolveAndValidateHost(targetUrl.hostname);

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const response = await fetch(targetUrl.toString(), {
        method: 'GET',
        headers: {
          Accept: 'text/calendar, text/plain, */*',
          'User-Agent': 'BS-IITJ-Chancellor-Shiba/1.0',
        },
        signal: controller.signal,
        redirect: 'manual', // Manual redirect control to prevent credential leakage and SSRF bypass
      });

      // Handle controlled single-hop redirect
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location) {
          throw new Error(`Feed server returned redirect (${response.status}) with no Location header.`);
        }

        const redirectUrl = new URL(location, targetUrl);

        // Strict validation of redirected URL
        this.validateUrl(redirectUrl.toString());
        await this.resolveAndValidateHost(redirectUrl.hostname);

        if (redirectUrl.hostname.toLowerCase() !== targetUrl.hostname.toLowerCase()) {
          throw new Error(
            `Cross-origin redirect to "${redirectUrl.hostname}" blocked to protect authentication credentials.`,
          );
        }

        // Single controlled redirect within same host
        return await this.fetchWithContentLimit(redirectUrl.toString());
      }

      if (!response.ok) {
        throw new Error(`Calendar feed fetch failed with HTTP status ${response.status} (${response.statusText}).`);
      }

      return await this.readResponseWithLimit(response);
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        throw new Error(`Calendar feed request timed out after ${this.timeoutMs}ms.`);
      }
      const rawMsg = err instanceof Error ? err.message : String(err);
      throw new Error(redactSensitiveUrl(rawMsg));
    } finally {
      clearTimeout(timeout);
    }
  }

  private async fetchWithContentLimit(url: string): Promise<string> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await fetch(url, {
        method: 'GET',
        headers: {
          Accept: 'text/calendar, text/plain, */*',
          'User-Agent': 'BS-IITJ-Chancellor-Shiba/1.0',
        },
        signal: controller.signal,
        redirect: 'manual', // Enforce manual: reject multi-hop redirects
      });

      if (res.status >= 300 && res.status < 400) {
        throw new Error('Multiple redirects are not permitted for calendar feed sources.');
      }

      if (!res.ok) {
        throw new Error(`Redirected calendar feed fetch failed with HTTP ${res.status}.`);
      }
      return await this.readResponseWithLimit(res);
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : String(err);
      throw new Error(redactSensitiveUrl(rawMsg));
    } finally {
      clearTimeout(timeout);
    }
  }

  private async readResponseWithLimit(response: Response): Promise<string> {
    const contentLength = response.headers.get('content-length');
    if (contentLength && parseInt(contentLength, 10) > this.maxBytes) {
      throw new Error(`Calendar feed response size exceeds maximum allowed limit of ${this.maxBytes} bytes.`);
    }

    const text = await response.text();
    if (Buffer.byteLength(text, 'utf-8') > this.maxBytes) {
      throw new Error(`Calendar feed response size exceeds maximum allowed limit of ${this.maxBytes} bytes.`);
    }

    return text;
  }

  /**
   * Returns a sanitized URL for logging and UI display with secrets/tokens redacted.
   */
  getSourceIdentifier(): string {
    try {
      const parsed = new URL(this.rawUrl);
      if (parsed.password) parsed.password = '[REDACTED]';
      if (parsed.username) parsed.username = '[REDACTED]';
      parsed.searchParams.forEach((_val, key) => {
        if (/token|key|secret|pass|auth|sig/i.test(key)) {
          parsed.searchParams.set(key, '[REDACTED]');
        }
      });
      return parsed.toString();
    } catch {
      return redactSensitiveUrl(this.rawUrl);
    }
  }

  getSourceType(): 'file' | 'url' {
    return 'url';
  }
}

