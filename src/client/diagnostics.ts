/**
 * Client-side masking for the diagnostics panel.
 *
 * The Host's strong redactor lives in `src/upstream.ts` (`redactSensitiveText`),
 * which pulls Node-only cosy/device-risk code and must not be imported into the
 * browser bundle. Keep these rules byte-for-byte aligned with that host
 * redactor, then add the client-only home-path and known-account-name masking.
 *
 * This is intentionally a strong mirror, not a weaker "hide some tokens"
 * variant: if the host rules grow, update both lists together until the shared
 * runtime-free module exists.
 */

const REDACT_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/\b(Bearer\s+)[A-Za-z0-9._~+/=-]+/giu, '$1[redacted]'],
  [/("(?:[A-Za-z0-9_-]*(?:token|secret|password|passwd|authorization|api_?key)[A-Za-z0-9_-]*)"\s*:\s*")[^"]*(")/giu, '$1[redacted]$2'],
  [/("(?:account|accountName|account_name|nickname|name|uid|userId|user_id|aid|yx_uid|email|phone|mobile)"\s*:\s*")[^"]*(")/giu, '$1[redacted]$2'],
  [/\b((?:personal_?token|access_?token|refresh_?token|id_?token|job_?token|token|password|passwd|secret|api_?key|accessToken|refreshToken|personalToken|jobToken|userId|user_id|accountName|account|nickname|uid|aid|yx_uid|email|phone|mobile)\s*[:=]\s*)(?!\[redacted\])[^\s&,;"'}]+/giu, '$1[redacted]'],
  [/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/gu, '[redacted token]'],
  [/\b(?:pt|drt|jt)-[A-Za-z0-9_-]+/giu, '[redacted credential]'],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/gu, '[redacted email]'],
]

/**
 * Show only the first code point of an account name. A fixed-width suffix
 * hides both the rest of the name and its length.
 */
export function maskAccountName(name: string): string {
  const trimmed = name.trim()
  if (trimmed === '') return ''
  return `${Array.from(trimmed)[0] ?? ''}…`
}

function escapeLiteral(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Redact tokens / emails / home-directory paths and any known account-name
 * occurrences before diagnostics are displayed or copied for a bug report.
 */
export function redactDiagnosticText(text: string, knownAccountNames: readonly string[] = []): string {
  let out = text
  // Longest first so a shorter account name cannot partially replace a longer
  // one; one-character names are skipped to avoid mangling ordinary prose.
  const names = [...new Set(knownAccountNames.map(name => name.trim()).filter(name => name.length >= 2))]
    .sort((left, right) => right.length - left.length)
  for (const name of names) {
    out = out.replace(new RegExp(escapeLiteral(name), 'gu'), maskAccountName(name))
  }
  for (const [pattern, replacement] of REDACT_RULES) out = out.replace(pattern, replacement)
  return out
    .replace(/\b[A-Za-z]:[\\/]+Users[\\/]+[^\\/\s"'<>|]+/giu, '~')
    .replace(/(^|[\s("'`=:])\/Users\/[^/\s"'<>]+/gu, '$1~')
    .replace(/(^|[\s("'`=:])\/home\/[^/\s"'<>]+/gu, '$1~')
}
