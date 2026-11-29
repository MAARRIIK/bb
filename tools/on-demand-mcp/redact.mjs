const sensitiveName =
  /^(?:api[_-]?key(?:[_-].*)?|access[_-]?token|refresh[_-]?token|client[_-]?secret|password|authorization|x-api-key|cookie|set-cookie)$/i;
const secrets = new Set();

export function protectSecrets(values) {
  for (const value of values) {
    if (typeof value !== "string" || value.length < 4) continue;
    for (const raw of [value, value.replace(/^(?:Bearer|Basic)\s+/i, "")]) {
      secrets.add(raw);
      secrets.add(encodeURIComponent(raw));
      secrets.add(encodeURIComponent(encodeURIComponent(raw)));
    }
  }
}

export function redactText(value) {
  let text = String(value);
  for (const secret of [...secrets].sort((a, b) => b.length - a.length))
    text = text.replaceAll(secret, "[REDACTED]");
  return text
    .replace(/\b21st_sk_[A-Za-z0-9_-]+/g, "[REDACTED]")
    .replace(
      /((?:[?&]|&amp;)(?:api(?:_|-|%5f)?key|access_token|refresh_token|token)=)[^&#\s"'<>\\)]+/gi,
      "$1[REDACTED]",
    )
    .replace(
      /((?:%3f|%26)(?:api(?:_|-|%5f)?key|access_token|refresh_token|token)%3d)(.*?)(?=%26|%23|%22|%27|[\s"'<>\\)]|$)/gi,
      "$1REDACTED",
    )
    .replace(
      /(\b(?:API_KEY(?:_[A-Z0-9]+)*|ACCESS_TOKEN|REFRESH_TOKEN|CLIENT_SECRET|PASSWORD|x-api-key)["']?\s*[:=]\s*["']?)[^\s"'&,;}<>\\]+/gi,
      "$1[REDACTED]",
    )
    .replace(
      /(\bAuthorization["']?\s*[:=]\s*["']?)(?:Bearer|Basic)\s+[^\s"'<>\\]+/gi,
      "$1[REDACTED]",
    );
}

export function redact(value) {
  if (typeof value === "string") return redactText(value);
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        sensitiveName.test(key) && typeof item === "string"
          ? "[REDACTED]"
          : redact(item),
      ]),
    );
  return value;
}

export function safeJson(value, indent) {
  return JSON.stringify(redact(value), null, indent);
}
