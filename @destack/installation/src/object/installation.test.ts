import { expect, test } from "@destack/test";
import { PackageVersion } from "@destack/package";
import { present, schema } from "@destack/schema";
import { Installation } from "./installation.ts";
import { installationRevision } from "./revision.ts";

/** The fixture packages' local names, whose positions number their identifiers. */
const NAMES = ["tasks", "contacts", "vault", "search", "notes", "left", "right"];

/** Number a fixture package's identifiers by its local name's position. */
function numbered(name: string): string {
    return `01996ab0-0000-7000-8000-${String(NAMES.indexOf(name) + 1).padStart(12, "0")}`;
}

/** A publisher, by the local name of its package. */
function publisher(name: string) {
    return schema.identifier("account").parse(`account-${numbered(name)}`);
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

test("tell a revision nobody approved from one that still deploys", () => {
    // target the second revision while the first runs and an update's plan waits
    const [first, second] = ["left", "right"].map((name) =>
        installationRevision.reference(
            `space-${numbered("tasks")}`,
            schema
                .identifier("installation-revision")
                .parse(`installation-revision-${numbered(name)}`),
        ),
    );
    const target = (reason: string) =>
        Installation.isUnapproved({
            conditions: {
                deployed: {
                    status: "unknown",
                    reason,
                    message: "",
                    observedGeneration: 1,
                    changedAt: 0,
                },
            },
            desired: present(second, "the second revision"),
            deployed: present(first, "the first revision"),
            current: null,
            inputs: null,
            plan: { steps: [] },
        });

    // expect the waits that release 187 wrote alone to stand for a missing approval
    const reasons = ["AwaitingApproval", "PLAN_BLOCKED", "WaitingForMachine", "WaitingForSpace"];
    expect(reasons.map((reason) => target(reason))).toEqual([true, true, false, false]);
});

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
        engine: refuse("deployed", "unknown", "WaitingForEngine"),
        settings: refuse("deployed", "unknown", "WaitingForSettings"),
        building: refuse("deployed", "unknown", "WaitingForBuild"),
        pulling: refuse("deployed", "unknown", "WaitingForImage"),
        replicating: refuse("deployed", "unknown", "WaitingForReplica"),
    }).toEqual({
        suspended: ["INSTALLATION_BLOCKED", null],
        restarting: ["SERVING_UNAVAILABLE", 1000],
        failed: ["INSTALLATION_BLOCKED", null],
        approval: ["PLAN_BLOCKED", null],
        channel: ["RELEASE_UNAVAILABLE", null],
        release: ["RELEASE_UNAVAILABLE", null],
        engine: ["RELEASE_UNAVAILABLE", null],
        settings: ["SETTINGS_BLOCKED", null],
        building: ["INSTALLATION_UNAVAILABLE", 1000],
        pulling: ["INSTALLATION_UNAVAILABLE", 1000],
        replicating: ["INSTALLATION_UNAVAILABLE", 1000],
    });
});

test("guard revision bindings and blobs to controllers", () => {
    // guard the fields the installation hides from readers
    const { guards } = installationRevision;
    const controlled = Object.keys(guards).filter((name) => guards[name] === "control");

    expect(controlled.toSorted()).toEqual(["bindings", "declarations", "states"]);
});

test("trust an app by its publisher", () => {
    // publish from the space's account, an accredited one and another
    const own = publisher("tasks");
    const accredited = new Set([publisher("contacts")]);
    const trusts = ["tasks", "contacts", "vault"].map((name) =>
        Installation.trust(publisher(name), own, accredited),
    );

    expect(trusts).toEqual(["trusted", "trusted", "untrusted"]);
});
