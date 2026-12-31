const origin = "https://store.invalid";

/** A path of this store without its language, or nothing for any other address. */
export function localReturnPath(value: unknown) {
  if (
    typeof value !== "string" ||
    value.length > 1000 ||
    !/^\/(?!\/)[^\\\s\p{Cc}]*$/u.test(value)
  )
    return;
  const url = new URL(value, origin);
  const path = url.pathname.replace(/^\/(?:uk|ru)(?=\/|$)/, "") || "/";
  if (/^\/(?:\/|api\/|account(?:\/|$))/.test(path)) return;
  try {
    decodeURI(path);
  } catch {
    return;
  }
  // The router reads square brackets as the name of a route parameter.
  return (path + url.search + url.hash)
    .replace(/\[/g, "%5B")
    .replace(/]/g, "%5D");
}

/** The sign-in page with nothing from the current address except a checked way back. */
export function accountAddress(search: string) {
  const [value, ...others] = new URLSearchParams(search).getAll("returnTo");
  const path = others.length ? undefined : localReturnPath(value);
  return "/account" + (path ? "?returnTo=" + encodeURIComponent(path) : "");
}
