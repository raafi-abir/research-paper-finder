const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;
const VALID_HOSTNAME_RE = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i;

const DEFAULT_ERROR_REDIRECT = "/login?error=verification_failed";

export interface PublicOriginInput {
  /** Internal request.url (may contain bind addresses like 0.0.0.0:3000). */
  requestUrl?: string | null;
  /** x-forwarded-host header from hosting proxy. */
  forwardedHost?: string | null;
  /** x-forwarded-proto header from hosting proxy. */
  forwardedProto?: string | null;
  /** HTTP Host header. */
  host?: string | null;
  /** Configured NEXT_PUBLIC_APP_URL value (optional). */
  appUrl?: string | null;
  /** Whether running in production (requires HTTPS and disables localhost fallback). */
  isProduction: boolean;
  /**
   * Optional explicit allowlist of trusted public hosts (host or host:port).
   * When omitted, only hosts matching configured appUrl (or localhost in non-production)
   * are trusted to prevent Host/x-forwarded-host poisoning.
   */
  allowedHosts?: readonly string[];
}

interface ParsedHost {
  host: string;
  hostname: string;
  port: string;
}

interface ParsedOrigin {
  origin: string;
  host: string;
  hostname: string;
  protocol: "http:" | "https:";
}

function isLocalHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === "localhost" || lower === "127.0.0.1" || lower === "::1" || lower === "[::1]";
}

function isUnspecifiedBindHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === "0.0.0.0" || lower === "::" || lower === "[::]";
}

function parseFirstHeaderValue(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== "string") return null;
  if (CONTROL_CHAR_RE.test(raw)) return null;
  const first = raw.split(",")[0]?.trim();
  return first ? first : null;
}

function parseSafeHostHeader(raw: string | null | undefined): ParsedHost | null {
  const candidate = parseFirstHeaderValue(raw);
  if (!candidate) return null;

  if (/[\s/\\?#@%;]/.test(candidate)) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(`https://${candidate}`);
  } catch {
    return null;
  }

  if (
    parsed.username ||
    parsed.password ||
    parsed.pathname !== "/" ||
    parsed.search ||
    parsed.hash
  ) {
    return null;
  }

  const hostname = parsed.hostname.toLowerCase();
  if (!hostname || isUnspecifiedBindHost(hostname)) {
    return null;
  }

  const isBracketedIpv6Local = hostname === "[::1]";
  if (!isBracketedIpv6Local && !VALID_HOSTNAME_RE.test(hostname)) {
    return null;
  }

  // Reject consecutive dots or leading/trailing dots in domain names.
  if (hostname.includes("..") || hostname.startsWith(".") || hostname.endsWith(".")) {
    return null;
  }

  return {
    host: parsed.host.toLowerCase(),
    hostname,
    port: parsed.port,
  };
}

function parseSafeProtoHeader(raw: string | null | undefined): "http:" | "https:" | "invalid" | null {
  if (raw === null || raw === undefined || raw.trim() === "") {
    return null;
  }
  if (CONTROL_CHAR_RE.test(raw)) {
    return "invalid";
  }
  const first = raw.split(",")[0]?.trim().toLowerCase();
  if (first === "https") return "https:";
  if (first === "http") return "http:";
  return "invalid";
}

function parseConfiguredOrigin(
  appUrl: string | null | undefined,
  isProduction: boolean
): ParsedOrigin | null {
  if (!appUrl || typeof appUrl !== "string") return null;
  const trimmed = appUrl.trim();
  if (!trimmed || CONTROL_CHAR_RE.test(trimmed)) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return null;
  }
  if (parsed.username || parsed.password) {
    return null;
  }

  const hostname = parsed.hostname.toLowerCase();
  if (!hostname || isUnspecifiedBindHost(hostname)) {
    return null;
  }

  if (isProduction && (parsed.protocol !== "https:" || isLocalHostname(hostname))) {
    return null;
  }

  return {
    origin: parsed.origin,
    host: parsed.host.toLowerCase(),
    hostname,
    protocol: parsed.protocol,
  };
}

