import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { describe, test } from "node:test";

import { storefrontDocuments } from "./support/storefront-documents.mjs";

const require = createRequire(import.meta.url);
const { Lexer, Source, TokenKind, buildSchema, parse, validate } = require("graphql");
const {
  MAX_GRAPHQL_ALIASES,
  MAX_GRAPHQL_FIELDS,
  MAX_GRAPHQL_TOKENS,
  graphqlCost,
  graphqlCostRule,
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
