import assert from "node:assert/strict";
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { test } from "node:test";
import ts from "typescript";

import { load, src } from "./helpers/load-ts.mjs";

const {
  ACCOUNT_MESSAGE_PATHS,
  ORDER_MESSAGE_PATHS,
  CLIENT_MESSAGE_PATHS,
  pickClientMessages
} = load(resolve(src, "lib/clientMessages.ts"));
const readMessages = (locale) =>
  JSON.parse(
    readFileSync(new URL(`../messages/${locale}.json`, import.meta.url), "utf8")
  );
const LOCALES = ["uk", "ru"];
const messages = Object.fromEntries(LOCALES.map((l) => [l, readMessages(l)]));
const picked = Object.fromEntries(
  LOCALES.map((l) => [l, pickClientMessages(messages[l])])
);
const messagesFor = (locale, where = "") =>
  /^componets\/(organisms|pages)\/Account/.test(where)
    ? pickClientMessages(messages[locale], ACCOUNT_MESSAGE_PATHS)
    : /^componets\/(organisms\/Order(History|Dialog)|pages\/OrdersPage)/.test(
          where
        )
      ? pickClientMessages(messages[locale], ORDER_MESSAGE_PATHS)
      : picked[locale];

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
const INTL_MODULE = /^(next-intl|use-intl(\/.*)?)$/;
const DEPENDENCY_HOOK =
  /^use(Callback|Effect|LayoutEffect|InsertionEffect|Memo)$/;

// Uses the scan cannot follow (a translator without a namespace that leaves its
// variable or gets a computed key, useMessages, ...): file -> namespaces it may read.
const UNRESOLVED_ALLOWED = {};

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

