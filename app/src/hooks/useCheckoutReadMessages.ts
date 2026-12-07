import { useLocale } from "next-intl";

import messages from "../../messages/checkout-read.json";

export const useCheckoutReadMessages = () =>
  messages[useLocale() === "ru" ? "ru" : "uk"];
