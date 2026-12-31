import { join } from "node:path";
import { TestDatabase } from "@destack/package";
import { Toolchain } from "../toolchain/index.ts";
import { Project } from "./project.ts";
import { packageDigests } from "../workspace/index.ts";
import type { Environment } from "@destack/environment";
import type { TestStore } from "./store.ts";

/** The target work per check or unit runner, in milliseconds. */
const TARGET_FAST_MILLISECONDS = 35_000;

/** The target work per scenario or browser runner, in milliseconds. */
const TARGET_SCENARIO_MILLISECONDS = 35_000;

/** The most check or unit runners a schedule uses. */
const MAX_FAST_RUNNERS = 10;

/** The most independent scenario runners a schedule uses. */
const MAX_SCENARIO_RUNNERS = 20;

/** The most distribution scenario runners a schedule uses. */
const MAX_DISTRIBUTION_RUNNERS = 18;

/** The packages whose scenarios restore the shared test distribution built by `just prebuild`. */
const DISTRIBUTION_PACKAGES: ReadonlySet<string> = new Set([
    "@destack/machine",
    "@destack/cli",
    "@destack/desktop",
]);

/** The most browser runners a schedule uses. */
const MAX_BROWSER_RUNNERS = 8;

/** A test file's duration before any run recorded one: machine's files took a median 1.9 s. */
const ASSUMED_FILE_MILLISECONDS = 2000;

/** A package check's duration before any run recorded one: lint and types take about a minute. */
const ASSUMED_CHECK_MILLISECONDS = 60_000;

/** The infix of test files that run in a browser, as the test plan names them. */
const BROWSER_SUFFIX = ".browser.scenario.";

/** The packages read at once, each digesting its inputs and spawning a git listing. */
const PACKAGE_CONCURRENCY = 8;

/** The most package names shown in a runner's label before summarizing the rest. */
const LABEL_LIMIT = 3;

/** One CI runner checking packages for formatting, lints and types. */
export interface CheckRunner {
    /** The runner's human-readable name, such as `Check: machine, object`. */
    readonly label: string;
    /** How long the checks should take, in milliseconds. */
    readonly milliseconds: number;
    /** The package directories relative to the workspace root. */
    readonly packages: readonly string[];
}

/** One package's tests on a test runner. */
export interface TestWork {
    /** The package's directory relative to the workspace root, such as `@destack/object`. */
    readonly package: string;
    /** The files to run, the longest first when several runners share them; empty runs the tier. */
    readonly files: readonly string[];
}

/** One CI runner testing packages in a single tier: unit, scenario or browser. */
export interface TestRunner {
    /** The runner's human-readable name, such as `Unit: db, sync` or `Scenario: machine`. */
    readonly label: string;
    /** How long the tests should take, in milliseconds. */
    readonly milliseconds: number;
    /** The databases its packages need, so the runner starts their servers. */
    readonly databases: readonly TestDatabase[];
    /** The packages to test. */
    readonly work: readonly TestWork[];
}

/** One package's weighted work in a test tier before packing. */
interface TierItem {
    /** The package's directory relative to the workspace root. */
    readonly package: string;
    /** Explicit files when sharding or splitting browser scenarios; empty runs the tier. */
    readonly files: readonly string[];
    /** The expected duration in milliseconds. */
    readonly weight: number;
    /** The databases its files run against. */
    readonly databases: readonly TestDatabase[];
    /** The shard label when one package splits across runners, such as `1/4`. */
    readonly shard?: string;
}

/** The CI runners for packages, grouped by tier and packed at package granularity. */
export class Schedule {
    /** The runners checking formatting, lints and types. */
    readonly check: readonly CheckRunner[];
    /** The runners running unit tests. */
    readonly unit: readonly TestRunner[];
    /** The runners running independent non-browser scenario tests. */
    readonly scenario: readonly TestRunner[];
    /** The runners running distribution-backed scenario tests (`machine`, `cli`, `desktop`). */
    readonly distribution: readonly TestRunner[];
    /** The runners running browser scenario tests. */
    readonly browser: readonly TestRunner[];

