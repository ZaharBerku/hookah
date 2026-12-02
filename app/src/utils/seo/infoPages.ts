export const INFO_PAGES = {
  "delivery-payment": "Delivery",
  returns: "Returns",
  contacts: "Contacts",
  about: "About"
} as const;

export type InfoPagePath = keyof typeof INFO_PAGES;
