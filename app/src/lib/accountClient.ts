export type Benefit = {
  scope: "all" | "categories";
  categories: ("hookah" | "coal" | "accessory" | "bong")[];
} & ({ mode: "percent"; percent: number } | { mode: "personal" });

export type Profile = {
  email: string;
  name: string | null;
  lastName: string | null;
  phoneE164: string | null;
  defaultDelivery: Record<string, string> | null;
  avatarVersion: string | null;
  profileRevision: number;
  benefit: Benefit | null;
};

export type Customer = { profile: Profile; sessionVersion: string };
export type AccountFailure = { error: string };

type AccountRequest = {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  body?: Record<string, unknown>;
  locale?: string;
  signal: AbortSignal;
};

/** Resolves to null when the session changed before the answer arrived. */
export async function requestAccount<T>(
  path: string,
  { method = "GET", body, locale, signal }: AccountRequest
): Promise<T | AccountFailure | null> {
  try {
    const response = await fetch("/api/account/" + path, {
      method,
      headers: {
        ...(body && { "content-type": "application/json" }),
        "x-customer-action": "1",
        ...(locale && { "x-customer-locale": locale })
      },
      cache: "no-store",
      redirect: "error",
      body: body && JSON.stringify(body),
      signal
    });
    const answer = await response.json();
    if (signal.aborted) return null;
    return response.ok ? answer : { error: answer?.error || "UNAVAILABLE" };
  } catch {
    return signal.aborted ? null : { error: "UNAVAILABLE" };
  }
}
