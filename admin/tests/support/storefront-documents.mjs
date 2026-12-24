import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { runInThisContext } from "node:vm";

import { APP_DIR } from "./strapi.mjs";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const { Kind, parse, print, visit } = require("graphql");

const SRC = resolve(APP_DIR, "../app/src");
const PREVIOUS = join(SRC, "lib/previousGraphqlDocuments.json");

// Like graphql-tag: embedded documents are inlined and a repeated definition is kept once.
const gql = (strings, ...values) => {
  const text = strings.reduce((sum, part, index) => {
    const value = values[index - 1];
    return sum + (value?.kind === Kind.DOCUMENT ? print(value) : value) + part;
  });
  const document = parse(text);
  const seen = new Set();
  return {
    ...document,
    definitions: document.definitions.filter((definition) => {
      const key = print(definition);
      return !seen.has(key) && seen.add(key);
    }),
  };
};

const modules = new Map();

const load = (filename) => {
  if (modules.has(filename)) return modules.get(filename).exports;
  const module = { exports: {} };
  modules.set(filename, module);
  const requireFrom = (specifier) => {
    if (specifier === "@apollo/client") return { gql };
    if (specifier === "graphql") return require("graphql");
    const local = specifier.startsWith("@/")
      ? resolve(SRC, specifier.slice(2))
      : specifier.startsWith(".") && resolve(dirname(filename), specifier);
    if (!local) throw new Error(`${relative(SRC, filename)} imports ${specifier}, which this loader does not know`);
    return local.endsWith(".json") ? { __esModule: true, default: require(local) } : load(`${local}.ts`);
  };
  const { outputText } = ts.transpileModule(readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  runInThisContext(`(function(require,module,exports){${outputText}\n})`, { filename })(requireFrom, module, module.exports);
  return module.exports;
};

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
