export type LogLevel = "debug" | "info" | "warn" | "error";

export interface LogContext {
  scope?: string;
  requestId?: string;
  [key: string]: unknown;
}

const LEVEL_PRIORITY: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

const REDACTED = "[REDACTED]";
const MAX_DEPTH = 6;
const MAX_DECODE_PASSES = 4;
const MAX_URL_DEPTH = 5;

const SENSITIVE_KEY_PATTERNS = [
  /password/i,
  /passwd/i,
  /passphrase/i,
  /(?:^|[_-])pass$/i,
  /[a-z]Pass$/,
  /secret/i,
  /token/i,
  /api[_-]?key/i,
  /access[_-]?key/i,
  /private[_-]?key/i,
  /authorization/i,
  /^auth(?:$|[_-]|header|token|key|secret|scheme|user|pass)/i,
  /jwt/i,
  /cookie/i,
  /database[_-]?url/i,
  /direct[_-]?url/i,
  /dsn/i,
  /credential/i,
  /session/i,
];

const EMAIL_KEY_PATTERN = /(^email$|recipient|mailto)/i;

const SENSITIVE_QUERY_PARAM_PATTERN =
  /^(?:key|api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|id[_-]?token|token|secret|client[_-]?secret|password|passwd|pass)$/i;

const REDIRECT_QUERY_PARAM_PATTERN =
  /^(?:redirect(?:[_-]?(?:uri|url|to))?|return(?:[_-]?(?:uri|url|to))?|callback(?:[_-]?(?:uri|url))?|next|continue|goto|target|dest|destination|forward|success[_-]?url|error[_-]?url|cancel[_-]?url|post[_-]?logout[_-]?redirect[_-]?uri)$/i;