    /** Create the tiered schedule. */
    constructor(runners: {
        readonly check: readonly CheckRunner[];
        readonly unit: readonly TestRunner[];
        readonly scenario: readonly TestRunner[];
        readonly distribution: readonly TestRunner[];
        readonly browser: readonly TestRunner[];
    }) {
        // store the runners for each tier
        this.check = runners.check;
        this.unit = runners.unit;
        this.scenario = runners.scenario;
        this.distribution = runners.distribution;
        this.browser = runners.browser;
    }

    /** Schedule every package across check, unit, scenario and browser runners. */
    static async of(
        root: string,
        packages: readonly string[],
        store: TestStore,
        environment: Environment<"files" | "process" | "host">,
    ): Promise<Schedule> {
        // compute content-addressed input digests when a shared bucket is active
        const digests =
            store.bucket === undefined
                ? new Map<string, string>()
                : await packageDigests(root, packages, environment);

        // read each package's test plan, last recorded durations and cached outcomes
        const { TestPlan } = await import("@destack/test/plan");
        const read = await eachLimited(packages, PACKAGE_CONCURRENCY, async (name) => {
            // list the package's unit, scenario and browser files alongside their databases
            const project = await Project.open(
                join(root, name),
                environment,
                Toolchain.workspace(),
            );
            const planned = await TestPlan.of(project.directory, environment.files, "dom");
            const {
                files: durations,
                check,
                setup,
                outcome,
            } = await store.read(name, digests.get(name));
            const pending = (files: readonly string[]) =>
                files.filter((file) => !outcome.files.has(file));
            const unitFiles = pending(project.files(planned, { tiers: ["unit"] }));
            const allScenarioFiles = pending(project.files(planned, { tiers: ["scenario"] }));
            const browserFiles = allScenarioFiles.filter((file) => file.includes(BROWSER_SUFFIX));
            const scenarioFiles = allScenarioFiles.filter((file) => !file.includes(BROWSER_SUFFIX));
            const byDatabase = TestDatabase.options.map(
                (database) => [database, new Set(project.files(planned, { database }))] as const,
            );
            const databasesOf = (files: readonly string[]): TestDatabase[] =>
                byDatabase
                    .filter(([, matched]) => files.some((file) => matched.has(file)))
                    .map(([database]) => database);

            return {
                name,
                checkOutcome: outcome.check,
                unitFiles,
                scenarioFiles,
                browserFiles,
                unitDatabases: databasesOf(unitFiles),
                databasesOf,
                durations,
                check,
                setup: setup ?? 0,
            };
        });

        // weigh the files and checks of packages without a record by the median of the others
        const fileMedian =
            median(read.flatMap(({ durations }) => [...durations.values()])) ??
            ASSUMED_FILE_MILLISECONDS;
        const checkMedian =
            median(read.flatMap(({ check }) => (check === undefined ? [] : [check]))) ??
            ASSUMED_CHECK_MILLISECONDS;
        const weighFiles = (
            files: readonly string[],
            durations: ReadonlyMap<string, number>,
        ): number => sum(files.map(weigherOf(durations, fileMedian)));

        // pack package checks onto fast runners, skipping packages whose check already succeeded
        const checkItems = read
            .filter((entry) => entry.checkOutcome !== "pass")
            .map((entry) => ({
                package: entry.name,
                weight: entry.check ?? checkMedian,
            }));
        const check = packChecks(checkItems);

        // pack unit, non-browser scenario, and browser scenario packages onto their own runners
        const unitTotal = sum(
            read
                .filter((entry) => entry.unitFiles.length > 0)
                .map((entry) => weighFiles(entry.unitFiles, entry.durations)),
        );
        const unitTarget = Math.max(
            TARGET_FAST_MILLISECONDS * 2,
            Math.ceil(unitTotal / MAX_FAST_RUNNERS),
        );
        const unitItems: TierItem[] = read
            .filter((entry) => entry.unitFiles.length > 0)
            .flatMap((entry) =>
                entry.durations.size === 0
                    ? [
                          {
                              package: entry.name,
                              files: [],
                              weight: weighFiles(entry.unitFiles, entry.durations),
                              databases: entry.unitDatabases,
                          },
                      ]
                    : splitItems(
                          {
                              name: entry.name,
                              durations: entry.durations,
                              setup: 0,
                              databasesOf: () => entry.unitDatabases,
                          },
                          entry.unitFiles,
                          fileMedian,
                          unitTarget,
                          MAX_FAST_RUNNERS,
                          false,
                      ),
            );
        // pack independent and distribution-backed scenarios separately so only dependents wait on build
        const independentEntries = read.filter(
            (entry) => entry.scenarioFiles.length > 0 && !DISTRIBUTION_PACKAGES.has(entry.name),
        );
        const scenarioItems = splitTier(
            independentEntries.map((entry) => ({
                name: entry.name,
                files: entry.scenarioFiles,
                durations: entry.durations,
                setup: entry.setup,
                databasesOf: entry.databasesOf,
                isFilesForced: entry.browserFiles.length > 0,
            })),
            fileMedian,
            TARGET_SCENARIO_MILLISECONDS,
            MAX_SCENARIO_RUNNERS,
        );
        const distributionEntries = read.filter(
            (entry) => entry.scenarioFiles.length > 0 && DISTRIBUTION_PACKAGES.has(entry.name),
        );
        const distributionItems = splitTier(
            distributionEntries.map((entry) => ({
                name: entry.name,
                files: entry.scenarioFiles,
                durations: entry.durations,
                setup: entry.setup,
                databasesOf: entry.databasesOf,
                isFilesForced: entry.browserFiles.length > 0,
            })),
            fileMedian,
            TARGET_SCENARIO_MILLISECONDS,
            MAX_DISTRIBUTION_RUNNERS,
        );
        const browserEntries = read.filter((entry) => entry.browserFiles.length > 0);
        const browserItems = splitTier(
            browserEntries.map((entry) => ({
                name: entry.name,
                files: entry.browserFiles,
                durations: entry.durations,
                setup: entry.setup,
                databasesOf: entry.databasesOf,
                isFilesForced: true,
            })),
            fileMedian,
            TARGET_SCENARIO_MILLISECONDS,
            MAX_BROWSER_RUNNERS,
        );

        return new Schedule({
            check,
            unit: packTests("test.unit", unitItems, TARGET_FAST_MILLISECONDS, MAX_FAST_RUNNERS),
            scenario: packTests(
                "test.scenario",
                scenarioItems,
                TARGET_SCENARIO_MILLISECONDS,
                MAX_SCENARIO_RUNNERS,
            ),
            distribution: packTests(
                "test.scenario",
                distributionItems,
                TARGET_SCENARIO_MILLISECONDS,
                MAX_DISTRIBUTION_RUNNERS,
            ),
            browser: packTests(
                "test.browser",
                browserItems,
                TARGET_SCENARIO_MILLISECONDS,
                MAX_BROWSER_RUNNERS,
            ),
        });
    }
}

