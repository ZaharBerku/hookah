export const DELIVERY_TYPES = ["warehouse", "courier"] as const;

export type DeliveryType = (typeof DELIVERY_TYPES)[number];

export const ADDRESS_LIMITS = { street: 200, house: 50, apartment: 50 };
