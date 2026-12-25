import { cloudflare } from "@cloudflare/vite-plugin";
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig, lazyPlugins } from "vite-plus";

export default defineConfig({
    // Lazy, so `vp fmt` and `vp lint` read this file without starting the Workers plugin.
    plugins: lazyPlugins(() => [
        // Not under Vitest: next to cloudflareTest, coverage reads 0%.
        !process.env.VITEST && cloudflare(),
        cloudflareTest({
            config: true,
            // Deterministic secrets so tests assert real auth behaviour instead of
            // the tautology where an absent ADMIN_SECRET makes every token match.
            // TURNSTILE_SECRET stays unset: that is the shipped default, and the
            // tests that need it enabled override it per-request.
            miniflare: {
                bindings: {
                    ADMIN_SECRET: "test-admin-secret",
                },
            },
        }),
    ]),
    // The Worker's source maps, uploaded on deploy. Unset, the plugin only emits them while observability is enabled.
    environments: {
        ssr: { build: { sourcemap: true } },
    },
    // The port a local show-me-way points VITE_HOP_BASE_URL at.
    server: {
        port: 8787,
        strictPort: true,
    },
    test: {
        include: ["test/**/*.spec.ts"],
        coverage: {
            // workerd lacks the node inspector Session API that v8 coverage needs.
            provider: "istanbul",
            reporter: ["text", "text-summary", "html", "lcov"],
            include: ["src/**/*.ts"],
            // Not a quality bar, Codecov compares that with main. Every test can pass while
            // nothing is instrumented; below 1% means coverage broke, not that tests are missing.
            thresholds: { lines: 1 },
        },
    },
    fmt: {
        tabWidth: 4,
        overrides: [
            { files: ["*.json", "*.jsonc"], options: { tabWidth: 2 } },
            { files: ["*.yml", "*.yaml"], options: { tabWidth: 2, singleQuote: true } },
        ],
    },
    lint: {
        plugins: ["typescript", "oxc", "unicorn"],
        // typeCheck reports type errors too, so there is no separate tsc step.
        options: { typeAware: true, typeCheck: true, denyWarnings: true },
        ignorePatterns: ["dist", ".cloudflare", "coverage"],
        jsPlugins: [{ name: "vite-plus", specifier: "vite-plus/oxlint-plugin" }],
        categories: { correctness: "error" },
        // The rest of ESLint's recommended set and typescript-eslint's
        // strictTypeChecked: the rules Oxlint files outside `correctness`.
        rules: {
            "no-array-constructor": "error",
            "no-case-declarations": "error",
            "no-empty": "error",
            "no-fallthrough": "error",
            "no-prototype-builtins": "error",
            "no-regex-spaces": "error",
            "no-unexpected-multiline": "error",
            "no-useless-assignment": "error",
            "no-useless-constructor": "error",
            "no-var": "error",
            "prefer-const": "error",
            "prefer-rest-params": "error",
            "prefer-spread": "error",
            "preserve-caught-error": "error",
            "no-unused-vars": [
                "error",
                {
                    argsIgnorePattern: "^_",
                    varsIgnorePattern: "^_",
                    destructuredArrayIgnorePattern: "^_",
                },
            ],
            "typescript/ban-ts-comment": ["error", { minimumDescriptionLength: 10 }],
            "typescript/no-confusing-void-expression": "error",
            "typescript/no-deprecated": "error",
            "typescript/no-dynamic-delete": "error",
            "typescript/no-empty-object-type": "error",
            "typescript/no-explicit-any": "error",
            "typescript/no-extraneous-class": "error",
            "typescript/no-generated-empty-object-type": "error",
            "typescript/no-invalid-void-type": "error",
            "typescript/no-misused-promises": "error",
            "typescript/no-mixed-enums": "error",
            "typescript/no-namespace": "error",
            "typescript/no-non-null-asserted-nullish-coalescing": "error",
            "typescript/no-non-null-assertion": "error",
            "typescript/no-require-imports": "error",
            "typescript/no-unnecessary-boolean-literal-compare": "error",
            "typescript/no-unnecessary-condition": "error",
            "typescript/no-unnecessary-template-expression": "error",
            "typescript/no-unnecessary-type-arguments": "error",
            "typescript/no-unnecessary-type-assertion": "error",
            "typescript/no-unnecessary-type-constraint": "error",
            "typescript/no-unnecessary-type-conversion": "error",
            "typescript/no-unnecessary-type-parameters": "error",
            "typescript/no-unsafe-argument": "error",
            "typescript/no-unsafe-assignment": "error",
            "typescript/no-unsafe-call": "error",
            "typescript/no-unsafe-class-instance-assignment": "error",
            "typescript/no-unsafe-enum-assignment": "error",
            "typescript/no-unsafe-enum-comparison": "error",
            "typescript/no-unsafe-function-type": "error",
            "typescript/no-unsafe-member-access": "error",
            "typescript/no-unsafe-return": "error",
            "typescript/only-throw-error": "error",
            "typescript/prefer-literal-enum-member": "error",
            "typescript/prefer-promise-reject-errors": "error",
            "typescript/prefer-reduce-type-parameter": "error",
            "typescript/prefer-return-this-type": "error",
            "typescript/related-getter-setter-pairs": "error",
            "typescript/require-await": "error",
            "typescript/restrict-plus-operands": [
                "error",
                {
                    allowAny: false,
                    allowBoolean: false,
                    allowNullish: false,
                    allowNumberAndString: false,
                    allowRegExp: false,
                },
            ],
            // Interpolating a numeric constant into a message is not the hazard this
            // rule guards against — that is objects rendering as "[object Object]".
            "typescript/restrict-template-expressions": ["error", { allowNumber: true }],
            "typescript/return-await": ["error", "error-handling-correctness-only"],
            "typescript/unified-signatures": "error",
            "typescript/use-unknown-in-catch-callback-variable": "error",
            "vite-plus/prefer-vite-plus-imports": "error",
        },
    },
    staged: {
        "*": "vp check --fix",
    },
});
