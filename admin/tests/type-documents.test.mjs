import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { SKIP_REASON, startStrapi } from "./support/strapi.mjs";

const TYPE = "api::type.type";

describe("type documents on Strapi 5", { skip: SKIP_REASON }, () => {
  let strapi;
  let stop;

  const types = () => strapi.documents(TYPE);
  const slugTypes = async (documentId) =>
    (
      await strapi.db.query(TYPE).findMany({
        select: ["locale", "publishedAt", "slugType"],
        where: { documentId },
      })
    ).map((row) => row.slugType);

  before(async () => {
    ({ strapi, stop } = await startStrapi({ name: "type_documents" }));
  });

  after(async () => {
    await stop?.();
  });

  test("a uk type takes its slug as slugType", async () => {
    const created = await types().create({ locale: "uk", data: { name: "Bowls", slug: "chashi" } });
    assert.equal(created.slugType, "chashi");
  });

  test("the ru locale copies slugType from the uk locale of the same type", async () => {
    const first = await types().create({ locale: "uk", data: { name: "Hoses", slug: "shlangi" } });
    await types().create({ locale: "uk", data: { name: "Tongs", slug: "shchiptsi" } });
    await types().publish({ documentId: first.documentId, locale: "uk" });
    await types().update({
      documentId: first.documentId,
      locale: "ru",
      data: { name: "Шланги", slug: "shlangi-ru" },
      status: "published",
    });
    await types().publish({ documentId: first.documentId, locale: "*" });
    assert.deepEqual(await slugTypes(first.documentId), ["shlangi", "shlangi", "shlangi", "shlangi"]);
  });

  test("an explicit or existing slugType is never replaced", async () => {
    const created = await types().create({
      locale: "uk",
      data: { name: "Flasks", slug: "kolby", slugType: "flasks" },
    });
    await types().update({ documentId: created.documentId, locale: "uk", data: { slug: "kolby-new" } });
    await types().update({ documentId: created.documentId, locale: "ru", data: { slug: "kolby-ru" } });
    assert.deepEqual(await slugTypes(created.documentId), ["flasks", "flasks"]);
  });

  test("a type created in ru first uses its own slug", async () => {
    const created = await types().create({ locale: "ru", data: { name: "Угли", slug: "ugli" } });
    assert.equal(created.slugType, "ugli");
  });
});
