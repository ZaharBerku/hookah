"use client";

import { Button } from "@/componets/atoms/Button";
import { Skeleton } from "@/componets/atoms/Skeleton";
import { AccountAuth } from "@/componets/organisms/AccountAuth";
import { useTranslations } from "next-intl";
import { type ConsumerProps, useEffect, useRef } from "react";

import { type ReadyCustomer, useCustomer } from "@/hooks/useCustomer";
import { useTabVisibility } from "@/hooks/useTabVisibility";
import { useRouter } from "@/utils/navigation";

interface AccountGateProps extends ConsumerProps<ReadyCustomer> {
  authenticated: boolean;
  title: string;
  returnTo?: string;
  settings?: boolean;
}

/** Shows private content only for a checked session and the sign-in form without one. */
export function AccountGate({
  authenticated,
  title,
  returnTo,
  settings = false,
  children
}: AccountGateProps) {
  const t = useTranslations("Account");
  const router = useRouter();
  const customer = useCustomer(authenticated);
  const { status, retry } = customer;
  const heading = useRef<HTMLHeadingElement>(null);
  const section = useTabVisibility();
  const entered = useRef(false);

  useEffect(() => {
    if (status !== "ready" || !entered.current) return;
    entered.current = false;
    heading.current?.focus();
  }, [status]);

  const enter = () => {
    entered.current = true;
    if (returnTo) router.replace(returnTo);
  };

  return (
    <section
      ref={section}
      className="ph-no-capture ph-mask rr-block flex w-full max-w-4xl flex-col gap-8 text-base text-primary-content"
    >
      <h1
        ref={heading}
        tabIndex={-1}
        className="scroll-mt-24 text-4xl font-bold outline-none"
      >
        {title}
      </h1>
      {status === "loading" && (
        <div role="status" className="flex flex-col gap-4">
          <span className="sr-only">{t("loading")}</span>
          <Skeleton className="h-16 w-full max-w-md rounded-lg" />
          <Skeleton className="h-40 w-full rounded-lg" />
        </div>
      )}
      {status === "error" && (
        <div role="alert" className="flex flex-col items-start gap-4">
          <p>{t("loadError")}</p>
          <Button type="button" color="second" className="px-6" onClick={retry}>
            {t("retry")}
          </Button>
        </div>
      )}
      {customer.status === "signedOut" && (
        <p role={customer.expired ? "status" : undefined} className="max-w-md">
          {t(customer.expired ? "expired" : "intro")}
        </p>
      )}
      {customer.status === "ready" && children(customer)}
      <div
        hidden={status === "loading" || (status !== "signedOut" && !settings)}
      >
        <AccountAuth authenticated={authenticated} onSignedIn={enter} />
      </div>
    </section>
  );
}
