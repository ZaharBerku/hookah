import { NextIntlClientProvider } from "next-intl";
import { getMessages } from "next-intl/server";

import { accountEnabled } from "@/lib/accountApi";
import {
  ACCOUNT_MESSAGE_PATHS,
  pickClientMessages
} from "@/lib/clientMessages";

import { AccountAuthForm } from "./AccountAuthForm";

export async function AccountAuth({
  authenticated = false
}: {
  authenticated?: boolean;
}) {
  if (!accountEnabled()) return null;
  const messages = pickClientMessages(
    await getMessages(),
    ACCOUNT_MESSAGE_PATHS
  );
  return (
    <NextIntlClientProvider messages={messages}>
      <AccountAuthForm
        key={String(authenticated)}
        authenticated={authenticated}
      />
    </NextIntlClientProvider>
  );
}
