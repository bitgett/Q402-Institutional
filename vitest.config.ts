import { configDefaults, defineConfig } from "vitest/config";
import path from "path";

export default defineConfig({
  test: {
    environment: "node",
    // The CI job clones q402-mcp into mcp-server/ for the source-grep drift
    // guards; its own test files run in ITS repo's CI, not here.
    exclude: [...configDefaults.exclude, "mcp-server/**"],
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "."),
    },
  },
});
