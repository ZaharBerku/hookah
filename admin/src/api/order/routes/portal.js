"use strict";

const route = (path, action) => ({
  method: "POST",
  path: "/orders/portal/" + path,
  handler: "order." + action,
  config: { auth: { scope: ["api::order.order." + action] } },
});

module.exports = {
  routes: [
    route("session", "portalSession"),
    route("submit", "portalSubmit"),
    route("query", "portalQuery"),
    route("action", "portalAction"),
    route("restore", "portalRestore"),
  ],
};
