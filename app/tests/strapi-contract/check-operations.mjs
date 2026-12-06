import { print } from "graphql";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { load, src } from "../helpers/load-ts.mjs";
import {
  compareShapes,
  compareValues,
  describe,
  emptyRoots,
  toV4
} from "./contract.mjs";
import { discoverVariables } from "./discover.mjs";

const USAGE = `Runs every storefront GraphQL operation on Strapi 5 and compares each answer
with Strapi 4 on the same data: shape along the query's selection, and values
(ids, relations, prices, stock, media URLs, list length and order).

  STRAPI_URL, API_TOKEN               Strapi 5 under test
  STRAPI_V4_URL, STRAPI_V4_TOKEN      Strapi 4 with the same data (token defaults to API_TOKEN)

Modes:
  (STRAPI_V4_URL set)       live: v4 documents on Strapi 4, v5 documents on Strapi 5
  --record <dir>            run the v4 documents on STRAPI_V4_URL and save the answers
  --baseline <dir>          compare Strapi 5 with answers saved by --record

Options:
  --allow-empty <OP,...>    operations allowed to return no rows (default: none)
  --ignore-ids              skip numeric ids (content republished on Strapi 5)
  --shape-only              skip values (the two servers hold different data)
  --mutations               also run the likes and order mutations; they write data
  --only <OP,...>           run these operations only
  --target-dialect v4       send v4 documents to STRAPI_URL (self-check against Strapi 4)
  --variables <file>        JSON {OP: variables | [variables]} replacing discovered cases
                            (STRAPI_CONTRACT_VARIABLES=<file> works too)

Variables are discovered from the server under test (Strapi 4 when recording).
Exit code 0 only when every case matched and every operation returned rows.`;

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name) => {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
};
const list = (name) => new Set(option(name)?.split(",").filter(Boolean));

if (flag("--help")) {
  console.log(USAGE);
  process.exit(0);
}

const MUTATIONS = new Set(["CHANGE_LIKES_MUTATION", "CREATE_ORDER_MUTATION"]);
// Custom Strapi 5 queries with no Strapi 4 counterpart; their own tests run on Strapi 5.
const STRAPI_5_ONLY = new Set(["GET_PRODUCT_ROUTE_QUERY"]);
const PRIVATE = new Set([
  "GET_ORDER_BY_KEY_QUERY",
  "GET_UNNOTIFIED_ORDERS_QUERY",
  "CREATE_ORDER_MUTATION",
  "CHECK_PROMOCODE"
]);
const BASELINE_FILE = "baseline.json";

const recordDir = option("--record");
const baselineDir = option("--baseline");
const allowEmpty = list("--allow-empty");
const only = list("--only");
const shapeOnly = flag("--shape-only");
const ignoreIds = flag("--ignore-ids");

const target = process.env.STRAPI_URL && {
  url: process.env.STRAPI_URL,
  token: process.env.API_TOKEN,
  dialect: option("--target-dialect") ?? "v5"
};
const reference = process.env.STRAPI_V4_URL && {
  url: process.env.STRAPI_V4_URL,
  token: process.env.STRAPI_V4_TOKEN ?? process.env.API_TOKEN,
  dialect: "v4"
};

const usageError = (message) => {
  console.error(`${message}\n\n${USAGE}`);
  process.exit(2);
};
if (recordDir && !reference) usageError("--record needs STRAPI_V4_URL");
if (!recordDir && !target) usageError("STRAPI_URL is not set");
if (!recordDir && !baselineDir && !reference) {
  usageError("no Strapi 4 reference: set STRAPI_V4_URL or pass --baseline");
}

const request = async (server, document, variables) => {
  const query = print(server.dialect === "v4" ? toV4(document) : document);
  const response = await fetch(`${server.url}/graphql`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(server.token ? { authorization: `Bearer ${server.token}` } : {})
    },
    body: JSON.stringify({ query, variables })
  });
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    return {
      errors: [{ message: `HTTP ${response.status} ${text.slice(0, 200)}` }]
    };
  }
};

const errorOf = (body) => {
  if (body.errors?.length) return body.errors.map((e) => e.message).join(" | ");
  return body.data ? undefined : "no data";
};

const operations = readdirSync(resolve(src, "query"))
  .sort()
  .flatMap((file) =>
    Object.entries(load(resolve(src, "query", file))).filter(
      ([, value]) =>
        value?.kind === "Document" &&
        value.definitions.some((d) => d.kind === "OperationDefinition")
    )
  )
  .filter(([name]) => !only.size || only.has(name));

const stored = baselineDir
  ? JSON.parse(readFileSync(join(baselineDir, BASELINE_FILE), "utf8"))
  : undefined;

const casesOf = async () => {
  if (stored) {
    const cases = {};
    for (const entry of stored.cases) {
      (cases[entry.operation] ??= []).push(entry.variables);
    }
    return cases;
  }
  const server = recordDir ? reference : target;
  console.log(`variables: discovered from ${server.url}`);
  const cases = await discoverVariables(async (document, variables) => {
    const body = await request(server, document, variables);
    const error = errorOf(body);
    if (error) throw new Error(`discovery query failed: ${error}`);
    return body.data;
  });
  const overrides =
    option("--variables") ?? process.env.STRAPI_CONTRACT_VARIABLES;
  if (overrides) {
    for (const [name, value] of Object.entries(
      JSON.parse(readFileSync(overrides, "utf8"))
    )) {
      cases[name] = Array.isArray(value) ? value : [value];
    }
  }
  return cases;
};

