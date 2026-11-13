import { spawnSync } from "node:child_process";
import process from "node:process";

// Finder-driven DMG decoration is unreliable in non-interactive build hosts.
// The signed/notarized release pipeline may add a DMG after producing the app.
const executable = process.platform === "win32" ? "tauri.cmd" : "tauri";
const args =
  process.platform === "darwin" ? ["build", "--bundles", "app"] : ["build"];
const result = spawnSync(executable, args, {
  stdio: "inherit",
  shell: process.platform === "win32",
});
if (result.error) throw result.error;
process.exit(result.status ?? 1);
