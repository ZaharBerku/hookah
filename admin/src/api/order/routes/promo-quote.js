"use strict";

module.exports = {
  routes: [
    {
      method: "POST",
      path: "/orders/promo-quote",
      handler: "order.promoQuote",
      config: {
        auth: {
          strategies: ["content-api-token"],
          scope: ["api::order.order.create", "api::promocode.promocode.find"],
        },
      },
    },
  ],
};
