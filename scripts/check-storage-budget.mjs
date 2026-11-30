import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

// New owned-state writers must use the bounded, deduplicating writer. Website
// LocalStorage has a separate document-start guard and native WAL backstop.
const problems = [];
async function visit(directory) {
  for (const item of await readdir(directory, { withFileTypes: true })) {
    const file = path.join(directory, item.name).replaceAll("\\", "/");
    if (file === "src/test") continue;
    if (item.isDirectory()) await visit(file);
    else if (/\.[jt]sx?$/.test(file) && file !== "src/app/persistence.ts") {
      const text = await readFile(file, "utf8");
      if (/\blocalStorage\s*(?:\.\s*(?:setItem|removeItem|clear)\s*\(|\[[^\]]+\]\s*=)/.test(text))
        problems.push(`${file}: use the bounded view-preference writer`);
    }
  }
}
await visit("src");
if (problems.length) throw new Error(problems.join("\n"));
console.log("Owned LocalStorage writes use the bounded persistence boundary.");
