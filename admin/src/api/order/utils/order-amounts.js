"use strict";

const lineAmountsKop = (item) => {
  const price = Number(item?.price) || 0;
  const quantity = Number(item?.quantity) || 0;
  if (item?.salePricing) {
    const { unitKop, baseKop, exact } = item.salePricing;
    const totalKop = exact ? unitKop * quantity : Math.floor((unitKop / 100) * quantity) * 100;
    return { unitKop, totalKop, grossKop: Math.floor((baseKop / 100) * quantity) * 100 };
  }
  if (item?.promoPricing?.status === "cost") {
    const unitKop = Math.round(price * 100);
    const totalKop = unitKop * quantity;
    return { unitKop, totalKop, grossKop: totalKop };
  }

  // Legacy orders round a discounted unit first and always floor the line in UAH.
  const discount = Number(item?.discount) || 0;
  const unit = discount ? Math.floor(price - price * (discount / 100)) : price;
  return {
    unitKop: Math.round(unit * 100),
    totalKop: Math.floor(unit * quantity) * 100,
    grossKop: Math.floor(price * quantity) * 100,
  };
};

const packingKopOf = (items) => {
  for (const item of items ?? []) {
    if (item?.quantity > 0 && item?.salePricing?.packingKop > 0) return item.salePricing.packingKop;
    const promo = item?.promoPricing;
    if (item?.quantity > 0 && promo?.status === "cost" && promo.packingKop > 0) return promo.packingKop;
  }
  return 0;
};

const orderAmounts = (items) => {
  const packing = packingKopOf(items);
  let amount = packing;
  let amountWithDiscount = packing;
  for (const item of items ?? []) {
    const { grossKop, totalKop } = lineAmountsKop(item);
    amount += grossKop;
    amountWithDiscount += totalKop;
  }
  return { amount: amount / 100, amountWithDiscount: amountWithDiscount / 100 };
};

module.exports = { lineAmountsKop, orderAmounts, packingKopOf };
