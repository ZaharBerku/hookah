import { TelegramClient } from "telegram";
import { StringSession } from "telegram/sessions";

import { withTimeout } from "@/lib/withTimeout";
import { env } from "@/utils/config";

export const NOTIFY_TIMEOUT_MS = 8000;

let sharedClient: TelegramClient | null = null;

const getClient = () =>
  (sharedClient ??= new TelegramClient(
    new StringSession(env.SESSION_TOKEN),
    +(env.API_ID as string),
    env.API_HASH as string,
    { connectionRetries: 5 }
  ));

const deliver = async (
  client: TelegramClient,
  dialogId: any,
  messages: string[],
  signal: AbortSignal
) => {
  if (!client.connected) {
    await client.connect();
  }
  for (const message of messages) {
    signal.throwIfAborted();
    await client.sendMessage(dialogId, { message, parseMode: "md2" });
  }
};

export const sendTelegramMessages = async (
  messages: string[],
  timeoutMs = NOTIFY_TIMEOUT_MS
) => {
  if (!env.CHANNEL_ID) {
    throw new Error(
      "CHANNEL_ID is not configured, order messages cannot be sent"
    );
  }
  const dialogId = BigInt(env.CHANNEL_ID.replace("n", ""));
  const client = getClient();
  const controller = new AbortController();
  return withTimeout(
    deliver(client, dialogId, messages, controller.signal),
    timeoutMs,
    "Telegram request timed out",
    () => {
      controller.abort();
      // GramJS resends unanswered requests after a reconnect, so a timed-out client is never reused.
      if (sharedClient === client) sharedClient = null;
      client.destroy().catch(() => {});
    }
  );
};
