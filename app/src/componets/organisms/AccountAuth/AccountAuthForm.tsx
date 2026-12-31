"use client";

import { Button } from "@/componets/atoms/Button";
import { Field } from "@/componets/atoms/Field";
import { useLocale, useTranslations } from "next-intl";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";

import {
  notifyAccountChange,
  subscribeAccountChange
} from "@/lib/accountChanges";

import { type AuthAction, submitAuth } from "./actions";

type View = Exclude<AuthAction, "resend" | "logout" | "logoutAll"> | "settings";
const link =
  "min-h-11 text-sm font-medium underline underline-offset-4 hover:text-primary-text disabled:opacity-60";

function Resend({
  disabled,
  onClick
}: {
  disabled: boolean;
  onClick: () => void;
}) {
  const t = useTranslations("AccountAuth");
  const [seconds, setSeconds] = useState(60);
  useEffect(() => {
    const until = Date.now() + 60_000;
    const timer = setInterval(() => {
      const left = Math.ceil((until - Date.now()) / 1000);
      setSeconds(Math.max(0, left));
      if (left <= 0) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <button
      type="button"
      className={link + " tabular-nums"}
      disabled={disabled || seconds > 0}
      onClick={onClick}
    >
      {seconds ? t("retry", { seconds }) : t("resend")}
    </button>
  );
}

function Password({ view }: { view: View }) {
  const t = useTranslations("AccountAuth");
  const [visible, setVisible] = useState(false);
  const hint = useId();
  const fresh = view === "register" || view === "reset";
  return (
    <div>
      <Field
        full
        required
        name="password"
        type={visible ? "text" : "password"}
        className="min-w-0 bg-transparent text-base"
        autoComplete={fresh ? "new-password" : "current-password"}
        label={
          view === "reset"
            ? t("newPassword")
            : fresh || view === "login"
              ? t("password")
              : t("currentPassword")
        }
        aria-describedby={fresh ? hint : undefined}
        sideElements={{
          right: (
            <button
              type="button"
              className="min-h-11 pl-2 text-sm font-medium"
              onClick={() => setVisible(!visible)}
            >
              {visible ? t("hide") : t("show")}
            </button>
          )
        }}
      />
      {fresh && (
        <p id={hint} className="mt-2 text-sm">
          {t("passwordHint")}
        </p>
      )}
    </div>
  );
}

export function AccountAuthForm({
  authenticated = false,
  register = false,
  signingIn,
  onSignedIn
}: {
  authenticated?: boolean;
  register?: boolean;
  signingIn?: () => void;
  onSignedIn?: () => void;
}) {
  const t = useTranslations("AccountAuth");
  const locale = useLocale();
  const [view, setView] = useState<View>(
    authenticated ? "settings" : register ? "register" : "login"
  );
  const [email, setEmail] = useState("");
  const [revision, setRevision] = useState(0);
  const [requestId, setRequestId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const focusHeading = useRef(false);
  const codeField = useRef<HTMLInputElement>(null);
  const focusCode = useRef(false);
  const pending = useRef<AbortController | null>(null);
  const signedIn = useRef(authenticated);
  const codeStep = ["confirm", "reset", "confirmEmailChange"].includes(view);
  const settingsStep = ["changeEmail", "confirmEmailChange", "close"].includes(
    view
  );

  function go(next: View) {
    setError("");
    setNotice("");
    setRequestId("");
    focusHeading.current = true;
    setView(next);
  }

  useEffect(() => {
    signedIn.current = view === "settings" || settingsStep;
    if (focusHeading.current) heading.current?.focus();
    focusHeading.current = false;
  }, [view, settingsStep]);

  useEffect(() => {
    if (focusCode.current) codeField.current?.focus();
    focusCode.current = false;
  }, [requestId]);

  useEffect(() => {
    const stop = subscribeAccountChange((change) => {
      pending.current?.abort();
      pending.current = null;
      setBusy(false);
      setEmail("");
      setRevision((value) => value + 1);
      if (change !== "login" && (change !== "logout" || !signedIn.current)) {
        setError("");
        setNotice("");
        return;
      }
      go(change === "login" ? "settings" : "login");
    });
    return () => {
      stop();
      pending.current?.abort();
    };
  }, []);

  const perform = async (
    action: AuthAction,
    input: Record<string, string | boolean>
  ) => {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError("");
    setNotice("");
    const { signal } = controller;
    const result = await submitAuth(action, input, locale, signal);
    if (!result || signal.aborted) return;
    pending.current = null;
    setBusy(false);
    if ("error" in result) {
      if (
        result.error === "SIGNED_OUT" ||
        result.error === "LOGOUT_UNCONFIRMED"
      )
        notifyAccountChange("logout");
      if (result.error === "REGISTRATION_LOST") go("register");
      setError(
        t.has("errors." + result.error)
          ? t("errors." + result.error)
          : t("errors.UNAVAILABLE")
      );
    } else if ("requestId" in result) {
      if (action === "resend") {
        focusCode.current = true;
        setNotice(t("resent"));
      } else {
        go(
          action === "register"
            ? "confirm"
            : action === "forgot"
              ? "reset"
              : "confirmEmailChange"
        );
      }
      setRequestId(result.requestId);
    } else {
      if (result.authenticated) signingIn?.();
      notifyAccountChange(
        result.authenticated
          ? "login"
          : action === "reset"
            ? "guestLogout"
            : "logout"
      );
      if (result.authenticated) onSignedIn?.();
      else {
        go("login");
        setNotice(
          action === "reset"
            ? t("resetDone")
            : action === "confirmEmailChange"
              ? t("emailDone")
              : action === "close"
                ? t("closed")
                : t("signedOut")
        );
      }
    }
  };

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (view === "settings") return;
    const form = new FormData(event.currentTarget);
    const input: Record<string, string | boolean> = {};
    if (form.has("email")) {
      input.email = String(form.get("email")).trim();
      setEmail(input.email);
    }
    if (form.has("password")) input.password = String(form.get("password"));
    if (codeStep) {
      input.requestId = requestId;
      input.code = String(form.get("code")).replace(/\s/g, "");
    }
    if (view === "close") input.consent = form.has("consent");
    void perform(view, input);
  }

  return (
    <section className="ph-no-capture ph-mask rr-block w-full max-w-md space-y-5 text-primary-content">
      <h2
        ref={heading}
        tabIndex={-1}
        className="scroll-mt-24 text-base-lg outline-none"
      >
        {t("title." + view)}
      </h2>
      {notice && (
        <p role="status" className="text-sm">
          {notice}
        </p>
      )}
      {view === "settings" ? (
        <div className="space-y-4">
          <Button
            full
            color="second"
            disabled={busy}
            className="!text-base"
            onClick={() => go("changeEmail")}
          >
            {t("changeEmail")}
          </Button>
          <div className="space-y-3 border-t border-secondary pt-4">
            <p className="text-sm">{t("logoutHint")}</p>
            <Button
              full
              color="second"
              disabled={busy}
              className="!text-base"
              onClick={() => perform("logout", {})}
            >
              {t("logout")}
            </Button>
            <Button
              full
              color="second"
              disabled={busy}
              className="!text-base"
              onClick={() => perform("logoutAll", {})}
            >
              {t("logoutAll")}
            </Button>
          </div>
          <button
            type="button"
            disabled={busy}
            className={link + " text-accent-content"}
            onClick={() => go("close")}
          >
            {t("close")}
          </button>
          {busy && <p role="status">{t("pending")}</p>}
          {error && (
            <p role="alert" className="text-sm text-accent-content">
              {error}
            </p>
          )}
        </div>
      ) : (
        <form
          key={codeStep ? view : view + revision}
          action={"/api/account/auth/" + view}
          method="post"
          onSubmit={submit}
          aria-busy={busy}
          className="space-y-4"
        >
          {view === "forgot" && <p className="text-sm">{t("recoveryHint")}</p>}
          {view === "changeEmail" && (
            <p className="text-sm">{t("changeHint")}</p>
          )}
          {view === "close" && <p>{t("closeHint")}</p>}
          {!codeStep && view !== "close" && (
            <Field
              full
              required
              name="email"
              type="email"
              className="bg-transparent text-base"
              label={view === "changeEmail" ? t("newEmail") : t("email")}
              defaultValue={email}
              onChange={(event) => setEmail(event.currentTarget.value)}
              autoComplete={view === "changeEmail" ? "email" : "username"}
              autoCapitalize="none"
              spellCheck={false}
            />
          )}
          {codeStep && (
            <>
              <p role="status" className="break-words text-sm">
                {email ? t("checkMail", { email }) : t("checkMailAgain")}{" "}
                {view === "confirm" && t("sameBrowser")}
              </p>
              {view === "reset" && (
                <input
                  hidden
                  readOnly
                  name="username"
                  autoComplete="username"
                  value={email}
                />
              )}
              <Field
                key={requestId + revision}
                ref={codeField}
                full
                required
                name="code"
                inputMode="numeric"
                autoComplete="one-time-code"
                className="bg-transparent text-base tabular-nums tracking-widest"
                pattern="(?:\s*[0-9]){8}\s*"
                label={t("code")}
              />
            </>
          )}
          {["login", "register", "changeEmail", "close", "reset"].includes(
            view
          ) && <Password key={revision} view={view} />}
          {view === "close" && (
            <label className="flex min-h-11 cursor-pointer items-start gap-3 text-sm">
              <input
                type="checkbox"
                name="consent"
                required
                className="h-5 w-5 shrink-0 accent-primary"
              />
              {t("consent")}
            </label>
          )}
          {error && (
            <p role="alert" className="text-sm text-accent-content">
              {error}
            </p>
          )}
          <Button
            full
            type="submit"
            className="!text-base aria-disabled:opacity-60"
            aria-disabled={busy}
          >
            {busy ? t("pending") : t("action." + view)}
          </Button>
          <div className="flex flex-wrap items-center justify-between gap-x-4">
            {codeStep && (
              <Resend
                key={requestId}
                disabled={busy}
                onClick={() => perform("resend", { requestId })}
              />
            )}
            {view === "login" ? (
              <>
                <button
                  type="button"
                  className={link}
                  disabled={busy}
                  onClick={() => go("forgot")}
                >
                  {t("forgot")}
                </button>
                <button
                  type="button"
                  className={link}
                  disabled={busy}
                  onClick={() => go("register")}
                >
                  {t("register")}
                </button>
              </>
            ) : (
              <button
                type="button"
                className={link}
                disabled={busy}
                onClick={() =>
                  go(
                    view === "confirm"
                      ? "register"
                      : view === "reset"
                        ? "forgot"
                        : settingsStep
                          ? "settings"
                          : "login"
                  )
                }
              >
                {settingsStep
                  ? t("cancel")
                  : codeStep
                    ? t("differentEmail")
                    : t("back")}
              </button>
            )}
          </div>
          {view === "confirm" && (
            <div className="border-t border-secondary pt-4 text-sm">
              <p>{t("noCode")}</p>
              <div className="flex flex-wrap gap-x-6">
                <button
                  type="button"
                  className={link}
                  disabled={busy}
                  onClick={() => go("login")}
                >
                  {t("action.login")}
                </button>
                <button
                  type="button"
                  className={link}
                  disabled={busy}
                  onClick={() => go("forgot")}
                >
                  {t("title.forgot")}
                </button>
              </div>
            </div>
          )}
        </form>
      )}
    </section>
  );
}
