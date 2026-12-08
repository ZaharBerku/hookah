"use strict";

// Converts PNG, GIF and TIFF media to WebP in place of the same file rows. Dry run by default.
// --backfill instead adds the storefront widths and AVIF to JPEG and WebP files, keeping their originals.
// Usage: node scripts/convert-media-webp.js [--apply | --restore] [--backfill] [--limit <n>] [--id <id,...>] [--refresh]

const { env } = require("@strapi/utils");
const { connect, runCli } = require("./lib/catalog-db");
const { convertMedia, parseArgs, publicStorage, restoreMedia, s3Storage } = require("./lib/webp-media");
const { refreshStorefront } = require("../src/storefront/refresh");
const storefrontConfig = require("../config/storefront");

const USAGE = "node scripts/convert-media-webp.js [--apply | --restore] [--backfill] [--limit <n>] [--id <id,...>] [--refresh]";

const bucketStorage = () => {
  const { S3Client, GetObjectCommand, PutObjectCommand, CopyObjectCommand, HeadObjectCommand } = require("@aws-sdk/client-s3");
  const bucket = env("AWS_BUCKET");
  if (!bucket) throw new Error("AWS_BUCKET is not set; run this where the CMS runs");
  const client = new S3Client({
    region: env("AWS_REGION"),
    credentials: { accessKeyId: env("AWS_ACCESS_KEY_ID"), secretAccessKey: env("AWS_ACCESS_SECRET") },
  });
  return s3Storage({
    client,
    bucket,
    acl: env("AWS_ACL", "public-read"),
    commands: { GetObjectCommand, PutObjectCommand, CopyObjectCommand, HeadObjectCommand },
  });
};

const refresh = async () => {
  const config = storefrontConfig({ env });
  const strapi = {
    config: { get: (key, fallback) => (key.startsWith("storefront.") ? config[key.slice(11)] ?? fallback : fallback) },
    log: { warn: (message) => console.warn(message) },
  };
  return refreshStorefront(strapi, { reason: "a media conversion" });
};

const main = async () => {
  const args = parseArgs(process.argv.slice(2));
  const { db, schema } = connect();
  const table = schema ? `${schema}.files` : "files";
  try {
    const writes = args.apply || args.restore;
    const storage = writes ? bucketStorage() : publicStorage();
    const log = (message) => console.error(message);
    const report = args.restore
      ? await restoreMedia({ db, table, storage, ids: args.ids })
      : await convertMedia({ db, table, storage, apply: args.apply, backfill: args.backfill, ids: args.ids, limit: args.limit, log });
    console.log(JSON.stringify({ mode: args.restore ? "restore" : args.apply ? "apply" : "dry-run", ...report }, null, 2));
    if (writes) {
      if (args.refresh) {
        const result = await refresh();
        console.error(result.ok ? "Storefront refreshed" : `Storefront refresh failed (${result.error}); use "Refresh storefront" in the admin`);
      } else {
        console.error('The storefront still shows the old files: run again with --refresh or use "Refresh storefront" in the admin');
      }
    }
  } finally {
    await db.destroy();
  }
};

runCli(main, USAGE);
