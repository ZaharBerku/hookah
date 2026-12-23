import { buildAlternates } from "@/utils/seo/alternates";
import { getProductPath } from "@/utils/seo/productPath";

const SCHEMA = "https://schema.org";
const COUNTRY = "UA";
const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"];

const days = (minValue: number, maxValue: number) => ({
  "@type": "QuantitativeValue",
  minValue,
  maxValue,
  unitCode: "DAY"
});

export const NON_RETURNABLE_ACCESSORY_TYPES = new Set([
  "personalni-mundshtuki"
]);

export const isNonReturnableAccessory = (
  product?: Parameters<typeof getProductPath>[0]
) => {
  const path = getProductPath(product);
  return (
    path?.[0] === "accessory" && NON_RETURNABLE_ACCESSORY_TYPES.has(path[1])
  );
};

export const nonReturnablePolicyJsonLd = () => ({
  "@type": "MerchantReturnPolicy",
  applicableCountry: COUNTRY,
  returnPolicyCategory: `${SCHEMA}/MerchantReturnNotPermitted`
});

export const offerReturnPolicyJsonLd = (locale: string) => ({
  "@type": "MerchantReturnPolicy",
  applicableCountry: COUNTRY,
  returnPolicyCategory: `${SCHEMA}/MerchantReturnFiniteReturnWindow`,
  merchantReturnDays: 14,
  returnMethod: `${SCHEMA}/ReturnByMail`,
  returnFees: `${SCHEMA}/ReturnFeesCustomerResponsibility`,
  merchantReturnLink: buildAlternates(locale, "returns").canonical,
  returnPolicyCountry: COUNTRY
});

export const merchantReturnPolicyJsonLd = (locale: string) => ({
  ...offerReturnPolicyJsonLd(locale),
  customerRemorseReturnFees: `${SCHEMA}/ReturnFeesCustomerResponsibility`,
  itemDefectReturnFees: `${SCHEMA}/FreeReturn`,
  itemCondition: `${SCHEMA}/NewCondition`
});

const handlingDays = () => days(1, 2);
const transitDays = () => days(1, 3);
const businessDays = () => WEEKDAYS.map((day) => `${SCHEMA}/${day}`);
const shippingDestination = () => ({
  "@type": "DefinedRegion",
  addressCountry: COUNTRY
});

export const shippingServiceJsonLd = () => ({
  "@type": "ShippingService",
  handlingTime: {
    "@type": "ServicePeriod",
    businessDays: businessDays(),
    duration: handlingDays()
  },
  shippingConditions: {
    "@type": "ShippingConditions",
    shippingDestination: shippingDestination(),
    transitTime: {
      "@type": "ServicePeriod",
      duration: transitDays()
    }
  }
});

export const offerShippingDetailsJsonLd = () => ({
  "@type": "OfferShippingDetails",
  shippingDestination: shippingDestination(),
  deliveryTime: {
    "@type": "ShippingDeliveryTime",
    businessDays: {
      "@type": "OpeningHoursSpecification",
      dayOfWeek: businessDays()
    },
    handlingTime: handlingDays(),
    transitTime: transitDays()
  }
});
