const origin = "https://store.invalid";

/** A path of this store without its language, or nothing for any other address. */
export function localReturnPath(value: unknown) {
  if (
    typeof value !== "string" ||
    value.length > 1000 ||
    !/^\/[^\\\s\p{Cc}]*$/u.test(value)
  )
    return;
  const url = new URL(value, origin);
  const path = url.pathname.replace(/^\/(?:uk|ru)(?=\/|$)/, "") || "/";
  if (url.origin !== origin || /^\/(?:\/|api\/|account(?:\/|$))/.test(path))
    return;
  return path + url.search + url.hash;
}
