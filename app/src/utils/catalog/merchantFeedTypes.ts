// Google Shopping bans tobacco and anything that directly facilitates smoking, so only
// accessories that are not part of the smoking act itself are listed. A new accessory type
// stays out of the feed until it is reviewed and added here.
export const MERCHANT_FEED_TYPES: Readonly<
  Record<string, { label: string; slugPrefixes?: readonly string[] }>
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
    slugPrefixes: ["pruzhina", "trymach", "kylymok", "kilimok"]
  }
};

export const MERCHANT_FEED_TYPE_SLUGS = Object.keys(MERCHANT_FEED_TYPES);
