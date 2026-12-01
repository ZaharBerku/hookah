import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { relative, resolve } from "node:path";
import { test } from "node:test";
import ts from "typescript";

import { load, src } from "./helpers/load-ts.mjs";

const { CLIENT_MESSAGE_PATHS, pickClientMessages } = load(
  resolve(src, "lib/clientMessages.ts")
);
const readMessages = (locale) =>
  JSON.parse(
    readFileSync(new URL(`../messages/${locale}.json`, import.meta.url), "utf8")
  );
const LOCALES = ["uk", "ru"];
const messages = Object.fromEntries(LOCALES.map((l) => [l, readMessages(l)]));
const picked = Object.fromEntries(
  LOCALES.map((l) => [l, pickClientMessages(messages[l])])
);

const lookup = (tree, path) =>
  path
    .split(".")
    .reduce(
      (node, key) =>
        node !== null && typeof node === "object" ? node[key] : undefined,
      tree
    );

const sourceFiles = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = resolve(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });

const TRANSLATOR_METHODS = new Set(["raw", "rich", "markup", "has"]);

const literalKeys = (node) => {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return [node.text];
  }
  if (ts.isParenthesizedExpression(node)) return literalKeys(node.expression);
  if (ts.isConditionalExpression(node)) {
    const branches = [node.whenTrue, node.whenFalse].map(literalKeys);
    return branches.includes(null) ? null : branches.flat();
  }
  return null;
};

// Every useTranslations call in src/, server modules included: a superset of
// what client components can ask NextIntlClientProvider for.
const scan = () => {
  const usages = [];
  for (const file of sourceFiles(src)) {
    const text = readFileSync(file, "utf8");
    if (!text.includes("useTranslations")) continue;
    const where = relative(src, file);
    const sourceFile = ts.createSourceFile(
      file,
      text,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TSX
    );
    const scopes = [new Map()];
    const translatorOf = (name) =>
      scopes.findLast((scope) => scope.has(name))?.get(name);
    const visit = (node) => {
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === "useTranslations"
      ) {
        const [arg] = node.arguments;
        const namespace = arg && literalKeys(arg);
        const declaration = node.parent;
        assert.ok(
          !arg || (namespace && namespace.length === 1),
          `${where}: useTranslations needs a literal namespace`
        );
        assert.ok(
          ts.isVariableDeclaration(declaration) &&
            ts.isIdentifier(declaration.name),
          `${where}: assign useTranslations to a variable`
        );
        const translator = { namespace: namespace?.[0], where };
        scopes.at(-1).set(declaration.name.text, translator);
        usages.push({ ...translator, keys: [] });
      }
      if (ts.isCallExpression(node)) {
        const callee = node.expression;
        const name = ts.isIdentifier(callee)
          ? callee.text
          : ts.isPropertyAccessExpression(callee) &&
              ts.isIdentifier(callee.expression) &&
              TRANSLATOR_METHODS.has(callee.name.text)
            ? callee.expression.text
            : undefined;
        const translator = name && translatorOf(name);
        if (translator && node.arguments.length > 0) {
          const keys = literalKeys(node.arguments[0]);
          usages.push({ ...translator, keys, line: lineOf(node) });
        }
      }
      const isScope = ts.isFunctionLike(node);
      if (isScope) scopes.push(new Map());
      ts.forEachChild(node, visit);
      if (isScope) scopes.pop();
    };
    const lineOf = (node) =>
      sourceFile.getLineAndCharacterOfPosition(node.getStart()).line + 1;
    visit(sourceFile);
  }
  return usages;
};

const usages = scan();

test("the scan finds the translations client components use", () => {
  const files = new Set(usages.map((u) => u.where));
  assert.ok(files.size >= 25, `only ${files.size} files found`);
  assert.ok(usages.some((u) => u.keys?.includes("menu")));
});

for (const locale of LOCALES) {
  test(`every namespace from useTranslations is sent whole to the client (${locale})`, () => {
    const namespaces = new Set(
      usages.filter((u) => u.namespace).map((u) => u.namespace)
    );
    for (const namespace of namespaces) {
      const full = lookup(messages[locale], namespace);
      assert.notEqual(
        full,
        undefined,
        `${namespace} missing in ${locale}.json`
      );
      assert.deepEqual(
        lookup(picked[locale], namespace),
        full,
        `${namespace} is not in the client messages`
      );
    }
  });

  test(`every literal key from useTranslations resolves in the client messages (${locale})`, () => {
    for (const { namespace, keys, where, line } of usages) {
      if (line === undefined) continue;
      assert.ok(
        keys || namespace,
        `${where}:${line}: a key without a namespace must be a string literal`
      );
      for (const key of keys ?? []) {
        const path = namespace ? `${namespace}.${key}` : key;
        assert.notEqual(
          lookup(picked[locale], path),
          undefined,
          `${where}:${line}: ${path} is not in the client messages`
        );
      }
    }
  });
}

test("every client message path is still used", () => {
  const used = usages.flatMap(({ namespace, keys }) =>
    namespace ? [namespace] : keys ?? []
  );
  for (const path of CLIENT_MESSAGE_PATHS) {
    assert.ok(
      used.some((u) => u === path || u.startsWith(`${path}.`)),
      `${path} is not used by any useTranslations call`
    );
  }
});

test("client messages leave the server-only texts out", () => {
  for (const locale of LOCALES) {
    const bytes = Buffer.byteLength(JSON.stringify(picked[locale]));
    const fullBytes = Buffer.byteLength(JSON.stringify(messages[locale]));
    assert.ok(bytes < 16 * 1024, `${locale}: ${bytes} bytes`);
    assert.ok(bytes < fullBytes / 10, `${locale}: ${bytes} of ${fullBytes}`);
    for (const namespace of [
      "Tobacco",
      "Hookah",
      "Coal",
      "Accessory",
      "Metadata",
      "AgeGate"
    ]) {
      assert.equal(picked[locale][namespace], undefined, namespace);
    }
  }
});

test("pickClientMessages copies nested paths and skips missing ones", () => {
  const source = { A: { b: { c: "x" }, d: "y" }, E: "z" };
  assert.deepEqual(
    pickClientMessages(source, ["A.b", "E", "A.missing", "Q.r"]),
    {
      A: { b: { c: "x" } },
      E: "z"
    }
  );
});

test("the locale layout gives the provider only the client messages", () => {
  const layout = readFileSync(resolve(src, "app/[locale]/layout.tsx"), "utf8");
  const providers = layout.match(/<NextIntlClientProvider[^>]*>/g) ?? [];
  assert.deepEqual(providers, [
    "<NextIntlClientProvider messages={pickClientMessages(messages)}>"
  ]);
});
