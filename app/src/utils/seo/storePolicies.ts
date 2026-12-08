import { buildAlternates } from "@/utils/seo/alternates";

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

export const shippingServiceJsonLd = () => ({
  "@type": "ShippingService",
  handlingTime: {
    "@type": "ServicePeriod",
    businessDays: WEEKDAYS.map((day) => `${SCHEMA}/${day}`),
    duration: days(1, 2)
  },
  shippingConditions: {
    "@type": "ShippingConditions",
    shippingDestination: {
      "@type": "DefinedRegion",
      addressCountry: COUNTRY
    },
    transitTime: {
      "@type": "ServicePeriod",
      duration: days(1, 3)
    }
  }
});
