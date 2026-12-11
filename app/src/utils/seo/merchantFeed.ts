import { isUnbranded } from "@/utils/catalog/unbranded";
import { calculeteAmountWithDiscount } from "@/utils/helpers/calculeteAmountWithDiscount";
import { replaceS3WithCDN } from "@/utils/helpers/replaceS3WithCDN";
import { isInStock } from "@/utils/helpers/stock";
import { markdownToHtml } from "@/utils/markdown";
import { baseUrl, buildAlternates } from "@/utils/seo/alternates";
import { htmlToText } from "@/utils/seo/productDescription";
import { getProductPath } from "@/utils/seo/productPath";
import { parseOdId } from "@/utils/seo/productRoute";

// Google Shopping bans tobacco and anything that directly facilitates smoking, so only
// accessories that are not part of the smoking act itself are listed. A new accessory type
// stays out of the feed until it is reviewed and added here.
export const MERCHANT_FEED_TYPES: Readonly<
  Record<string, { label: string; slugIncludes?: readonly string[] }>
> = {
  shhipczi: { label: "Щипці" },
  "sumky-dlia-kalianu": { label: "Сумки" },
  "shchitky-ta-ochyshchuvachi": { label: "Щітки та очищувачі" },
  ushhilnyuvachi: { label: "Ущільнювачі" },
  kolbi: { label: "Колби" },
  shlangi: { label: "Шланги" },
  mundshtuki: { label: "Мундштуки" },
  "personalni-mundshtuki": { label: "Персональні мундштуки" },
  "pidsvitky-dlia-kalianu": { label: "Підсвітки" },
  tarilki: { label: "Тарілки" },
  "koshyky-dlia-vuhillia": { label: "Кошики для вугілля" },
  "shyla-dlia-kalianu": { label: "Шила" },
  "kovpaky-dlia-kalianu": { label: "Ковпаки та сітки" },
  "rozpaliuvachi-dlia-vuhillia": { label: "Розпалювачі" },
  // Foil, tobacco packing kits, molasses catchers and shaft parts in this type are smoking supplies.
  "inshi-aksesuary-dlia-kalianu": {
    label: "Інші аксесуари",
    slugIncludes: ["pruzhina", "trymach", "kylymok", "kilimok"]
  }
};

export const MERCHANT_FEED_TYPE_SLUGS = Object.keys(MERCHANT_FEED_TYPES);

const BANNED_WORDS = /тютюн|табак|нікотин|никотин|tobacco|nicotine/i;
const MAX_DESCRIPTION_LENGTH = 5000;
const MAX_ADDITIONAL_IMAGES = 10;

type Media = { data?: { attributes?: { url?: string | null } } | null };

export interface MerchantFeedProduct {
  name?: string | null;
  compositeId?: string;
  price?: number | string | null;
  discount?: number | string | null;
  numberOf?: number | string | null;
  descriptionMarkdown?: string | null;
  descriptions?: string | null;
  previewImage?: Media | null;
  gallery?: {
    data?: { attributes?: { url?: string | null } }[] | null;
  } | null;
  brand?: {
    data?: { attributes?: { name?: string | null; slug?: string } } | null;
  };
  category?: { data?: { attributes?: { name?: string } } | null };
  type?: { data?: { attributes?: { slugType?: string } } | null };
}

export interface MerchantFeedItem {
  id: string;
  title: string;
  description: string;
  link: string;
  imageLink: string;
  additionalImageLinks: string[];
  price: string;
  salePrice?: string;
  availability: "in_stock" | "out_of_stock";
  brand?: string;
  productType: string;
}

const markdownText = (product: MerchantFeedProduct) =>
  htmlToText(markdownToHtml(product.descriptionMarkdown));

const plainText = (product: MerchantFeedProduct) =>
  htmlToText(product.descriptions ?? "");

const truncate = (text: string, max: number) => {
  const chars = Array.from(text);
  return chars.length <= max ? text : chars.slice(0, max).join("").trimEnd();
};

const formatPrice = (amount: number) => `${amount.toFixed(2)} UAH`;

