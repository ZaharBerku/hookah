"use strict";

const { errors } = require("@strapi/utils");
const { roleMemberAccess } = require("../../customer-account/types");

const deny = () => { throw new errors.ForbiddenError(); };
const disable = (controller) => Object.fromEntries(Object.keys(controller).map((key) => [key, deny]));

module.exports = (plugin) => {
  const schema = plugin.contentTypes.user.schema;
  // Strapi's attribute-level uniqueness is only a Document Service check.
  schema.attributes.customerLogin = {
    type: "string", unique: true, column: { unique: true }, private: true, configurable: false,
  };
  schema.attributes.username.private = true;
  schema.attributes.email.private = true;
  schema.pluginOptions = { "content-manager": { visible: false }, "content-type-builder": { visible: false } };
  // The content API shares these controllers. Scope access to the admin routes after their policies.
  for (const { handler, config } of plugin.routes.admin.routes) {
    if (["role.find", "role.deleteRole", "settings.getAdvancedSettings"].includes(handler)) {
      (config.middlewares ??= []).push(roleMemberAccess);
    }
  }
  const auth = plugin.controllers.auth;
  plugin.controllers.auth = (context) => disable(auth(context));
  plugin.controllers.user = disable(plugin.controllers.user);
  return plugin;
};
