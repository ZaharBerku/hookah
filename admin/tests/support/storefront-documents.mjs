import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative } from "node:path";

import { SRC, load } from "./storefront-modules.mjs";

const require = createRequire(import.meta.url);
const { Kind, parse, print, visit } = require("graphql");

const PREVIOUS = join(SRC, "lib/previousGraphqlDocuments.json");

const isOperation = ({ kind }) => kind === Kind.OPERATION_DEFINITION;

// Apollo Client asks for __typename in every selection set below the operation's own.
const withTypenames = (document) =>
  visit(document, {
    SelectionSet: (node, _key, parent) => {
      if (parent && isOperation(parent)) return undefined;
      if (node.selections.some(({ name }) => name?.value.startsWith("__"))) return undefined;
      const typename = { kind: Kind.FIELD, name: { kind: Kind.NAME, value: "__typename" } };
      return { ...node, selections: [...node.selections, typename] };
    },
  });

const inlineDocuments = (file) => {
  const text = readFileSync(file, "utf8");
  const found = [...text.matchAll(/gql`([^`]*)`/g)].map(([, body]) => body);
  if (found.length !== text.split("gql`").length - 1 || found.some((body) => body.includes("${"))) {
    throw new Error(`${relative(SRC, file)} builds a GraphQL document this loader cannot read`);
  }
  return found.map((body) => parse(body));
};

/** Every GraphQL document the storefront sends, as `{ source, text }`, the way Apollo Client prints it. */
export const storefrontDocuments = () => {
  const documents = [];
  const add = (source, document) => {
    if (document.definitions.some(isOperation)) documents.push({ source, text: print(withTypenames(document)) });
  };
  for (const file of readdirSync(join(SRC, "query"))) {
    for (const [name, value] of Object.entries(load(join(SRC, "query", file)))) {
      if (value?.kind === Kind.DOCUMENT) add(`query/${file} ${name}`, value);
    }
  }
  for (const file of readdirSync(SRC, { recursive: true })) {
    if (!/\.tsx?$/.test(file) || file.startsWith("query/")) continue;
    for (const document of inlineDocuments(join(SRC, file))) add(file, document);
  }
  for (const [name, text] of Object.entries(JSON.parse(readFileSync(PREVIOUS, "utf8")))) {
    add(`previous ${name}`, parse(text));
  }
  return documents;
};