const isNameOnly = (id) => {
  const parent = id.parent;
  return (
    ((ts.isPropertyAccessExpression(parent) ||
      ts.isPropertyAssignment(parent) ||
      ts.isJsxAttribute(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isPropertySignature(parent)) &&
      parent.name === id) ||
    (ts.isBindingElement(parent) && parent.propertyName === id) ||
    ts.isQualifiedName(parent) ||
    ts.isImportSpecifier(parent) ||
    ts.isImportClause(parent)
  );
};

const isDependencyList = (id) => {
  const list = id.parent;
  const call = list.parent;
  return (
    ts.isArrayLiteralExpression(list) &&
    ts.isCallExpression(call) &&
    call.arguments[1] === list &&
    ts.isIdentifier(call.expression) &&
    DEPENDENCY_HOOK.test(call.expression.text)
  );
};

const bindingNames = (name) =>
  ts.isIdentifier(name)
    ? [name.text]
    : name.elements.flatMap((element) =>
        ts.isOmittedExpression(element) ? [] : bindingNames(element.name)
      );

// Every useTranslations call in src/, server modules included: a superset of
// what client components can ask NextIntlClientProvider for.
const scan = (root = src) => {
  const usages = [];
  const unresolved = [];
  for (const file of sourceFiles(root)) {
    const text = readFileSync(file, "utf8");
    if (!text.includes("-intl")) continue;
    const where = relative(root, file);
    const sourceFile = ts.createSourceFile(
      file,
      text,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TSX
    );
    const lineOf = (node) =>
      sourceFile.getLineAndCharacterOfPosition(node.getStart()).line + 1;
    const flag = (node, reason) =>
      unresolved.push({ where, line: lineOf(node), reason });

    const hooks = new Set();
    for (const statement of sourceFile.statements) {
      const isIntl =
        (ts.isImportDeclaration(statement) ||
          ts.isExportDeclaration(statement)) &&
        statement.moduleSpecifier &&
        ts.isStringLiteral(statement.moduleSpecifier) &&
        INTL_MODULE.test(statement.moduleSpecifier.text);
      if (!isIntl) continue;
      if (ts.isExportDeclaration(statement)) {
        flag(statement, "re-exports next-intl");
        continue;
      }
      const bindings = statement.importClause?.namedBindings;
      if (bindings && ts.isNamespaceImport(bindings)) {
        flag(statement, "imports next-intl as a namespace");
        continue;
      }
      for (const element of bindings?.elements ?? []) {
        const imported = (element.propertyName ?? element.name).text;
        if (imported === "useTranslations") hooks.add(element.name.text);
        if (imported === "useMessages") flag(element, "uses useMessages");
      }
    }
    if (hooks.size === 0) continue;

    const scopes = [new Map()];
    const translatorOf = (name) =>
      scopes.findLast((scope) => scope.has(name))?.get(name);
    const shadow = (name) => {
      for (const id of bindingNames(name)) {
        if (translatorOf(id)) scopes.at(-1).set(id, null);
      }
    };

    const visitHook = (node) => {
      const call = node.parent;
      const declaration = call.parent;
      if (
        !ts.isCallExpression(call) ||
        call.expression !== node ||
        !ts.isVariableDeclaration(declaration) ||
        !ts.isIdentifier(declaration.name)
      ) {
        flag(node, `${node.text} must be called and assigned to a variable`);
        return;
      }
      const [arg] = call.arguments;
      const namespace = arg && literalKeys(arg);
      if (arg && namespace?.length !== 1) {
        flag(node, `${node.text} needs a literal namespace`);
        return;
      }
      const translator = { namespace: namespace?.[0], where };
      scopes.at(-1).set(declaration.name.text, translator);
      usages.push({ ...translator, keys: [] });
    };

    const visitTranslator = (node, translator) => {
      if (isNameOnly(node)) return;
      const parent = node.parent;
      if (ts.isVariableDeclaration(parent) && parent.name === node) return;
      const call =
        ts.isCallExpression(parent) && parent.expression === node
          ? parent
          : ts.isPropertyAccessExpression(parent) &&
              parent.expression === node &&
              TRANSLATOR_METHODS.has(parent.name.text) &&
              ts.isCallExpression(parent.parent) &&
              parent.parent.expression === parent
            ? parent.parent
            : undefined;
      if (!call) {
        if (!translator.namespace && !isDependencyList(node)) {
          flag(node, "a translator without a namespace leaves its variable");
        }
        return;
      }
      if (call.arguments.length === 0) return;
      const keys = literalKeys(call.arguments[0]);
      if (!keys && !translator.namespace) {
        flag(call, "a key without a namespace must be a string literal");
        return;
      }
      usages.push({ ...translator, keys, line: lineOf(call) });
    };

    const visit = (node) => {
      if (ts.isIdentifier(node) && !isNameOnly(node)) {
        if (hooks.has(node.text)) visitHook(node);
        const translator = translatorOf(node.text);
        if (translator) visitTranslator(node, translator);
      }
      const isScope = ts.isFunctionLike(node);
      if (isScope) {
        scopes.push(new Map());
        for (const parameter of node.parameters) shadow(parameter.name);
      }
      if (
        ts.isVariableDeclaration(node) &&
        !(
          node.initializer &&
          ts.isCallExpression(node.initializer) &&
          ts.isIdentifier(node.initializer.expression) &&
          hooks.has(node.initializer.expression.text)
        )
      ) {
        shadow(node.name);
      }
      ts.forEachChild(node, visit);
      if (isScope) scopes.pop();
    };
    visit(sourceFile);
  }
  return { usages, unresolved };
};

const { usages, unresolved } = scan();
const allowedNamespaces = Object.values(UNRESOLVED_ALLOWED).flat();

test("the scan finds the translations client components use", () => {
  const files = new Set(usages.map((u) => u.where));
  assert.ok(files.size >= 25, `only ${files.size} files found`);
  assert.ok(usages.some((u) => u.keys?.includes("menu")));
});

test("every use of the translations can be followed or is allowlisted", () => {
  for (const { where, line, reason } of unresolved) {
    assert.ok(
      UNRESOLVED_ALLOWED[where],
      `${where}:${line}: ${reason}; resolve it or list the namespaces it reads in UNRESOLVED_ALLOWED`
    );
  }
  for (const where of Object.keys(UNRESOLVED_ALLOWED)) {
    assert.ok(
      unresolved.some((u) => u.where === where),
      `${where} no longer needs an UNRESOLVED_ALLOWED entry`
    );
  }
});

test("the scan flags translations it cannot follow", () => {
  const root = mkdtempSync(join(tmpdir(), "client-messages-"));
  const write = (name, body) =>
    writeFileSync(
      join(root, `${name}.tsx`),
      `import { useTranslations } from "next-intl";\n${body}`
    );
  write(
    "helper",
    "const A = () => { const t = useTranslations(); return describe(t, 1); };"
  );
  write(
    "alias",
    'const A = () => { const t = useTranslations(); const tt = t; return tt("Metadata.title"); };'
  );
  write(
    "prop",
    "const A = () => { const t = useTranslations(); return <B t={t} />; };"
  );
  write(
    "shorthand",
    "const A = () => { const t = useTranslations(); return make({ t }); };"
  );
  write(
    "computed",
    "const A = ({ k }) => { const t = useTranslations(); return t(k); };"
  );
  write(
    "template",
    "const A = ({ k }) => { const t = useTranslations(); return t.raw(`CheckOut.${k}`); };"
  );
  write("inline", 'const A = () => useTranslations("X")("key");');
  write(
    "dynamicNamespace",
    'const A = ({ n }) => { const t = useTranslations(n); return t("a"); };'
  );
  writeFileSync(
    join(root, "messages.tsx"),
    'import { useMessages } from "next-intl";\nconst A = () => useMessages();'
  );
  writeFileSync(
    join(root, "star.tsx"),
    'import * as intl from "next-intl";\nconst A = () => intl.useTranslations()("a");'
  );
  writeFileSync(
    join(root, "reexport.ts"),
    'export { useTranslations } from "next-intl";'
  );
  writeFileSync(
    join(root, "renamed.tsx"),
    'import { useTranslations as useT } from "next-intl";\nconst A = () => { const t = useT(); return t("Metadata.title"); };'
  );
  write(
    "fine",
    'const A = ({ items }) => { const t = useTranslations(); const n = useTranslations("Nav"); useMemo(() => t("a"), [t]); describe(n); return items.map((t) => t.id); };'
  );

  const result = scan(root);
  rmSync(root, { recursive: true });
  const flagged = new Set(result.unresolved.map((u) => u.where.split(".")[0]));
  assert.deepEqual([...flagged].sort(), [
    "alias",
    "computed",
    "dynamicNamespace",
    "helper",
    "inline",
    "messages",
    "prop",
    "reexport",
    "shorthand",
    "star",
    "template"
  ]);
  assert.ok(
    result.usages.some(
      (u) => u.where === "renamed.tsx" && u.keys?.includes("Metadata.title")
    )
  );
});

for (const locale of LOCALES) {
  test(`every namespace from useTranslations is sent whole to the client (${locale})`, () => {
    const readers = [
      ...usages.filter((u) => u.namespace),
      ...allowedNamespaces.map((namespace) => ({ namespace }))
    ];
    for (const { namespace, where } of readers) {
      const full = lookup(messages[locale], namespace);
      assert.notEqual(
        full,
        undefined,
        `${namespace} missing in ${locale}.json`
      );
      assert.deepEqual(
        lookup(messagesFor(locale, where), namespace),
        full,
        `${namespace} is not in the client messages`
      );
    }
  });

  test(`every literal key from useTranslations resolves in the client messages (${locale})`, () => {
    for (const { namespace, keys, where, line } of usages) {
      if (line === undefined || !keys) continue;
      for (const key of keys) {
        const path = namespace ? `${namespace}.${key}` : key;
        assert.notEqual(
          lookup(messagesFor(locale, where), path),
          undefined,
          `${where}:${line}: ${path} is not in the client messages`
        );
      }
    }
  });
}

test("every client message path is still used", () => {
  const used = [
    ...usages.flatMap(({ namespace, keys }) =>
      namespace ? [namespace] : keys ?? []
    ),
    ...allowedNamespaces
  ];
  for (const path of [...CLIENT_MESSAGE_PATHS, ...ACCOUNT_MESSAGE_PATHS]) {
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
    assert.ok(bytes < 30 * 1024, `${locale}: ${bytes} bytes`);
    assert.ok(bytes < fullBytes / 10, `${locale}: ${bytes} of ${fullBytes}`);
    for (const namespace of [
      "Tobacco",
      "Hookah",
      "Coal",
      "Accessory",
      "Bong",
      "Pod",
      "Metadata",
      "Account",
      "AccountAuth",
      "Orders",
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
