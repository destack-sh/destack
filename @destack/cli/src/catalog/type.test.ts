import { Pipe } from "@destack/environment";
import { space } from "@destack/account/object";
import { principal, relation } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import {
    defineObject,
    numbered,
    ObjectTypeEntry,
    ObjectTypePool,
    RelationGraph,
} from "@destack/object";
import { ObjectStoreDescription } from "@destack/object/client";
import { PackageId } from "@destack/package";
import { Digest, schema } from "@destack/schema";
import { expect, refusal, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { DiscoveryEntry } from "./discovery.ts";
import { DiscoveryType, saveFile } from "./type.ts";

/** The package declaring every type of the tests. */
const PACKAGE_ID = PackageId.parse("package-01996ab0-0000-7000-8000-0000000000c1");

/** A task type whose objects read as TASK-1, TASK-2 and on. */
const task = defineObject({
    name: "task",
    plural: "tasks",
    title: t`${plural(argument("count"), { one: "Task", other: "Tasks" })}`,
    identity: "task",
    scope: space,
    fields: {},
    traits: [numbered({ defaultKey: "TASK", identifier: "live" })],
    access: {
        permissions: { read: relation("owner") },
        reserved: ["read"],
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
        new DiscoveryEntry(implementation, "space", entry, async () => description),
        task,
        [],
        new RelationGraph([task]),
    );
}

test("refuse a title for a type without a text title", async () => {
    // address a task, which has no title, by a word
    const type = opened();

    // ask for a number or an identifier
    expect(await refusal(() => type.requireTitle("list"))).toEqual([
        "BAD_REQUEST",
        "USAGE_INVALID",
        "identifier 'list' is invalid: pass a number or an identifier, as 'tasks' lists them",
    ]);
});

test("write no file from an interrupted download", async () => {
    // interrupt it after its first bytes
    const environment = testHost();
    const directory = await environment.files.makeTemporaryDirectory("save-");
    const path = environment.files.join(directory, "trip.destack");
    const reason = new Error("interrupted");
    const interrupted = new AbortController();
    const source = new ReadableStream<Uint8Array>({
        pull(controller) {
            controller.enqueue(new Uint8Array(1024));
            interrupted.abort(reason);
        },
    });
    const body = Pipe.through(
        source,
        new TransformStream<Uint8Array, Uint8Array>(),
        interrupted.signal,
    );
    const saved = await saveFile({ environment }, path, body, true).catch(
        (error: unknown) => error,
    );
    expect([saved, await environment.files.readDirectory(directory)]).toEqual([reason, []]);
});
