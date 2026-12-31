"use client";

import { useTranslations } from "next-intl";

import type { ReadyCustomer } from "@/hooks/useCustomer";
import { Link } from "@/utils/navigation";

import { DeliveryForm } from "./DeliveryForm";
import { ProfileForm } from "./ProfileForm";
import { ProfilePhoto } from "./ProfilePhoto";

export function AccountProfile({ customer }: { customer: ReadyCustomer }) {
  const t = useTranslations("Account");
  return (
    <div className="flex flex-col gap-10">
      <section className="flex flex-col gap-4">
        <h2 className="text-base-lg">{t("photo.title")}</h2>
        <ProfilePhoto customer={customer} />
      </section>
      <div className="grid items-start gap-10 lg:grid-cols-2">
        <section className="flex min-w-0 flex-col gap-4">
          <h2 className="text-base-lg">{t("profile.contacts")}</h2>
          <ProfileForm customer={customer} />
        </section>
        <DeliveryForm customer={customer} />
      </div>
      <section className="flex flex-col gap-2 border-t border-secondary pt-6">
        <h2 className="text-base-lg">{t("profile.email")}</h2>
        <p className="break-words">{customer.profile.email}</p>
        <p className="text-sm">{t("profile.emailHint")}</p>
        <Link
          href="/account"
          prefetch={false}
          className="inline-flex min-h-11 items-center self-start font-medium text-primary-text underline underline-offset-4"
        >
          {t("profile.toAccount")}
        </Link>
      </section>
    </div>
  );
}
