import { space } from "@destack/account/object";
import { principal, relation } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { defineObject, numbered, ObjectTypeEntry, ObjectTypePool } from "@destack/object";
import { ObjectStoreDescription } from "@destack/object/client";
import { PackageId } from "@destack/package";
import { Digest, schema } from "@destack/schema";
import { expect, refusal, test } from "@destack/test";
import { DiscoveryEntry } from "./discovery.ts";
import { DiscoveryType } from "./type.ts";

/** The package declaring every type of the tests. */
const PACKAGE_ID = PackageId.parse("package-01996ab0-0000-7000-8000-0000000000c1");

/** A task type whose objects read as TASK-1, TASK-2 and on. */
const task = defineObject({
    name: "task",
    plural: "tasks",
    title: t`${plural(argument("count"), { one: "task", other: "tasks" })}`,
    identity: "task",
    scope: space,
    fields: {},
    traits: [numbered({ defaultKey: "TASK", identifier: "live" })],
    access: {
        permissions: { read: relation("owner") },
        relations: { owner: { subjects: [principal.user] } },
    },
});

/** Open a type as the command line lists it at one installation. */
function opened(): DiscoveryType {
    // list the type at an installation among known types alone
    const entry = ObjectTypeEntry.of(task);
    const implementation = {
        packageId: PACKAGE_ID,
        scope: "space-01996ab0-0000-7000-8000-0000000000c3",
        installation: {
            id: schema
                .identifier("installation")
                .parse("installation-01996ab0-0000-7000-8000-0000000000c2"),
            name: "tasks",
        },
        build: Digest.parse("a".repeat(64)),
        types: [entry],
    };
    const description = new ObjectStoreDescription(
        { digest: Digest.parse("b".repeat(64)), packages: [implementation] },
        ObjectTypePool.of([task]),
    );

    return new DiscoveryType(
        new DiscoveryEntry(implementation, "space", entry, description),
        task,
        [],
    );
}

test("find an object by its live identifier", async () => {
    // address a task by its identifier, its live identifier, and a word that is neither
    const type = opened();

    expect([
        await refusal(() => type.requireFindable("task-01996ab0-0000-7000-8000-000000000001")),
        await refusal(() => type.requireFindable("TASK-1")),
        await refusal(() => type.requireFindable("list")),
    ]).toEqual([
        "done",
        "done",
        [
            "BAD_REQUEST",
            "USAGE_INVALID",
            "identifier 'list' is invalid: missing key, so give an identifier, or list them with 'tasks'",
        ],
    ]);
});
