import vitePlus from "vite-plus/package.json";
import { describe, expect, it } from "vite-plus/test";
import checkWorkflow from "../.github/workflows/check.yml?raw";
import nodeVersion from "../.node-version?raw";
import pkg from "../package.json";
import workspace from "../pnpm-workspace.yaml?raw";

const scripts: Record<string, string | undefined> = pkg.scripts;

/** `pnpm run test:ci` counts as `pnpm run test` only while that is what it calls. */
function withoutCiFlags(command: string): string {
    const base = /^pnpm run (\w+):\w+$/.exec(command)?.[1];
    const script = scripts[command.replace("pnpm run ", "")];
    return base && script?.startsWith(`pnpm run ${base} `) ? `pnpm run ${base}` : command;
}

describe("repo", () => {
    it("runs the same checks in check.yml as in `pnpm run check`", () => {
        const ci = [...checkWorkflow.matchAll(/^\s+(?:- )?run: *(.+)$/gm)]
            .map(([, command = ""]) => command)
            .filter((command) => command !== "pnpm install --frozen-lockfile")
            .map(withoutCiFlags);

        expect(
            ci.toSorted(),
            "A check that runs in only one place passes locally and fails in CI, or the other way round. " +
                "Add it to both the `check` script in package.json and a step in .github/workflows/check.yml. " +
                "A CI variant such as `test:ci` has to be `pnpm run test <flags>`.",
        ).toEqual(pkg.scripts.check.split(" && ").toSorted());
    });

    it("types, engines and .node-version agree on the Node major", () => {
        const major = nodeVersion.trim().split(".")[0];

        expect(
            {
                "engines.node": /\d+/.exec(pkg.engines.node)?.[0],
                "@types/node": /\d+/.exec(pkg.devDependencies["@types/node"])?.[0],
            },
            "Types newer than the runtime allow APIs that CI cannot run. " +
                "Move .node-version, engines.node and @types/node to the same major together.",
        ).toEqual({ "engines.node": major, "@types/node": major });
    });

    it("the pnpm catalog has the vite and vitest versions this Vite+ release is tied to", () => {
        const catalog = (name: string) =>
            new RegExp(`^  '?${name}'?: (.+)$`, "m").exec(workspace)?.[1];
        const { vite, vitest } = vitePlus.dependencies;

        expect(
            {
                vite: catalog("vite"),
                vitest: catalog("vitest"),
                "@vitest/coverage-istanbul": catalog("@vitest/coverage-istanbul"),
            },
            "Do not bump these one by one in pnpm-workspace.yaml. Upgrade them together with " +
                "`pnpm dlx --package=vite-plus@latest vp migrate --no-interactive`.",
        ).toEqual({ vite, vitest, "@vitest/coverage-istanbul": vitest });
    });
});
