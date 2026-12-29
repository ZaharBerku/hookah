import { useCallback, useEffect, useRef, useState } from "react";

import {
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
/** `written` is what the save stored, `profile` is what is stored now. */
type SaveResult =
  | (Customer & { written: Profile })
  | (AccountFailure & { profile?: Profile })
  | null;
type PhotoResult = { avatarVersion: string | null } | AccountFailure | null;

export type UseCustomer = ReturnType<typeof useCustomer>;
export type ReadyCustomer = Extract<UseCustomer, { status: "ready" }>;

/** Private data of the current session. A write resolves to null when the session changed or the page was left under it. */
export function useCustomer(authenticated: boolean) {
  const [state, setState] = useState<CustomerState>({
    status: authenticated ? "loading" : "signedOut"
  });
  const shown = useRef(state);
  const session = useRef<string | undefined>(undefined);
  const scope = useRef<AbortController | null>(null);
  const clock = useRef(0);
  const answeredAt = useRef(0);

  const show = useCallback((next: CustomerState) => {
    shown.current = next;
    setState(next);
  }, []);

  /** Ties an operation to the session and the page it was started on. */
  const begin = useCallback(
    () => ({
      signal: scope.current?.signal ?? AbortSignal.abort(),
      sessionVersion: session.current
    }),
    []
  );

  const expire = useCallback(() => {
    const expired = session.current !== undefined;
    notifyAccountChange("logout");
    show({ status: "signedOut", expired });
  }, [show]);

  /**
   * Shows an answer and tells whether it settled the photo. Contacts have an ordered revision, photo versions do not,
   * so when requests overlap and disagree about the photo, only a new read can tell which one is stored.
   */
  const accept = useCallback(
    ({ profile, sessionVersion }: Customer, sentAt: number) => {
      const current =
        shown.current.status === "ready" ? shown.current.profile : profile;
      const { avatarVersion } = sentAt > answeredAt.current ? profile : current;
      answeredAt.current = ++clock.current;
      show({
        status: "ready",
        sessionVersion,
        profile: {
          ...(current.profileRevision > profile.profileRevision
            ? current
            : profile),
          avatarVersion
        }
      });
      return avatarVersion === profile.avatarVersion;
    },
    [show]
  );

  const load = useCallback(async () => {
    const { signal } = begin();
    const guest = shown.current.status === "signedOut";
    for (let settled = false; !settled; ) {
      const sentAt = ++clock.current;
      const result = await requestAccount<Customer>("profile", { signal });
      if (!result || signal.aborted) return;
      if ("error" in result) {
        if (guest) return;
        if (result.error === "SIGNED_OUT") expire();
        else if (shown.current.status === "loading") show({ status: "error" });
        return;
      }
      const known = session.current;
      if (guest || (known && known !== result.sessionVersion)) {
        applyAccountChange("login");
        return;
      }
      session.current = result.sessionVersion;
      settled = accept(result, sentAt);
    }
    return shown.current.status === "ready" ? shown.current.profile : undefined;
  }, [accept, begin, expire, show]);

  useEffect(() => {
    const renew = () => {
      scope.current?.abort();
      scope.current = new AbortController();
    };
    renew();
    const stop = subscribeAccountChange((change) => {
      renew();
      if (change === "login" || change === "logout")
        session.current = undefined;
      if (change === "logout") {
        show({ status: "signedOut" });
        return;
      }
      if (change === "login" || shown.current.status !== "signedOut")
        show({ status: "loading" });
      if (change !== "hide") void load();
    });
    void load();
    return () => {
      stop();
      scope.current?.abort();
    };
  }, [load, show]);

  const write = async <T>(
    { signal, sessionVersion }: ReturnType<typeof begin>,
    path: string,
    method: "PATCH" | "PUT" | "DELETE",
    body: Record<string, unknown>
  ) => {
    const result = await requestAccount<T>(path, {
      method,
      body: { ...body, sessionVersion },
      signal
    });
    if (signal.aborted) return null;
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
    const operation = begin();
    const sentAt = ++clock.current;
    const result = await write<Customer>(operation, "profile", "PATCH", {
      expectedRevision,
      patch
    });
    if (!result) return null;
    if ("error" in result) {
      if (result.error !== "STALE_PROFILE") return result;
      const profile = await load();
      return operation.signal.aborted ? null : { ...result, profile };
    }
    if (!accept(result, sentAt)) await load();
    if (operation.signal.aborted || shown.current.status !== "ready")
      return null;
    const { profile, sessionVersion } = shown.current;
    return { profile, sessionVersion, written: result.profile };
  };

  /** Uploads the image that `prepare` makes from the chosen file, or removes the photo without it. */
  const changePhoto = async (
    prepare?: () => Promise<string>
  ): Promise<PhotoResult> => {
    if (shown.current.status !== "ready") return null;
    const operation = begin();
    const { signal } = operation;
    const expectedRevision = shown.current.profile.avatarVersion;
    let image: string | undefined;
    try {
      image = await prepare?.();
    } catch (cause) {
      return signal.aborted ? null : { error: (cause as Error).message };
    }
    if (signal.aborted) return null;
    const sentAt = ++clock.current;
    const result = await write<{ avatarVersion: string | null }>(
      operation,
      "avatar",
      prepare ? "PUT" : "DELETE",
      { expectedRevision, ...(prepare && { image }) }
    );
    if (!result) return null;
    if ("error" in result) {
      if (result.error === "STALE_AVATAR") await load();
      return signal.aborted ? null : result;
    }
    if (shown.current.status !== "ready") return null;
    const { profile, sessionVersion } = shown.current;
    if (accept({ sessionVersion, profile: { ...profile, ...result } }, sentAt))
      return result;
    const latest = await load();
    if (signal.aborted) return null;
    if (!latest) return { error: "UNCONFIRMED" };
    return latest.avatarVersion === result.avatarVersion
      ? result
      : { error: "STALE_AVATAR" };
  };

  const retry = () => {
    show({ status: "loading" });
    void load();
  };

  return { ...state, retry, save, changePhoto };
}
