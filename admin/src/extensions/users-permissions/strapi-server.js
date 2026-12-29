"use strict";

const { errors } = require("@strapi/utils");

const deny = () => { throw new errors.ForbiddenError(); };
const disable = (controller) => Object.fromEntries(Object.keys(controller).map((key) => [key, deny]));

module.exports = (plugin) => {
  const schema = plugin.contentTypes.user.schema;
  // Strapi's attribute-level uniqueness is only a Document Service check.
  schema.attributes.username.column = { unique: true };
  schema.attributes.username.private = true;
  schema.attributes.email.private = true;
  schema.pluginOptions = { "content-manager": { visible: false }, "content-type-builder": { visible: false } };
  const auth = plugin.controllers.auth;
  plugin.controllers.auth = (context) => disable(auth(context));
  plugin.controllers.user = disable(plugin.controllers.user);
  return plugin;
};
