import { readFileSync } from "node:fs";

const EMPTY = "No SEO advisories.\n";

function load(file) {
  if (!file) return [];
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT")
      console.error("Cannot read SEO advisories:", error.message);
    return [];
  }
  const rows = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line);
      if (
        row &&
        typeof row.rule === "string" &&
        typeof row.where === "string" &&
        typeof row.detail === "string"
      ) {
        rows.push(row);
      }
    } catch {
      // Skip a malformed line rather than lose the rest of the report.
    }
  }
  return rows;
}

const cell = (value) => String(value ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ");

const rows = load(process.argv[2]);

if (rows.length === 0) {
  process.stdout.write(EMPTY);
} else {
  const byRule = new Map();
  for (const row of rows) {
    const list = byRule.get(row.rule) ?? [];
    list.push(row);
    byRule.set(row.rule, list);
  }
  const out = ["## SEO advisories", "", `${rows.length} advisories in ${byRule.size} rules.`, ""];
  const groups = [...byRule].sort(
    ([a, left], [b, right]) => left.length - right.length || a.localeCompare(b)
  );
  for (const [rule, group] of groups) {
    const folded = group.length > 20;
    if (folded)
      out.push("<details>", `<summary>${cell(rule)} (${group.length})</summary>`, "");
    else out.push(`### ${cell(rule)}`, "");
    out.push("| Where | Detail |", "| --- | --- |");
    for (const row of group) out.push(`| ${cell(row.where)} | ${cell(row.detail)} |`);
    out.push("");
    if (folded) out.push("</details>", "");
  }
  process.stdout.write(`${out.join("\n")}\n`);
}
