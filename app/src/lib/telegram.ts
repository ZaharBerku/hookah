import type { RenderedOrderPost } from "@/lib/orderMessage";

export const NOTIFY_TIMEOUT_MS = 8000;

export type SentPost = RenderedOrderPost & { messageId: number };

const TIMEOUT_MESSAGE = "Telegram request timed out";

export const telegramConfigured = () =>
  Boolean(
    process.env.ORDER_TELEGRAM_BOT_TOKEN &&
      process.env.ORDER_TELEGRAM_CHANNEL_ID
  );

const describeError = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

const sendPart = async (
  token: string,
  channelId: string,
  post: RenderedOrderPost,
  signal: AbortSignal
): Promise<SentPost> => {
  signal.throwIfAborted();
  const response = await fetch(
    `https://api.telegram.org/bot${token}/sendMessage`,
    {
      method: "POST",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: channelId,
        text: post.text,
        parse_mode: "HTML",
        link_preview_options: { is_disabled: true }
      }),
      signal
    }
  );
  const payload = await response.json().catch(() => null);
  signal.throwIfAborted();
  const messageId = payload?.result?.message_id;
  if (!response.ok || payload?.ok !== true || typeof messageId !== "number") {
    const detail =
      payload?.description ??
      (response.ok ? "no message_id in the answer" : "no description");
    throw new Error(
      `Telegram sendMessage failed (${response.status}): ${detail}`
    );
  }
  return { ...post, messageId };
};

export const sendTelegramMessages = async (
  messages: (string | RenderedOrderPost)[],
  timeoutMs = NOTIFY_TIMEOUT_MS
): Promise<SentPost[]> => {
  const token = process.env.ORDER_TELEGRAM_BOT_TOKEN;
  const channelId = process.env.ORDER_TELEGRAM_CHANNEL_ID;
  if (!token) {
    throw new Error(
      "ORDER_TELEGRAM_BOT_TOKEN is not configured, order messages cannot be sent"
    );
  }
  if (!channelId) {
    throw new Error(
      "ORDER_TELEGRAM_CHANNEL_ID is not configured, order messages cannot be sent"
    );
  }
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new Error(TIMEOUT_MESSAGE)),
    timeoutMs
  );
  const posts: SentPost[] = [];
  try {
    for (const message of messages) {
      const post = typeof message === "string" ? { text: message } : message;
      posts.push(await sendPart(token, channelId, post, controller.signal));
    }
    return posts;
  } catch (error) {
    throw new Error(describeError(error).replaceAll(token, "<token>"));
  } finally {
    clearTimeout(timer);
  }
};
