import { NextIntlClientProvider } from "next-intl";
import { getMessages, unstable_setRequestLocale } from "next-intl/server";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";

import {
  ACCOUNT_MESSAGE_PATHS,
  pickClientMessages
} from "@/lib/clientMessages";
import { accountEnabled } from "@/lib/strapi";

export const dynamic = "force-dynamic";

export default async function AccountLayout({
  children,
  params
}: {
  children: ReactNode;
  params: Promise<{ locale: string }>;
}) {
  if (!accountEnabled()) notFound();
  const { locale } = await params;
  unstable_setRequestLocale(locale);
  const messages = pickClientMessages(
    await getMessages({ locale }),
    ACCOUNT_MESSAGE_PATHS
  );
  return (
    <NextIntlClientProvider messages={messages}>
      {children}
    </NextIntlClientProvider>
  );
}