/** Pack package checks onto bounded runners. */
function packChecks(
    items: readonly { readonly package: string; readonly weight: number }[],
): CheckRunner[] {
    if (items.length === 0) {
        return [];
    }
    const count = runnerCount(
        sum(items.map((item) => item.weight)),
        items.length,
        TARGET_FAST_MILLISECONDS,
        MAX_FAST_RUNNERS,
    );

    return pack(items, count, (item) => item.weight)
        .filter((bin) => bin.items.length > 0)
        .map((bin) => {
            const packages = bin.items.map((item) => item.package).toSorted();

            return {
                label: labelOf("check", packages),
                milliseconds: Math.round(bin.weight),
                packages,
            };
        });
}

/** Pack package test items onto bounded runners for one tier. */
function packTests(
    prefix: string,
    items: readonly TierItem[],
    target: number,
    limit: number,
): TestRunner[] {
    if (items.length === 0) {
        return [];
    }
    const count = runnerCount(sum(items.map((item) => item.weight)), items.length, target, limit);

    return pack(items, count, (item) => item.weight)
        .filter((bin) => bin.items.length > 0)
        .map((bin) => {
            // sort each runner's packages and collect their required databases
            const sorted = bin.items.toSorted((left, right) =>
                left.package.localeCompare(right.package),
            );
            const used = new Set(sorted.flatMap((item) => item.databases));
            const databases = TestDatabase.options.filter((database) => used.has(database));

            // merge shards of the same package on one runner so vitest starts once per package
            const merged = new Map<string, string[]>();
            for (const item of sorted) {
                const existing = merged.get(item.package);
                if (existing === undefined) {
                    merged.set(item.package, [...item.files]);
                } else {
                    existing.push(...item.files);
                }
            }
            const work = [...merged].map(([name, files]) => ({ package: name, files }));

            return {
                label: labelOf(
                    prefix,
                    sorted.map((item) =>
                        item.shard === undefined ? item.package : `${item.package} ${item.shard}`,
                    ),
                ),
                milliseconds: Math.round(bin.weight),
                databases,
                work,
            };
        });
}

