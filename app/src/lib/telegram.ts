import { TelegramClient } from "telegram";
import { StringSession } from "telegram/sessions";

import { withTimeout } from "@/lib/withTimeout";
import { env } from "@/utils/config";

export const NOTIFY_TIMEOUT_MS = 8000;

export const telegramConfigured = () =>
  Boolean(env.SESSION_TOKEN && env.API_ID && env.API_HASH && env.CHANNEL_ID);

type SharedClient = {
  client: TelegramClient;
  inFlight: number;
  retired: boolean;
};

let current: SharedClient | null = null;

const acquireClient = () => {
  current ??= {
    client: new TelegramClient(
      new StringSession(env.SESSION_TOKEN),
      +(env.API_ID as string),
      env.API_HASH as string,
      { connectionRetries: 5 }
    ),
    inFlight: 0,
    retired: false
  };
  current.inFlight += 1;
  return current;
};

const destroyIfIdle = (shared: SharedClient) => {
  if (shared.retired && shared.inFlight === 0) {
    shared.client.destroy().catch(() => {});
  }
};

const deliver = async (
  shared: SharedClient,
  dialogId: any,
  messages: string[],
  signal: AbortSignal
) => {
  if (!shared.client.connected) {
    await shared.client.connect();
    if (signal.aborted) destroyIfIdle(shared);
  }
  for (const message of messages) {
    signal.throwIfAborted();
    await shared.client.sendMessage(dialogId, { message, parseMode: "md2" });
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
  const shared = acquireClient();
  const controller = new AbortController();
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    shared.inFlight -= 1;
    destroyIfIdle(shared);
  };
  try {
    return await withTimeout(
      deliver(shared, dialogId, messages, controller.signal),
      timeoutMs,
      "Telegram request timed out",
      () => {
        controller.abort();
        // GramJS resends unanswered requests after a reconnect, so a timed-out client
        // takes no new deliveries and is destroyed once the ones still on it finish.
        shared.retired = true;
        if (current === shared) current = null;
        release();
      }
    );
  } finally {
    release();
  }
};
