import { defineConfig } from "tsup"

// Isolate the client boundary from every server entry and keep React external.
export default defineConfig({
  entry: { "react/index": "src/react/index.tsx" },
  format: ["esm"],
  platform: "browser",
  target: "es2020",
  external: ["react", "react/jsx-runtime"],
  dts: true,
  sourcemap: true,
})