/** Split a tier's packages into shards fitting within the runner ceiling when possible. */
function splitTier(
    entries: readonly {
        readonly name: string;
        readonly files: readonly string[];
        readonly durations: ReadonlyMap<string, number>;
        readonly setup: number;
        readonly databasesOf: (files: readonly string[]) => TestDatabase[];
        readonly isFilesForced: boolean;
    }[],
    fileMedian: number,
    target: number,
    limit: number,
): TierItem[] {
    // compute each package's initial shard count against the tier's effective target
    const weighted = entries.map((entry) => {
        const weightOf = weigherOf(entry.durations, fileMedian);
        const total = sum(entry.files.map(weightOf));

        return { entry, weightOf, total };
    });
    const tierTotal = sum(weighted.map(({ entry, total }) => entry.setup + total));
    const effectiveTarget = Math.max(target, Math.ceil(tierTotal / limit));
    const counts = weighted.map(({ entry, total }) =>
        entry.files.length > 1 && total > effectiveTarget
            ? Math.min(entry.files.length, limit, Math.ceil(total / effectiveTarget))
            : 1,
    );

    // count the runners needed by sharded packages plus the bin-packed unsharded packages
    const neededRunners = () => {
        // sum dedicated shards and pool unsharded package weights
        let sharded = 0;
        let unshardedCount = 0;
        let unshardedWeight = 0;
        for (let index = 0; index < counts.length; index++) {
            const count = counts[index] ?? 1;
            const item = weighted[index];
            if (item === undefined) {
                continue;
            }

            // reserve one runner per shard for sharded packages
            if (count > 1) {
                sharded += count;
            }
            // pool single-shard packages for bin-packing
            else {
                unshardedCount += 1;
                unshardedWeight += item.entry.setup + item.total;
            }
        }
        const unsharded =
            unshardedCount === 0
                ? 0
                : runnerCount(unshardedWeight, unshardedCount, effectiveTarget, limit);

        return sharded + unsharded;
    };

    // trim ceil overshoot from the package whose per-shard weight stays smallest so shards do not double-stack
    while (neededRunners() > limit) {
        // find the sharded package with the smallest resulting per-shard weight
        let best = -1;
        let bestWeight = Infinity;
        for (let index = 0; index < counts.length; index++) {
            const count = counts[index] ?? 1;
            if (count <= 1) {
                continue;
            }
            const item = weighted[index];
            if (item === undefined) {
                continue;
            }
            const nextWeight = item.entry.setup + item.total / (count - 1);
            if (nextWeight < bestWeight) {
                bestWeight = nextWeight;
                best = index;
            }
        }
        if (best < 0) {
            break;
        }
        counts[best] = (counts[best] ?? 1) - 1;
    }

    // pack each package's files across its allocated shard count
    return weighted.flatMap(({ entry, weightOf, total }, index) => {
        // keep single-shard packages unsplit, else balance files across the allocated shards
        const shards = counts[index] ?? 1;
        if (shards === 1) {
            return [
                {
                    package: entry.name,
                    files: entry.isFilesForced ? entry.files : [],
                    weight: entry.setup + total,
                    databases: entry.databasesOf(entry.files),
                },
            ];
        }
        const packed = pack(entry.files, shards, weightOf).filter((bin) => bin.items.length > 0);

        return packed.map((bin, shardIndex) => ({
            package: entry.name,
            files: bin.items,
            weight: entry.setup + bin.weight,
            databases: entry.databasesOf(bin.items),
            shard: `${shardIndex + 1}/${packed.length}`,
        }));
    });
}

