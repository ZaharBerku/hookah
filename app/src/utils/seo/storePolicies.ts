import { buildAlternates } from "@/utils/seo/alternates";

const SCHEMA = "https://schema.org";
const COUNTRY = "UA";

const days = (minValue: number, maxValue: number) => ({
  "@type": "QuantitativeValue",
  minValue,
  maxValue,
  unitCode: "DAY"
});

export const merchantReturnPolicyJsonLd = (locale: string) => ({
  "@type": "MerchantReturnPolicy",
  applicableCountry: COUNTRY,
  returnPolicyCountry: COUNTRY,
  returnPolicyCategory: `${SCHEMA}/MerchantReturnFiniteReturnWindow`,
  merchantReturnDays: 14,
  returnMethod: `${SCHEMA}/ReturnByMail`,
  returnFees: `${SCHEMA}/ReturnFeesCustomerResponsibility`,
  customerRemorseReturnFees: `${SCHEMA}/ReturnFeesCustomerResponsibility`,
  itemDefectReturnFees: `${SCHEMA}/FreeReturn`,
  itemCondition: `${SCHEMA}/NewCondition`,
  merchantReturnLink: buildAlternates(locale, "returns").canonical
});

// The recipient pays Nova Poshta's own tariff, so there is no fixed shippingRate to publish.
export const offerShippingDetailsJsonLd = () => ({
  "@type": "OfferShippingDetails",
  shippingDestination: {
    "@type": "DefinedRegion",
    addressCountry: COUNTRY
  },
  deliveryTime: {
    "@type": "ShippingDeliveryTime",
    handlingTime: days(1, 2),
    transitTime: days(1, 3)
  }
});
