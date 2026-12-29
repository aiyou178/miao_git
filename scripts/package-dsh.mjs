// Produce a publishable, platform-independent DSH bundle and an optional native
// companion. Neither npm publish nor any release upload runs from this script.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: {
  native: { type: "string" }, target: { type: "string" }, out: { type: "string" },
} });
const plugin = JSON.parse(readFileSync("dsh-plugin/package.json"));
const version = JSON.parse(readFileSync("package.json")).version;
if (version !== plugin.version || version !== JSON.parse(readFileSync("src-tauri/tauri.conf.json")).version)
  throw new Error("MiaoGit app and DSH versions differ");
const out = resolve(values.out ?? "artifacts/dsh");
mkdirSync(out, { recursive: true });
const npm = process.env.npm_execpath;
if (!npm) throw new Error("Run npm run pack:dsh");
const [bundle] = JSON.parse(execFileSync(process.execPath, [
  npm, "pack", "./dsh-plugin", "--pack-destination", out, "--ignore-scripts", "--json",
], { encoding: "utf8" }));
const expected = [...plugin.files, "package.json"].sort();
if (JSON.stringify(expected) !== JSON.stringify(bundle.files.map(f => f.path).sort()))
  throw new Error("Unexpected DSH package contents");
console.log(bundle.filename, bundle.integrity);

if (values.native || values.target) {
  const target = values.target;
  if (!values.native || !/^(macos|linux)-(arm64|x64)$/.test(target) || !lstatSync(values.native).isFile())
    throw new Error("Provide a regular release binary and a macos/linux arm64/x64 target");
  const work = mkdtempSync(join(tmpdir(), "miaogit-bridge-"));
  try {
    const inputs = {
      "miaogit": values.native,
      "LICENSE": "LICENSE",
      "NOTICE.md": "NOTICE.md",
      "package.json": "dsh-plugin/package.json",
      "index.mjs": "dsh-plugin/index.mjs",
      "links.mjs": "dsh-plugin/links.mjs",
      "icon.png": "dsh-plugin/icon.png",
      ...(target.startsWith("macos-") ? { "icon.icns": "src-tauri/icons/icon.icns" } : {}),
    };
    for (const [name, source] of Object.entries(inputs)) {
      copyFileSync(source, join(work, name));
    }
    const name = "miaogit-dsh-" + version + "-" + target + ".tar.gz";
    const file = join(out, name);
    execFileSync("tar", ["-czf", file, "-C", work, ...Object.keys(inputs)], {
      env: { ...process.env, COPYFILE_DISABLE: "1" },
    });
    console.log(name, createHash("sha256").update(readFileSync(file)).digest("hex"));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
