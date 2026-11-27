import { defineConfig, mergeConfig } from "vitest/config";
import app from "../../vite.config";
export default mergeConfig(
  app,
  defineConfig({
    test: {
      environment: "jsdom",
      include: ["src/test/**/*.test.{ts,tsx}"],
      setupFiles: ["./src/test/setup.ts"],
      css: true,
      coverage: {
        provider: "v8",
        reporter: ["text", "html"],
        include: ["src/**/*.{ts,tsx}"],
        exclude: ["src/main.tsx", "src/test/**"],
      },
    },
  }),
);
