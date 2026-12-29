"use strict";

const { COMPANIONS, kindOptions } = require("./kind");
const { fields } = require("./translations.uk.json");

const LABELS = [
  ["content-types", COMPANIONS, "title", { title: fields.title, rules: fields.rules, excluded: fields.excluded }],
  ["components", "companion.rule", "title", { title: fields.title, kind: fields.kind, products: fields.products }],
  ["components", "companion.pick", null, { targetDocumentId: fields.product }],
];

async function configureCompanionEditor(strapi) {
  const contentManager = strapi.plugin("content-manager");
  for (const [name, uid, mainField, labels] of LABELS) {
    const service = contentManager.service(name);
    const model = name === "components" ? service.findComponent(uid) : service.findContentType(uid);
    if (!model) continue;
    const configuration = await service.findConfiguration(model);
    const next = JSON.parse(JSON.stringify(configuration));
    if (mainField) next.settings.mainField = mainField;
    for (const [field, label] of Object.entries(labels)) {
      const metadata = (next.metadatas[field] ??= { edit: {}, list: {} });
      metadata.edit = { ...metadata.edit, label, ...(field === "title" && { editable: false }) };
      metadata.list = { ...metadata.list, label };
    }
    if (JSON.stringify(next) !== JSON.stringify(configuration)) await service.updateConfiguration(model, next);
  }
}

function registerCompanionRoutes(strapi) {
  strapi.server.routes({
    type: "admin",
    prefix: "/companions",
    routes: [
      {
        method: "GET",
        path: "/kinds",
        handler: async (ctx) => {
          ctx.body = { data: await kindOptions(strapi) };
        },
        config: { policies: ["admin::isAuthenticatedAdmin"] },
      },
    ],
  });
}

module.exports = { configureCompanionEditor, registerCompanionRoutes };
