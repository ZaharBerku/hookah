"use strict";

const REF = /^[A-Za-z0-9-]{1,100}$/;

function cleanText(value, max) {
  if (typeof value !== "string") return null;
  const text = value.trim().replace(/\s+/g, " ").normalize("NFC");
  return text && text.length <= max && text.isWellFormed() && !/\p{Cc}/u.test(text) ? text : null;
}

const ref = (value) => typeof value === "string" && REF.test(value) ? value : null;
const complete = (delivery) => Object.values(delivery).includes(null) ? null : delivery;

function validateDelivery(input) {
  if (input === null || typeof input !== "object") return null;
  const { deliveryType } = input;
  const common = {
    deliveryType,
    settlementRef: ref(input.settlementRef),
    deliveryCityRef: ref(input.deliveryCityRef),
    cityLabel: cleanText(input.cityLabel, 200),
  };
  if (deliveryType === "warehouse") {
    return complete({
      ...common, warehouseRef: ref(input.warehouseRef), warehouseLabel: cleanText(input.warehouseLabel, 300),
    });
  }
  if (deliveryType !== "courier") return null;
  const { apartment } = input;
  const absent = apartment === undefined || apartment === null || (typeof apartment === "string" && !apartment.trim());
  return complete({
    ...common, street: cleanText(input.street, 200), house: cleanText(input.house, 50),
    ...(!absent && { apartment: cleanText(apartment, 50) }),
  });
}

module.exports = { cleanText, validateDelivery };
