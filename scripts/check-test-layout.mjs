import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
const root = process.cwd();
const problems = [];
async function walk(directory) {
  const values = [];
  for (const item of await readdir(directory, { withFileTypes: true })) {
    const name = path.join(directory, item.name);
    if (item.isDirectory()) values.push(...(await walk(name)));
    else values.push(name);
  }
  return values;
}
for (const source of ["src", "src-tauri/src"])
  for (const file of await walk(path.join(root, source))) {
    const relative = path.relative(root, file).replaceAll("\\", "/");
    const tests = relative.startsWith(source + "/test/");
    if (
      !tests &&
      /\.(?:test|spec)\.[jt]sx?$|(?:^|\/)\w+_tests?\.rs$/.test(relative)
    )
      problems.push(relative + ": test file outside src/test");
    if (!tests && /\.(?:rs|tsx?)$/.test(file)) {
      const text = await readFile(file, "utf8");
      if (
        file.endsWith(".rs") &&
        /#\[(?:tokio::)?test(?:\([^\]]*\))?\]|#\[cfg\(test\)\]\s*(?:pub\([^)]*\)\s+)?(?:mod\s+\w+\s*\{|(?:async\s+)?fn\s)/.test(
          text,
        )
      )
        problems.push(relative + ": inline test implementation");
      if (
        /\.[jt]sx?$/.test(file) &&
        /(?:from\s*|import\s*\()["'](?:vitest|@testing-library|[^"']*\/test\/)/.test(
          text,
        )
      )
        problems.push(relative + ": production import of test code");
    }
  }
if (problems.length) throw new Error(problems.join("\n"));
console.log("Test directories and production imports are separated.");
