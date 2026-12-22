import { space } from "@destack/account/object";
import { expect, test, refusal } from "@destack/test";
import { principal, relation } from "@destack/access";
import { defineObject, ObjectTypePool, ObjectTypeEntry } from "@destack/object";
import { ObjectStoreDescription } from "@destack/object/client";
import { PackageId } from "@destack/package";
import { Digest, schema } from "@destack/schema";
import { DiscoveryEntry, Discovery } from "./discovery.ts";
import { argument, plural, t } from "@destack/locale";

/** The package declaring every type of the tests. */
const PACKAGE_ID = PackageId.parse("package-01996ab0-0000-7000-8000-0000000000c1");

/** Declare an object type of a name and its identifiers' prefix. */
function declared(name: string, identity = name) {
    return defineObject({
        name,
        plural: `${name}s`,
        title: t`${plural(argument("count"), { one: "record", other: "records" })}`,
        identity,
        scope: space,
        fields: {},
        access: {
            permissions: { read: relation("owner") },
            reserved: ["read"],
            relations: { owner: { subjects: [principal.user] } },
        },
    });
}

/** A listed noun of an object type at an installation of a name. */
function noun(installation: string, name: string, identity = name): DiscoveryEntry {
    // list the type at the installation, among known types alone
    const type = declared(name, identity);
    const entry = ObjectTypeEntry.of(type);
    const implementation = {
        packageId: PACKAGE_ID,
        scope: "space-01996ab0-0000-7000-8000-0000000000c3",
        installation: {
            id: schema
                .identifier("installation")
                .parse("installation-01996ab0-0000-7000-8000-0000000000c2"),
            name: installation,
        },
        build: Digest.parse("a".repeat(64)),
        types: [entry],
    };
    const description = new ObjectStoreDescription(
        { digest: Digest.parse("b".repeat(64)), packages: [implementation] },
        ObjectTypePool.of([type]),
    );

    return new DiscoveryEntry(implementation, "space", entry, async () => description);
}

/** Build a discovery where two installations serve tasks and two serve machines. */
function ambiguousDiscovery(): Discovery {
    return new Discovery(
        [
            noun("space", "installation"),
            noun("account", "machine"),
            noun("work", "task"),
            noun("home", "task"),
            noun("notes", "note"),
            noun("notes", "machine"),
        ],
        new Map(),
        new Map(),
        "store",
    );
}

test("find nouns by word", () => {
    // resolve nouns one installation serves, and qualified nouns
    const discovery = ambiguousDiscovery();
    const resolved = [
        "installations",
        "account:machine",
        "notes:machines",
        "work:tasks",
        "notes",
        "page",
    ].map((word) => {
        const found = discovery.find(word);

        return found === undefined
            ? undefined
            : `${found.qualifier}:${found.name}${found.lists(word) ? " (plural)" : ""}`;
    });
    expect(resolved).toEqual([
        "space:installation (plural)",
        "account:machine",
        "notes:machine (plural)",
        "work:task (plural)",
        "notes:note (plural)",
        undefined,
    ]);
});

test("qualify colliding plurals", () => {
    // list each noun by its plural, qualified where another noun or a root command takes a word of it
    const discovery = ambiguousDiscovery();
    expect([discovery.plurals([]), discovery.plurals(["note"])]).toEqual([
        [
            "installations",
            "account:machines",
            "work:tasks",
            "home:tasks",
            "notes",
            "notes:machines",
        ],
        [
            "installations",
            "account:machines",
            "work:tasks",
            "home:tasks",
            "notes:notes",
            "notes:machines",
        ],
    ]);
});

test("refuse ambiguous nouns", async () => {
    // refuse a singular and a plural, each listing the qualified nouns
    const discovery = ambiguousDiscovery();
    expect([
        await refusal(() => discovery.find("task")),
        await refusal(() => discovery.find("machines")),
    ]).toEqual([
        [
            "BAD_REQUEST",
            "USAGE_INVALID",
            "noun 'task' is invalid: ambiguous, so use one of 'home:task, work:task'",
        ],
        [
            "BAD_REQUEST",
            "USAGE_INVALID",
            "noun 'machines' is invalid: ambiguous, so use one of 'account:machines, notes:machines'",
        ],
    ]);
});

test("find nouns by identifier", () => {
    const discovery = new Discovery(
        [noun("space", "installation"), noun("space", "revision", "installation-revision")],
        new Map(),
        new Map(),
        "store",
    );

    // take the longer prefix before the shorter one
    expect(
        [
            "installation-revision-01996ab0-0000-7000-8000-000000000001",
            "installation-01996ab0-0000-7000-8000-000000000001",
            "task-01996ab0-0000-7000-8000-000000000001",
        ].map((id) => discovery.owner(id)?.name),
    ).toEqual(["revision", "installation", undefined]);
});

test("find identity nouns", async () => {
    const discovery = new Discovery(
        [
            noun("account", "machine"),
            noun("machine", "computer", "machine"),
            noun("work", "task"),
            noun("home", "task"),
        ],
        new Map(),
        new Map(),
        "store",
    );

    // take the machine over the computer, and refuse two types of one name
    expect([discovery.identity("machine")?.qualifier, discovery.identity("note")]).toEqual([
        "account",
        undefined,
    ]);
    expect(await refusal(() => discovery.identity("task"))).toEqual([
        "BAD_REQUEST",
        "USAGE_INVALID",
        "'task' is invalid: several nouns list it as 'work:tasks, home:tasks'",
    ]);
});
