// @vitest-environment node
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { build } from "vite";

const temporary: string[] = [];
const root = process.cwd();
async function directory() {
  const name = await mkdtemp(path.join(tmpdir(), "miaogit-boundary-"));
  temporary.push(name);
  return name;
}
function check(target: string) {
  return spawnSync(process.execPath, ["scripts/check-package.mjs", target], {
    cwd: root,
    encoding: "utf8",
  });
}
afterEach(async () => {
  await Promise.all(
    temporary
      .splice(0)
      .map((name) => rm(name, { recursive: true, force: true })),
  );
});

it("rejects test files in application directories and distribution archives", async () => {
  const output = await directory();
  const app = path.join(output, "MiaoGit.app");
  await mkdir(path.join(app, "Contents/Resources"), { recursive: true });
  await writeFile(path.join(app, "Contents/Resources/LICENSE"), "MIT");
  expect(check(app).status).toBe(0);
  await mkdir(path.join(app, "Contents/Resources/src/test"), {
    recursive: true,
  });
  await writeFile(
    path.join(app, "Contents/Resources/src/test/leaked.test.ts"),
    "test fixture",
  );
  expect(check(app).stderr).toContain("Test/development file in distribution");
  const zip = path.join(output, "bad.zip");
  const tar = path.join(output, "bad.tar.gz");
  execFileSync("zip", ["-qr", zip, "MiaoGit.app"], { cwd: output });
  execFileSync("tar", ["-czf", tar, "MiaoGit.app"], { cwd: output });
  for (const archive of [zip, tar]) {
    expect(check(archive).status).not.toBe(0);
    expect(check(archive).stderr).toContain(
      "Test/development file in distribution",
    );
  }
});

it("rejects an indirect test import in the production module graph", async () => {
  const output = await directory();
  await mkdir(path.join(output, "src/test"), { recursive: true });
  await writeFile(
    path.join(output, "index.html"),
    '<script type="module" src="/src/main.ts"></script>',
  );
  await writeFile(
    path.join(output, "src/main.ts"),
    'import { value } from "./bridge"; console.log(value);',
  );
  await writeFile(
    path.join(output, "src/bridge.ts"),
    'export { value } from "./test/leak";',
  );
  await writeFile(
    path.join(output, "src/test/leak.ts"),
    'export const value = "test code";',
  );
  await expect(
    build({
      configFile: path.join(root, "vite.config.ts"),
      root: output,
      logLevel: "silent",
      build: { write: false, minify: false },
    }),
  ).rejects.toThrow("Test code cannot be included in an application build");
});
