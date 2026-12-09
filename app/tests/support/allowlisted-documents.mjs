import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

import { appRequire, createLoader } from "./load-tsx.mjs";

const appDir = fileURLToPath(new URL("../../", import.meta.url));
const { getOperationAST, print } = appRequire("graphql");
// Documents from another revision reuse fragment names on purpose.
appRequire("graphql-tag").disableFragmentWarnings();

const git = (args, options = {}) =>
  execFileSync("git", args, { cwd: appDir, stdio: "pipe", ...options });

export const hasGitRef = (ref) => {
  try {
    git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
    return true;
  } catch {
    return false;
  }
};

const queryImportsOf = (file) => {
  const source = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest
  );
  return source.statements.flatMap((statement) => {
    if (
      !ts.isImportDeclaration(statement) ||
      !statement.moduleSpecifier.text.startsWith("@/query/")
    ) {
      return [];
    }
    const names = statement.importClause?.namedBindings?.elements ?? [];
    return names.map((name) => ({
      module: statement.moduleSpecifier.text,
      name: (name.propertyName ?? name.name).text
    }));
  });
};

/** The printed documents the allowlist at `ref` accepts, by operation name. */
export const allowlistedDocumentsAt = (ref) => {
  const dir = mkdtempSync(join(tmpdir(), "allowlisted-documents-"));
  try {
    const archive = git(["archive", "--format=tar", ref, "app/src"], {
      cwd: resolve(appDir, ".."),
      maxBuffer: 256 * 1024 * 1024
    });
    execFileSync("tar", ["-x", "-C", dir], { input: archive });
    const root = join(dir, "app/src");
    const load = createLoader({}, undefined, root);
    const documents = {};
    for (const { module, name } of queryImportsOf(
      join(root, "lib/graphqlAllowlist.ts")
    )) {
      const file = ["ts", "tsx"]
        .map((ext) => resolve(root, `${module.slice(2)}.${ext}`))
        .find(existsSync);
      const document = load(file)[name];
      if (typeof document === "function") continue;
      if (document?.kind !== "Document") {
        throw new Error(
          `${module} ${name} at ${ref} is not a GraphQL document`
        );
      }
      documents[getOperationAST(document).name.value] = print(document);
    }
    return documents;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const ref = process.argv[2] ?? "origin/main";
  const target = join(appDir, "src/lib/previousGraphqlDocuments.json");
  writeFileSync(
    target,
    `${JSON.stringify(allowlistedDocumentsAt(ref), null, 2)}\n`
  );
  console.log(`Wrote the documents allowlisted at ${ref} to ${target}`);
}
