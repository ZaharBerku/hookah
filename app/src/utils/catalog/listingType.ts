import { landingOf } from "./bong";
import type { ListingNamespace } from "./categories";
import { isSubtypeOf } from "./subtypes";

type MessageObject = Record<string, unknown>;

const messageObject = (value: unknown): MessageObject | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as MessageObject)
    : undefined;

export function getListingTypeMessages(
  messages: unknown,
  category: ListingNamespace,
  type: string
) {
  const section = messageObject(messageObject(messages)?.[category]);
  const types = messageObject(section?.Types);
  if (!types || !Object.prototype.hasOwnProperty.call(types, type)) return;
  const entry = messageObject(types[type]);
  if (typeof entry?.title === "string") return entry;
}

export function getListingSubtypeMessages(
  messages: unknown,
  category: "Accessory",
  type: string,
  subtype: string
) {
  if (!isSubtypeOf(type, subtype)) return;
  const typeEntry = getListingTypeMessages(messages, category, type);
  const subtypes = messageObject(typeEntry?.Subtypes);
  if (!subtypes || !Object.prototype.hasOwnProperty.call(subtypes, subtype)) {
    return;
  }
  const entry = messageObject(subtypes[subtype]);
  if (typeof entry?.title === "string") return entry;
}

export function getLandingMessages(
  messages: unknown,
  type: string,
  slug: string
) {
  if (!landingOf(type, slug)) return;
  const typeEntry = getListingTypeMessages(messages, "Bong", type);
  const entry = messageObject(messageObject(typeEntry?.Landings)?.[slug]);
  if (typeof entry?.title === "string") return entry;
}

export const hasTypeBrandDescription = (entry: MessageObject) =>
  typeof messageObject(entry.Brands)?.description === "string";

export const hasTypePriceTitle = (entry: MessageObject | undefined) => {
  const metadata = messageObject(entry?.Metadata);
  return (
    typeof metadata?.titleWithPrice === "string" &&
    typeof metadata?.descriptionWithPrice === "string"
  );
};

export const hasTypePriceTable = (entry: MessageObject | undefined) =>
  messageObject(entry?.priceTable) !== undefined;

export const typeFaqTitle = (entry: MessageObject | undefined) =>
  typeof entry?.faqTitle === "string" ? entry.faqTitle : undefined;

export type TypeTextSection = { title?: string; paragraphs: string[] };

export const typeTextSections = (entry: MessageObject | undefined) =>
  Array.isArray(entry?.sections) && entry.sections.length > 0
    ? (entry.sections as TypeTextSection[])
    : undefined;
