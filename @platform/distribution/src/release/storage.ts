import { join } from "node:path";
import { LocalBuildStore } from "@destack/build/store";
import { CatalogueStorage } from "@destack/bucket/catalogue";
import { type Database, DatabaseDescription } from "@destack/db";
import { compareDatabase, describeDatabase } from "@destack/db/inspect";
import type { Environment, HostCapability } from "@destack/environment";
import { SpaceDatabase } from "@destack/machine";
import { Computer } from "@destack/machine/computer";
import type { Package } from "@destack/object";
import { PackageDefinition, PackageVersion } from "@destack/package";
import { Resolver } from "@destack/package/resolver";
import { Plan, type ReleaseEntry } from "@destack/resource";
import { present, schema } from "@destack/schema";
import { Universe } from "@destack/universe";
import { PlatformBuild } from "../build/build.ts";
import { CHECKOUT } from "../distribution/checkout.ts";
import { read, run } from "../distribution/command.ts";
import { readCommit } from "../distribution/distribution.ts";
import { print } from "../distribution/output.ts";
import { readPreviousTag } from "./record.ts";

/** The directory of the release commands in a checkout. */
const DISTRIBUTION_DIRECTORY = "@platform/distribution";

/** The directory of the development commands in a checkout. */
const CLI_DIRECTORY = "@destack/cli";

/** The test starting on a stored space, in the directory of the release commands. */
const START_TEST = "src/release/start.scenario.test.ts";

/** The variable of the start test with the stored space's directory. */
const SPACE_VARIABLE = "DESTACK_RELEASE_SPACE";

/** The module of a member declaring its object package. */
const PACKAGE_MODULE = "src/package.ts";

/** What the programs of a checkout store. */
const StorageDescription = schema.object({
    /** The package describing it, at the checkout's version. */
    package: PackageVersion,
    /** The programs' databases, each with its tables. */
    databases: schema.array(DatabaseDescription),
});

/** What the programs of a checkout store. */
type StorageDescription = schema.Infer<typeof StorageDescription>;

/** Print what this checkout's programs store, as JSON. */
export async function printStorage(environment: Environment<HostCapability>): Promise<void> {
    print(JSON.stringify(await describeStorage(environment)), environment);
}

/** Refuse a checkout that cannot start on what the last release stored. */
export async function compareStorage(environment: Environment<HostCapability>): Promise<void> {
    // find the last release before this commit
    const commit = await readCommit(CHECKOUT, environment);
    const tag = await readPreviousTag(commit, environment);
    if (tag === undefined) {
        throw new Error("comparing the storage requires the last release's tag");
    }

    // let the last release describe what it stores, and store a space
    const { files } = environment;
    const directory = await files.makeTemporaryDirectory("destack-storage-");
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(() => files.remove(directory, { recursive: true, force: true }));
    const stored = join(directory, "space");
    const earlier = await readRelease(tag, directory, stored, environment);

    // plan every kept database's changes
    const later = await describeStorage(environment);
    const plan = Plan.join(
        earlier.databases.flatMap((before) => {
            const after = later.databases.find((database) => database.name === before.name);

            return after === undefined
                ? []
                : [() => compareDatabase(entryOf(before, earlier), entryOf(after, later))];
        }),
    );

    // list the changes
    for (const { risk, target, detail } of plan.steps) {
        print(`${risk} ${target}: ${detail}`, environment);
    }
    print(`compared the storage with ${tag}: ${plan.steps.length} changes`, environment);

    // start this checkout on the space
    await startSpace(CHECKOUT, stored, environment);
}

/** Describe what a release's programs store, and store a space with them. */
async function readRelease(
    tag: string,
    directory: string,
    stored: string,
    environment: Environment<HostCapability>,
): Promise<StorageDescription> {
    // check the release out below the directory, removed after
    const worktree = join(directory, "release");
    await run("git", ["worktree", "add", "--detach", worktree, tag], environment, CHECKOUT);
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(() =>
        run("git", ["worktree", "remove", "--force", worktree], environment, CHECKOUT),
    );

    // describe its storage with its own code
    await run("bun", ["install", "--frozen-lockfile"], environment, worktree);
    const words = ["run", "src/main.ts", "release", "storage"];
    const described = await read("bun", words, environment, join(worktree, DISTRIBUTION_DIRECTORY));

    // store the space with its own code
    await environment.files.mkdir(stored, { recursive: true });
    await startSpace(worktree, stored, environment);

    return StorageDescription.parse(JSON.parse(described));
}

/** Start a checkout on the space in a directory, storing it first where it has none. */
async function startSpace(
    checkout: string,
    directory: string,
    environment: Environment<HostCapability>,
): Promise<void> {
    const words = ["run", "dev", "test", join(checkout, DISTRIBUTION_DIRECTORY), START_TEST];
    await run("bun", words, environment, join(checkout, CLI_DIRECTORY), {
        [SPACE_VARIABLE]: directory,
    });
}

/** Describe what this checkout's programs store. */
async function describeStorage(
    environment: Environment<HostCapability>,
): Promise<StorageDescription> {
    // store every package's objects in a space, beside the other programs' databases
    const packages = await readPackages(environment);
    const databases: readonly Database[] = [
        Universe.database,
        Computer.database,
        LocalBuildStore.database,
        CatalogueStorage.database,
        SpaceDatabase.main({ packages }),
    ];

    return {
        package: PackageVersion.parse(import.meta.destack.package),
        databases: databases.map((database) => describeDatabase(database)),
    };
}

/** Read the object packages this checkout releases. */
async function readPackages({ files }: Environment<HostCapability>): Promise<Package[]> {
    // import the package module of each released member that has one
    const members = present(await Resolver.members(CHECKOUT, files), "the checkout's workspace");
    const packages: Package[] = [];
    for (const directory of members.values()) {
        const module = join(directory, PACKAGE_MODULE);
        if (!(await files.exists(module)) || !(await PlatformBuild.isOpen(directory, files))) {
            continue;
        }

        // leave out a template, which no space stores
        const path = join(directory, "destack.json");
        const { template } = PackageDefinition.read(await files.readTextFile(path), path);
        if (template === undefined) {
            const imported: unknown = await import(module);
            if (!isPackageModule(imported)) {
                throw new Error(`'${module}' is invalid: its default export is no package`);
            }
            packages.push(imported.default);
        }
    }

    return packages;
}

/** Decide whether an imported module exports an object package as its default. */
function isPackageModule(imported: unknown): imported is { readonly default: Package } {
    const { default: declared } = schema.looseObject({ default: schema.unknown() }).parse(imported);

    return typeof declared === "object" && declared !== null && "objects" in declared;
}

/** Read a database as a release's entry of its declaration. */
function entryOf(database: DatabaseDescription, release: StorageDescription): ReleaseEntry {
    return { description: database, symbol: { package: release.package } };
}
