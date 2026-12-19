/**
 * Bounded redaction for Agent Browser CLI output.
 *
 * Browser output is untrusted web content and can legitimately contain
 * credential material: HTTP header dumps (`Authorization`, `Cookie`,
 * `Set-Cookie`, `Proxy-Authorization`), echoed URLs carrying query tokens, and
 * JSON payloads with `token`/`secret` fields. This layer runs before a result
 * enters model context or chat history, on top of the CLI's native
 * `--content-boundaries` markers and the byte cap owned by `browser.ts`.
 *
 * The rules are deliberately narrow: they mask the VALUE in a credential-shaped
 * position and keep the surrounding text readable (`Authorization: Bearer
 * [redacted]`, `?token=[redacted]`), so ordinary page text and numbers pass
 * through untouched. Redaction is idempotent - re-running it over its own output
 * changes nothing - and never throws: every rule is one linear `String.replace`.
 *
 * This is not `src/lib/redact.ts`: that contract is for log lines and keeps a
 * short prefix of the secret for diagnosis, which is exactly what must not
 * happen to text headed for the model.
 */

/** What replaces every masked value. Stable, because idempotence depends on it. */
export const BROWSER_REDACTED_VALUE = "[redacted]";

/**
 * Names whose values are secrets in query strings and JSON objects.
 * `api[_-]?key` covers `api_key`, `api-key` and `apikey`.
 */
const SENSITIVE_KEY_SOURCE =
  "access_token|refresh_token|id_token|api[_-]?key|token|secret|password|session";

/**
 * Authorization headers anywhere in the text (`Bearer`/`Basic`/... scheme
 * preserved, credential masked). The value stops at the line end, so one
 * header never swallows the next line.
 */
const AUTHORIZATION_HEADER_RE =
  /\b((?:Proxy-)?Authorization)([ \t]*:[ \t]*)([A-Za-z][A-Za-z0-9_-]*[ \t]+)?[^\r\n]+/gi;

/** `Cookie:` / `Set-Cookie:` header values, masked whole. */
const COOKIE_HEADER_RE = /\b((?:Set-)?Cookie)([ \t]*:[ \t]*)[^\r\n]+/gi;

/** `"token": "..."`, `"api_key": 123`, ... - string and primitive values only. */
const JSON_FIELD_RE = new RegExp(
  `"(${SENSITIVE_KEY_SOURCE})"(\\s*:\\s*)("(?:[^"\\\\]|\\\\.)*"|true|false|null|-?\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?)`,
  "gi",
);

/** `?token=...`, `&access_token=...`, `#id_token=...`, ... in echoed URLs. */
const QUERY_PARAM_RE = new RegExp(
  `([?&;#])(${SENSITIVE_KEY_SOURCE})=("[^"\\r\\n]*"?|'[^'\\r\\n]*'?|[^&#\\s"'<>]+)`,
  "gi",
);

/**
 * Mask credential-shaped values in browser output while keeping the readable
 * context around them. Pure, idempotent, and total over strings.
 *
 * @param text - Raw CLI stdout/stderr or page text.
 * @returns The text with header, query and JSON secret values replaced by
 *   {@link BROWSER_REDACTED_VALUE}; everything else unchanged.
 */
export function redactBrowserOutput(text: string): string {
  let redacted = text;
  redacted = redacted.replace(
    AUTHORIZATION_HEADER_RE,
    (_match, name: string, colon: string, scheme: string | undefined) =>
      `${name}${colon}${scheme ?? ""}${BROWSER_REDACTED_VALUE}`,
  );
  redacted = redacted.replace(
    COOKIE_HEADER_RE,
    (_match, name: string, colon: string) => `${name}${colon}${BROWSER_REDACTED_VALUE}`,
  );
  redacted = redacted.replace(
    JSON_FIELD_RE,
    (_match, key: string, colon: string) => `"${key}"${colon}"${BROWSER_REDACTED_VALUE}"`,
  );
  redacted = redacted.replace(
    QUERY_PARAM_RE,
    (_match, separator: string, key: string) => `${separator}${key}=${BROWSER_REDACTED_VALUE}`,
  );
  return redacted;
}
