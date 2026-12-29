import type { FormikHelpers } from "formik";
import { useCallback, useEffect, useRef, useState } from "react";

import { subscribeCheckoutChange } from "@/lib/accountChanges";
import type { Profile } from "@/lib/accountClient";
import {
  type CheckoutField,
  type CheckoutFormValues,
  deliveryEdited,
  mergeDefaults
} from "@/lib/checkoutForm";
import {
  type ResolvedDelivery,
  resolveDefaultDelivery
} from "@/lib/customerDelivery";

type Lookup = {
  source: Profile["defaultDelivery"];
  locale: string;
  attempt: number;
  resolved: ResolvedDelivery | null;
  offline?: boolean;
};

export function useCheckoutDefaults(
  profile: Profile | null,
  locale: string,
  update: FormikHelpers<CheckoutFormValues>["setFormikState"]
) {
  const dirty = useRef(new Set<CheckoutField>());
  const [generation, setGeneration] = useState(0);
  const [edited, setEdited] = useState(false);
  const [lookup, setLookup] = useState<Lookup>();
  const [attempt, setAttempt] = useState(0);
  const saved = profile?.defaultDelivery;
  const answer =
    lookup?.source === saved &&
    lookup?.locale === locale &&
    lookup.attempt === attempt
      ? lookup
      : null;

  const apply = useCallback(
    (delivery: ResolvedDelivery | null, force = false) => {
      if (!profile) return;
      const fields = force ? new Set<CheckoutField>() : dirty.current;
      update((state) => {
        if (state.isSubmitting) return state;
        const { values } = mergeDefaults(
          state.values,
          fields,
          profile,
          delivery
        );
        const errors = { ...state.errors };
        for (const field of Object.keys(errors) as CheckoutField[]) {
          if (values[field] !== state.values[field]) delete errors[field];
        }
        return { ...state, values, errors };
      });
    },
    [profile, update]
  );

  useEffect(() => {
    apply(null);
    if (!saved) return;
    const controller = new AbortController();
    const { signal } = controller;
    resolveDefaultDelivery(saved, locale, signal)
      .then((resolved) => {
        if (signal.aborted) return;
        setLookup({ source: saved, locale, attempt, resolved });
        if (resolved) apply(resolved);
      })
      .catch(() => {
        if (!signal.aborted)
          setLookup({
            source: saved,
            locale,
            attempt,
            resolved: null,
            offline: true
          });
      });
    return () => controller.abort();
  }, [apply, saved, locale, attempt]);

  const edit = (field: CheckoutField) => {
    dirty.current.add(field);
    if (deliveryEdited(dirty.current)) setEdited(true);
  };
  const resolved = answer?.resolved;
  const status =
    !saved || (edited && !answer?.offline)
      ? null
      : !answer
        ? "checking"
        : answer.offline
          ? "offline"
          : !resolved
            ? "chooseCity"
            : resolved.deliveryType === "warehouse" && !resolved.selectedBranch
              ? "closed"
              : null;

  return {
    edit,
    status,
    generation,
    checking: !!saved && !answer,
    retry: () => setAttempt((n) => n + 1),
    replace: () => {
      if (resolved) {
        setGeneration((n) => n + 1);
        setEdited(false);
      }
      apply(resolved ?? null, true);
    }
  };
}

export type CheckoutDefaults = ReturnType<typeof useCheckoutDefaults>;

export function useCheckoutSession(hasProfile: boolean) {
  const [scope, setScope] = useState({ key: 0, revision: 0 });
  const revision = useRef(0);
  const mounted = useRef(false);
  const local = useRef(false);
  const privateDraft = useRef(hasProfile);
  useEffect(() => {
    if (hasProfile) privateDraft.current = true;
  }, [hasProfile]);
  useEffect(() => {
    mounted.current = true;
    const stop = subscribeCheckoutChange((change) => {
      const keep =
        !privateDraft.current &&
        (change === "guestLogout" || (change === "login" && local.current));
      if (!keep) privateDraft.current = false;
      local.current = false;
      const next = ++revision.current;
      setScope((previous) => ({
        key: keep ? previous.key : previous.key + 1,
        revision: next
      }));
    });
    return () => {
      mounted.current = false;
      stop();
    };
  }, []);
  return {
    key: scope.key,
    current: () => mounted.current && scope.revision === revision.current,
    signingIn: () => {
      local.current = true;
    }
  };
}
