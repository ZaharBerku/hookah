"use strict";

// Converts PNG, GIF and TIFF media to WebP in place of the same file rows; --backfill instead adds the
// storefront widths and AVIF to JPEG and WebP files. --restore undoes either. Dry run without --apply.
// Usage: node scripts/convert-media-webp.js [--apply] [--restore | --backfill] [--limit <n>] [--id <id,...>] [--refresh]

const { env } = require("@strapi/utils");
const { connect, runCli } = require("./lib/catalog-db");
const { configureSharp, convertMedia, parseArgs, publicStorage, restoreMedia, s3ClientConfig, s3Storage } = require("./lib/webp-media");
const { refreshStorefront } = require("../src/storefront/refresh");
const storefrontConfig = require("../config/storefront");

const USAGE = "node scripts/convert-media-webp.js [--apply] [--restore | --backfill] [--limit <n>] [--id <id,...>] [--refresh]";

const bucketStorage = () => {
  const { S3Client, GetObjectCommand, PutObjectCommand, CopyObjectCommand, HeadObjectCommand, ListObjectsV2Command } = require("@aws-sdk/client-s3");
  const client = new S3Client(
    s3ClientConfig({
      region: env("AWS_REGION"),
      credentials: { accessKeyId: env("AWS_ACCESS_KEY_ID"), secretAccessKey: env("AWS_ACCESS_SECRET") },
    })
  );
  return s3Storage({
    client,
    bucket: env("AWS_BUCKET"),
    acl: env("AWS_ACL", "public-read"),
    commands: { GetObjectCommand, PutObjectCommand, CopyObjectCommand, HeadObjectCommand, ListObjectsV2Command },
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

// The first signal stops after the current file; a second one exits at once, and the database
// releases the run lock with the session.
const stopOnSignals = () => {
  let requested = false;
  const onSignal = (signal) => {
    if (requested) process.exit(signal === "SIGINT" ? 130 : 143);
    requested = true;
    console.error(`${signal}: finishing the current file, then stopping`);
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  return {
    shouldStop: () => requested,
    dispose: () => {
      process.off("SIGINT", onSignal);
      process.off("SIGTERM", onSignal);
    },
  };
};

const printSummary = (report) => {
  if (report.mode === "restore") {
    console.error(`${report.dryRun ? "Would restore" : "Restored"} ${report.restored.length}; skipped ${report.skipped.length}; failed ${report.failed.length}.`);
    return;
  }
  const { converted, skipped, failed, bytesBefore, bytesAfter } = report.summary;
  const reasons = Object.entries(skipped).map(([reason, count]) => `${count} ${reason}`).join("; ");
  console.error(
    `${report.dryRun ? "Dry run: would change" : "Changed"} ${converted} of ${report.scanned} files; skipped ${Object.values(skipped).reduce((a, b) => a + b, 0)}` +
      `${reasons ? ` (${reasons})` : ""}; failed ${failed}; bytes before ${bytesBefore}, after ${bytesAfter}${report.stopped ? "; stopped early" : ""}.`
  );
};

const main = async () => {
  const args = parseArgs(process.argv.slice(2));
  configureSharp();
  const bucket = env("AWS_BUCKET");
  if (!bucket) throw new Error("AWS_BUCKET is not set; run this where the CMS runs");
  const credentials = Boolean(env("AWS_ACCESS_KEY_ID") && env("AWS_ACCESS_SECRET"));
  if ((args.apply || args.restore) && !credentials) throw new Error("bucket credentials are not set; run this where the CMS runs");
  const { db, schema } = connect();
  const table = schema ? `${schema}.files` : "files";
  const signals = stopOnSignals();
  try {
    const storage = credentials ? bucketStorage() : publicStorage();
    const common = { db, table, storage, bucket, rootPath: env("AWS_ROOT_PATH", ""), apply: args.apply, ids: args.ids, shouldStop: signals.shouldStop, log: (line) => console.error(line) };
    const report = args.restore
      ? await restoreMedia({ ...common, limit: args.limit })
      : await convertMedia({ ...common, backfill: args.backfill, limit: args.limit });
    console.log(JSON.stringify(report, null, 2));
    printSummary(report);
    const changed = args.apply && (args.restore ? report.restored.length : report.converted.length) > 0;
    if (changed) {
      if (args.refresh) {
        const result = await refresh();
        console.error(result.ok ? "Storefront refreshed" : `Storefront refresh failed (${result.error}); use the site refresh button on the admin home page`);
      } else {
        console.error("The storefront still shows the old files: run again with --refresh or use the site refresh button on the admin home page");
      }
    }
    if (report.failed.length || report.stopped) process.exitCode = 1;
  } finally {
    signals.dispose();
    await db.destroy();
  }
};

runCli(main, USAGE);
