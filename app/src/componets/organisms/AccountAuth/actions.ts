export type AuthAction =
  | "register"
  | "confirm"
  | "resend"
  | "login"
  | "forgot"
  | "reset"
  | "changeEmail"
  | "confirmEmailChange"
  | "logout"
  | "logoutAll"
  | "close";

type AuthResult =
  | { error: string }
  | { requestId: string }
  | { authenticated: boolean };

export async function submitAuth(
  action: AuthAction,
  data: Record<string, string | boolean>,
  locale: string,
  signal: AbortSignal
): Promise<AuthResult | null> {
  if (action === "register" || action === "reset") {
    const password = String(data.password ?? "");
    if (
      [...password].length < 15 ||
      new TextEncoder().encode(password).length > 72
    ) {
      return { error: "WEAK_PASSWORD" };
    }
  }
  try {
    const result = await fetch("/api/account/auth/" + action, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-customer-action": "1",
        "x-customer-locale": locale
      },
      cache: "no-store",
      redirect: "error",
      body: JSON.stringify(data),
      signal
    });
    const body = await result.json();
    if (signal.aborted) return null;
    return result.ok ? body : { error: body?.error || "UNAVAILABLE" };
  } catch {
    return signal.aborted ? null : { error: "UNAVAILABLE" };
  }
}
