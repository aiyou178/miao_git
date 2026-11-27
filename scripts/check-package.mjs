import { execFileSync } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
const forbidden =
  /(?:^|\/)(?:test|tests|fixtures|__tests__|node_modules)(?:\/|$)|\.(?:test|spec)\.[cm]?[jt]sx?$|(?:^|\/)\w+_tests?\.rs$/i;
function checkName(name) {
  if (forbidden.test(name.replaceAll("\\", "/")))
    throw new Error("Test/development file in distribution: " + name);
}
async function inspect(directory, relative = "") {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const name = path.posix.join(relative, entry.name);
    if (entry.isSymbolicLink()) continue;
    checkName(name);
    if (entry.isDirectory())
      await inspect(path.join(directory, entry.name), name);
  }
}
async function inspectTarget(target) {
  const absolute = path.resolve(target);
  if ((await stat(absolute)).isDirectory()) return inspect(absolute);
  if (/\.dmg$/i.test(absolute)) {
    if (process.platform !== "darwin")
      throw new Error("DMG inspection requires macOS: " + target);
    const mount = await mkdtemp(path.join(tmpdir(), "miaogit-package-"));
    let mounted = false;
    try {
      execFileSync("hdiutil", ["verify", absolute], { stdio: "pipe" });
      execFileSync(
        "hdiutil",
        ["attach", "-readonly", "-nobrowse", "-mountpoint", mount, absolute],
        { stdio: "pipe" },
      );
      mounted = true;
      await inspect(mount);
    } finally {
      if (mounted)
        execFileSync("hdiutil", ["detach", mount], { stdio: "pipe" });
      await rm(mount, { recursive: true, force: true });
    }
    return;
  }
  const zip = /\.zip$/i.test(absolute);
  if (!zip && !/\.(?:tar|tar\.gz|tgz|tar\.xz|txz|tar\.bz2)$/i.test(absolute))
    throw new Error("Unsupported distribution format: " + target);
  const entries = execFileSync(
    zip ? "unzip" : "tar",
    zip ? ["-Z1", absolute] : ["-tf", absolute],
    { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
  );
  for (const entry of entries.split(/\r?\n/).filter(Boolean)) checkName(entry);
}
const config = JSON.parse(await readFile("src-tauri/tauri.conf.json", "utf8"));
if (
  JSON.stringify(config.bundle.resources) !==
  JSON.stringify(["../LICENSE", "../NOTICE.md"])
)
  throw new Error(
    "Review the Tauri resource whitelist before distributing extra files.",
  );
const targets = process.argv.slice(2);
if (!targets.length) targets.push("dist");
for (const target of targets) await inspectTarget(target);
console.log("Distribution packages contain no test files.");
