import js from "@eslint/js";
import prettier from "eslint-config-prettier";
import tseslint from "typescript-eslint";

/**
 * Type-aware linting for the whole repo. The extension host, the webview and the tests run in
 * different environments, so globals are declared per area rather than globally.
 */
export default tseslint.config(
  { ignores: ["dist/**", "node_modules/**", "*.vsix"] },
  js.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: {
          // eslint.config.mjs and other loose files are not part of tsconfig's include.
          allowDefaultProject: ["eslint.config.mjs"],
        },
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // Typed arrays and `structuredClone`-style data crossing thread boundaries are indexed
      // numerically on purpose; these two rules fire constantly on that code for no benefit.
      "@typescript-eslint/no-non-null-assertion": "off",
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      "@typescript-eslint/consistent-type-imports": [
        "error",
        { prefer: "type-imports", fixStyle: "inline-type-imports" },
      ],
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/switch-exhaustiveness-check": "error",
      eqeqeq: ["error", "smart"],
      "no-console": ["error", { allow: ["warn", "error"] }],
      "prefer-const": "error",
    },
  },
  {
    // Node-side code: extension host, parse worker, build script, benchmark, tests.
    files: [
      "src/extension.ts",
      "src/graph/**",
      "src/vault/**",
      "src/view/**",
      "bench/**",
      "test/**",
      "esbuild.mjs",
    ],
    languageOptions: {
      globals: {
        console: "readonly",
        process: "readonly",
        performance: "readonly",
        setTimeout: "readonly",
        clearTimeout: "readonly",
        setInterval: "readonly",
        clearInterval: "readonly",
        TextEncoder: "readonly",
        TextDecoder: "readonly",
        URL: "readonly",
      },
    },
  },
  {
    // Benchmarks and build scripts are meant to print.
    files: ["bench/**", "esbuild.mjs"],
    rules: { "no-console": "off" },
  },
  {
    // Webview and layout worker: browser globals, no Node.
    files: ["src/webview/**", "src/shared/**"],
    languageOptions: {
      globals: {
        window: "readonly",
        document: "readonly",
        self: "readonly",
        performance: "readonly",
        requestAnimationFrame: "readonly",
        ResizeObserver: "readonly",
        Worker: "readonly",
        Blob: "readonly",
        URL: "readonly",
        fetch: "readonly",
        setTimeout: "readonly",
        clearTimeout: "readonly",
        setInterval: "readonly",
        clearInterval: "readonly",
        structuredClone: "readonly",
        MessageEvent: "readonly",
        HTMLElement: "readonly",
        HTMLCanvasElement: "readonly",
        HTMLButtonElement: "readonly",
        HTMLDetailsElement: "readonly",
        CanvasRenderingContext2D: "readonly",
        WebGL2RenderingContext: "readonly",
        WebGLProgram: "readonly",
        WebGLBuffer: "readonly",
        WebGLShader: "readonly",
        WebGLUniformLocation: "readonly",
        WebGLVertexArrayObject: "readonly",
        PointerEvent: "readonly",
        KeyboardEvent: "readonly",
      },
    },
  },
  {
    // `node:test` returns a promise from every `test()` call and its API is intentionally loose.
    files: ["test/**"],
    rules: {
      "@typescript-eslint/no-floating-promises": "off",
      "@typescript-eslint/no-misused-promises": "off",
      "@typescript-eslint/require-await": "off",
      "@typescript-eslint/no-unsafe-assignment": "off",
      "@typescript-eslint/no-unsafe-member-access": "off",
    },
  },
  {
    files: ["esbuild.mjs"],
    ...tseslint.configs.disableTypeChecked,
  },
  prettier,
);