/** Split a heavy package's files across multiple tier items when they exceed the target. */
function splitItems(
    entry: {
        readonly name: string;
        readonly durations: ReadonlyMap<string, number>;
        readonly setup: number;
        readonly databasesOf: (files: readonly string[]) => TestDatabase[];
    },
    files: readonly string[],
    fileMedian: number,
    target: number,
    limit: number,
    forceFiles: boolean,
): TierItem[] {
    // keep small or single-file packages as one item
    const weightOf = weigherOf(entry.durations, fileMedian);
    const total = sum(files.map(weightOf));
    const shards =
        files.length > 1 && total > target
            ? Math.min(files.length, limit, Math.ceil(total / target))
            : 1;
    if (shards === 1) {
        return [
            {
                package: entry.name,
                files: forceFiles ? files : [],
                weight: entry.setup + total,
                databases: entry.databasesOf(files),
            },
        ];
    }

    // pack the package's files across balanced shards, heaviest first
    const packed = pack(files, shards, weightOf).filter((bin) => bin.items.length > 0);

    return packed.map((bin, index) => ({
        package: entry.name,
        files: bin.items,
        weight: entry.setup + bin.weight,
        databases: entry.databasesOf(bin.items),
        shard: `${index + 1}/${packed.length}`,
    }));
}

/** Format a concise runner label from its tier prefix and package list. */
function labelOf(prefix: string, packages: readonly string[]): string {
    // strip the workspace scope prefix and summarize past the label limit
    const names = packages.map((name) => name.replace(/^@(destack|platform)\//u, ""));
    const shown = names.slice(0, LABEL_LIMIT).join(", ");
    const extra = names.length > LABEL_LIMIT ? ` +${names.length - LABEL_LIMIT}` : "";

    return `${prefix}: ${shown}${extra}`;
}

/** Pick how many runners a tier needs, bounded by its item count and ceiling. */
function runnerCount(total: number, items: number, target: number, limit: number): number {
    return Math.min(limit, items, Math.max(1, Math.ceil(total / target)));
}

/** Pack items onto a number of bins, heaviest first onto the lightest bin. */
function pack<Packed>(
    items: readonly Packed[],
    count: number,
    weigh: (item: Packed) => number,
): { items: Packed[]; weight: number }[] {
    // start with empty bins
    const bins = Array.from({ length: count }, (): { items: Packed[]; weight: number } => ({
        items: [],
        weight: 0,
    }));

    // place each item, heaviest first, on the lightest bin
    for (const item of items.toSorted((left, right) => weigh(right) - weigh(left))) {
        const lightest = bins.reduce((least, bin) => (bin.weight < least.weight ? bin : least));
        lightest.items.push(item);
        lightest.weight += weigh(item);
    }

    return bins;
}

/**
 * Weigh a package's files by their recorded durations.
 *
 * A file without a record weighs as much as the longest one, as it may be new, failed or stopped.
 * A lower weight would put a stopped file on a full runner, which stops it again.
 */
function weigherOf(
    durations: ReadonlyMap<string, number>,
    fileMedian: number,
): (file: string) => number {
    const longest = durations.size === 0 ? fileMedian : Math.max(...durations.values());

    return (file) => durations.get(file) ?? longest;
}

/** Read the median of values, absent for none. */
function median(values: readonly number[]): number | undefined {
    const sorted = values.toSorted((left, right) => left - right);

    return sorted[Math.floor(sorted.length / 2)];
}

/** Add values. */
function sum(values: readonly number[]): number {
    return values.reduce((total, value) => total + value, 0);
}

/** Map items through an action, at most a number at once, keeping their order. */
async function eachLimited<Input, Result>(
    items: readonly Input[],
    limit: number,
    action: (item: Input) => Promise<Result>,
): Promise<Result[]> {
    // take the next item until none remain, in each of the concurrent loops
    const results: Result[] = [];
    const queue = [...items.entries()].toReversed();
    const work = async () => {
        for (let entry = queue.pop(); entry !== undefined; entry = queue.pop()) {
            const [index, item] = entry;
            results[index] = await action(item);
        }
    };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, work));

    return results;
}
