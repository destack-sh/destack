import { Expression } from "@destack/db";
import { expect, test } from "@destack/test";
import { PackageVersion } from "@destack/package";
import { present, schema } from "@destack/schema";
import { Installation, installation } from "./installation.ts";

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

test("trust stored Home and distribution installations alone", () => {
    // convert rows stored before trust: Home on a channel, then each source kind of another app
    const trust = present(installation.lifecycle.convert[2]?.["trust"], "the trust conversion");
    const kinds = ["distribution", "channel", "release", "build", "checkout"];
    const rows = [
        { name: "home", source: { kind: "channel" } },
        ...kinds.map((kind) => ({ name: "notes", source: { kind } })),
    ];
    const converted = rows.map((row) => Expression.evaluate(trust, row));

    // trust Home and what the machine ships, and isolate the rest
    expect(converted).toEqual([
        "trusted",
        "trusted",
        "untrusted",
        "untrusted",
        "untrusted",
        "untrusted",
    ]);
});

test("start Home and the distribution trusted", () => {
    // read the starting trust of Home on a channel, a shipped app and a released app
    const started = [
        { name: "home", source: { kind: "channel", channel: "latest" } },
        { name: "notes", source: { kind: "distribution" } },
        { name: "notes", source: { kind: "release", version: "2026.12.0" } },
    ] as const;

    // trust Home and what the machine ships, isolating the released app
    expect(started.map((each) => Installation.startingTrust(each))).toEqual([
        "trusted",
        "trusted",
        "untrusted",
    ]);
});