function isTrustedHost(
  candidate: ParsedHost,
  configuredOrigin: ParsedOrigin | null,
  allowedHosts: readonly string[] | undefined,
  isProduction: boolean
): boolean {
  if (isUnspecifiedBindHost(candidate.hostname)) {
    return false;
  }

  if (isLocalHostname(candidate.hostname)) {
    return !isProduction;
  }

  if (allowedHosts && allowedHosts.length > 0) {
    const normalizedAllowlist = allowedHosts.map((h) => h.trim().toLowerCase()).filter(Boolean);
    if (
      normalizedAllowlist.includes(candidate.host) ||
      normalizedAllowlist.includes(candidate.hostname)
    ) {
      return true;
    }
  }

  if (configuredOrigin) {
    if (
      candidate.host === configuredOrigin.host ||
      candidate.hostname === configuredOrigin.hostname
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Resolves a validated, trusted public origin for auth callback redirects.
 *
 * Priority:
 * 1. Trusted x-forwarded-host + valid x-forwarded-proto from the hosting proxy.
 * 2. Valid Host header matching a trusted host (or localhost in non-production).
 * 3. Validated NEXT_PUBLIC_APP_URL fallback.
 * 4. Localhost origin from requestUrl in explicitly non-production environments.
 *
 * Returns null when no trusted public origin can be established so callers can
 * emit a safe relative 307 Location header instead of leaking 0.0.0.0 or
 * trusting attacker-controlled host headers.
 */
export function resolveSafePublicOrigin(input: PublicOriginInput): string | null {
  const {
    requestUrl,
    forwardedHost,
    forwardedProto,
    host,
    appUrl,
    isProduction,
    allowedHosts,
  } = input;

  const configuredOrigin = parseConfiguredOrigin(appUrl, isProduction);
  const parsedFwdProto = parseSafeProtoHeader(forwardedProto);

  let requestProto: "http:" | "https:" | null = null;
  let requestHostname: string | null = null;
  let requestOrigin: string | null = null;

  if (requestUrl) {
    try {
      const parsedReq = new URL(requestUrl);
      if (parsedReq.protocol === "https:" || parsedReq.protocol === "http:") {
        requestProto = parsedReq.protocol;
      }
      requestHostname = parsedReq.hostname.toLowerCase();
      requestOrigin = parsedReq.origin;
    } catch {
      // Ignore unparseable internal requestUrl.
    }
  }

  // 1. Trusted x-forwarded-host and x-forwarded-proto
  const parsedFwdHost = parseSafeHostHeader(forwardedHost);
  if (
    parsedFwdHost &&
    parsedFwdProto !== "invalid" &&
    isTrustedHost(parsedFwdHost, configuredOrigin, allowedHosts, isProduction)
  ) {
    const isLocal = isLocalHostname(parsedFwdHost.hostname);
    if (isProduction) {
      if (parsedFwdProto === "http:") {
        // Never emit insecure HTTP redirects in production.
        return configuredOrigin?.origin ?? null;
      }
      return `https://${parsedFwdHost.host}`;
    }
    const proto = parsedFwdProto ?? (isLocal ? (requestProto ?? "http:") : "https:");
    return `${proto}//${parsedFwdHost.host}`;
  }

  // 2. Valid trusted Host header
  const parsedHost = parseSafeHostHeader(host);
  if (
    parsedHost &&
    parsedFwdProto !== "invalid" &&
    isTrustedHost(parsedHost, configuredOrigin, allowedHosts, isProduction)
  ) {
    const isLocal = isLocalHostname(parsedHost.hostname);
    if (isProduction) {
      if (parsedFwdProto === "http:") {
        return configuredOrigin?.origin ?? null;
      }
      return `https://${parsedHost.host}`;
    }
    const proto = parsedFwdProto ?? (isLocal ? (requestProto ?? "http:") : "https:");
    return `${proto}//${parsedHost.host}`;
  }

  // 3. Validated configured NEXT_PUBLIC_APP_URL fallback
  if (configuredOrigin) {
    return configuredOrigin.origin;
  }

  // 4. Localhost fallback strictly in non-production environments
  if (
    !isProduction &&
    requestOrigin &&
    requestHostname &&
    isLocalHostname(requestHostname) &&
    !isUnspecifiedBindHost(requestHostname)
  ) {
    return requestOrigin;
  }

  return null;
}

/**
 * Validates that a callback redirect target is strictly a safe relative path
 * on the same origin (single leading slash, no backslashes, no control chars).
 */
export function buildSafeRelativeCallbackLocation(
  destination: string,
  fallback = DEFAULT_ERROR_REDIRECT
): string {
  if (!destination || typeof destination !== "string") {
    return fallback;
  }
  if (
    !destination.startsWith("/") ||
    destination.startsWith("//") ||
    destination.includes("\\") ||
    CONTROL_CHAR_RE.test(destination)
  ) {
    return fallback;
  }

  try {
    const parsed = new URL(destination, "http://paperscout.local");
    if (parsed.origin !== "http://paperscout.local") {
      return fallback;
    }
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return fallback;
  }
}

/**
 * Builds the final redirect Location header for an auth callback.
 * Defaults to a validated relative path so reverse proxies, multi-origin
 * preview deployments, and -H 0.0.0.0 servers stay safely on the caller's
 * origin without ever emitting 0.0.0.0 or trusting spoofed Host headers.
 */
export function resolveCallbackLocation(
  destination: string,
  options?: { absoluteOrigin?: PublicOriginInput }
): string {
  const safeRelative = buildSafeRelativeCallbackLocation(destination);
  if (!options?.absoluteOrigin) {
    return safeRelative;
  }

  const origin = resolveSafePublicOrigin(options.absoluteOrigin);
  if (!origin) {
    return safeRelative;
  }
  return `${origin}${safeRelative}`;
}
