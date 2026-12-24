import { testHost } from "../host/host.ts";
import { testSimulation } from "../world/world.ts";
import { expect, test } from "../runner/bun.ts";
import { defineConfiguration } from "./config.ts";
import { Resolver } from "@destack/package/resolver";
import { TIERS_VARIABLE } from "./variable.ts";

/** The modules every project leaves to Bun: those in the pinned cache directory. */
const SERVER = { deps: { external: [/\/cache\//u] } };

/** The setup each worker runs first. */
const SETUP = [new URL("../setup/abort.ts", import.meta.url).pathname];

/** The options a unit project takes from its tier. */
const UNIT = {
    testTimeout: 5000,
    hookTimeout: 5000,
    setupFiles: SETUP,
    slowTestThreshold: 100,
    expect: { poll: { interval: 5, timeout: 5000 } },
};

/** The options a scenario project takes from its tier. */
const SCENARIO = {
    testTimeout: 60_000,
    hookTimeout: 60_000,
    setupFiles: SETUP,
    slowTestThreshold: 5000,
    expect: { poll: { interval: 5, timeout: 60_000 } },
};

/** Run a world with a pinned cache directory and source version, as the configuration reads. */
function cachedSimulation(variables: Readonly<Record<string, string>> = {}) {
    const host = testHost();

    return testSimulation({
        process: {
            arguments: [],
            variables: {
                XDG_CACHE_HOME: "/cache",
                DESTACK_VERSION: import.meta.destack.package.version,
                ...variables,
            },
            workingDirectory: "/",
            id: 1,
            userId: host.process.userId,
            executable: host.process.executable,
            script: host.process.script,
            runtime: host.process.runtime,
        },
    });
}

test("run projects per target", async () => {
    await using simulation = cachedSimulation();

    // declare a root matrix, a project with targets and a colored label, and one extending the root
    const configuration = defineConfiguration(
        {
            targets: { database: ["sqlite", "postgresql"] },
            test: {
                globalSetup: ["setup.ts"],
                projects: [
                    {
                        extends: false,
                        tier: "unit",
                        targets: { database: ["sqlite"], runtime: ["bun", "node"] },
                        test: { name: { label: "unit", color: "green" }, include: ["src/**"] },
                    },
                    { extends: true, tier: "scenario", test: { name: "simulation" } },
                ],
            },
        },
        simulation.environment("test"),
        new Resolver(simulation.environment("test").files, {
            source: import.meta.destack.package.version,
        }),
    );

    // expect one project per combination with its values, and the root's setup in extending ones
    const watchdog = [expect.objectContaining({ name: "destack-watchdog" })];
    expect(configuration.test?.projects).toEqual([
        {
            extends: false,
            plugins: watchdog,
            test: {
                name: { label: "unit:sqlite,bun", color: "green" },
                include: ["src/**"],
                ...UNIT,
                provide: { tier: "unit", targets: { database: "sqlite", runtime: "bun" } },
                server: SERVER,
            },
        },
        {
            extends: false,
            plugins: watchdog,
            test: {
                name: { label: "unit:sqlite,node", color: "green" },
                include: ["src/**"],
                ...UNIT,
                provide: { tier: "unit", targets: { database: "sqlite", runtime: "node" } },
                server: SERVER,
            },
        },
        {
            extends: true,
            test: {
                globalSetup: ["setup.ts"],
                ...SCENARIO,
                name: "simulation:sqlite",
                provide: { tier: "scenario", targets: { database: "sqlite" } },
                server: SERVER,
            },
        },
        {
            extends: true,
            test: {
                globalSetup: ["setup.ts"],
                ...SCENARIO,
                name: "simulation:postgresql",
                provide: { tier: "scenario", targets: { database: "postgresql" } },
                server: SERVER,
            },
        },
    ]);
});

test("run configurations per target", async () => {
    await using simulation = cachedSimulation();

    // declare a matrix and a setup on the root alone
    const configuration = defineConfiguration(
        {
            tier: "unit",
            targets: { database: ["sqlite", "postgresql"] },
            test: { globalSetup: ["setup.ts"], include: ["tests/**"] },
        },
        simulation.environment("test"),
        new Resolver(simulation.environment("test").files, {
            source: import.meta.destack.package.version,
        }),
    );

    // expect the root's options as they are, and one extending project per value with the setup
    expect([
        configuration.test?.include,
        configuration.test?.globalSetup,
        configuration.test?.projects,
    ]).toEqual([
        ["tests/**"],
        undefined,
        [
            {
                extends: true,
                test: {
                    globalSetup: ["setup.ts"],
                    ...UNIT,
                    name: "sqlite",
                    provide: { tier: "unit", targets: { database: "sqlite" } },
                    server: SERVER,
                },
            },
            {
                extends: true,
                test: {
                    globalSetup: ["setup.ts"],
                    ...UNIT,
                    name: "postgresql",
                    provide: { tier: "unit", targets: { database: "postgresql" } },
                    server: SERVER,
                },
            },
        ],
    ]);
});

/** Read what a configuration runs: its projects and its exclusion. */
function excluded(configuration: ReturnType<typeof defineConfiguration>) {
    return {
        projects: configuration.test?.projects,
        exclude: configuration.test?.exclude,
        passWithNoTests: configuration.test?.passWithNoTests,
    };
}

test("run listed tiers only", async () => {
    await using simulation = cachedSimulation({ [TIERS_VARIABLE]: "unit" });
    const environment = simulation.environment("test");

    // declare a unit and a scenario project, and configurations in the scenario tier alone, with targets and without
    const projects = defineConfiguration(
        {
            test: {
                projects: [
                    { extends: true, tier: "unit", test: { name: "unit" } },
                    { extends: true, tier: "scenario", test: { name: "scenario" } },
                ],
            },
        },
        environment,
        new Resolver(environment.files, { source: import.meta.destack.package.version }),
    );
    const scenario = defineConfiguration(
        { tier: "scenario" },
        environment,
        new Resolver(environment.files, { source: import.meta.destack.package.version }),
    );
    const targeted = defineConfiguration(
        { tier: "scenario", targets: { database: ["sqlite"] } },
        environment,
        new Resolver(environment.files, { source: import.meta.destack.package.version }),
    );
    const outside = defineConfiguration(
        { test: { projects: [{ extends: true, tier: "scenario", test: { name: "scenario" } }] } },
        environment,
        new Resolver(environment.files, { source: import.meta.destack.package.version }),
    );

    // keep the unit project, and run nothing of the scenario configuration or the outside projects
    expect({
        projects: projects.test?.projects?.map((project) =>
            typeof project === "object" && "test" in project ? project.test?.name : project,
        ),
        scenario: excluded(scenario),
        targeted: excluded(targeted),
        outside: excluded(outside),
    }).toEqual({
        projects: ["unit"],
        scenario: { projects: undefined, exclude: ["**"], passWithNoTests: true },
        targeted: { projects: undefined, exclude: ["**"], passWithNoTests: true },
        outside: { projects: undefined, exclude: ["**"], passWithNoTests: true },
    });
});

test("attach the root watchdog plugin to non-extending child projects", async () => {
    await using simulation = cachedSimulation({});
    const environment = simulation.environment("test");
    const resolver = new Resolver(environment.files, {
        source: import.meta.destack.package.version,
    });

    // define a nested child configuration (as @destack/view does) inside a root configuration
    const child = defineConfiguration(
        { tier: "unit", test: { name: "unit:server" } },
        environment,
        resolver,
    );
    const root = defineConfiguration(
        {
            test: {
                projects: [{ extends: false, tier: "unit", ...child }],
            },
        },
        environment,
        resolver,
    );

    // verify the child project replaced its orphaned watchdog plugin with the root's
    const [project] = root.test?.projects ?? [];
    const childPlugins =
        typeof project === "object" && project !== null && "plugins" in project
            ? [project.plugins ?? []].flat()
            : [];
    const watchdogPlugins = childPlugins.filter(
        (plugin) =>
            typeof plugin === "object" &&
            plugin !== null &&
            "name" in plugin &&
            plugin.name === "destack-watchdog",
    );
    const rootWatchdog = [root.plugins ?? []]
        .flat()
        .find(
            (plugin) =>
                typeof plugin === "object" &&
                plugin !== null &&
                "name" in plugin &&
                plugin.name === "destack-watchdog",
        );

    expect(watchdogPlugins).toHaveLength(1);
    expect(watchdogPlugins[0]).not.toBe(
        [child.plugins ?? []]
            .flat()
            .find(
                (plugin) =>
                    typeof plugin === "object" &&
                    plugin !== null &&
                    "name" in plugin &&
                    plugin.name === "destack-watchdog",
            ),
    );
    expect(rootWatchdog).toBeDefined();
});
