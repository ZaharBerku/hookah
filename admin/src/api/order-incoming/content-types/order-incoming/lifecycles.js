"use strict";

const { errors } = require("@strapi/utils");

// Hidden collections are still addressable by UID in Content Manager.
const internalOnly = () => {
  if (strapi.requestContext.get()) throw new errors.ForbiddenError();
};

module.exports = {
  beforeFindOne: internalOnly,
  beforeFindMany: internalOnly,
  beforeCount: internalOnly,
  beforeCreate: internalOnly,
  beforeCreateMany: internalOnly,
  beforeUpdate: internalOnly,
  beforeUpdateMany: internalOnly,
  beforeDelete: internalOnly,
  beforeDeleteMany: internalOnly,
};
