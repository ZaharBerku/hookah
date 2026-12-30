import { z } from "zod";

import type { Profile } from "@/lib/accountClient";
import type { City } from "@/lib/branchMap";
import type { ResolvedDelivery } from "@/lib/customerDelivery";
import { ADDRESS_LIMITS, type DeliveryType } from "@/lib/delivery";
import { UA_PHONE_REGEX } from "@/lib/phone";
import { toDraft } from "@/lib/profileDraft";
import type { OptionsType } from "@/utils/types";

export type CheckoutFormValues = {
  name: string;
  lastName: string;
  city: string;
  selectedCity: (City & { fromMap?: boolean }) | null;
  selectedBranch:
    | (OptionsType & {
        orderLabel?: string;
        verified?: {
          settlementRef: string;
          deliveryCityRef: string;
          warehouseRef: string;
        };
      })
    | null;
  mapCheck: {
    ref: string;
    status: "checking" | "offline" | "unavailable";
  } | null;
  phone: string | null;
  deliveryType: DeliveryType;
  warehouses: string;
  street: string;
  house: string;
  apartment: string;
};

export const initialCheckoutValues: CheckoutFormValues = {
  name: "",
  lastName: "",
  city: "",
  selectedCity: null,
  selectedBranch: null,
  mapCheck: null,
  phone: "",
  deliveryType: "warehouse",
  warehouses: "",
  street: "",
  house: "",
  apartment: ""
};

export type CheckoutField = keyof CheckoutFormValues;

export const deliveryEdited = (dirty: ReadonlySet<CheckoutField>) =>
  Array.from(dirty).some(
    (field) => !["name", "lastName", "phone"].includes(field)
  );

export function mergeDefaults(
  current: CheckoutFormValues,
  dirtyFields: ReadonlySet<CheckoutField>,
  profile: Profile | null,
  resolvedDelivery: ResolvedDelivery | null
) {
  const values = { ...current };
  if (profile) {
    const contacts = toDraft(profile);
    for (const field of ["name", "lastName", "phone"] as const) {
      if (!dirtyFields.has(field) && contacts[field])
        values[field] = contacts[field];
    }
    if (resolvedDelivery && !deliveryEdited(dirtyFields)) {
      const {
        deliveryType,
        selectedCity,
        selectedBranch,
        street,
        house,
        apartment
      } = resolvedDelivery;
      Object.assign(values, {
        deliveryType,
        selectedCity,
        selectedBranch,
        mapCheck: null,
        city: selectedCity.label,
        warehouses: selectedBranch?.label ?? "",
        street: street ?? "",
        house: house ?? "",
        apartment: apartment ?? ""
      });
    }
  }
  return {
    values,
    selectedCity: values.selectedCity,
    selectedBranch: values.selectedBranch
  };
}

export const createCheckoutSchema = (messages: {
  required: string;
  phoneFormat: string;
  tooLong: string;
}) => {
  const required = () =>
    z
      .string({ required_error: messages.required })
      .trim()
      .min(1, messages.required);
  const contact = z.object({
    name: required(),
    lastName: required(),
    city: required(),
    phone: z
      .string({ required_error: messages.required })
      .min(5, messages.required)
      .regex(UA_PHONE_REGEX, messages.phoneFormat)
  });
  return z.discriminatedUnion("deliveryType", [
    contact.extend({
      deliveryType: z.literal("warehouse"),
      warehouses: required()
    }),
    contact.extend({
      deliveryType: z.literal("courier"),
      street: required().max(ADDRESS_LIMITS.street, messages.tooLong),
      house: required().max(ADDRESS_LIMITS.house, messages.tooLong),
      apartment: z
        .string()
        .trim()
        .max(ADDRESS_LIMITS.apartment, messages.tooLong)
        .optional()
    })
  ]);
};

export const toOrderContact = (values: CheckoutFormValues) => {
  const contact = {
    name: values.name,
    lastName: values.lastName,
    city: values.city,
    phone: values.phone
  };
  if (values.deliveryType === "courier") {
    return {
      ...contact,
      deliveryType: values.deliveryType,
      street: values.street,
      house: values.house,
      apartment: values.apartment.trim() || null
    };
  }
  return {
    ...contact,
    deliveryType: values.deliveryType,
    warehouses:
      values.selectedBranch?.label === values.warehouses
        ? values.selectedBranch.orderLabel ?? values.warehouses
        : values.warehouses
  };
};
