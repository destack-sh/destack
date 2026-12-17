import type { TestTier } from "../config/tier.ts";
import type { TestKind } from "./plan.ts";

/** A test file's suffix: its tier and kind, and whether bench plays it too. */
export interface TestSuffix {
    /** The suffix that marks it. */
    readonly suffix: RegExp;
    /** How it costs. */
    readonly tier: TestTier;
    /** Where it runs, "view" for the kind a run picks for view scenarios. */
    readonly kind: TestKind | "view";
    /** Whether the bench tier measures it too. */
    readonly isBenched: boolean;
}

/** The test files' suffixes, most specific first. */
const SUFFIXES: readonly TestSuffix[] = [
    {
        suffix: /\.scenario\.test\.tsx$/u,
        tier: "scenario",
        kind: "dom",
        isBenched: false,
    },
    {
        suffix: /\.scenario\.test\.ts$/u,
        tier: "scenario",
        kind: "bun",
        isBenched: false,
    },
    {
        suffix: /\.browser\.scenario\.tsx$/u,
        tier: "scenario",
        kind: "browser",
        isBenched: true,
    },
    { suffix: /\.scenario\.tsx$/u, tier: "scenario", kind: "view", isBenched: true },
    { suffix: /\.scenario\.ts$/u, tier: "scenario", kind: "bun", isBenched: true },
    { suffix: /\.node\.test\.ts$/u, tier: "unit", kind: "node", isBenched: false },
    {
        suffix: /\.server\.test\.tsx?$/u,
        tier: "unit",
        kind: "server",
        isBenched: false,
    },
    {
        suffix: /\.hydration\.test\.tsx$/u,
        tier: "unit",
        kind: "hydration",
        isBenched: false,
    },
    { suffix: /\.test\.tsx$/u, tier: "unit", kind: "dom", isBenched: false },
    { suffix: /\.test\.ts$/u, tier: "unit", kind: "bun", isBenched: false },
];

/** The verbs of test files' suffixes. */
export const TestSuffix = {
    /** Find the suffix of a test file, undefined for a file of no test kind. */
    of(file: string): TestSuffix | undefined {
        return SUFFIXES.find((each) => each.suffix.test(file));
    },
};
