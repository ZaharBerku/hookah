import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runInThisContext } from "node:vm";
import ts from "typescript";

export const src = fileURLToPath(new URL("../../src/", import.meta.url));
export const appRequire = createRequire(
  new URL("../../package.json", import.meta.url)
);

const resolveFile = (base) =>
  [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`].find(
    existsSync
  );

// A raw file is its text; a stylesheet list is the text of its files in order.
const RAW_FILE = /\.(html|inline-css)$/;
const readRaw = (file) => {
  const text = readFileSync(file, "utf8");
  if (!file.endsWith(".inline-css")) return text;
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) =>
      readFileSync(
        line.startsWith(".")
          ? resolve(dirname(file), line)
          : appRequire.resolve(line),
        "utf8"
      )
    )
    .join("\n");
};

const compiled = new Map();
const compile = (filename) => {
  if (!compiled.has(filename))
    compiled.set(
      filename,
      ts.transpileModule(readFileSync(filename, "utf8"), {
        fileName: filename,
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          jsx: ts.JsxEmit.ReactJSX,
          esModuleInterop: true
        }
      }).outputText
    );
  return compiled.get(filename);
};

// A stub for a component layer also answers direct imports of its modules.
const COMPONENT_LAYER = /^(@\/componets\/[^/]+)\//;

export const createLoader = (
  stubs,
  evaluate = runInThisContext,
  root = src
) => {
  const modules = new Map();
  const load = (filename) => {
    if (modules.has(filename)) return modules.get(filename).exports;
    const module = { exports: {} };
    modules.set(filename, module);
    const localRequire = (specifier) => {
      if (specifier in stubs) return stubs[specifier];
      const layer = specifier.match(COMPONENT_LAYER)?.[1];
      if (layer && layer in stubs) return stubs[layer];
      if (RAW_FILE.test(specifier)) {
        return readRaw(
          specifier.startsWith("@/")
            ? resolve(root, specifier.slice(2))
            : resolve(dirname(filename), specifier)
        );
      }
      if (specifier.startsWith("@/") && specifier.endsWith(".json")) {
        return appRequire(resolve(root, specifier.slice(2)));
      }
      if (specifier.startsWith("@/")) {
        return load(resolveFile(resolve(root, specifier.slice(2))));
      }
      if (specifier.startsWith(".") && specifier.endsWith(".json")) {
        return appRequire(resolve(dirname(filename), specifier));
      }
      if (specifier.startsWith(".")) {
        return load(resolveFile(resolve(dirname(filename), specifier)));
      }
      return appRequire(specifier);
    };
    evaluate(`(function(require,module,exports){${compile(filename)}\n})`, {
      filename
    })(localRequire, module, module.exports);
    return module.exports;
  };
  return load;
};
