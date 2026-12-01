"use strict";

module.exports = {
  routes: [
    {
      method: "POST",
      path: "/orders/:id/mark-notified",
      handler: "order.markNotified",
      config: {
        policies: [],
        middlewares: [],
      },
    },
    {
      method: "POST",
      path: "/orders/:id/claim-notification",
      handler: "order.claimNotification",
      config: {
        policies: [],
        middlewares: [],
      },
    },
  ],
};
