import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, relative, resolve } from "node:path";
import { runInThisContext } from "node:vm";

import { APP_DIR } from "./strapi.mjs";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const { Kind, parse, print } = require("graphql");

export const SRC = resolve(APP_DIR, "../app/src");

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

/** Loads a storefront TypeScript module with the dependencies of this package, so it runs without the storefront's own. */
export const load = (filename) => {
  if (modules.has(filename)) return modules.get(filename).exports;
  const module = { exports: {} };
  modules.set(filename, module);
  const requireFrom = (specifier) => {
    if (specifier === "@apollo/client") return { gql };
    if (specifier === "graphql" || specifier.startsWith("node:")) return require(specifier);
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
