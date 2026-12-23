import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { describe, test } from "node:test";

import { storefrontDocuments } from "./support/storefront-documents.mjs";

const require = createRequire(import.meta.url);
const depthLimit = createRequire(require.resolve("@strapi/plugin-graphql/package.json"))("graphql-depth-limit");
const { Lexer, Source, TokenKind, buildSchema, parse, validate } = require("graphql");
const {
  MAX_GRAPHQL_ALIASES,
  MAX_GRAPHQL_FIELDS,
  MAX_GRAPHQL_TOKENS,
  graphqlCost,
  graphqlCostRule,
  graphqlGuard,
  graphqlRefusals,
} = require("../src/storefront/graphql-limits.js");

const schema = buildSchema("type Query { a: Int, q: Query }");

const errorsOf = (text, limits) =>
  validate(schema, parse(text), [graphqlCostRule(limits)]).map(({ message }) => message);

const repeat = (count, field) => Array.from({ length: count }, (_, index) => field(index)).join(" ");
const aliases = (count) => repeat(count, (index) => `x${index}: a`);
const fields = (count) => repeat(count, () => "a");

const tokensOf = (text) => {
  const lexer = new Lexer(new Source(text));
  let count = 0;
  while (lexer.advance().kind !== TokenKind.EOF) count++;
  return count;
};

describe("the cost of a GraphQL document", () => {
  const limits = { maxAliases: 60, maxFields: 400 };

  test("60 aliases pass and 61 do not", () => {
    assert.deepEqual(errorsOf(`{ ${aliases(60)} }`, limits), []);
    assert.deepEqual(errorsOf(`{ ${aliases(61)} }`, limits), ["The document has more than 60 aliases"]);
  });

  test("400 fields pass and 401 do not", () => {
    assert.deepEqual(errorsOf(`{ ${fields(400)} }`, limits), []);
    assert.deepEqual(errorsOf(`{ ${fields(401)} }`, limits), ["The document has more than 400 fields"]);
  });

  test("a rule without limits uses the configured ones", () => {
    assert.deepEqual(errorsOf(`{ ${aliases(MAX_GRAPHQL_ALIASES)} }`), []);
    assert.equal(errorsOf(`{ ${aliases(MAX_GRAPHQL_ALIASES + 1)} }`).length, 1);
    assert.deepEqual(errorsOf(`{ ${fields(MAX_GRAPHQL_FIELDS)} }`), []);
    assert.equal(errorsOf(`{ ${fields(MAX_GRAPHQL_FIELDS + 1)} }`).length, 1);
  });

  test("nested fields, inline fragments and every operation of the document count", () => {
    assert.deepEqual(graphqlCost(parse("{ q { b: a ... on Query { a c: a } } }")), { aliases: 2, fields: 4 });
    assert.deepEqual(graphqlCost(parse("query A { a } query B { b: a }")), { aliases: 1, fields: 2 });
  });

  test("a fragment counts once for every spread, through other fragments too", () => {
    const shared = "fragment F on Query { b: a a }";
    assert.deepEqual(graphqlCost(parse(`{ ...F q { ...F } } ${shared}`)), { aliases: 2, fields: 5 });
    const chain = repeat(100, (index) => `fragment L${index} on Query { ...L${index + 1} ...L${index + 1} }`);
    const { fields: total } = graphqlCost(parse(`{ ...L0 } ${chain} fragment L100 on Query { a }`));
    assert.equal(total, 2 ** 100);
    assert.deepEqual(graphqlCost(parse("{ a ...Missing }")), { aliases: 0, fields: 1 });
  });

  test("fragments that spread themselves or each other end the count", () => {
    assert.deepEqual(graphqlCost(parse("{ ...F } fragment F on Query { a ...F }")), { aliases: 0, fields: 1 });
    const pair = "fragment F on Query { a ...G } fragment G on Query { a ...F }";
    assert.deepEqual(graphqlCost(parse(`{ ...F } ${pair}`)), { aliases: 0, fields: 2 });
  });
});