const imageUrl = (url?: string | null) =>
  typeof url === "string" && url ? replaceS3WithCDN(url) : undefined;

export const toMerchantFeedItem = (
  product: MerchantFeedProduct
): MerchantFeedItem | undefined => {
  const path = getProductPath(product);
  if (path?.[0] !== "accessory") return;
  const [, type, brandSlug, compositeId] = path;
  const rule = MERCHANT_FEED_TYPES[type];
  if (!rule) return;
  if (
    rule.slugIncludes &&
    !rule.slugIncludes.some((part) => compositeId.includes(part))
  ) {
    return;
  }

  const title = product.name?.trim();
  const odId = parseOdId(compositeId);
  const price = Number(product.price);
  const image = imageUrl(product.previewImage?.data?.attributes?.url);
  if (!title || odId === undefined || !(price > 0) || !image) return;

  const markdown = markdownText(product);
  const plain = plainText(product);
  if ([title, markdown, plain].some((value) => BANNED_WORDS.test(value))) {
    return;
  }
  const text = markdown || plain;

  const discount = Number(product.discount) || 0;
  const salePrice = calculeteAmountWithDiscount(price, discount);
  const brandName = product.brand?.data?.attributes?.name?.trim();

  return {
    id: String(odId),
    title,
    description: truncate(text || title, MAX_DESCRIPTION_LENGTH),
    link: buildAlternates("uk", path).canonical,
    imageLink: image,
    additionalImageLinks: (product.gallery?.data ?? [])
      .map((item) => imageUrl(item?.attributes?.url))
      .filter((url): url is string => Boolean(url) && url !== image)
      .slice(0, MAX_ADDITIONAL_IMAGES),
    price: formatPrice(price),
    ...(salePrice < price && { salePrice: formatPrice(salePrice) }),
    availability: isInStock(product.numberOf) ? "in_stock" : "out_of_stock",
    ...(brandName && !isUnbranded(brandSlug) && { brand: brandName }),
    productType: `Аксесуари > ${rule.label}`
  };
};

// XML 1.0 forbids most control characters even when escaped.
const isXmlChar = (char: string) => {
  const code = char.codePointAt(0) ?? 0;
  return (
    code === 0x9 ||
    code === 0xa ||
    code === 0xd ||
    (code >= 0x20 && code !== 0x7f && code !== 0xfffe && code !== 0xffff)
  );
};

export const escapeXml = (value: string) =>
  value
    .split("")
    .filter(isXmlChar)
    .join("")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");

const tag = (name: string, value: string) =>
  `      <g:${name}>${escapeXml(value)}</g:${name}>`;

const renderItem = (item: MerchantFeedItem) =>
  [
    "    <item>",
    tag("id", item.id),
    tag("title", item.title),
    tag("description", item.description),
    tag("link", item.link),
    tag("image_link", item.imageLink),
    ...item.additionalImageLinks.map((url) =>
      tag("additional_image_link", url)
    ),
    tag("price", item.price),
    ...(item.salePrice ? [tag("sale_price", item.salePrice)] : []),
    tag("availability", item.availability),
    tag("condition", "new"),
    ...(item.brand ? [tag("brand", item.brand)] : []),
    tag("product_type", item.productType),
    tag("identifier_exists", "no"),
    "    </item>"
  ].join("\n");

export const buildMerchantFeedItems = (products: MerchantFeedProduct[]) => {
  const seen = new Set<string>();
  return products.flatMap((product) => {
    const item = toMerchantFeedItem(product);
    if (!item || seen.has(item.id)) return [];
    seen.add(item.id);
    return [item];
  });
};

export const renderMerchantFeed = (items: MerchantFeedItem[]) =>
  [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0">',
    "  <channel>",
    "    <title>Hookah Store</title>",
    `    <link>${escapeXml(`${baseUrl()}/uk`)}</link>`,
    "    <description>Аксесуари для кальяну Hookah Store</description>",
    ...items.map(renderItem),
    "  </channel>",
    "</rss>",
    ""
  ].join("\n");
