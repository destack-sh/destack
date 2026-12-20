import { expect, test } from "@destack/test";
import { PackageVersion } from "@destack/package";
import { schema } from "@destack/schema";
import { Installation } from "./installation.ts";
import { installationRevision } from "./revision.ts";

/** The fixture packages' local names, whose positions number their identifiers. */
const NAMES = ["tasks", "contacts", "vault", "search", "notes", "left", "right"];

/** Number a fixture package's identifiers by its local name's position. */
function numbered(name: string): string {
    return `01996ab0-0000-7000-8000-${String(NAMES.indexOf(name) + 1).padStart(12, "0")}`;
}

/** A package at a release, by its local name. */
function version(name: string): PackageVersion {
    return PackageVersion.parse({
        id: `package-${numbered(name)}`,
        name: `@example/${name}`,
        version: "2026.11.0",
    });
}

/** An installation of a package by its local name, chosen at the top or kept as a dependency. */
function installed(name: string, kind: "manual" | "automatic") {
    const id = schema.identifier("installation").parse(`installation-${numbered(name)}`);

    return { id, name, packageId: version(name).id, kind };
}

/** Refuse notes under one condition, as its reason and its wait. */
function refuse(
    condition: "deployed" | "ready",
    status: "true" | "false" | "unknown",
    reason: string,
    state: "enabled" | "suspended" = "enabled",
): [string, number | null] {
    const decided = { status, reason, message: reason, observedGeneration: 1, changedAt: 0 };
    const failure = Installation.unavailable({
        name: "notes",
        status: state,
        generation: 1,
        conditions: { [condition]: decided },
    });

    return [failure.reason, failure.retryAfter ?? null];
}

test("keep required installations", () => {
    // tasks, a root, requires contacts, which requires vault; an old unreached search stays from before
    const tasks = installed("tasks", "manual");
    const contacts = installed("contacts", "automatic");
    const search = installed("search", "automatic");
    const requirements = [
        { by: tasks, package: version("contacts") },
        { by: contacts, package: version("vault") },
    ];

    // resolve from tasks
    const { required, missing, unrequired } = Installation.resolve(
        [tasks, contacts, search],
        requirements,
    );

    // require contacts and through it vault, which the space lacks, and leave search unrequired
    expect({
        required: [...required.keys()],
        missing: missing.map((each) => each.package.name),
        unrequired: unrequired.map((each) => each.name),
    }).toEqual({
        required: [version("contacts").id, version("vault").id],
        missing: ["@example/vault"],
        unrequired: ["search"],
    });
});

test("drop unrooted cycles", () => {
    // a root nobody requires, and two non-roots requiring each other with no root reaching them
    const notes = installed("notes", "manual");
    const left = installed("left", "automatic");
    const right = installed("right", "automatic");
    const requirements = [
        { by: left, package: version("right") },
        { by: right, package: version("left") },
    ];

    // resolve them
    const { unrequired } = Installation.resolve([notes, left, right], requirements);

    // drop both non-roots, as a cycle among them is no root
    expect(unrequired.map((each) => each.name)).toEqual(["left", "right"]);
});

test("refuse an installation by its cause", () => {
    // expect a retry only while it installs or its server restarts
    expect({
        suspended: refuse("deployed", "true", "Synced", "suspended"),
        restarting: refuse("ready", "false", "ServerFailed"),
        failed: refuse("deployed", "false", "BuildFailed"),
        approval: refuse("deployed", "unknown", "AwaitingApproval"),
        channel: refuse("deployed", "unknown", "WaitingForChannel"),
        release: refuse("deployed", "unknown", "WaitingForRelease"),
        settings: refuse("deployed", "unknown", "WaitingForSettings"),
        building: refuse("deployed", "unknown", "WaitingForBuild"),
    }).toEqual({
        suspended: ["INSTALLATION_BLOCKED", null],
        restarting: ["SERVING_UNAVAILABLE", 1000],
        failed: ["INSTALLATION_BLOCKED", null],
        approval: ["PLAN_BLOCKED", null],
        channel: ["RELEASE_UNAVAILABLE", null],
        release: ["RELEASE_UNAVAILABLE", null],
        settings: ["SETTINGS_BLOCKED", null],
        building: ["INSTALLATION_UNAVAILABLE", 1000],
    });
});

test("guard a revision's bindings and blobs to its installation's controllers", () => {
    // guard what the installation itself hides from readers
    const { guards } = installationRevision;
    const controlled = Object.keys(guards).filter((name) => guards[name] === "control");

    expect(controlled.toSorted()).toEqual(["bindings", "declarations", "states"]);
});