describe("the documents refused before validation", () => {
  const refusals = (text, limits) => graphqlRefusals(parse(text), limits);
  const nest = (levels, leaf = "a") => "q { ".repeat(levels) + leaf + " }".repeat(levels);

  test("depth is counted through fragments and exactly as the plugin's own rule counts it", () => {
    const documents = [
      ["{ a }", 0],
      [`{ ${nest(3)} }`, 3],
      [`{ ${nest(2)} ${nest(3)} } query B { ${nest(4)} }`, 4],
      [`{ ${nest(2, "... on Query { ...F }")} } fragment F on Query { ${nest(2)} ...G } fragment G on Query { ${nest(3)} }`, 5],
      [`{ __schema { types { fields { name } } } }`, 0],
      [`{ q { __schema { types { name } } } }`, 1],
    ];
    for (const [text, depth] of documents) {
      const byPlugin = (maxDepth) => validate(schema, parse(text), [depthLimit(maxDepth)]).length > 0;
      assert.deepEqual(refusals(text, { maxDepth: depth }), [], text);
      assert.equal(byPlugin(depth), false, text);
      if (depth === 0) continue;
      assert.deepEqual(refusals(text, { maxDepth: depth - 1 }), [`The document nests deeper than ${depth - 1} levels`], text);
      assert.equal(byPlugin(depth - 1), true, text);
    }
  });

  test("a fragment that repeats a name, is missing or reaches itself is named", () => {
    assert.deepEqual(refusals("{ ...F } fragment F on Query { a } fragment F on Query { a }"), ['There can be only one fragment named "F"']);
    assert.deepEqual(refusals("{ ...F ...F }"), ['Unknown fragment "F"']);
    assert.deepEqual(refusals("{ a } fragment F on Query { ...G } fragment G on Query { ...F }"), ['Cannot spread fragment "F" within itself']);
  });

  test("a fragment that no operation spreads counts once", () => {
    const unused = `fragment F on Query { ${aliases(3)} }`;
    assert.deepEqual(refusals(`{ a } ${unused}`, { maxAliases: 3, maxFields: 4 }), []);
    assert.deepEqual(refusals(`{ a } ${unused}`, { maxAliases: 2, maxFields: 3 }), [
      "The document has more than 2 aliases",
      "The document has more than 3 fields",
    ]);
  });

  test("Apollo validates an empty document in place of a refused one and reports the reasons", async () => {
    const { validationDidStart } = await graphqlGuard.requestDidStart();
    const accepted = parse("{ a }");
    const request = { document: accepted };
    await validationDidStart(request);
    assert.equal(request.document, accepted);

    request.document = parse("{ ...F } fragment F on Query { a ...F }");
    await validationDidStart(request);
    assert.deepEqual(request.document.definitions, []);
    const errors = validate(schema, request.document, [depthLimit(15), graphqlCostRule()]);
    assert.deepEqual(errors.map(({ message }) => message), ['Cannot spread fragment "F" within itself']);
  });
});

describe("the storefront's GraphQL documents", () => {
  const documents = storefrontDocuments();

  test("the documents of every source are found", () => {
    const from = (prefix) => documents.filter(({ source }) => source.startsWith(prefix)).length;
    assert.ok(from("query/") >= 40, `${from("query/")} documents in query/`);
    assert.ok(from("lib/") >= 5, `${from("lib/")} documents in lib/`);
    assert.ok(from("previous ") >= 15, `${from("previous ")} previous documents`);
  });

  test("each one is within every limit", (t) => {
    const largest = { tokens: { value: 0 }, aliases: { value: 0 }, fields: { value: 0 } };
    for (const { source, text } of documents) {
      const measured = { tokens: tokensOf(text), ...graphqlCost(parse(text)) };
      for (const [name, value] of Object.entries(measured)) {
        if (value > largest[name].value) largest[name] = { value, source };
      }
      assert.doesNotThrow(() => parse(text, { maxTokens: MAX_GRAPHQL_TOKENS }), source);
      assert.deepEqual(errorsOf(text), [], source);
    }
    for (const [name, { value, source }] of Object.entries(largest)) t.diagnostic(`most ${name}: ${value} in ${source}`);
  });
});
