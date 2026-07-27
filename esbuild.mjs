import { build, context } from "esbuild";
import { rmSync } from "node:fs";

const production = process.argv.includes("--production");
const watch = process.argv.includes("--watch");

/** @type {import('esbuild').BuildOptions} */
const common = {
  bundle: true,
  sourcemap: !production,
  minify: production,
  legalComments: "none",
  logLevel: "info",
  target: "es2022",
};

/** @type {import('esbuild').BuildOptions[]} */
const targets = [
  {
    ...common,
    entryPoints: ["src/extension.ts"],
    outfile: "dist/extension.js",
    platform: "node",
    format: "cjs",
    external: ["vscode"],
  },
  {
    ...common,
    entryPoints: ["src/graph/parseWorker.ts"],
    outfile: "dist/parseWorker.js",
    platform: "node",
    format: "cjs",
    external: ["vscode"],
  },
  {
    ...common,
    entryPoints: ["src/webview/main.ts"],
    outfile: "dist/webview.js",
    platform: "browser",
    format: "iife",
  },
  {
    ...common,
    entryPoints: ["src/webview/sim.worker.ts"],
    outfile: "dist/sim.worker.js",
    platform: "browser",
    format: "iife",
  },
  {
    ...common,
    entryPoints: ["src/webview/style.css"],
    outfile: "dist/webview.css",
    loader: { ".css": "css" },
  },
];

rmSync("dist", { recursive: true, force: true });

if (watch) {
  const ctxs = await Promise.all(targets.map((t) => context(t)));
  await Promise.all(ctxs.map((c) => c.watch()));
  console.log("[esbuild] watching…");
} else {
  await Promise.all(targets.map((t) => build(t)));
  console.log(`[esbuild] built (${production ? "production" : "development"})`);
}
