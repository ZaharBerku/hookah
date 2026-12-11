import { z } from "zod";

import type { DeliveryType } from "@/lib/delivery";

const phoneRegex = /^(\+380)\s\d{2}\s\d{3}\s\d{2}\s\d{2}$/;

export type CheckoutFormValues = {
  name: string;
  lastName: string;
  city: string;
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
  phone: "",
  deliveryType: "warehouse",
  warehouses: "",
  street: "",
  house: "",
  apartment: ""
};

export const createCheckoutSchema = (messages: {
  required: string;
  phoneFormat: string;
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
      .regex(phoneRegex, messages.phoneFormat)
  });
  return z.discriminatedUnion("deliveryType", [
    contact.extend({
      deliveryType: z.literal("warehouse"),
      warehouses: required()
    }),
    contact.extend({
      deliveryType: z.literal("courier"),
      street: required(),
      house: required(),
      apartment: z.string().optional()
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
    warehouses: values.warehouses
  };
};
