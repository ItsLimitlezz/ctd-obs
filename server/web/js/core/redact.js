// What the log and the outputs may show: stream keys, tokens and addresses are masked. One set of rules, used by the
// Logs panel (lane W7) and by CTD OBS Web's server for GET /api/logs (Relay Max's one log view), so both mask alike.
// No DOM here: the server imports this file too.

// The log and the outputs can carry stream keys, tokens and addresses; none of it is shown.
export const REDACTIONS = [
  [/\b(rtmps?|srt|rist|whip|wss?|https?):\/\/[^\s"'<>]+/gi, (m, scheme) => `${scheme.toLowerCase()}://[address redacted]`],
  [/\b(stream[_ -]?key|streamkey|key|token|secret|password|passwd|pass|auth(?:orization)?|bearer|api[_-]?key)(["']?\s*[:=]\s*["']?)[^\s"',;&]+/gi,
    (m, k, sep) => `${k}${sep}[redacted]`],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [redacted]'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g, '[token redacted]'],
  [/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?\b/g, '[address redacted]'],
  [/\b(?:[0-9a-f]{1,4}:){3,7}[0-9a-f]{1,4}\b/gi, '[address redacted]'],
  [/\b[A-Za-z0-9_-]{24,}\b/g, (m) => (/[0-9]/.test(m) && /[A-Za-z]/.test(m) ? '[key redacted]' : m)],
  [/\b[0-9a-f]{20,}\b/gi, '[key redacted]'],
];
export function redact(text) {
  let out = String(text ?? '');
  for (const [re, rep] of REDACTIONS) out = out.replace(re, rep);
  return out;
}
