import { Button } from "@/componets/atoms/Button";
import { useTranslations } from "next-intl";
import { type Dispatch, useEffect, useId, useRef, useState } from "react";

import { subscribeAccountChange } from "@/lib/accountChanges";
import { restoreOrder } from "@/lib/orderClient";

export function RestoreAccess({ open }: { open: Dispatch<string> }) {
  const t = useTranslations("Orders");
  const id = useId();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => {
    const clear = () => {
      pending.current?.abort();
      pending.current = null;
      setBusy(false);
      setError(false);
      setCode("");
    };
    const stop = subscribeAccountChange(clear);
    const hide = () => {
      if (document.visibilityState === "hidden") clear();
    };
    document.addEventListener("visibilitychange", hide);
    return () => {
      pending.current?.abort();
      stop();
      document.removeEventListener("visibilitychange", hide);
    };
  }, []);
  async function submit() {
    if (pending.current) return;
    const request = new AbortController();
    const trigger = document.activeElement;
    pending.current = request;
    setBusy(true);
    setError(false);
    const result = await restoreOrder(code.trim(), request.signal);
    if (!result || request.signal.aborted) return;
    pending.current = null;
    setBusy(false);
    if ("error" in result) {
      setError(true);
      if (trigger === document.activeElement) input.current?.focus();
      return;
    }
    setCode("");
    open(result.data.ref);
  }
  return (
    <details className="max-w-xl">
      <summary className="cursor-pointer py-3 font-medium text-primary-text underline underline-offset-4">
        {t("restore")}
      </summary>
      <form
        className="flex flex-col items-start gap-3 py-3"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <p>{t("restoreHelp")}</p>
        <label htmlFor={id} className="font-medium">
          {t("code")}
        </label>
        <input
          ref={input}
          id={id}
          type="text"
          required
          autoComplete="off"
          spellCheck={false}
          autoCapitalize="none"
          autoCorrect="off"
          value={code}
          onChange={(event) => {
            setError(false);
            setCode(event.target.value);
          }}
          aria-invalid={error}
          aria-describedby={error ? id + "-error" : undefined}
          readOnly={busy}
          className="ph-no-capture h-12 w-full rounded-lg border border-primary-base px-3 text-base"
        />
        {error && (
          <p id={id + "-error"} role="alert">
            {t("restoreFailed")}
          </p>
        )}
        <Button
          type="submit"
          disabled={!code.trim()}
          aria-disabled={busy}
          className="px-5"
        >
          {t(busy ? "checking" : "restoreAction")}
        </Button>
      </form>
    </details>
  );
}
