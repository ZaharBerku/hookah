import type { OrderView } from "@/lib/orderView";

type Operation = "query" | "action" | "delivery" | "session" | "restore";

export function observeOrderTab(
  pending: () => AbortController | null | undefined,
  refresh: () => void
) {
  let resume: AbortController | null | undefined;
  const visibility = () => {
    refresh();
    resume = document.visibilityState === "hidden" ? null : pending();
  };
  const blur = () => {
    resume = null;
  };
  const focus = () => {
    const paired = resume && resume === pending() && !resume.signal.aborted;
    resume = null;
    if (!paired) refresh();
  };
  document.addEventListener("visibilitychange", visibility);
  window.addEventListener("focus", focus);
  window.addEventListener("blur", blur);
  return () => {
    document.removeEventListener("visibilitychange", visibility);
    window.removeEventListener("focus", focus);
    window.removeEventListener("blur", blur);
  };
}

export const orderAccessKey = (order: OrderView) =>
  JSON.stringify([
    order.guest,
    order.archived,
    order.canCopyDelivery,
    order.allowedActions
  ]);

export async function requestOrder<T>(
  operation: Operation,
  body: object,
  signal: AbortSignal
): Promise<
  | { data: T }
  | { error: "denied" | "changed" | "failed"; limited?: true }
  | null
> {
  try {
    const response = await fetch("/api/orders/" + operation, {
      method: "POST",
      headers: { "content-type": "application/json", "x-customer-action": "1" },
      cache: "no-store",
      redirect: "error",
      body: JSON.stringify(body),
      signal
    });
    const data = await response.json().catch(() => null);
    if (signal.aborted) return null;
    if (response.ok && data) return { data };
    if (
      [401, 403, 404].includes(response.status) ||
      data?.error === "SESSION_CHANGED"
    )
      return { error: "denied" };
    if (response.status === 409) return { error: "changed" };
    if (response.status === 429) return { error: "failed", limited: true };
  } catch {
    if (signal.aborted) return null;
  }
  return { error: "failed" };
}

export async function restoreOrder(code: string, signal: AbortSignal) {
  const open = () => requestOrder("session", {}, signal);
  let session = await open();
  if (session && "error" in session && session.error === "denied")
    session = await open();
  if (!session || "error" in session) return session;
  return requestOrder<{ ref: string; expiresAt: number }>(
    "restore",
    { code },
    signal
  );
}
