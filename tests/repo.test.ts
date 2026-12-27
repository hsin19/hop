import vitePlus from "vite-plus/package.json";
import { describe, expect, it } from "vite-plus/test";
import workspace from "../pnpm-workspace.yaml?raw";

describe("repo", () => {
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
