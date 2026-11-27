import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

function excludeTests(): Plugin {
  return {
    name: "exclude-test-code",
    apply: "build",
    moduleParsed(module) {
      const id = module.id.split(String.fromCharCode(92)).join("/");
      if (
        /\/src\/test\/|\.(?:test|spec)\.[cm]?[jt]sx?$|\/node_modules\/(?:vitest|@vitest|@testing-library)\//.test(
          id,
        )
      ) {
        this.error(
          `Test code cannot be included in an application build: ${id}`,
        );
      }
    },
  };
}
export default defineConfig({
  plugins: [react(), excludeTests()],
  clearScreen: false,
  server: { port: 1420, strictPort: true, host: "127.0.0.1" },
  envPrefix: ["VITE_", "TAURI_"],
  build: {
    target:
      process.env.TAURI_ENV_PLATFORM === "windows" ? "chrome105" : "safari13",
    minify: process.env.TAURI_ENV_DEBUG ? false : "esbuild",
    sourcemap: Boolean(process.env.TAURI_ENV_DEBUG),
  },
});
