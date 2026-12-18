// One-shot: re-sync docs/i18n/*/llm.txt bodies to the root llm.txt body.
// Mirrors the exact logic in scripts/check/check-docs-sync.mjs:
//   sourceBody = normalizeMirrorBody(stripTopHeading(root llm.txt))
//   mirror body = content after the first `^---$` separator line
//   the two must be equal after normalize (CRLF→LF, trim).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const cwd = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const rootPath = path.join(cwd, "llm.txt");
const i18nPath = path.join(cwd, "docs/i18n");

function stripTopHeading(content) {
  return content.replace(/^# .+\r?\n+/, "");
}
function normalizeMirrorBody(content) {
  return content.replace(/\r\n/g, "\n").trim();
}

const rootRaw = fs.readFileSync(rootPath, "utf8");
const sourceBody = normalizeMirrorBody(stripTopHeading(rootRaw));

const locales = fs
  .readdirSync(i18nPath, { withFileTypes: true })
  .filter((e) => e.isDirectory())
  .map((e) => e.name)
  .sort();

let updated = 0;
let skipped = 0;
for (const locale of locales) {
  const target = path.join(i18nPath, locale, "llm.txt");
  if (!fs.existsSync(target)) {
    skipped++;
    continue;
  }
  const raw = fs.readFileSync(target, "utf8");
  const separator = raw.match(/^---\s*$/m);
  if (!separator || separator.index === undefined) {
    skipped++;
    continue;
  }
  const head = raw.slice(0, separator.index + separator[0].length);
  const newContent = head + "\n\n" + sourceBody + "\n";
  if (newContent !== raw) {
    fs.writeFileSync(target, newContent);
    updated++;
  }
}

console.log(JSON.stringify({ locales: locales.length, updated, skipped }));
