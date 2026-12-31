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
  | ({ status: "ready"; photoCheck?: PhotoCheck } & Customer);
/** Set while it is unknown which photo is stored: a read is on its way, or it failed. */
type PhotoCheck = "pending" | "failed";
/** `written` is what the save stored, `profile` is what is stored now. */
type SaveResult =
  | (Customer & { written: Profile })
  | (AccountFailure & { profile?: Profile })
  | null;
/** What the store answered to this change. `photoCheck` and `profile` tell what is stored now. */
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
  // Numbers every request and answer. A read covers what was `wanted` or `doubted` before it was sent.
  const clock = useRef({ now: 0, answered: 0, wanted: 0, doubted: 0 });
  const reading = useRef<{ signal: AbortSignal; done: Promise<void> }>(
    undefined
  );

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
    notifyAccountChange(expired ? "logout" : "guestLogout");
    show({ status: "signedOut", expired });
  }, [show]);

  /**
   * Shows an answer and tells whether the photo is known. Contacts have an ordered revision, photo versions do not,
   * so when requests overlap and disagree about the photo, only a read sent after both answers can tell which one is stored.
   */
  const accept = useCallback(
    ({ profile, sessionVersion }: Customer, sentAt: number) => {
      const { current: time } = clock;
      const ready = shown.current.status === "ready" ? shown.current : null;
      const current = ready?.profile ?? profile;
      const { avatarVersion } = sentAt > time.answered ? profile : current;
      time.answered = ++time.now;
      if (avatarVersion !== profile.avatarVersion)
        time.doubted = time.wanted = time.answered;
      const settled = sentAt > time.doubted;
      show({
        status: "ready",
        sessionVersion,
        photoCheck: settled ? undefined : ready?.photoCheck ?? "pending",
        profile: {
          ...(current.profileRevision > profile.profileRevision
            ? current
            : profile),
          avatarVersion
        }
      });
      return settled;
    },
    [show]
  );

  const read = useCallback(
    async (signal: AbortSignal) => {
      const { current: time } = clock;
      const guest = shown.current.status === "signedOut";
      let sentAt: number;
      let failed: boolean;
      try {
        do {
          sentAt = ++time.now;
          const result = await requestAccount<Customer>("profile", { signal });
          if (!result || signal.aborted) return;
          failed = "error" in result;
          if ("error" in result) {
            if (guest) return;
            if (result.error === "SIGNED_OUT") return expire();
          } else {
            const known = session.current;
            if (guest || (known && known !== result.sessionVersion))
              return applyAccountChange("login");
            session.current = result.sessionVersion;
            accept(result, sentAt);
          }
        } while (sentAt < time.wanted);
      } finally {
        if (reading.current?.signal === signal) reading.current = undefined;
      }
      if (!failed) return;
      const { current } = shown;
      if (current.status === "loading") show({ status: "error" });
      if (current.status === "ready" && current.photoCheck)
        show({ ...current, photoCheck: "failed" });
    },
    [accept, expire, show]
  );

  /** Resolves when everything wanted so far has been read. There is one read at a time, and it never repeats a write. */
  const load = useCallback(() => {
    const { signal } = begin();
    if (reading.current?.signal !== signal)
      reading.current = { signal, done: read(signal) };
    return reading.current.done;
  }, [begin, read]);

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
    patch: Record<string, unknown>,
    request?: AbortController
  ): Promise<SaveResult> => {
    const { current: time } = clock;
    const operation = begin();
    if (
      state.status !== "ready" ||
      operation.sessionVersion !== state.sessionVersion ||
      operation.signal.aborted ||
      request?.signal.aborted
    )
      return null;
    const sentAt = ++time.now;
    const cancel = () => request?.abort();
    if (request)
      operation.signal.addEventListener("abort", cancel, { once: true });
    const result = await write<Customer>(
      request ? { ...operation, signal: request.signal } : operation,
      "profile",
      "PATCH",
      {
        expectedRevision,
        patch
      }
    ).finally(() => operation.signal.removeEventListener("abort", cancel));
    if (!result || operation.signal.aborted || request?.signal.aborted)
      return null;
    if ("error" in result) {
      if (result.error !== "STALE_PROFILE") return result;
      time.wanted = ++time.now;
      await load();
    } else if (!accept(result, sentAt)) await load();
    if (operation.signal.aborted || shown.current.status !== "ready")
      return null;
    const { profile, sessionVersion } = shown.current;
    if (!("error" in result))
      return { profile, sessionVersion, written: result.profile };
    return profile.profileRevision > expectedRevision
      ? { ...result, profile }
      : result;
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
    const { current: time } = clock;
    const sentAt = ++time.now;
    const result = await write<{ avatarVersion: string | null }>(
      operation,
      "avatar",
      prepare ? "PUT" : "DELETE",
      { expectedRevision, ...(prepare && { image }) }
    );
    const { current } = shown;
    if (!result || current.status !== "ready") return null;
    if ("error" in result) {
      if (result.error !== "STALE_AVATAR") return result;
      time.doubted = time.wanted = ++time.now;
      show({ ...current, photoCheck: current.photoCheck ?? "pending" });
      await load();
    } else {
      const { profile, sessionVersion } = current;
      const answer = { sessionVersion, profile: { ...profile, ...result } };
      if (!accept(answer, sentAt)) await load();
    }
    return signal.aborted ? null : result;
  };

  const retry = () => {
    show({ status: "loading" });
    void load();
  };

  return { ...state, retry, save, changePhoto, checkPhoto: load };
}
