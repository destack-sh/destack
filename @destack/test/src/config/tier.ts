/** A test tier: how a test costs, which sets when it counts as slow and when as hung. */
export type TestTier = keyof typeof TEST_TIERS;

/** The milliseconds after which a tier's test is reported as slow, and fails as hung. */
export const TEST_TIERS = {
    /** One package's nouns in process: tens of milliseconds each, as AGENTS CT40 asks. */
    unit: { slow: 100, hang: 5_000 },
    /** A story across a simulated world, which boots in about a second, on CI about two. */
    scenario: { slow: 5_000, hang: 60_000 },
    /** A measurement, its world's setup included, reported by its own numbers and never as slow. */
    bench: { slow: 600_000, hang: 600_000 },
} as const satisfies Record<string, { readonly slow: number; readonly hang: number }>;
