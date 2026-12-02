type MessageObject = Record<string, unknown>;

const messageObject = (value: unknown): MessageObject | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as MessageObject)
    : undefined;

export function getListingTypeMessages(
  messages: unknown,
  category: "Coal" | "Accessory",
  type: string
) {
  const section = messageObject(messageObject(messages)?.[category]);
  const types = messageObject(section?.Types);
  if (!types || !Object.prototype.hasOwnProperty.call(types, type)) return;
  const entry = messageObject(types[type]);
  if (typeof entry?.title === "string") return entry;
}

export const hasTypeBrandDescription = (entry: MessageObject) =>
  typeof messageObject(entry.Brands)?.description === "string";
