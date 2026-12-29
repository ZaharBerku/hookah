"use client";

import { AccountGate } from "@/componets/organisms/AccountGate";
import { AccountProfile } from "@/componets/organisms/AccountProfile";
import { useTranslations } from "next-intl";

export function AccountProfilePage({
  authenticated
}: {
  authenticated: boolean;
}) {
  const t = useTranslations("Account");
  return (
    <AccountGate authenticated={authenticated} title={t("profile.title")}>
      {(customer) => (
        <AccountProfile key={customer.sessionVersion} customer={customer} />
      )}
    </AccountGate>
  );
}
