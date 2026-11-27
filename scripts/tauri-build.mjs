import { spawnSync } from "node:child_process";
import process from "node:process";

// Finder-driven DMG decoration is unreliable in non-interactive build hosts.
// The signed/notarized release pipeline may add a DMG after producing the app.
const executable = process.platform === "win32" ? "tauri.cmd" : "tauri";
const forwarded = process.argv.slice(2);
const bundles = forwarded.some(
  (arg) => arg === "--bundles" || arg.startsWith("--bundles="),
);
const args = [
  "build",
  ...(!bundles && process.platform === "darwin" ? ["--bundles", "app"] : []),
  ...forwarded,
];
const result = spawnSync(executable, args, {
  stdio: "inherit",
  shell: process.platform === "win32",
});
if (result.error) throw result.error;
process.exit(result.status ?? 1);
