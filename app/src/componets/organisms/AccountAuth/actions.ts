import { requestAccount } from "@/lib/accountClient";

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
  return requestAccount("auth/" + action, {
    method: "POST",
    body: data,
    locale,
    signal
  });
}
