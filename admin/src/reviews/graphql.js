"use strict";

const { REVIEW_UID } = require("./content-types");
const { cityReviews } = require("./city");
const { publicReview } = require("./create");

const PRODUCT_UID = "api::product.product";
const MAX_LIMIT = 20;
const MAX_START = 10000;

const DEFAULT_START = 0;
const DEFAULT_LIMIT = 5;

const clamp = (value, min, max) => Math.min(max, Math.max(min, Number.isFinite(value) ? Math.trunc(value) : min));

async function productReviews(strapi, { odId, start, limit }) {
  const product = await strapi.db.query(PRODUCT_UID).findOne({
    where: { odId, publishedAt: { $notNull: true } },
    select: ["ratingAverage", "ratingCount"],
    orderBy: { id: "asc" },
  });
  if (!product) return { total: 0, average: null, reviews: [] };

  const rows = await strapi.db.query(REVIEW_UID).findMany({
    where: { productOdId: odId, $or: [{ hidden: false }, { hidden: { $null: true } }] },
    select: ["id", "rating", "text", "firstName", "lastName", "createdAt"],
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    offset: clamp(start ?? DEFAULT_START, 0, MAX_START),
    limit: clamp(limit ?? DEFAULT_LIMIT, 1, MAX_LIMIT),
  });
  const average = product.ratingAverage === null || product.ratingAverage === undefined ? null : Number(product.ratingAverage);

  return {
    total: product.ratingCount ?? 0,
    average: Number.isFinite(average) ? average : null,
    reviews: rows.map(publicReview),
  };
}

module.exports = (strapi) => ({ nexus }) => ({
  types: [
    nexus.objectType({
      name: "ProductReview",
      definition(t) {
        t.nonNull.id("id");
        t.nonNull.int("rating");
        t.string("text");
        t.nonNull.string("firstName");
        t.nonNull.string("lastName");
        t.nonNull.field("createdAt", { type: "DateTime" });
      },
    }),
    nexus.objectType({
      name: "ProductReviewsPayload",
      definition(t) {
        t.nonNull.int("total");
        t.float("average");
        t.nonNull.list.nonNull.field("reviews", { type: "ProductReview" });
      },
    }),
    nexus.objectType({
      name: "CityReview",
      definition(t) {
        t.nonNull.id("id");
        t.nonNull.int("rating");
        t.string("text");
        t.nonNull.string("firstName");
        t.nonNull.string("product");
      },
    }),
    nexus.extendType({
      type: "Query",
      definition(t) {
        t.nonNull.list.nonNull.field("cityReviews", {
          type: "CityReview",
          args: {
            section: nexus.nonNull(nexus.stringArg()),
            city: nexus.nonNull(nexus.stringArg()),
            locale: nexus.nonNull(nexus.stringArg()),
          },
          resolve: (_, args) => cityReviews(strapi, args),
        });
        t.nonNull.field("productReviews", {
          type: "ProductReviewsPayload",
          args: {
            odId: nexus.nonNull(nexus.intArg()),
            start: nexus.intArg({ default: DEFAULT_START }),
            limit: nexus.intArg({ default: DEFAULT_LIMIT }),
          },
          resolve: (_, args) => productReviews(strapi, args),
        });
      },
    }),
  ],
  resolversConfig: {
    "Query.cityReviews": { auth: { scope: ["api::product.product.find"] } },
    "Query.productReviews": { auth: { scope: ["api::product.product.find"] } },
  },
});

module.exports.productReviews = productReviews;
