import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";

import { SKIP_REASON, createTestImage, startStrapi } from "./support/strapi.mjs";

const ARTICLE = "api::article.article";
const PRODUCT = "api::product.product";

describe("article content type", { skip: SKIP_REASON }, () => {
  let strapi;
  let stop;
  let baseUrl;
  let image;
  let otherImage;
  let brand;
  let product;

  const articles = () => strapi.documents(ARTICLE);
  const description = (text) => text.padEnd(120, ".");

  const ukData = (slug, extra = {}) => ({
    title: "Як розпалити вугілля",
    slug,
    metaDescription: description("Покроково про розпалювання кокосового вугілля"),
    excerpt: "Коротко про розпалювання",
    body: "## Плитка\n\nТекст українською.",
    cover: image.id,
    category: "coal",
    publishedOn: "2026-11-20",
    faq: [{ question: "Скільки часу?", answer: "Близько десяти хвилин." }],
    ...extra,
  });

  const ruData = (slug, extra = {}) => ({
    title: "Как разжечь уголь",
    slug,
    metaDescription: description("Пошагово о розжиге кокосового угля"),
    excerpt: "Коротко о розжиге",
    body: "## Плитка\n\nТекст на русском.",
    cover: image.id,
    category: "coal",
    publishedOn: "2026-11-20",
    faq: [{ question: "Сколько времени?", answer: "Около десяти минут." }],
    ...extra,
  });

  const read = (documentId, locale, status = "draft") =>
    articles().findOne({
      documentId,
      locale,
      status,
      populate: { brands: true, products: true, cover: true, faq: true },
    });

  const publishedCount = (documentId) =>
    strapi.db.query(ARTICLE).count({ where: { documentId, publishedAt: { $notNull: true } } });

  const readOnlyToken = async () => {
    const token = await strapi.service("admin::api-token-content-api").create({
      name: `token-${randomUUID()}`,
      description: "",
      type: "read-only",
      lifespan: null,
    });
    return token.accessKey;
  };

  const graphql = async (token, query) => {
    const response = await fetch(`${baseUrl}/graphql`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ query }),
    });
    const body = await response.json();
    assert.equal(response.status, 200, JSON.stringify(body));
    assert.equal(body.errors, undefined, JSON.stringify(body.errors));
    return body.data;
  };

  before(async () => {
    ({ strapi, stop, url: baseUrl } = await startStrapi({
      name: "article_schema",
      listen: true,
      env: { REQUEST_GATE_MODE: "off" },
    }));
    image = await createTestImage(strapi);
    otherImage = await createTestImage(strapi, "other.png");
    brand = await strapi.documents("api::brand.brand").create({
      data: { name: "Brand", slug: "brand" },
      status: "published",
    });
    product = await strapi.documents(PRODUCT).create({
      locale: "uk",
      data: { name: "Вугілля", slug: "coal-product", previewImage: image.id, price: 10, numberOf: 1, product: [] },
      status: "published",
    });
    await strapi.documents(PRODUCT).update({
      documentId: product.documentId,
      locale: "ru",
      data: { name: "Уголь", slug: "coal-product", previewImage: image.id, price: 10, numberOf: 1, product: [] },
      status: "published",
    });
  });

  after(async () => {
    await stop?.();
  });

  test("each locale keeps its own slug, texts, relations, cover, category and publishedOn", async () => {
    const uk = await articles().create({
      locale: "uk",
      data: ukData("yak-rozpalyty-vuhillia", { brands: [brand.documentId], products: [product.documentId] }),
    });
    await articles().update({
      documentId: uk.documentId,
      locale: "ru",
      data: ruData("kak-razzhech-ugol", { products: [product.documentId] }),
    });
    await articles().update({
      documentId: uk.documentId,
      locale: "uk",
      data: { cover: otherImage.id, category: "hookah", publishedOn: "2026-11-25" },
    });
    await articles().publish({ documentId: uk.documentId, locale: "*" });

    const [ukPublished, ruPublished] = await Promise.all([
      read(uk.documentId, "uk", "published"),
      read(uk.documentId, "ru", "published"),
    ]);
    assert.equal(ukPublished.slug, "yak-rozpalyty-vuhillia");
    assert.equal(ruPublished.slug, "kak-razzhech-ugol");
    assert.equal(ukPublished.title, "Як розпалити вугілля");
    assert.equal(ruPublished.title, "Как разжечь уголь");
    assert.equal(ruPublished.faq[0].question, "Сколько времени?");
    assert.deepEqual(
      [ukPublished.cover.id, ukPublished.category, ukPublished.publishedOn],
      [otherImage.id, "hookah", "2026-11-25"]
    );
    assert.deepEqual(
      [ruPublished.cover.id, ruPublished.category, ruPublished.publishedOn],
      [image.id, "coal", "2026-11-20"]
    );
    assert.deepEqual(ukPublished.brands.map((item) => item.documentId), [brand.documentId]);
    assert.deepEqual(ruPublished.brands, []);
    assert.equal(ukPublished.products[0].locale, "uk");
    assert.equal(ruPublished.products[0].locale, "ru");
  });

  test("publishing one locale in a combined update never changes the other locale", async () => {
    const uk = await articles().create({ locale: "uk", data: ukData("combined-update") });
    await articles().update({ documentId: uk.documentId, locale: "ru", data: ruData("combined-update") });
    await articles().publish({ documentId: uk.documentId, locale: "*" });

    await articles().update({
      documentId: uk.documentId,
      locale: "uk",
      status: "published",
      data: { category: "hookah", publishedOn: "2026-11-25", cover: otherImage.id },
    });
    await articles().update({
      documentId: uk.documentId,
      locale: "ru",
      status: "published",
      data: { title: "Новый заголовок" },
    });

    const [ukPublished, ruPublished] = await Promise.all([
      read(uk.documentId, "uk", "published"),
      read(uk.documentId, "ru", "published"),
    ]);
    assert.deepEqual(
      [ukPublished.cover.id, ukPublished.category, ukPublished.publishedOn],
      [otherImage.id, "hookah", "2026-11-25"]
    );
    assert.deepEqual(
      [ruPublished.cover.id, ruPublished.category, ruPublished.publishedOn, ruPublished.title],
      [image.id, "coal", "2026-11-20", "Новый заголовок"]
    );
  });

  test("uk and ru of one article may publish the same slug", async () => {
    const uk = await articles().create({ locale: "uk", data: ukData("hookah-care") });
    await articles().update({ documentId: uk.documentId, locale: "ru", data: ruData("hookah-care") });
    await articles().publish({ documentId: uk.documentId, locale: "*" });

    assert.equal((await read(uk.documentId, "uk", "published")).slug, "hookah-care");
    assert.equal((await read(uk.documentId, "ru", "published")).slug, "hookah-care");
  });

  test("another article cannot publish a slug already published in the same locale", async () => {
    const first = await articles().create({ locale: "uk", data: ukData("coal-guide") });
    await articles().publish({ documentId: first.documentId, locale: "uk" });
    const second = await articles().create({ locale: "uk", data: ukData("coal-guide") });

    await assert.rejects(
      articles().publish({ documentId: second.documentId, locale: "uk" }),
      (error) => error.name === "ValidationError" && /unique/i.test(error.message)
    );
    assert.equal(await publishedCount(second.documentId), 0);
  });

  test("each locale keeps its own guide and an article has none by default", async () => {
    const uk = await articles().create({ locale: "uk", data: ukData("guide-locales", { guide: "water" }) });
    await articles().update({ documentId: uk.documentId, locale: "ru", data: ruData("guide-locales-ru") });
    await articles().publish({ documentId: uk.documentId, locale: "*" });

    assert.equal((await read(uk.documentId, "uk", "published")).guide, "water");
    assert.equal((await read(uk.documentId, "ru", "published")).guide, null);
    const plain = await articles().create({ locale: "uk", status: "published", data: ukData("no-guide") });
    assert.equal(plain.guide, null);
  });

  test("a guide id is lowercase latin words joined by hyphens, up to 60 characters", async () => {
    const publish = (slug, guide) =>
      articles().create({ locale: "uk", status: "published", data: ukData(slug, { guide }) });
    for (const guide of ["Water", "water_level", "вода", "water-", "a".repeat(61)]) {
      await assert.rejects(
        publish("invalid-guide", guide),
        (error) => error.name === "ValidationError" && error.details.errors.some((item) => item.path.includes("guide")),
        guide
      );
    }
    assert.equal((await publish("long-guide", "a".repeat(60))).guide, "a".repeat(60));
    assert.equal((await publish("numbered-guide", "water-level-2")).guide, "water-level-2");
  });

  test("another article cannot publish a guide already published in the same locale", async () => {
    const first = await articles().create({
      locale: "uk",
      status: "published",
      data: ukData("first-guide", { guide: "purge" }),
    });
    const second = await articles().create({ locale: "uk", data: ukData("second-guide", { guide: "purge" }) });
    await assert.rejects(
      articles().publish({ documentId: second.documentId, locale: "uk" }),
      (error) => error.name === "ValidationError" && /unique/i.test(error.message)
    );
    assert.equal(await publishedCount(second.documentId), 0);
    assert.equal((await read(second.documentId, "uk")).guide, "purge");

    await articles().update({
      documentId: first.documentId,
      locale: "ru",
      status: "published",
      data: ruData("first-guide-ru", { guide: "purge" }),
    });
    assert.equal((await read(first.documentId, "ru", "published")).guide, "purge");
    for (const slug of ["plain-first", "plain-second"]) {
      const plain = await articles().create({ locale: "uk", status: "published", data: ukData(slug) });
      assert.equal(plain.guide, null);
    }
  });

  test("publishing one locale leaves the other locale untouched", async () => {
    const uk = await articles().create({ locale: "uk", data: ukData("coal-storage") });
    await articles().update({ documentId: uk.documentId, locale: "ru", data: ruData("khranenie-uglya") });
    await articles().publish({ documentId: uk.documentId, locale: "*" });

    await articles().update({ documentId: uk.documentId, locale: "uk", data: { slug: "coal-storage-tips" } });
    await articles().publish({ documentId: uk.documentId, locale: "uk" });

    assert.equal((await read(uk.documentId, "uk", "published")).slug, "coal-storage-tips");
    assert.equal((await read(uk.documentId, "ru", "published")).slug, "khranenie-uglya");
    assert.equal((await read(uk.documentId, "ru")).slug, "khranenie-uglya");
  });

  test("republishing keeps publishedOn and createdAt while publishedAt moves", async () => {
    const uk = await articles().create({ locale: "uk", data: ukData("stable-date") });
    await articles().publish({ documentId: uk.documentId, locale: "uk" });
    const first = await read(uk.documentId, "uk", "published");
    await new Promise((resolve) => setTimeout(resolve, 20));

    await articles().update({ documentId: uk.documentId, locale: "uk", data: { excerpt: "Оновлено" } });
    await articles().publish({ documentId: uk.documentId, locale: "uk" });
    const second = await read(uk.documentId, "uk", "published");

    assert.equal(second.excerpt, "Оновлено");
    assert.equal(second.publishedOn, "2026-11-20");
    assert.notEqual(second.id, first.id);
    assert.ok(new Date(second.publishedAt) > new Date(first.publishedAt));
    assert.equal(new Date(second.createdAt).toISOString(), new Date(first.createdAt).toISOString());
  });

  test("publishing requires a meta description of at least 100 characters", async () => {
    const draft = await articles().create({ locale: "uk", data: ukData("short-meta", { metaDescription: "Too short" }) });
    await assert.rejects(
      articles().publish({ documentId: draft.documentId, locale: "uk" }),
      (error) =>
        error.name === "ValidationError" && error.details.errors.some((item) => item.path.includes("metaDescription"))
    );
  });

  test("a slug must be lowercase latin words joined by hyphens", async () => {
    for (const slug of ["Upper-Case", "with_underscore", "кирилиця", "trailing-"]) {
      await assert.rejects(
        articles().create({ locale: "uk", status: "published", data: ukData(slug) }),
        (error) => error.name === "ValidationError" && error.details.errors.some((item) => item.path.includes("slug")),
        slug
      );
    }
  });

  test("a FAQ question may have 255 characters but not 256", async () => {
    const publish = (slug, length) =>
      articles().create({
        locale: "uk",
        status: "published",
        data: ukData(slug, { faq: [{ question: "q".repeat(length), answer: "a" }] }),
      });
    await publish("question-255", 255);
    await assert.rejects(
      publish("question-256", 256),
      (error) =>
        error.name === "ValidationError" &&
        error.details.errors.some((item) => item.path.join(".") === "faq.0.question")
    );
  });

  test("an article cannot be published with an empty body", async () => {
    for (const body of ["", null]) {
      await assert.rejects(
        articles().create({ locale: "uk", status: "published", data: ukData("empty-body", { body }) }),
        (error) => error.name === "ValidationError" && error.details.errors.some((item) => item.path.includes("body"))
      );
    }
  });

  test("an article can be published without a cover", async () => {
    const draft = await articles().create({ locale: "uk", data: ukData("no-cover", { cover: null }) });
    await articles().publish({ documentId: draft.documentId, locale: "uk" });
    assert.equal((await read(draft.documentId, "uk", "published")).cover, null);
  });

  test("GraphQL returns the guide for an API token", async () => {
    const token = await readOnlyToken();
    const query = (slug) => `{
      articles(locale: "uk", filters: { slug: { eq: "${slug}" } }) { slug guide }
    }`;
    await articles().create({ locale: "uk", status: "published", data: ukData("graphql-guide", { guide: "heat" }) });
    await articles().create({ locale: "uk", status: "published", data: ukData("graphql-plain") });

    const guided = await graphql(token, query("graphql-guide"));
    assert.deepEqual(guided.articles, [{ slug: "graphql-guide", guide: "heat" }]);
    const plain = await graphql(token, query("graphql-plain"));
    assert.deepEqual(plain.articles, [{ slug: "graphql-plain", guide: null }]);
  });

  test("GraphQL returns an article with the slug of its other published locale for an API token", async () => {
    const uk = await articles().create({
      locale: "uk",
      data: ukData("graphql-uk-slug", { brands: [brand.documentId], products: [product.documentId] }),
    });
    await articles().update({ documentId: uk.documentId, locale: "ru", data: ruData("graphql-ru-slug") });
    await articles().publish({ documentId: uk.documentId, locale: "*" });
    const draftOnly = await articles().create({ locale: "uk", data: ukData("graphql-draft-sibling") });
    await articles().update({ documentId: draftOnly.documentId, locale: "ru", data: ruData("graphql-draft-ru") });
    await articles().publish({ documentId: draftOnly.documentId, locale: "uk" });

    const token = await readOnlyToken();
    const query = (locale, slug) => `{
      articles(locale: "${locale}", filters: { slug: { eq: "${slug}" } }) {
        documentId slug title category publishedOn faq { question } brands { slug } products { slug }
        localizations { locale slug }
      }
    }`;

    const ru = await graphql(token, query("ru", "graphql-ru-slug"));
    assert.deepEqual(ru.articles, [
      {
        documentId: uk.documentId,
        slug: "graphql-ru-slug",
        title: "Как разжечь уголь",
        category: "coal",
        publishedOn: "2026-11-20",
        faq: [{ question: "Сколько времени?" }],
        brands: [],
        products: [],
        localizations: [{ locale: "uk", slug: "graphql-uk-slug" }],
      },
    ]);
    const ukResult = await graphql(token, query("uk", "graphql-uk-slug"));
    assert.deepEqual(ukResult.articles[0].localizations, [{ locale: "ru", slug: "graphql-ru-slug" }]);
    assert.deepEqual(ukResult.articles[0].brands, [{ slug: "brand" }]);
    assert.deepEqual(ukResult.articles[0].products, [{ slug: "coal-product" }]);

    const unpublishedSibling = await graphql(token, query("uk", "graphql-draft-sibling"));
    assert.deepEqual(unpublishedSibling.articles[0].localizations, []);
  });

  test("the public role gets no article permissions", async () => {
    const response = await fetch(`${baseUrl}/api/articles`);
    assert.equal(response.status, 403);
  });
});
