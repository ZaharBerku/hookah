import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import {
  accountSignal,
  applyAccountChange,
  notifyAccountChange,
  subscribeAccountChange
} from "@/lib/accountChanges";
import {
  type AccountFailure,
  type Customer,
  type Profile,
  requestAccount
} from "@/lib/accountClient";

type CustomerState =
  | { status: "loading" | "error" }
  | { status: "signedOut"; expired?: boolean }
  | ({ status: "ready" } & Customer);
type SaveResult = Customer | (AccountFailure & { profile?: Profile }) | null;
type PhotoResult = { avatarVersion: string | null } | AccountFailure | null;

export type UseCustomer = ReturnType<typeof useCustomer>;
export type ReadyCustomer = Extract<UseCustomer, { status: "ready" }>;

/** Private data of the current session. A write resolves to null when the session changed under it. */
export function useCustomer(authenticated: boolean) {
  const [state, setState] = useState<CustomerState>({
    status: authenticated ? "loading" : "signedOut"
  });
  const shown = useRef(state);
  const session = useRef<string | undefined>(undefined);
  const latest = useRef(0);

  const show = (next: CustomerState) => {
    shown.current = next;
    setState(next);
  };

  const expire = () => {
    const expired = session.current !== undefined;
    notifyAccountChange("logout");
    show({ status: "signedOut", expired });
  };

  const load = async (keepScreen = false) => {
    const attempt = ++latest.current;
    const guest = shown.current.status === "signedOut";
    if (!guest && !keepScreen) show({ status: "loading" });
    const result = await requestAccount<Customer>("profile", {
      signal: accountSignal()
    });
    if (!result || attempt !== latest.current) return;
    if ("error" in result) {
      if (guest) return;
      if (result.error === "SIGNED_OUT") expire();
      else if (!keepScreen) show({ status: "error" });
      return;
    }
    const known = session.current;
    if (guest || (known && known !== result.sessionVersion)) {
      applyAccountChange("login");
      return;
    }
    session.current = result.sessionVersion;
    show({ status: "ready", ...result });
    return result.profile;
  };

  useEffect(() => {
    const stop = subscribeAccountChange((change) => {
      if (change !== "refresh") session.current = undefined;
      if (change === "logout") {
        latest.current++;
        show({ status: "signedOut" });
        return;
      }
      if (change === "login") show({ status: "loading" });
      void load();
    });
    // A page kept for the Back button is painted before its scripts can check the session.
    const leave = ({ persisted }: PageTransitionEvent) => {
      if (persisted && shown.current.status !== "signedOut")
        flushSync(() => show({ status: "loading" }));
    };
    window.addEventListener("pagehide", leave);
    void load();
    return () => {
      latest.current++;
      stop();
      window.removeEventListener("pagehide", leave);
    };
  }, []);

  const write = async <T>(
    path: string,
    method: "PATCH" | "PUT" | "DELETE",
    body: Record<string, unknown>
  ) => {
    const result = await requestAccount<T>(path, {
      method,
      body: { ...body, sessionVersion: session.current },
      signal: accountSignal()
    });
    if (!result || !("error" in (result as object))) return result;
    const { error } = result as AccountFailure;
    if (error === "SIGNED_OUT") expire();
    else if (error === "SESSION_CHANGED") applyAccountChange("refresh");
    else return result;
    return null;
  };

  const save = async (
    expectedRevision: number,
    patch: Record<string, unknown>
  ): Promise<SaveResult> => {
    const result = await write<Customer>("profile", "PATCH", {
      expectedRevision,
      patch
    });
    if (!result) return null;
    if ("error" in result)
      return result.error === "STALE_PROFILE"
        ? { ...result, profile: await load(true) }
        : result;
    latest.current++;
    show({ status: "ready", ...result });
    return result;
  };

  const changePhoto = async (image: string | null): Promise<PhotoResult> => {
    if (shown.current.status !== "ready") return null;
    const expectedRevision = shown.current.profile.avatarVersion;
    const result = await write<{ avatarVersion: string | null }>(
      "avatar",
      image ? "PUT" : "DELETE",
      { expectedRevision, ...(image && { image }) }
    );
    if (!result) return null;
    if ("error" in result) {
      if (result.error === "STALE_AVATAR") await load(true);
      return result;
    }
    const current = shown.current;
    if (current.status === "ready")
      show({ ...current, profile: { ...current.profile, ...result } });
    return result;
  };

  return { ...state, retry: () => load(), save, changePhoto };
}