const SECRET_VALUE_PATTERNS: RegExp[] = [
  /postgres(?:ql)?:\/\/[^\s"'<>]+/gi,
  /\bBearer\s+[A-Za-z0-9._\-+/=]+/gi,
  /\bBasic\s+[A-Za-z0-9._\-+/=]+/gi,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
  /\bAIza[0-9A-Za-z\-_]{20,}/g,
  /\bre_[0-9A-Za-z_]{16,}/g,
  /\bsk-[0-9A-Za-z\-_]{16,}/g,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /([?&](?:key|api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|id[_-]?token|token|secret|client[_-]?secret|password|passwd|pass)=)[^&#\s"'<>]+/gi,
];

const EMAIL_INLINE_PATTERN =
  /\b([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g;

function maskEmailAddress(value: string): string {
  return value.replace(EMAIL_INLINE_PATTERN, "$1***@$2");
}

function safeDecodePercent(value: string): string {
  if (!value.includes("%")) {
    return value;
  }
  try {
    return decodeURIComponent(value);
  } catch {
    // Decode valid contiguous percent-encoded UTF-8 sequences individually
    // so a malformed byte elsewhere in the string cannot bypass inspection.
    return value.replace(/(?:%[0-9A-Fa-f]{2})+/g, (segment) => {
      try {
        return decodeURIComponent(segment);
      } catch {
        return segment;
      }
    });
  }
}

function decodeParamName(rawName: string): { name: string; exhausted: boolean } {
  let current = rawName;
  for (let i = 0; i < MAX_DECODE_PASSES; i++) {
    const next = safeDecodePercent(current);
    if (next === current) {
      return { name: current.trim(), exhausted: false };
    }
    current = next;
  }
  return {
    name: current.trim(),
    exhausted: safeDecodePercent(current) !== current,
  };
}

function sanitizeRedirectParam(
  rawVal: string,
  urlDepth: number
): { value: string; changed: boolean } {
  if (urlDepth >= MAX_URL_DEPTH) {
    const stillEncoded = safeDecodePercent(rawVal) !== rawVal;
    if (stillEncoded || /[?=:]/.test(rawVal) || /%3[afd]/i.test(rawVal)) {
      return { value: REDACTED, changed: true };
    }
    return { value: rawVal, changed: false };
  }

  // If rawVal already contains an unencoded '?', inspect it as-is first to
  // preserve nested parameter encoding boundaries.
  if (rawVal.includes("?")) {
    const sanitized = sanitizeStringInternal(rawVal, urlDepth + 1);
    return sanitized !== rawVal
      ? { value: sanitized, changed: true }
      : { value: rawVal, changed: false };
  }

  const decoded = safeDecodePercent(rawVal);
  if (decoded === rawVal) {
    const sanitized = sanitizeStringInternal(rawVal, urlDepth + 1);
    return sanitized !== rawVal
      ? { value: sanitized, changed: true }
      : { value: rawVal, changed: false };
  }

  if (decoded.includes("?")) {
    const sanitized = sanitizeStringInternal(decoded, urlDepth + 1);
    return sanitized !== decoded
      ? { value: sanitized, changed: true }
      : { value: rawVal, changed: false };
  }

  const nested = sanitizeRedirectParam(decoded, urlDepth + 1);
  return nested.changed ? nested : { value: rawVal, changed: false };
}

function sanitizeQueryStrings(value: string, urlDepth: number): string {
  if (!value.includes("?")) {
    return value;
  }
  // Local /g RegExp avoids shared mutable lastIndex corruption across recursive calls.
  const queryStringPattern = /\?([^#\s"'<>]+)/g;
  return value.replace(queryStringPattern, (fullMatch, queryBody: string) => {
    const parts = queryBody.split("&");
    let modified = false;
    const sanitizedParts = parts.map((part) => {
      const eqIdx = part.indexOf("=");
      if (eqIdx === -1) {
        return part;
      }
      const rawKey = part.slice(0, eqIdx);
      const rawVal = part.slice(eqIdx + 1);
      if (rawVal === "") {
        return part;
      }
      const { name: decodedName, exhausted } = decodeParamName(rawKey);
      if (exhausted || SENSITIVE_QUERY_PARAM_PATTERN.test(decodedName)) {
        modified = true;
        return `${rawKey}=${REDACTED}`;
      }
      if (REDIRECT_QUERY_PARAM_PATTERN.test(decodedName)) {
        const result = sanitizeRedirectParam(rawVal, urlDepth);
        if (result.changed) {
          modified = true;
          return `${rawKey}=${result.value}`;
        }
      }
      return part;
    });
    return modified ? `?${sanitizedParts.join("&")}` : fullMatch;
  });
}

function sanitizeStringInternal(value: string, urlDepth: number): string {
  let out = sanitizeQueryStrings(value, urlDepth);
  for (const pattern of SECRET_VALUE_PATTERNS) {
    out = out.replace(pattern, (match, prefix?: string) => {
      if (typeof prefix === "string" && match.startsWith(prefix)) {
        return `${prefix}${REDACTED}`;
      }
      return REDACTED;
    });
  }
  return maskEmailAddress(out);
}

function sanitizeString(value: string): string {
  return sanitizeStringInternal(value, 0);
}

function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY_PATTERNS.some((pattern) => pattern.test(key));
}

function redactValue(
  value: unknown,
  seen: WeakSet<object>,
  depth: number,
  keyHint?: string
): unknown {
  if (keyHint && isSensitiveKey(keyHint)) {
    return REDACTED;
  }

  if (value === null || value === undefined) {
    return value;
  }

  if (typeof value === "string") {
    if (keyHint && EMAIL_KEY_PATTERN.test(keyHint)) {
      return maskEmailAddress(value);
    }
    return sanitizeString(value);
  }

  if (typeof value === "number" || typeof value === "boolean") {
    return value;
  }

  if (typeof value === "bigint") {
    return value.toString();
  }

  if (value instanceof Date) {
    return value.toISOString();
  }

  if (value instanceof Error) {
    if (seen.has(value)) {
      return "[CIRCULAR]";
    }
    seen.add(value);
    const errorRecord: Record<string, unknown> = {
      name: sanitizeString(value.name),
      message: sanitizeString(value.message),
    };
    const code = (value as { code?: unknown }).code;
    if (typeof code === "string") {
      errorRecord.code = sanitizeString(code);
    } else if (typeof code === "number") {
      errorRecord.code = code;
    }
    if (process.env.NODE_ENV !== "production" && value.stack) {
      errorRecord.stack = sanitizeString(value.stack.split("\n").slice(0, 6).join("\n"));
    }
    const cause = (value as { cause?: unknown }).cause;
    if (cause !== undefined && depth < MAX_DEPTH) {
      errorRecord.cause = redactValue(cause, seen, depth + 1);
    }
    return errorRecord;
  }

  if (typeof value !== "object") {
    return String(value);
  }

  if (depth >= MAX_DEPTH) {
    return "[MAX_DEPTH]";
  }

  if (seen.has(value)) {
    return "[CIRCULAR]";
  }
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item, seen, depth + 1));
  }

  const output: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    output[k] = redactValue(v, seen, depth + 1, k);
  }
  return output;
}

function getActiveLogLevel(): LogLevel {
  const configured = process.env.LOG_LEVEL?.toLowerCase();
  if (
    configured === "debug" ||
    configured === "info" ||
    configured === "warn" ||
    configured === "error"
  ) {
    return configured;
  }
  if (process.env.NODE_ENV === "development") {
    return "debug";
  }
  return "info";
}

function emitLog(
  level: LogLevel,
  message: string,
  baseContext: LogContext,
  meta?: Record<string, unknown>,
  sink?: LogSink
): void {
  if (LEVEL_PRIORITY[level] < LEVEL_PRIORITY[getActiveLogLevel()]) {
    return;
  }

  const seen = new WeakSet<object>();
  const entry: Record<string, unknown> = {
    timestamp: new Date().toISOString(),
    level,
    message: sanitizeString(message),
  };

  if (baseContext.scope) entry.scope = sanitizeString(String(baseContext.scope));
  if (baseContext.requestId) {
    entry.requestId = sanitizeString(String(baseContext.requestId));
  }

  const extraContext: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(baseContext)) {
    if (k !== "scope" && k !== "requestId") {
      extraContext[k] = v;
    }
  }

  const mergedMeta =
    Object.keys(extraContext).length > 0 || meta
      ? { ...extraContext, ...(meta || {}) }
      : undefined;

  if (mergedMeta && Object.keys(mergedMeta).length > 0) {
    entry.meta = redactValue(mergedMeta, seen, 0);
  }

  let serialized: string;
  try {
    serialized = JSON.stringify(entry);
  } catch {
    serialized = JSON.stringify({
      timestamp: entry.timestamp,
      level: entry.level,
      message: entry.message,
      meta: "[UNSERIALIZABLE]",
    });
  }
  if (sink) {
    sink(level, serialized);
    return;
  }
  if (level === "error") {
    console.error(serialized);
  } else if (level === "warn") {
    console.warn(serialized);
  } else {
    console.log(serialized);
  }
}

export type LogSink = (level: LogLevel, serializedLine: string) => void;

export interface CreateLoggerOptions {
  sink?: LogSink;
}

export interface Logger {
  debug: (message: string, meta?: Record<string, unknown>) => void;
  info: (message: string, meta?: Record<string, unknown>) => void;
  warn: (message: string, meta?: Record<string, unknown>) => void;
  error: (message: string, meta?: Record<string, unknown>) => void;
  child: (childContext: LogContext) => Logger;
}

export function createLogger(
  context: string | LogContext = {},
  options?: CreateLoggerOptions
): Logger {
  const baseContext: LogContext =
    typeof context === "string" ? { scope: context } : { ...context };
  const sink = options?.sink;

  return {
    debug: (message, meta) => emitLog("debug", message, baseContext, meta, sink),
    info: (message, meta) => emitLog("info", message, baseContext, meta, sink),
    warn: (message, meta) => emitLog("warn", message, baseContext, meta, sink),
    error: (message, meta) => emitLog("error", message, baseContext, meta, sink),
    child: (childContext) => createLogger({ ...baseContext, ...childContext }, options),
  };
}

export const logger = createLogger({ scope: "paperscout" });
