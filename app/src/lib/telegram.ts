import { networkCode } from "@/lib/orderDiagnostics";

export const NOTIFY_TIMEOUT_MS = 8000;

const TIMEOUT_MESSAGE = "Telegram request timed out";

export const telegramConfigured = () =>
  Boolean(
    process.env.ORDER_TELEGRAM_BOT_TOKEN &&
      process.env.ORDER_TELEGRAM_CHANNEL_ID
  );

// Failures of a request that never left this machine.
const NOT_CONNECTED = new Set([
  "EAI_AGAIN",
  "ECONNREFUSED",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ENOTFOUND",
  "UND_ERR_CONNECT_TIMEOUT"
]);

export class TelegramSendError extends Error {
  readonly code?: string;
  readonly status?: number;

  constructor(
    message: string,
    /** True only when the message is certainly not in the channel. */
    readonly notSent: boolean,
    { code, status }: { code?: string; status?: number } = {}
  ) {
    super(message);
    this.name = "TelegramSendError";
    this.code = code;
    this.status = status;
  }
}

/** Sends one message and returns its ID, or throws a TelegramSendError. */
export const sendTelegramMessage = async (
  text: string,
  timeoutMs = NOTIFY_TIMEOUT_MS
): Promise<number> => {
  const token = process.env.ORDER_TELEGRAM_BOT_TOKEN;
  const channelId = process.env.ORDER_TELEGRAM_CHANNEL_ID;
  if (!token || !channelId) {
    const name = token
      ? "ORDER_TELEGRAM_CHANNEL_ID"
      : "ORDER_TELEGRAM_BOT_TOKEN";
    throw new TelegramSendError(
      `${name} is not configured, order messages cannot be sent`,
      true,
      { code: "NOT_CONFIGURED" }
    );
  }

  const controller = new AbortController();
  const { signal } = controller;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response: Response;
  let payload: any;
  try {
    response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: channelId,
        text,
        parse_mode: "HTML",
        link_preview_options: { is_disabled: true }
      }),
      signal
    });
    payload = await response.json().catch(() => null);
    signal.throwIfAborted();
  } catch (error) {
    if (signal.aborted)
      throw new TelegramSendError(TIMEOUT_MESSAGE, false, { code: "TIMEOUT" });
    const code = networkCode(error);
    throw new TelegramSendError(
      "Telegram fetch failed",
      NOT_CONNECTED.has(code ?? ""),
      { code }
    );
  } finally {
    clearTimeout(timer);
  }
  const messageId = payload?.result?.message_id;
  if (
    response.ok &&
    payload?.ok === true &&
    Number.isSafeInteger(messageId) &&
    messageId > 0
  ) {
    return messageId;
  }
  const detail =
    payload?.ok === false ? "request refused" : "no confirmed message_id";
  throw new TelegramSendError(
    `Telegram sendMessage failed (${response.status}): ${detail}`,
    payload?.ok === false && response.status < 500,
    { status: response.status }
  );
};
