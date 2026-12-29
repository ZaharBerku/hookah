const MINUTE_MS = 60_000;

export const formatRetryTime = (
  retryAfterSeconds: number,
  locale: string,
  now: number = Date.now()
) =>
  new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "long",
    hour: "2-digit",
    minute: "2-digit"
  }).format(
    Math.ceil((now + retryAfterSeconds * 1000) / MINUTE_MS) * MINUTE_MS
  );