const labelOf = (name, variables, index) =>
  PRIVATE.has(name) ? `#${index + 1}` : JSON.stringify(variables).slice(0, 120);

const cases = await casesOf();
const recorded = [];
const summary = { cases: 0, failed: 0, notExercised: [], allowedEmpty: [] };

const fail = (line, details = []) => {
  summary.failed++;
  console.log(`FAIL ${line}`);
  for (const detail of details) console.log(`   ${detail}`);
};

for (const [name, document] of operations) {
  if (STRAPI_5_ONLY.has(name)) {
    console.log(`skip ${name} (Strapi 5 only)`);
    continue;
  }
  const isMutation = MUTATIONS.has(name);
  if (isMutation && !flag("--mutations")) {
    console.log(`skip ${name} (mutation; pass --mutations)`);
    continue;
  }
  const query = print(document);
  const variableSets = cases[name] ?? [];
  let exercised = isMutation;

  for (const [index, variables] of variableSets.entries()) {
    summary.cases++;
    const label = `${name} ${labelOf(name, variables, index)}`;
    const storedCase = stored?.cases.find(
      (entry) =>
        entry.operation === name &&
        JSON.stringify(entry.variables) === JSON.stringify(variables)
    );
    if (storedCase && storedCase.query !== query) {
      fail(label, [
        "baseline was recorded for another version of this document; record again"
      ]);
      continue;
    }

    const referenceBody =
      storedCase ?? (await request(reference, document, variables));
    const referenceError = errorOf(referenceBody);
    if (referenceError) {
      fail(label, [`v4: ${referenceError}`.slice(0, 600)]);
      continue;
    }

    if (recordDir) {
      recorded.push({
        operation: name,
        variables,
        query,
        data: referenceBody.data
      });
      const empty = isMutation ? [] : emptyRoots(document, referenceBody.data);
      if (!empty.length) exercised = true;
      console.log(
        `recorded ${label}${empty.length ? ` (no rows: ${empty.join(", ")})` : ""}`
      );
      continue;
    }

    const targetBody = await request(target, document, variables);
    const targetError = errorOf(targetBody);
    if (targetError) {
      fail(label, [`v5: ${targetError}`.slice(0, 600)]);
      continue;
    }

    const v4 = describe(document, referenceBody.data, { ignoreIds });
    const v5 = describe(document, targetBody.data, { ignoreIds });
    const shapes = compareShapes(v4.shape, v5.shape);
    const compareData = !shapeOnly && !isMutation;
    const values = compareData ? compareValues(v4.values, v5.values) : [];
    const empty = isMutation ? [] : emptyRoots(document, targetBody.data);
    if (!empty.length) exercised = true;

    const details = [
      ...shapes.conflicts.map((c) => `shape ${c}`),
      ...values
        .slice(0, 8)
        .map(({ side, path, line }) =>
          PRIVATE.has(name)
            ? `${side} ${path}`
            : `${side} ${line.slice(0, 200)}`
        ),
      values.length > 8 && `… ${values.length - 8} more value differences`
    ].filter(Boolean);
    if (details.length) {
      fail(label, details);
      continue;
    }
    const notes = [
      empty.length && `no rows: ${empty.join(", ")}`,
      compareData ? "values identical" : "shape only",
      !compareData &&
        shapes.onlyReference.length &&
        `${shapes.onlyReference.length} paths returned by v4 only`,
      !compareData &&
        shapes.onlyTarget.length &&
        `${shapes.onlyTarget.length} paths returned by v5 only`
    ].filter(Boolean);
    const status = empty.length ? "empty" : "ok   ";
    console.log(`${status} ${label} (${notes.join(", ")})`);
  }

  if (!exercised) {
    if (allowEmpty.has(name)) {
      summary.allowedEmpty.push(name);
      console.log(`---- ${name}: returned no rows (allowed by --allow-empty)`);
    } else {
      summary.notExercised.push(name);
      console.log(
        `FAIL ${name}: not exercised, ${variableSets.length ? "every case returned no rows" : "the data has nothing to query"}`
      );
    }
  }
}

if (recordDir) {
  mkdirSync(recordDir, { recursive: true });
  writeFileSync(
    join(recordDir, BASELINE_FILE),
    JSON.stringify({
      recordedFrom: reference.url,
      recordedAt: new Date().toISOString(),
      cases: recorded
    })
  );
  console.log(`baseline written to ${join(recordDir, BASELINE_FILE)}`);
}

const passed = !summary.failed && !summary.notExercised.length;
console.log(
  [
    `${summary.cases} cases, ${operations.length} operations`,
    `${summary.failed} failed`,
    `${summary.notExercised.length} not exercised${summary.notExercised.length ? ` (${summary.notExercised.join(", ")})` : ""}`,
    summary.allowedEmpty.length &&
      `allowed empty: ${summary.allowedEmpty.join(", ")}`
  ]
    .filter(Boolean)
    .join("; ")
);
console.log(passed ? "RESULT: PASS" : "RESULT: FAIL");
process.exit(passed ? 0 : 1);
