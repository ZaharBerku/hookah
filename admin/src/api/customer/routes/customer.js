"use strict";

module.exports = {
  routes: [
    {
      method: "POST",
      path: "/customer/auth/:action",
      handler: "customer.authenticate",
      config: { auth: { scope: ["api::customer.customer.authenticate"] } },
    },
  ],
};
