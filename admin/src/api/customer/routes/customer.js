"use strict";

const route = (path, action) => ({
  method: "POST",
  path: "/customer/" + path,
  handler: "customer." + action,
  config: { auth: { scope: ["api::customer.customer." + action] } },
});

module.exports = {
  routes: [
    route("auth/:action", "authenticate"),
    route("quote", "quoteCart"),
    route("profile/read", "readProfile"),
    route("profile/update", "updateProfile"),
    route("history/read", "readHistory"),
    route("history/request", "requestHistory"),
    route("history/attach", "attachHistory"),
    route("avatar/read", "readAvatar"),
    route("avatar/put", "putAvatar"),
    route("avatar/remove", "removeAvatar"),
  ],
};
