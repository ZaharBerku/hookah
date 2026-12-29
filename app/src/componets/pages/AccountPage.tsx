"use client";

import { CustomerAvatar } from "@/componets/molecules/CustomerAvatar";
import { AccountGate } from "@/componets/organisms/AccountGate";
import { AccountHistory } from "@/componets/organisms/AccountHistory";
import { OrderHistory } from "@/componets/organisms/OrderHistory";
import { useTranslations } from "next-intl";
import { useState } from "react";
import type { ReactNode } from "react";

import type { Benefit } from "@/lib/accountClient";
import { toDraft } from "@/lib/profileDraft";
import { Link } from "@/utils/navigation";

interface AccountPageProps {
  authenticated: boolean;
  historyEnabled: boolean;
  returnTo?: string;
}

const linkClass =
  "inline-flex min-h-11 items-center font-medium text-primary-text underline underline-offset-4";

const Section = ({
  title,
  children
}: {
  title: string;
  children: ReactNode;
}) => (
  <section className="flex flex-col gap-2 border-t border-secondary py-6">
    <h2 className="text-base-lg">{title}</h2>
    {children}
  </section>
);

function Discount({ benefit }: { benefit: Benefit | null }) {
  const t = useTranslations("Account.discount");
  if (!benefit) return <p>{t("empty")}</p>;
  return (
    <>
      <p className="font-medium">
        {benefit.mode === "percent"
          ? t("percent", { percent: benefit.percent })
          : t("personal")}
      </p>
      <p>
        {benefit.scope === "all"
          ? t("all")
          : t("selected", {
              count: benefit.categories.length,
              categories: benefit.categories
                .map((name) => `«${t(`category.${name}`)}»`)
                .join(", ")
            })}
      </p>
      <p>{t(benefit.mode === "percent" ? "best" : "packing")}</p>
    </>
  );
}

export function AccountPage({
  authenticated,
  historyEnabled,
  returnTo
}: AccountPageProps) {
  const t = useTranslations("Account");
  const [revision, setRevision] = useState(0);
  return (
    <AccountGate
      authenticated={authenticated}
      title={t("title")}
      returnTo={returnTo}
      settings
    >
      {({ profile, sessionVersion }) => {
        const { phone } = toDraft(profile);
        const name = [profile.name, profile.lastName].filter(Boolean).join(" ");
        return (
          <div>
            {historyEnabled && (
              <div className="pb-6">
                <OrderHistory
                  key={sessionVersion + revision}
                  sessionVersion={sessionVersion}
                />
              </div>
            )}
            <div className="flex items-center gap-4 pb-6">
              <CustomerAvatar profile={profile} className="h-16 w-16" />
              <div className="min-w-0">
                {name && <p className="break-words text-base-lg">{name}</p>}
                <p className="break-words">{profile.email}</p>
              </div>
            </div>
            {historyEnabled ? (
              <Section title={t("history.title")}>
                <AccountHistory
                  key={sessionVersion}
                  sessionVersion={sessionVersion}
                  controlsOnly
                  onAttached={() => setRevision((value) => value + 1)}
                />
              </Section>
            ) : (
              <Section title={t("active.title")}>
                <p>{t("active.empty")}</p>
                <Link href="/contacts" className={linkClass}>
                  {t("active.contacts")}
                </Link>
              </Section>
            )}
            <div className="grid md:grid-cols-2 md:gap-x-10">
              <Section title={t("profile.title")}>
                <p>{phone || t("profile.noPhone")}</p>
                <Link
                  href="/account/profile"
                  prefetch={false}
                  className={linkClass}
                >
                  {t("profile.edit")}
                </Link>
              </Section>
              <Section title={t("discount.title")}>
                <Discount benefit={historyEnabled ? profile.benefit : null} />
              </Section>
            </div>
            {!historyEnabled && (
              <Section title={t("history.title")}>
                <p>{t("history.empty")}</p>
              </Section>
            )}
            <div className="border-t border-secondary" />
          </div>
        );
      }}
    </AccountGate>
  );
}
