import { DatabaseError, Expression } from "@destack/db";
import { argument, plural, t } from "@destack/locale";
import { PackageVersion } from "@destack/package";
import { expect, test, onTestFinished, refusal, vi } from "@destack/test";
import { Failure } from "@destack/error";
import type { OtlpSend } from "@destack/telemetry/otlp";
import { OTLP_STORAGE_BYTES, otlpExport } from "./telemetry.ts";
import { Recording } from "@destack/test/scenario";
import { field } from "../field/index.ts";
import { defineObject, ObjectType } from "../object/index.ts";
import { type Clock, Environment, SPAN_LASTING_ATTRIBUTE, TaskGroup } from "@destack/environment";
import {
    testSimulation,
    testIdentity,
    testEvents,
    serversOf,
    TestCaller,
    TestObjectStore,
} from "../test/index.ts";
import {
    device,
    nested,
    ObjectDescription,
    tablesOf,
    propagated,
    type CallableName,
    trashable,
    DURABLE_PUBLICATION,
    defineAction,
    definePackage,
    Package,
    me,
    presentable,
    customizable,
    archivable,
    orderable,
    selected,
    shareable,
} from "../index.ts";
import {
    AccessContext,
    AccessError,
    Caller,
    CONTAINED,
    type GrantPermission,
    PRESENT,
    principal,
    through,
    accessTables,
    relation,
    none,
    type AccessExpression,
    Role,
} from "@destack/access";
import { TestAccess } from "@destack/access/test";
import {
    ObjectReference,
    ReplicaSet,
    type Mutation,
    mutation,
    RequestId,
    ObjectTypeReference,
    Scope,
    type Subject,
    replica,
    replicaKey,
    replicaScope,
    replicaSubscription,
    SyncError,
} from "@destack/sync";
import { connectBunSqlite } from "@destack/db/sqlite/host";
import { TEST_SCOPE, TestDatabase } from "@destack/db/test";
import type { DatabaseConnection } from "@destack/db/database";
import { MemoryResponseCache } from "@destack/environment/browser";
import { BrowserSimulation } from "@destack/environment/browser/simulation";
import {
    Digest,
    JsonValue,
    type DigestCrypto,
    Duration,
    Identifier,
    type JsonObject,
    nth,
    present,
    schema,
    type Uuid,
} from "@destack/schema";
import { testCallKey } from "@destack/object/test";
import { ChannelReplica } from "../client/browser.ts";
import type { ObjectReplica } from "../client/replica.ts";
import { type BrowserTabWorker, DeviceElection } from "../client/election.ts";
import { BrowserDevice } from "./browser.ts";
import { ObjectDescriptionCache } from "./description.ts";
import { CACHE_NAMES } from "../replica/cache.ts";
import { deviceDatabase, deviceWorker, holdRemote } from "../../tests/fixture/browser.ts";
import { WasmClient, connectWasmSqlite } from "@destack/db/browser";
import { broadcastChannel } from "@destack/db/channel";
import { shapeFollower } from "../replica/follower.ts";
import { DurableParameters } from "../replica/replica.ts";
import { QUERY_TTL } from "../replica/shape.ts";
import { typeDeclaration } from "./catalog.ts";
import {
    ObjectCollection,
    type ObjectClient,
    ObjectConnection,
    ObjectSource,
    Subscription,
} from "../client/index.ts";
import { TEST_CONNECTION_URL } from "../test/caller.ts";
import { DeviceReplica } from "./index.ts";
import { Observable } from "../client/observable.ts";
import { ObjectConnectionState, ObjectSync } from "../replica/remote.ts";
import { CallError } from "../error/call.ts";
import { ObjectError } from "../error/index.ts";
import type { QuerySnapshot } from "../client/query.ts";
import { ChannelEnvelope, ChannelFrame, ObjectChannel } from "../replica/channel.ts";
import { ObjectStore, defineServer, serveObject } from "../server/index.ts";
import { serveNotes, spaceId } from "../../tests/fixture/device.ts";
import { space, spacePrincipal, openSpace } from "../test/space.ts";
import { draft, memo, memosPackage, panel, sticky, user } from "../../tests/fixture/local.ts";
import { edit, note, notebook, notesPackage } from "../test/note.ts";
import { cycle, issue, milestone, team, trackerPackage } from "../test/tracker.ts";
import objectPackage from "../package.ts";
import { worldTelemetry } from "../test/world.ts";
import { asc, defineDatabase, eq, Table, TABLE } from "@destack/db";
import { userContext, users, userName } from "../../tests/fixture/user.ts";
import { request, type RequestInput } from "../../tests/fixture/request.ts";
import { ObjectRemote } from "../replica/remote.ts";
import { testBuiltin, testLocal } from "../test/server.ts";
import { relationship } from "../access/relationship.ts";
import {
    closingLane,
    effortLane,
    estimatedLane,
    closingPackage,
    LANES,
    LANES_NEXT,
    labelledLane,
    notedLane,
    sourcedLane,
    titledLane,
    renamingLane,
    renamingPackage,
} from "../test/lane.ts";

/** The status code of a span that did not fail, as OpenTelemetry's `SpanStatusCode.UNSET`. */
const UNSET_STATUS = 0;

/** The kind of a caller's span, as OpenTelemetry's `SpanKind.CLIENT` numbers it. */
const CLIENT_KIND = 2;

/** The encoder of the stored exports' bodies. */
const ENCODER = new TextEncoder();

/** The decoder of the sent exports' bodies. */
const DECODER = new TextDecoder();

/** The first two bytes of a gzip stream (RFC 1952). */
const GZIP_MAGIC = [0x1f, 0x8b];

/** Declare a note type of a package, as two packages may both name one. */
function noteOf(id: string, name: string) {
    const owner = PackageVersion.parse({ id, name, version: "2026.11.0" });

    return defineObject(
        {
            name: "note",
            plural: "notes",
            title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
            container: "scope",
            fields: { title: field.string() },
        },
        undefined,
        { package: owner },
    );
}

/** The longest wait to reopen a lost socket, the sync replica's loss retry cap. */
const OUTAGE_WAIT_MILLISECONDS = 5000;

/** Fail as a home whose machine is off. */
function homeOff(): Error {
    return ObjectError.of("SERVER_UNAVAILABLE", "server is unavailable: it is off");
}

test("key same-named types apart", () => {
    const notes = noteOf("package-01996ab0-0000-7000-8000-0000000000a1", "@example/notes");
    const journal = noteOf("package-01996ab0-0000-7000-8000-0000000000a2", "@example/journal");

    // keep both notes, each under its package-qualified key
    const keyed = ObjectType.keyed([notes, journal]);
    expect(Object.values(keyed)).toEqual([notes, journal]);
});

/** The module an app's device worker starts from, as its tabs resolve it. */
const DEVICE_WORKER = new URL("./fixture/device.worker.ts", import.meta.url);

test("read local objects across tabs", async () => {
    // run in a world of its own
    const simulation = testSimulation();
    const world = simulation.environment("test");

    const { connection } = await serveNotes({ simulation, node: "browser" });
    const alice = Identifier.create("user", world);

    // open two tabs of one browser sharing one device worker
    const environment = new BrowserSimulation(simulation).environment("browser");
    const objects = { notebook, note, draft };
    const caller = principal.user.reference("universe", alice);
    const browser = principal.device.reference("universe", Identifier.create("device", world));
    const served: BrowserDevice[] = [];
    const worker = deviceWorker({
        database: await deviceDatabase(objects, environment),
        objects,
        caller,
        device: browser,
        remote: (scope: string) => connection(alice).at(scope),
        served: (opened) => served.push(opened),
        environment,
    });
    const open = () =>
        ChannelReplica.open({
            package: import.meta.destack.package.id,
            actor: undefined,
            environment,
            name: "notes",
            objects,
            scope: spaceId,
            caller,
            election: openElection(worker, environment),
        });
    const first = open();
    await first.$ready;
    const second = open();
    await second.$ready;

    // write a draft in the first tab and read it in the second
    const written = first.draft.create({ text: "Packing list" });
    const created = await written.predicted;
    await written;
    const drafts = second.draft.findMany().subscribe();
    await drafts.ready;

    // expect the draft in the second tab, its partition alice's, and no mutation queued
    expect({
        drafts: (await drafts.read()).map((row) => [row.id, row.scope, row.text]),
        mutations: (await nth(served, 0).client.$inspect()).mutations,
    }).toEqual({
        drafts: [[created.id, alice, "Packing list"]],
        mutations: { pending: [], executed: 0, rejected: 0 },
    });
    await drafts.close();
    await second.$close();
    await first.$close();
});

test("replace a local object on conflict, at once across tabs", async () => {
    // run in a world of its own
    const simulation = testSimulation();
    const world = simulation.environment("test");

    const { connection } = await serveNotes({ simulation, node: "browser" });
    const alice = Identifier.create("user", world);

    // open two tabs of one browser sharing one device worker
    const environment = new BrowserSimulation(simulation).environment("browser");
    const objects = { notebook, note, pick };
    const caller = principal.user.reference("universe", alice);
    const browser = principal.device.reference("universe", Identifier.create("device", world));
    const worker = deviceWorker({
        database: await deviceDatabase(objects, environment),
        objects,
        caller,
        device: browser,
        remote: (scope: string) => connection(alice).at(scope),
        served: () => undefined,
        environment,
    });
    const open = () =>
        ChannelReplica.open({
            package: import.meta.destack.package.id,
            actor: undefined,
            environment,
            name: "notes",
            objects,
            scope: spaceId,
            caller,
            election: openElection(worker, environment),
        });
    const first = open();
    await first.$ready;
    const second = open();
    await second.$ready;

    // select in a tab twice at once, the later replacing the earlier
    const reference = (id: string) => ({
        packageId: Identifier.create("package", world),
        type: "shape",
        scope: spaceId,
        id,
    });
    const set = (id: string) => first.pick.set({ entry: "entry-1", items: [reference(id)] });
    await Promise.all([set("draft"), set("ship")]);
    const selections = second.pick.findMany().subscribe();
    await selections.ready;

    // expect the second tab to read the one selection, replaced
    expect(
        (await selections.read()).map((row) => [row.entry, row.items.map((item) => item.id)]),
    ).toEqual([["entry-1", ["ship"]]]);
    await selections.close();
    await second.$close();
    await first.$close();
});

test("query through the device", async () => {
    // serve a device to a party on the tabs' channel, the party keeping nothing but what it reads
    const { party, query } = await openParty();

    // follow the space's notebooks, then create one through the device
    const notebooks = query.notebook.findMany().subscribe();
    await notebooks.ready;
    const before = await notebooks.read();
    const written = party.mutate(spaceId, notebook, "create", { name: "Travel" }, undefined);
    await written.predicted;
    const predicted = await notebooks.read();
    await written;

    // expect no notebook first, then the device's prediction, before its home confirms it
    expect({
        before: before.map((row) => row.name),
        predicted: predicted.map((row) => row.name),
    }).toEqual({ before: [], predicted: ["Travel"] });
    await notebooks.close();
});

test("get an object by its whole reference through the device", async () => {
    // serve a device to a party on the tabs' channel, then create a notebook through it
    const { party, query } = await openParty();
    const created = await party.mutate(spaceId, notebook, "create", { name: "Travel" }, undefined);
    const { id } = schema.looseObject({ id: schema.string() }).parse(created);

    // get it by its whole reference, type and package included, as callers hold them
    const got = await query.notebook.get(notebook.reference(spaceId, id));
    expect(got.name).toBe("Travel");
});

test("trace a create as one tree", async () => {
    // serve a device to a party on the tabs' channel, beside another tab's idle party
    const { simulation, environment, party, query } = await openParty();
    const idle = new ObjectChannel(
        broadcastChannel("destack:notes", environment),
        RequestId.create(environment),
        environment,
    );
    onTestFinished(() => idle.close());

    // follow the notebooks, then create one and wait for its confirmation
    const notebooks = query.notebook.findMany().subscribe();
    await notebooks.ready;
    const written = party.mutate(spaceId, notebook, "create", { name: "Travel" }, undefined);
    await written.predicted;
    await written;
    await notebooks.close();

    // read the create's trace as its channel spans, each below its parent
    const { spans } = simulation.telemetry;
    const call = spans.find(
        (span) => span.name === "mutate" && span.parentSpanContext === undefined,
    );
    const trace = call?.spanContext().traceId;
    const traced = spans.filter((span) => span.spanContext().traceId === trace);
    const names = new Map(traced.map((span) => [span.spanContext().spanId, span.name]));
    const tree = traced
        .filter((span) => span.name === "mutate" || span.name.startsWith("destack.channel."))
        .map((span) => {
            const parent = names.get(span.parentSpanContext?.spanId ?? "") ?? "";
            const frame = span.attributes["destack.channel.frame"];
            const kind = typeof frame === "string" ? ` ${frame}` : "";

            return `${parent} > ${span.name}${kind}`;
        })
        .toSorted();

    // expect the tab's call, the device's answer below it, the prediction's frame and the answer
    expect(tree).toEqual([
        " > mutate",
        "destack.channel.receive > mutate",
        "destack.channel.value > destack.channel.receive advance",
        "mutate > destack.channel.predict",
        "mutate > destack.channel.receive answer",
        "mutate > destack.channel.receive send",
        "mutate > destack.channel.value",
    ]);

    // label the device's answer with its type and method
    const answered = traced.find(
        (span) => span.name === "mutate" && span.parentSpanContext !== undefined,
    );
    expect({
        type: answered?.attributes["destack.object.type"],
        method: answered?.attributes["destack.object.method"],
    }).toEqual({ type: "notebook", method: "create" });
});

test("confirm creates made at once under a live read", async () => {
    // follow the notebooks, then create ten at once through the device
    const { party, query } = await openParty();
    const notebooks = query.notebook.findMany().subscribe();
    await notebooks.ready;
    const names = Array.from({ length: 10 }, (_, index) => `Notebook ${index}`);
    await Promise.all(
        names.map((name) => party.mutate(spaceId, notebook, "create", { name }, undefined)),
    );

    // expect every notebook confirmed in the live read
    await expect
        .poll(async () => (await notebooks.read()).map((row) => row.name).toSorted())
        .toEqual(names);
    await notebooks.close();
});

test("send what a commit changed in one frame", async () => {
    // read the notebooks through two queries, listening to the device's frames
    const { environment, party, query } = await openParty();
    const listed = query.notebook.findMany().subscribe();
    const travel = query.notebook.findMany({ where: { name: "Travel" } }).subscribe();
    await Promise.all([listed.ready, travel.ready]);
    const sent: number[] = [];
    const listening = broadcastChannel("destack:notes", environment);
    listening.listen({
        receive: (message) => {
            const { frame } = ChannelEnvelope.parse(message);
            const advance = ChannelFrame.safeParse(frame).data;
            if (advance?.kind === "advance") {
                sent.push(advance.changes.length);
            }
        },
    });
    onTestFinished(async () => {
        await Promise.all([listed.close(), travel.close(), listening.close()]);
    });

    // create a notebook both queries read
    const written = party.mutate(spaceId, notebook, "create", { name: "Travel" }, undefined);
    await written.predicted;
    const shown = [listed, travel].map((live) => live.latest()?.value.map(({ name }) => name));
    await written;

    // show it in both with the prediction, in one frame of the two changes and the prediction
    expect({ shown, sent }).toEqual({ shown: [["Travel"], ["Travel"]], sent: [3] });
});

test("send only changed rows", async () => {
    // follow the space's travel notebooks and its work notebooks, with one travel notebook
    const { simulation, party, query } = await openParty();
    await party.mutate(spaceId, notebook, "create", { name: "Travel" }, undefined);
    const travel = query.notebook.findMany({ where: { name: "Travel" } }).subscribe();
    const work = query.notebook.findMany({ where: { name: "Work" } }).subscribe();
    onTestFinished(async () => {
        await travel.close();
        await work.close();
    });
    await Promise.all([travel.ready, work.ready]);
    const [first] = await travel.read();

    // create another travel notebook, which changes the travel query alone
    const before = simulation.telemetry.spans.length;
    const written = party.mutate(spaceId, notebook, "create", { name: "Travel" }, undefined);
    await written.predicted;
    await written;
    const [again, added] = await travel.read();

    // send the travel notebooks once, and nothing for the work notebooks
    const sent = simulation.telemetry.spans
        .slice(before)
        .filter((span) => span.name === "destack.channel.value");
    expect({
        sent: sent.map((span) => span.attributes["destack.channel.items"]),
        isKept: again === first,
        added: added?.name,
        work: await work.read(),
    }).toEqual({ sent: [2], isKept: true, added: "Travel", work: [] });
});

test("mark a follow's spans as lasting", async () => {
    // follow the notebooks, create one, then stop following
    const { party, query, simulation } = await openParty();
    const listed = query.notebook.findMany().subscribe();
    await listed.ready;
    const before = simulation.telemetry.spans.length;
    await party.mutate(spaceId, notebook, "create", { name: "Travel" }, undefined);
    await listed.close();
    const ended = () =>
        simulation.telemetry.spans
            .slice(before)
            .filter(({ name }) => name === "rows" || name === "mutate")
            .map(({ name, attributes }) => [name, attributes[SPAN_LASTING_ATTRIBUTE] ?? false]);
    await simulation.until(() => ended().length === 4);

    // expect the follow lasting and the change not, at the party and at the node
    expect(ended()).toEqual([
        ["mutate", false],
        ["mutate", false],
        ["rows", true],
        ["rows", true],
    ]);
});

test("read permissions once for all checks of an object", async () => {
    // create a notebook, then read three permissions on it as a page's parts do
    const { simulation, party, query } = await openParty();
    const created = await party.mutate(spaceId, notebook, "create", { name: "Travel" }, undefined);
    const id = schema.string().parse(JsonValue.object(created)["id"]);
    const listed = query.notebook.findMany().subscribe();
    onTestFinished(() => listed.close());
    await listed.ready;
    const before = simulation.telemetry.spans.length;
    const reads = party.reads(spaceId, new AbortController().signal);
    const answers = await Promise.all(
        ["read", "write", "manage"].map(async (permission) => {
            const live = reads.permissions(notebook, notebook.reference(spaceId, id));
            const { permissions } = await Subscription.read(live);

            return permissions.includes(permission);
        }),
    );

    // expect one follow for the three
    const sent = () =>
        simulation.telemetry.spans
            .slice(before)
            .filter(({ name, kind }) => name === "permissions" && isCaller(kind)).length;
    await simulation.until(() => sent() > 0);
    expect({ answers, sent: sent() }).toEqual({ answers: [true, true, true], sent: 1 });
});

test("show a write in a follow opened alongside it", async () => {
    // open a follow of the travel notebooks while creating one, before either settles
    const { party, query } = await openParty();
    const travel = query.notebook.findMany({ where: { name: "Travel" } }).subscribe();
    onTestFinished(() => travel.close());
    const written = party.mutate(spaceId, notebook, "create", { name: "Travel" }, undefined);
    await written.predicted;
    await travel.ready;

    // show the created notebook in the follow's first value
    expect((await travel.read()).map((row) => row.name)).toEqual(["Travel"]);
    await written;
});

test("show a created object until its home's copy is here", async () => {
    // open a device that follows some notes, and asks for more once released
    const { connect, connection } = await serveNotes();
    const environment = testSimulation().environment("device");
    const objects = { notebook, note };
    const remote = connection(users.alice).at(spaceId);
    const { promise: released, resolve: release } = Promise.withResolvers<void>();
    const storage = await TestDatabase.create([], { environment });
    await DeviceReplica.migrate(storage.database, spaceId, objects);
    const client = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects,
        scope: spaceId,
        caller: principal.user.reference("universe", users.alice),
        remote: {
            ...holdRemote(remote, released, new Set()),
            request: async (subscription) => {
                if (subscription.publication === DURABLE_PUBLICATION) {
                    await released;
                }
                await remote.request(subscription);
            },
        },
    });
    const tasks = new TaskGroup();
    onTestFinished(async () => {
        release();
        await client.$close();
        await tasks.close().catch(() => undefined);
        await storage.close();
    });
    const other = client.note.findMany({ where: { title: "Other" } }).subscribe();
    tasks.run((signal) => client.$follow(signal));
    await other.ready;

    // record what a note's live read shows
    const follow = (shown: string): string[] => {
        const seen: string[] = [];
        const live = client.note.get({ scope: spaceId, id: shown }).subscribe();
        live.listen({
            next: ({ value, isComplete }) =>
                void seen.push(`${value.title} ${isComplete ? "complete" : "incomplete"}`),
            error: (error: unknown) => void seen.push(String(error)),
            complete: () => undefined,
        });
        onTestFinished(() => live.close());

        return seen;
    };

    // create a note and open it before the home has it
    const parent = await connect(users.alice).notebook.create({ spaceId, name: "Trips" });
    const creating = client.note.create({ parent: { id: parent.id }, title: "Travel" });
    const { id } = await creating.predicted;
    const seen = follow(id);
    await expect.poll(() => seen.at(-1)).toBe("Travel complete");

    // open one beside it that the home refuses, as it lacks the notebook
    const lost = client.note.create({
        parent: { id: notebook.generateId(environment) },
        title: "Lost",
    });
    lost.then(undefined, () => undefined);
    const { id: lostId } = await lost.predicted;
    const refused = follow(lostId);
    await expect.poll(() => refused.at(-1)).toBe("Lost complete");

    // let the home answer both, before its copy comes back
    tasks.run((signal) => client.$push(signal));
    await creating;
    await expect(lost).rejects.toThrow();
    await expect.poll(() => client.$prediction.creations(client.$database)).toEqual(new Map());
    release();

    // change the note, then delete it on another device
    const elsewhere = connect(users.alice);
    await elsewhere.note.update({ spaceId, id, title: "Journeys" });
    await expect.poll(() => seen.at(-1)).toBe("Journeys complete");
    await elsewhere.note.delete({ spaceId, id });
    await elsewhere.note.purge({ spaceId, id });
    const missing = String(CallError.missing("note", id));
    await expect.poll(() => seen.at(-1)).toBe(missing);

    // show neither as missing before its home says so
    expect({ seen: [...new Set(seen)], refused: [...new Set(refused)] }).toEqual({
        seen: ["Travel incomplete", "Travel complete", "Journeys complete", missing],
        refused: ["Lost incomplete", "Lost complete", String(CallError.missing("note", lostId))],
    });
    await other.close();
});

test("deliver stored telemetry once its origin takes it", async () => {
    // store three exports on a device whose origin is down, then refuses the second for good
    const { openDevice, simulation, environment } = await serveNotes();
    const { client } = await openDevice(users.alice);
    const reported: unknown[] = [];
    const report = vi.spyOn(globalThis, "reportError").mockImplementation((error) => {
        reported.push(error);
    });
    onTestFinished(() => report.mockRestore());
    await client.$export("traces", ENCODER.encode("a"));
    await client.$export("logs", ENCODER.encode("b"));
    await client.$export("metrics", ENCODER.encode("c"));

    // send each, answering the first attempt as unavailable and the second export as malformed
    const unavailable = Failure.error(Failure.http("SERVICE_UNAVAILABLE", "the origin is down"));
    const malformed = Failure.error(Failure.http("BAD_REQUEST", "the export is malformed"));
    const answers: (Error | undefined)[] = [unavailable, undefined, malformed, undefined];
    const sent: string[] = [];
    const send: OtlpSend = async (signal, body) => {
        sent.push(`${signal} ${DECODER.decode(body)}`);
        const answer = answers.shift();
        if (answer !== undefined) {
            throw answer;
        }
    };
    const compressed = await client.$database.select({ body: otlpExport.body }).from(otlpExport);
    const delivering = new AbortController();
    const delivered = client.$deliver(send, delivering.signal).catch(() => undefined);
    await simulation.until(() => sent.length === 4);
    const stored = await client.$database.select({ id: otlpExport.id }).from(otlpExport);
    delivering.abort();
    await delivered;

    // store each gzip-compressed, retry the unavailable export, drop the malformed one loudly, and keep nothing
    //  warning once of the unavailable origin
    const magics = compressed.map(({ body }) => [...body.subarray(0, 2)]);
    const warned = worldTelemetry(environment)
        .take()
        .map((each) => each.message);
    expect({ magics, sent, stored, reported, warned }).toEqual({
        magics: [GZIP_MAGIC, GZIP_MAGIC, GZIP_MAGIC],
        sent: ["traces a", "traces a", "logs b", "metrics c"],
        stored: [],
        reported: [malformed],
        warned: ["the origin is down"],
    });
});

test("drop the older half of a full telemetry store", async () => {
    // fill a device's store to its limit with four exports of the same size
    const { openDevice, simulation } = await serveNotes();
    const { client } = await openDevice(users.alice);
    const body = new Uint8Array(OTLP_STORAGE_BYTES / 4);
    for (const id of ["00000001", "00000002", "00000003", "00000004"]) {
        await client.$database.insert(otlpExport).values({ id, signal: "traces", body });
    }

    // store one more
    await client.$export("logs", ENCODER.encode("newest"));
    const stored = await client.$database
        .select({ signal: otlpExport.signal })
        .from(otlpExport)
        .orderBy(asc(otlpExport.id));
    const warned = simulation.telemetry.logs
        .filter((record) => record.eventName === "destack.telemetry.dropped")
        .map((record) => record.attributes);

    // keep the newest within half of the limit, and warn once of the rest
    expect({ stored, warned }).toEqual({
        stored: [{ signal: "traces" }, { signal: "logs" }],
        warned: [{ "destack.telemetry.exports": 3 }],
    });
});

test("deliver a tab's telemetry through the device", async () => {
    // open a tab over a device that records what it sends
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const { connection } = await serveNotes({ simulation, node: "browser" });
    const alice = Identifier.create("user", world);
    const environment = new BrowserSimulation(simulation).environment("browser");
    const objects = { notebook, note, draft };
    const caller = principal.user.reference("universe", alice);
    const sent: string[] = [];
    const worker = deviceWorker({
        database: await deviceDatabase(objects, environment),
        objects,
        caller,
        device: principal.device.reference("universe", Identifier.create("device", world)),
        remote: (scope: string) => connection(alice).at(scope),
        deliver: async (signal, body) => {
            sent.push(`${signal} ${DECODER.decode(body)}`);
        },
        environment,
    });
    const tab = ChannelReplica.open({
        package: import.meta.destack.package.id,
        actor: undefined,
        environment,
        name: "notes",
        objects,
        scope: spaceId,
        caller,
        election: openElection(worker, environment),
    });
    onTestFinished(() => tab.$close());

    // export a log from the tab, then one untraced, as an exporter does
    await tab.$export("logs", ENCODER.encode("traced"));
    await simulation.until(() => sent.length === 1);
    const before = simulation.telemetry.spans.length;
    await environment.telemetry.untraced(() => tab.$export("logs", ENCODER.encode("untraced")));
    await simulation.until(() => sent.length === 2);

    // send both, the untraced one without a span on the tab or the device
    const spans = simulation.telemetry.spans.slice(before).map((span) => span.name);
    expect({ sent, spans }).toEqual({ sent: ["logs traced", "logs untraced"], spans: [] });
});

test("refuse an elevated call without a connection", async () => {
    // open a device over a connection the test sets
    const simulation = testSimulation();
    const environment = simulation.environment("device");
    const connection = new Observable<ObjectConnectionState>(ObjectConnectionState.online);
    const vault = defineObject(
        {
            name: "vault",
            plural: "vaults",
            title: t`${plural(argument("count"), { one: "vault", other: "vaults" })}`,
            scope: space,
            fields: { owner: field.subject().caller(), title: field.string() },
            access: {
                permissions: {
                    read: relation("owner"),
                    write: relation("owner"),
                    empty: through("scope", "manage"),
                },
                elevated: { empty: { assurance: 2, maxAge: 900_000 } },
            },
        },
        (method) => ({
            create: method.create(),
            update: method.update(),
            empty: method.update({ permission: "empty" }),
        }),
    );
    const objects = { vault };
    const database = await deviceDatabase(
        objects,
        new BrowserSimulation(simulation).environment("b"),
    );
    await DeviceReplica.migrate(database, spaceId, objects);
    const client = await DeviceReplica.open({
        environment,
        database,
        objects,
        scope: spaceId,
        caller: principal.user.reference("universe", Identifier.create("user", environment)),
        remote: { ...ObjectRemote.unanswered(), connection },
    });
    onTestFinished(() => client.$close());
    const { id } = await client.vault.create({ title: "Keys" }).predicted;

    // lose the connection, then edit it and call its elevated method
    connection.set(
        ObjectConnectionState.offline(
            CallError.http("SERVICE_UNAVAILABLE", { message: "the space is unavailable" }),
        ),
    );
    await client.vault.update({ id, title: "Old keys" }).predicted;
    const refused = await refusal(client.vault.empty({ id, title: "" }));

    // refuse the elevated call, pushing the two edits later
    expect({ refused, waiting: ObjectSync.waiting(client.$sync.value) }).toEqual({
        refused: [
            "PRECONDITION_FAILED",
            "CONNECTION_BLOCKED",
            "cannot 'empty' vault: the connection is offline",
        ],
        waiting: 2,
    });
});

test("leave background calls out of the sync status", async () => {
    // declare a page that remembers its open tab, on a device whose home is away
    const simulation = testSimulation();
    const environment = simulation.environment("device");
    const page = defineObject(
        {
            name: "page",
            plural: "pages",
            title: t`${plural(argument("count"), { one: "page", other: "pages" })}`,
            scope: space,
            fields: {
                owner: field.subject().caller(),
                title: field.string(),
                tab: field.string().default("text"),
            },
            access: { permissions: { read: relation("owner"), write: relation("owner") } },
        },
        (method) => ({
            create: method.create(),
            update: method.update({ fields: ["title"] }),
            select: method.update({ fields: ["tab"], isBackground: true }),
        }),
    );
    const objects = { page };
    const database = await deviceDatabase(
        objects,
        new BrowserSimulation(simulation).environment("b"),
    );
    await DeviceReplica.migrate(database, spaceId, objects);
    const open = async () =>
        await DeviceReplica.open({
            environment,
            database,
            objects,
            scope: spaceId,
            caller: principal.user.reference("universe", Identifier.create("user", environment)),
            remote: {
                ...ObjectRemote.unanswered(),
                push: () =>
                    Promise.reject(
                        SyncError.of(
                            "CONNECTION_UNAVAILABLE",
                            "connection is unavailable: the home is away",
                        ),
                    ),
            },
        });
    const first = await open();

    // count the creation, and the title after a tab
    const waiting = (client: typeof first) => ObjectSync.waiting(client.$sync.value);
    const { id } = await first.page.create({ title: "Essay" }).predicted;
    const created = waiting(first);
    await first.page.select({ id, tab: "history" }).predicted;
    const switched = waiting(first);
    await first.page.update({ id, title: "Draft" }).predicted;
    const updated = waiting(first);
    await first.$close();

    // count the same from the stored mutations
    const second = await open();
    const tasks = new TaskGroup();
    onTestFinished(async () => {
        await tasks.close();
        await second.$close();
    });
    tasks.run((signal) => second.$push(signal));
    await expect.poll(() => waiting(second)).toBe(updated);
    const { pending } = await second.$prediction.inspect(database);
    expect({ created, switched, updated, stored: pending.length }).toEqual({
        created: 1,
        switched: 1,
        updated: 2,
        stored: 3,
    });
});

test("show a party the rows its device has before their home answers", async () => {
    // list the notebooks with one through a party
    const { party, query } = await openParty();
    await party.mutate(spaceId, notebook, "create", { name: "Travel" }, undefined);
    const listed = query.notebook.findMany().subscribe();
    await listed.ready;
    const { id } = nth(await listed.read(), 0);

    // get the notebook, noting each value until its home answers
    const seen: (readonly [string, boolean])[] = [];
    const found = query.notebook.get({ scope: spaceId, id }).subscribe();
    const stop = found.listen({
        next: ({ value, isComplete }) => void seen.push([value.name, isComplete]),
        error: reportError,
        complete: () => undefined,
    });
    await found.ready;
    stop();
    await found.close();
    await listed.close();

    expect(seen).toEqual([
        ["Travel", false],
        ["Travel", true],
    ]);
});

test("read an incomplete list offline", async () => {
    // open a tab without a home
    const environment = new BrowserSimulation(testSimulation()).environment("browser");
    const objects = { memoir };
    const caller = principal.user.reference("universe", Identifier.create("user", environment));
    const worker = deviceWorker({
        database: await deviceDatabase(objects, environment),
        objects,
        caller,
        device: principal.device.reference("universe", Identifier.create("device", environment)),
        remote: () => ObjectRemote.unanswered(),
        environment,
    });
    const tab = ChannelReplica.open({
        package: import.meta.destack.package.id,
        actor: undefined,
        environment,
        name: "notes",
        objects,
        scope: spaceId,
        caller,
        election: openElection(worker, environment),
    });
    onTestFinished(() => tab.$close());

    // read the list and a missing text
    const listed = tab.memoir.findMany().subscribe();
    onTestFinished(() => listed.close());
    const read = await listed.read();
    const text = tab.$text(memoir, Identifier.create("memoir", environment), "body");
    onTestFinished(() => text.close());
    await text.ready;

    // expect an incomplete list and an empty text
    expect({
        read,
        isComplete: listed.latest()?.isComplete,
        text: text.read().read().text(),
    }).toEqual({ read: [], isComplete: false, text: "" });
});

test("cancel a closed follow's call", async () => {
    // follow the space's notebooks through a party, then close the follow
    const { simulation, query } = await openParty();
    const notebooks = query.notebook.findMany().subscribe();
    await notebooks.ready;
    await notebooks.close();

    // read the party's rows call, ended by the close
    const calls = simulation.telemetry.spans.filter(
        (span) =>
            span.name === "rows" &&
            isCaller(span.kind) &&
            span.attributes["rpc.system.name"] === "destack.channel",
    );

    // expect the close to cancel the call, which is not a fault of it
    expect(calls.map((span) => [span.status.code, span.attributes["error.type"]])).toEqual([
        [UNSET_STATUS, "CLIENT_CLOSED_REQUEST"],
    ]);
});

test("close a party before its follow", async () => {
    // follow the space's notebooks through a party, then close the party before the follow
    const { simulation, party, query } = await openParty();
    const notebooks = query.notebook.findMany().subscribe();
    await notebooks.ready;
    await party.close();
    await notebooks.close();

    // read the party's rows call, ended by the party leaving
    const calls = simulation.telemetry.spans.filter(
        (span) =>
            span.name === "rows" &&
            isCaller(span.kind) &&
            span.attributes["rpc.system.name"] === "destack.channel",
    );

    // expect the leave to cancel the call, which is not a fault of it, and the follow's close to add nothing
    expect(calls.map((span) => [span.status.code, span.attributes["error.type"]])).toEqual([
        [UNSET_STATUS, "CLIENT_CLOSED_REQUEST"],
    ]);
});

test("fail follows once the remote refuses the connection for good", async () => {
    // serve alice's space, and open a device over it whose connection the test sets
    const alice = schema.identifier("user").parse("user-01996ab0-0000-7000-8000-000000000a01");
    const caller = principal.user.reference(Scope.universe.id, alice);
    await using objects = await TestObjectStore.open({
        packages: [notesPackage],
        scope: space.reference(Scope.universe.id, spaceId),
        owners: [caller],
    });
    const { environment, scope } = objects;
    const storage = await TestDatabase.create([], { environment, dialect: "sqlite" });
    onTestFinished(() => storage.close());
    await DeviceReplica.migrate(storage.database, scope, { notebook, note });
    const connection = new Observable<ObjectConnectionState>(ObjectConnectionState.online);
    const remote = { ...objects.store.asRemote(Caller.of(caller)), connection };
    const notes = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects: { notebook, note },
        scope,
        caller,
        remote,
    });
    onTestFinished(() => notes.$close());

    // end the person's session while a follow waits, then follow again
    const ended = CallError.http("UNAUTHORIZED", {
        message: "authentication required: the person's session ended",
    });
    const open = notes.notebook.findMany().subscribe();
    connection.set(ObjectConnectionState.offline(ended));
    const later = notes.notebook.findMany().subscribe();

    // expect both follows to fail with the refusal, neither to wait for the replica
    const refused = [
        "UNAUTHORIZED",
        "UNAUTHORIZED",
        "authentication required: the person's session ended",
    ];
    expect([await refusal(open.ready), await refusal(later.ready)]).toEqual([refused, refused]);
    await Promise.all([open.close(), later.close()]);
});

/** Open a new device of alice's space, whose home fails its first questions for the caller. */
async function openOutage(connection: Observable<ObjectConnectionState>, outages: number) {
    // serve alice's space, counting the questions
    const alice = schema.identifier("user").parse("user-01996ab0-0000-7000-8000-000000000a01");
    const caller = principal.user.reference(Scope.universe.id, alice);
    const objects = await TestObjectStore.open({
        packages: [notesPackage],
        scope: space.reference(Scope.universe.id, spaceId),
        owners: [caller],
    });
    onTestFinished(() => objects[Symbol.asyncDispose]());
    const { environment, scope } = objects;
    const served = objects.store.asRemote(Caller.of(caller));
    const counts = { questions: 0 };
    const remote: typeof served = {
        ...served,
        connection,
        caller: async (asked, signal) => {
            counts.questions += 1;
            if (counts.questions <= outages) {
                throw homeOff();
            }

            return await served.caller(asked, signal);
        },
    };

    // open the device, and follow it
    const storage = await TestDatabase.create([], { environment, dialect: "sqlite" });
    onTestFinished(() => storage.close());
    await DeviceReplica.migrate(storage.database, scope, { notebook, note });
    const notes = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects: { notebook, note },
        scope,
        caller,
        remote,
    });
    onTestFinished(() => notes.$close());
    const tasks = new TaskGroup();
    onTestFinished(() => tasks.close());
    tasks.run((signal) => notes.$follow(signal));

    return { objects, notes, counts };
}

test("open a scope once its home is back", async () => {
    // read on a new device while the home is off
    const connection = new Observable(ObjectConnectionState.offline(homeOff()));
    const { objects, notes, counts } = await openOutage(connection, 1);
    const found = notes.notebook.findMany().subscribe();
    onTestFinished(() => found.close());
    await objects.simulation.sleep(OUTAGE_WAIT_MILLISECONDS);
    const asked = counts.questions;

    // turn the home on
    connection.set(ObjectConnectionState.online);
    await found.ready;

    // expect one question while off, and the same read to complete
    expect({ asked, rows: await found.read() }).toEqual({ asked: 1, rows: [] });
});

test("ask a home that is down behind its connection again", async () => {
    // read on a new device whose home fails twice
    const connection = new Observable<ObjectConnectionState>(ObjectConnectionState.online);
    const { objects, notes, counts } = await openOutage(connection, 2);
    const found = notes.notebook.findMany().subscribe();
    onTestFinished(() => found.close());
    await objects.simulation.sleep(2 * OUTAGE_WAIT_MILLISECONDS);
    await found.ready;

    // expect a third question to answer
    expect({ asked: counts.questions, rows: await found.read() }).toEqual({ asked: 3, rows: [] });
});

test("follow a refused scope again for a later query", async () => {
    // serve a notebook, and open a device whose source refuses it until the test allows it
    const alice = schema.identifier("user").parse("user-01996ab0-0000-7000-8000-000000000a01");
    const caller = principal.user.reference(Scope.universe.id, alice);
    const objects = await TestObjectStore.open({
        packages: [notesPackage],
        scope: space.reference(Scope.universe.id, spaceId),
        owners: [caller],
    });
    onTestFinished(() => objects[Symbol.asyncDispose]());
    const { environment, scope } = objects;
    const storage = await TestDatabase.create([], { environment, dialect: "sqlite" });
    onTestFinished(() => storage.close());
    await DeviceReplica.migrate(storage.database, scope, { notebook, note });
    const served = objects.store.asRemote(Caller.of(caller));
    await ObjectRemote.mutate(served, scope, {
        id: RequestId.create(environment),
        calls: [notebook.call("create", { spaceId, name: "Research" })],
    });
    const refused = AccessError.of("SCOPE_NOT_FOUND", "space not found");
    let isAllowed = false;
    let streams = 0;
    const client = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects: { notebook, note },
        scope,
        caller,
        remote: {
            ...served,
            stream: (subscription, signal) => {
                streams += 1;
                if (!isAllowed) {
                    throw refused;
                }

                return served.stream(subscription, signal);
            },
        },
    });
    onTestFinished(() => client.$close());
    const tasks = new TaskGroup();
    onTestFinished(() => tasks.close());
    tasks.run((signal) => client.$follow(signal));

    // name the notebooks a new query finds, or why it fails
    const ask = async () => {
        const found = client.notebook.findMany().subscribe();
        const answer = await found.ready.then(
            async () => (await found.read()).map((row) => row.name),
            (error: unknown) => Failure.of(error).reason,
        );
        await found.close();

        return answer;
    };

    // ask while refused, counting the streams, then once allowed
    const first = await ask();
    const asked = streams;
    const again = await ask();
    const isAskedAgain = streams > asked;
    isAllowed = true;
    const allowed = await ask();

    // expect each query to ask the source, both refusals reported and the last query answered
    const reported = worldTelemetry(environment)
        .take()
        .map((each) => each.message);
    expect({ first, again, isAskedAgain, allowed, reported: new Set(reported) }).toEqual({
        first: "SCOPE_NOT_FOUND",
        again: "SCOPE_NOT_FOUND",
        isAskedAgain: true,
        allowed: ["Research"],
        reported: new Set(["space not found"]),
    });
});

/** Follow notebooks from a source that a test can break. */
async function openFailing() {
    // serve a notebook
    const alice = schema.identifier("user").parse("user-01996ab0-0000-7000-8000-000000000a01");
    const caller = principal.user.reference(Scope.universe.id, alice);
    const objects = await TestObjectStore.open({
        packages: [notesPackage],
        scope: space.reference(Scope.universe.id, spaceId),
        owners: [caller],
    });
    onTestFinished(() => objects[Symbol.asyncDispose]());
    const { environment, scope } = objects;
    const storage = await TestDatabase.create([], { environment, dialect: "sqlite" });
    onTestFinished(() => storage.close());
    await DeviceReplica.migrate(storage.database, scope, { notebook, note });
    const served = objects.store.asRemote(Caller.of(caller));
    await ObjectRemote.mutate(served, scope, {
        id: RequestId.create(environment),
        calls: [notebook.call("create", { spaceId, name: "Research" })],
    });
    let broken: Error | undefined;
    const requireWorking = () => {
        if (broken !== undefined) {
            throw broken;
        }
    };
    const client = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects: { notebook, note },
        scope,
        caller,
        remote: {
            ...served,
            stream: (subscription, signal) => {
                requireWorking();

                return served.stream(subscription, signal);
            },
            request: async (subscription) => {
                requireWorking();
                await served.request(subscription);
            },
        },
    });
    onTestFinished(() => client.$close());
    const tasks = new TaskGroup();
    onTestFinished(() => tasks.close());
    tasks.run((signal) => client.$follow(signal));

    // show the notebooks
    const shown = client.notebook.findMany().subscribe();
    onTestFinished(() => shown.close());
    await shown.ready;

    return {
        client,
        environment,
        simulation: objects.simulation,
        shown,
        connection: served.connection,
        fail: (error: Error | undefined) => {
            broken = error;
        },
    };
}

test("recover queries of a failed follow", async () => {
    // query the notes while the source is broken
    const { client, environment, simulation, shown, fail } = await openFailing();
    fail(new TypeError("table 'note' not found"));
    const found = client.note.findMany().subscribe();
    onTestFinished(() => found.close());
    const failing = () =>
        Object.entries(client.$sync.value.pull.failing).map(([id, failures]) => [
            id,
            Object.values(failures).map(({ message }) => message),
        ]);

    // fail for 5 s, then for 20 s
    await simulation.wait(environment.clock.sleep(5000));
    const short = failing();
    await simulation.wait(environment.clock.sleep(15_000));
    const lasting = failing();
    const names = (await shown.read()).map((row) => row.name);

    // repair the source
    fail(undefined);
    await simulation.wait(found.ready);

    // expect the rows, the answer and one report
    const reported = worldTelemetry(environment)
        .take()
        .map((each) => each.message);
    expect({
        short,
        lasting,
        passed: failing(),
        names,
        notes: await found.read(),
        reported,
    }).toEqual({
        short: [],
        lasting: [[spaceId, ["table 'note' not found"]]],
        passed: [],
        names: ["Research"],
        notes: [],
        reported: ["table 'note' not found"],
    });
});

test("report an invalid query of a view", async () => {
    // refuse the notes' query as the home does
    const { client, environment, simulation, fail } = await openFailing();
    worldTelemetry(environment).take();
    fail(DatabaseError.of("QUERY_INVALID", "condition is invalid: missing field 'signer'"));
    const watched = client.note.findMany().watch(new AbortController().signal);
    const refused = await simulation.wait(refusal(Array.fromAsync(watched)));

    // expect the refusal as an exception
    const reported = worldTelemetry(environment)
        .take()
        .map((each) => each.message);
    expect({ refused, reported }).toEqual({
        refused: ["BAD_REQUEST", "QUERY_INVALID", "condition is invalid: missing field 'signer'"],
        reported: ["condition is invalid: missing field 'signer'"],
    });
});

test("recover queries on reconnect", async () => {
    // fail the notes for 40 s
    const { client, environment, simulation, connection, fail } = await openFailing();
    fail(new TypeError("table 'note' not found"));
    const found = client.note.findMany().subscribe();
    onTestFinished(() => found.close());
    await simulation.wait(environment.clock.sleep(40_000));

    // repair the source and connect again
    fail(undefined);
    connection.set(ObjectConnectionState.offline(new Error("connection lost")));
    connection.set(ObjectConnectionState.online);
    const start = environment.clock.now();
    await simulation.wait(found.ready);
    expect({
        isPrompt: environment.clock.now() - start < 1000,
        failing: client.$sync.value.pull.failing,
    }).toEqual({ isPrompt: true, failing: {} });
    worldTelemetry(environment).take();
});

test("resume queries after an outage", async () => {
    // query the notes during an outage
    const { client, environment, simulation, shown, fail } = await openFailing();
    fail(
        SyncError.of(
            "CONNECTION_UNAVAILABLE",
            "source 'home' is unavailable: its connection dropped",
        ),
    );
    const found = client.note.findMany().subscribe();
    onTestFinished(() => found.close());
    let isSettled = false;
    const answered = found.ready.finally(() => {
        isSettled = true;
    });
    await simulation.wait(environment.clock.sleep(3000));
    const before = isSettled;

    // end the outage
    fail(undefined);
    await simulation.wait(answered);
    const names = (await shown.read()).map((row) => row.name);
    expect({ before, notes: await found.read(), names }).toEqual({
        before: false,
        notes: [],
        names: ["Research"],
    });
});

test("wake sleeping outage follows when the connection returns online", async () => {
    // fail the notes with an unavailable answer so the durable follow backs off deeply
    const { client, environment, simulation, connection, fail } = await openFailing();
    const down = Failure.error(Failure.http("SERVICE_UNAVAILABLE", "space is unavailable"));
    connection.set(ObjectConnectionState.offline(down));
    fail(down);
    const found = client.note.findMany().subscribe();
    onTestFinished(() => found.close());
    await simulation.wait(environment.clock.sleep(10_000));

    // end the outage and bring the connection back online without toggling OS network
    fail(undefined);
    const start = environment.clock.now();
    connection.set(ObjectConnectionState.online);
    await simulation.wait(found.ready);
    expect(environment.clock.now() - start).toBeLessThan(1000);
});

test("follow again after a revoked session", async () => {
    const served = await serveNotes();
    const alice = served.connect(users.alice);
    await alice.notebook.create({ spaceId, name: "Research" });

    // open alice's device over a sign-in the test ends
    const authorize = served.authorize(users.alice);
    const revoked = new CallError("UNAUTHORIZED", {
        reason: "SESSION_UNAUTHENTICATED",
        domain: "@destack/account",
        message: "authentication required: the person's session revoked",
    });
    let isSignedIn = true;
    const remote = ObjectConnection.open({
        scope: spaceId,
        url: TEST_CONNECTION_URL,
        authorize: async (signed) => {
            if (!isSignedIn) {
                throw revoked;
            }

            return await authorize(signed);
        },
        network: served.network(users.alice),
        environment: served.environment,
    });
    const { environment } = served;
    const storage = await TestDatabase.create([], { environment, dialect: "sqlite" });
    onTestFinished(() => storage.close());
    await DeviceReplica.migrate(storage.database, spaceId, { notebook, note });
    const client = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects: { notebook, note },
        scope: spaceId,
        caller: principal.user.reference("universe", users.alice),
        remote,
    });
    onTestFinished(() => client.$close());
    const tasks = new TaskGroup();
    onTestFinished(() => tasks.close());
    tasks.run((signal) => client.$follow(signal));
    const names = async () => {
        const found = client.notebook.findMany().subscribe();
        const listed = (await found.read()).map((row) => row.name).toSorted();
        await found.close();

        return listed;
    };
    await expect.poll(names).toEqual(["Research"]);

    // end the sign-in
    isSignedIn = false;
    await remote.reconnect();
    await served.simulation.sleep(OUTAGE_WAIT_MILLISECONDS);
    const refused = client.note.findMany().subscribe();
    const failed = await refusal(refused.ready);
    await refused.close();

    // sign in again
    isSignedIn = true;
    await remote.reconnect();
    await alice.notebook.create({ spaceId, name: "Travel" });
    await served.simulation.sleep(OUTAGE_WAIT_MILLISECONDS);

    // expect a refusal, then the row
    await expect.poll(names).toEqual(["Research", "Travel"]);
    expect([failed, worldTelemetry(environment).exceptions()]).toEqual([
        ["UNAUTHORIZED", "SESSION_UNAUTHENTICATED", revoked.message],
        [],
    ]);
});

test("describe a hit of a type the device lacks", async () => {
    const { connect, connection, database, environment } = await serveNotes();
    const alice = connect(users.alice);
    const research = await alice.notebook.create({ spaceId, name: "Research" });
    await alice.note.create({ spaceId, parent: { id: research.id }, title: "Research plan" });

    // grant a frame the notes, and the notebooks without list
    const app = principal.client.reference(Scope.universe.id, "notes-frame");
    await new TestAccess(database, environment).replicateGrant(
        principal.user.reference(Scope.universe.id, users.alice),
        app,
        [
            { permission: notebook.permission("read"), scope: spaceId },
            { permission: note.permission("list"), scope: spaceId },
            { permission: note.permission("read"), scope: spaceId },
        ],
    );

    // follow only the notes on the frame's device
    const storage = await TestDatabase.create([], { environment, dialect: "sqlite" });
    onTestFinished(() => storage.close());
    await DeviceReplica.migrate(storage.database, spaceId, { note });
    const client = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects: { note },
        scope: spaceId,
        caller: principal.user.reference("universe", users.alice),
        remote: connection(users.alice, [app]),
    });
    onTestFinished(() => client.$close());
    const tasks = new TaskGroup();
    onTestFinished(() => tasks.close());
    tasks.run((signal) => client.$follow(signal));

    // search a text that only the home finds
    await expect.poll(() => client.$sync.value.connection.status).toBe("online");
    const found = async () => {
        const searched = client.$search("research", { limit: 5 });
        const { hits } = await searched.read();
        await searched.close();

        return hits.map((hit) => hit.reference.type).toSorted();
    };
    await expect.poll(found).toEqual(["notebook"]);

    // expect the package described, without rows or refusals
    expect([
        client.$objects.value.map((object) => object.name).toSorted(),
        await storage.database.select({ id: notebook.table.id }).from(notebook.table),
        worldTelemetry(environment).exceptions(),
    ]).toEqual([["note", "notebook", "space"], [], []]);
});

test("rank hits as the server does", async () => {
    // serve two notebooks to a device without rows
    const { connect, connection, environment } = await serveNotes();
    const alice = connect(users.alice);
    await alice.notebook.create({ spaceId, name: "Research plan" });
    await alice.notebook.create({ spaceId, name: "Travel plan" });
    const storage = await TestDatabase.create([], { environment, dialect: "sqlite" });
    onTestFinished(() => storage.close());
    await DeviceReplica.migrate(storage.database, spaceId, { notebook, note });
    const client = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects: { notebook, note },
        scope: spaceId,
        caller: principal.user.reference("universe", users.alice),
        remote: connection(users.alice),
    });
    onTestFinished(() => client.$close());
    const tasks = new TaskGroup();
    onTestFinished(() => tasks.close());
    tasks.run((signal) => client.$follow(signal));
    await expect.poll(() => client.$sync.value.connection.status).toBe("online");

    // search an empty text and a word before and after the device follows the older notebook
    const read = async (text: string) => {
        const searched = client.$search(text, { types: [notebook], limit: 5 });
        const { hits } = await searched.read();
        await searched.close();

        return hits.map((hit) => [hit.row["name"], hit.relevance.toFixed(3)]);
    };
    const found = async () => [await read(""), await read("plan")];
    const before = await found();
    const followed = client.notebook.findMany({ where: { name: "Research plan" } }).subscribe();
    onTestFinished(() => followed.close());
    await followed.ready;

    expect(before.map((hits) => hits.map(([name]) => name))).toEqual([
        ["Travel plan", "Research plan"],
        ["Travel plan", "Research plan"],
    ]);
    expect(await found()).toEqual(before);
});

test("count a match the server lacks", async () => {
    // serve a notebook to a device without rows
    const { connect, connection, environment } = await serveNotes();
    await connect(users.alice).notebook.create({ spaceId, name: "Research" });
    const storage = await TestDatabase.create([], { environment, dialect: "sqlite" });
    onTestFinished(() => storage.close());
    await DeviceReplica.migrate(storage.database, spaceId, { notebook, note });
    const client = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects: { notebook, note },
        scope: spaceId,
        caller: principal.user.reference("universe", users.alice),
        remote: connection(users.alice),
    });
    onTestFinished(() => client.$close());
    const tasks = new TaskGroup();
    onTestFinished(() => tasks.close());
    tasks.run((signal) => client.$follow(signal));
    await expect.poll(() => client.$sync.value.connection.status).toBe("online");

    // follow a search the server answered, and create another notebook
    const searched = client.$search("", { types: [notebook], limit: 5, facets: true });
    const found: unknown[] = [];
    tasks.run(async (signal) => {
        for await (const { value, isComplete } of Subscription.watch(searched, signal)) {
            if (isComplete) {
                found.push([
                    value.hits.map((hit) => hit.row["name"]),
                    value.facets?.["type"] ?? null,
                ]);
            }
        }
        await searched.close();
    });
    await expect.poll(() => found.at(-1)).toEqual([["Research"], { notebook: 1 }]);
    await client.notebook.create({ name: "Travel" }).predicted;

    // expect the list and the count to agree
    await expect.poll(() => found.at(-1)).toEqual([["Travel", "Research"], { notebook: 2 }]);
});

test("skip local facet fan-out while online and keep server facet counts", async () => {
    // serve five notebooks so the space exceeds the search page limit
    const { connect, connection, environment } = await serveNotes();
    const server = connect(users.alice);
    for (const name of ["Alpha", "Beta", "Gamma", "Delta", "Epsilon"]) {
        await server.notebook.create({ spaceId, name });
    }
    const storage = await TestDatabase.create([], { environment, dialect: "sqlite" });
    onTestFinished(() => storage.close());
    await DeviceReplica.migrate(storage.database, spaceId, { notebook, note });
    const client = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects: { notebook, note },
        scope: spaceId,
        caller: principal.user.reference("universe", users.alice),
        remote: connection(users.alice),
    });
    onTestFinished(() => client.$close());
    const tasks = new TaskGroup();
    onTestFinished(() => tasks.close());
    tasks.run((signal) => client.$follow(signal));
    await expect.poll(() => client.$sync.value.connection.status).toBe("online");

    // search with limit 2 and facets enabled while online
    const searched = client.$search("", { types: [notebook], limit: 2, facets: true });
    onTestFinished(() => searched.close());
    const result = await searched.read();

    expect(result.hits).toHaveLength(2);
    expect(result.facets?.["type"]).toEqual({ notebook: 5 });
});

test("keep local facets while offline", async () => {
    // create five notebooks locally without connecting to a server
    const { connection, environment } = await serveNotes();
    const storage = await TestDatabase.create([], { environment, dialect: "sqlite" });
    onTestFinished(() => storage.close());
    await DeviceReplica.migrate(storage.database, spaceId, { notebook, note });
    const client = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects: { notebook, note },
        scope: spaceId,
        caller: principal.user.reference("universe", users.alice),
        remote: connection(users.alice),
    });
    onTestFinished(() => client.$close());
    for (const name of ["Alpha", "Beta", "Gamma", "Delta", "Epsilon"]) {
        await client.notebook.create({ name }).predicted;
    }

    // search offline with limit 2 and facets enabled
    const searched = client.$search("", { types: [notebook], limit: 2, facets: true });
    onTestFinished(() => searched.close());
    const result = await searched.read();

    expect(result.hits).toHaveLength(2);
    expect(result.facets?.["type"]).toEqual({ notebook: 5 });
});

test("keep local facets for a device-only type while online", async () => {
    // declare a local-only searchable object type beside a synced replica
    const { connection, environment } = await serveNotes();
    const scratchpad = defineObject(
        {
            name: "scratchpad",
            plural: "scratchpads",
            title: t`${plural(argument("count"), { one: "scratchpad", other: "scratchpads" })}`,
            scope: user,
            storage: "local",
            fields: {},
            traits: [presentable()],
        },
        (method) => ({
            create: method.create(),
        }),
    );
    const storage = await TestDatabase.create([], { environment, dialect: "sqlite" });
    onTestFinished(() => storage.close());
    await DeviceReplica.migrate(storage.database, users.alice, { scratchpad });
    const client = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects: { scratchpad },
        scope: users.alice,
        caller: principal.user.reference("universe", users.alice),
        remote: connection(users.alice),
    });
    onTestFinished(() => client.$close());
    for (let index = 0; index < 3; index++) {
        await client.scratchpad.create({}).predicted;
    }

    // search the device-only type with limit 1 and facets enabled
    const searched = client.$search("", { types: [scratchpad], limit: 1, facets: true });
    onTestFinished(() => searched.close());
    const result = await searched.read();

    expect(result.hits).toHaveLength(1);
    expect(result.facets?.["type"]).toEqual({ scratchpad: 3 });
});

test("still ask the server when the online device holds no rows of the matched type", async () => {
    // serve a notebook on the server while the online device declares only notes and holds no rows
    const { connect, connection, environment } = await serveNotes();
    await connect(users.alice).notebook.create({ spaceId, name: "Remote" });
    const storage = await TestDatabase.create([], { environment, dialect: "sqlite" });
    onTestFinished(() => storage.close());
    await DeviceReplica.migrate(storage.database, spaceId, { note });
    const client = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects: { note },
        scope: spaceId,
        caller: principal.user.reference("universe", users.alice),
        remote: connection(users.alice),
    });
    onTestFinished(() => client.$close());
    const tasks = new TaskGroup();
    onTestFinished(() => tasks.close());
    tasks.run((signal) => client.$follow(signal));
    await expect.poll(() => client.$sync.value.connection.status).toBe("online");

    // search without an explicit type list and receive the server's undeclared row and facets
    const searched = client.$search("Remote", { limit: 5, facets: true });
    onTestFinished(() => searched.close());
    const result = await searched.read();

    expect(result.hits.map((hit) => hit.row["name"])).toEqual(["Remote"]);
    expect(result.facets?.["type"]).toEqual({ notebook: 1 });
});

test("relate a type in two scopes", async () => {
    // open a page over alice's own scope, and a tab of the space over it
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const { connection } = await serveNotes({ simulation, node: "browser" });
    const alice = Identifier.create("user", world);
    const environment = new BrowserSimulation(simulation).environment("browser");
    const objects = { draft };
    const caller = principal.user.reference("universe", alice);
    const election = openElection(
        deviceWorker({
            database: await deviceDatabase(objects, environment),
            objects,
            caller,
            device: principal.device.reference("universe", Identifier.create("device", world)),
            scope: alice,
            remote: (scope: string) => connection(alice).at(scope),
            environment,
        }),
        environment,
    );
    const page = ChannelReplica.open({
        package: import.meta.destack.package.id,
        actor: undefined,
        environment,
        name: "notes",
        objects,
        scope: alice,
        caller,
        election,
    });
    onTestFinished(() => page.$close());
    const tab = page.$at(spaceId, objects);

    // declare the notebooks in one after the other, whose note count reads the notes
    const related = [];
    for (const each of [tab, page]) {
        await each.$declare([notebook.typeReference]);
        related.push([
            each.$objects.value.map(({ name }) => name).toSorted(),
            each.$relations.missingRollup(),
        ]);
    }

    // expect the notes beside the notebooks in both, the space where the device first describes it
    expect(related).toEqual([
        [["draft", "note", "notebook", "space"], undefined],
        [["draft", "note", "notebook"], undefined],
    ]);
});

test("open another scope over a party", async () => {
    // open the space's tab, and a second tab of it over the first one's party
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const { connection } = await serveNotes({ simulation, node: "browser" });
    const alice = Identifier.create("user", world);
    const environment = new BrowserSimulation(simulation).environment("browser");
    const objects = { notebook, note, draft };
    const caller = principal.user.reference("universe", alice);
    const browser = principal.device.reference("universe", Identifier.create("device", world));
    const election = openElection(
        deviceWorker({
            database: await deviceDatabase(objects, environment),
            objects,
            caller,
            device: browser,
            remote: (scope: string) => connection(alice).at(scope),
            environment,
        }),
        environment,
    );
    const tab = ChannelReplica.open({
        package: import.meta.destack.package.id,
        actor: undefined,
        environment,
        name: "notes",
        objects,
        scope: spaceId,
        caller,
        election,
    });
    onTestFinished(() => tab.$close());
    const other = tab.$at(spaceId, { notebook });
    await other.$ready;

    // write through the second tab, close it, then write and read through the first
    await other.notebook.create({ name: "Travel" });
    await other.$close();
    await tab.notebook.create({ name: "Work" });
    const names = (await tab.notebook.findMany({ orderBy: { name: "asc" } })).map(
        (row) => row.name,
    );

    expect(names).toEqual(["Travel", "Work"]);
});

test("share a page's reads among its panels until the last closes", async () => {
    // open a page's tab over its device, and two panels of the space over it, one with drafts
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const { connection } = await serveNotes({ simulation, node: "browser" });
    const alice = Identifier.create("user", world);
    const environment = new BrowserSimulation(simulation).environment("browser");
    const objects = { notebook, note, draft };
    const caller = principal.user.reference("universe", alice);
    const browser = principal.device.reference("universe", Identifier.create("device", world));
    const election = openElection(
        deviceWorker({
            database: await deviceDatabase(objects, environment),
            objects,
            caller,
            device: browser,
            remote: (scope: string) => connection(alice).at(scope),
            environment,
        }),
        environment,
    );
    const tab = ChannelReplica.open({
        package: import.meta.destack.package.id,
        actor: undefined,
        environment,
        name: "notes",
        objects,
        scope: spaceId,
        caller,
        election,
    });
    onTestFinished(() => tab.$close());
    const list = tab.$at(spaceId, { notebook, note, draft });
    const inspector = tab.$at(spaceId, { notebook, note });
    await tab.$ready;

    // record what the page asks its device
    const asked: string[] = [];
    const channel = broadcastChannel("destack:notes", environment);
    onTestFinished(() => channel.close());
    channel.listen({
        receive: (message) => {
            const { frame } = ChannelEnvelope.parse(message);
            const sent = ChannelFrame.parse(frame);
            if (sent.kind === "send") {
                asked.push(sent.send.verb);
            }
        },
    });

    // declare one more type and follow the same notebooks in both panels
    await Promise.all(
        [list, inspector].map(async (each) => await each.$declare([relationship.typeReference])),
    );
    const [listed, inspected] = [list, inspector].map((each) =>
        each.notebook.findMany().subscribe(),
    );
    const followed = present(inspected, "the inspector's notebooks");
    await Promise.all([present(listed, "the list's notebooks").ready, followed.ready]);
    const shared = asked.slice();

    // write in the list, telling its undo listeners alone, and only of what is undone, then close it
    const told: string[] = [];
    list.$undoStack.listen(() => told.push("list"));
    inspector.$undoStack.listen(() => told.push("inspector"));
    await list.draft.create({ text: "Packing list" });
    await list.notebook.create({ name: "Travel" });
    await list.$close();

    // write as the page, and read in the panel left
    await tab.notebook.create({ name: "Work" });
    const names = (await followed.read()).map((row) => row.name).toSorted();

    // expect one question per type and query, and the panel left reading on
    expect({ shared, told, names, isOneParty: list.$party === inspector.$party }).toEqual({
        shared: ["declare", "rows"],
        told: ["list"],
        names: ["Travel", "Work"],
        isOneParty: false,
    });
});

test("show a person in the panels left on a board", async () => {
    // serve who is on a board: one row for each party of a person
    const viewer = defineObject(
        {
            name: "viewer",
            plural: "viewers",
            title: t`${plural(argument("count"), { one: "viewer", other: "viewers" })}`,
            scope: space,
            storage: "ephemeral",
            fields: { owner: field.subject().caller(), party: field.string() },
            constraints: { owner: { kind: "unique", on: ["scope", "owner", "party"] } },
            access: { permissions: ["write"] },
        },
        (method) => ({ create: method.create(), delete: method.delete() }),
    );
    const viewers = definePackage({ ...testIdentity, objects: [viewer] });
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const alice = Identifier.create("user", world);
    const caller = principal.user.reference(Scope.universe.id, alice);
    const home = await TestObjectStore.open({
        packages: [viewers],
        scope: space.reference(Scope.universe.id, spaceId),
        owners: [caller],
        simulation,
        node: "browser",
    });
    onTestFinished(() => home[Symbol.asyncDispose]());

    // open a page's tab over her device, and two panels showing her
    const environment = new BrowserSimulation(simulation).environment("browser");
    const objects = { space, viewer };
    const connection = home.as(alice).connect(viewers);
    const election = openElection(
        deviceWorker({
            database: await deviceDatabase(objects, environment),
            objects,
            caller,
            device: principal.device.reference("universe", Identifier.create("device", world)),
            remote: (scope: string) => connection.at(scope),
            environment,
        }),
        environment,
    );
    const tab = ChannelReplica.open({
        package: import.meta.destack.package.id,
        actor: undefined,
        environment,
        name: "notes",
        objects,
        scope: spaceId,
        caller,
        election,
    });
    onTestFinished(() => tab.$close());
    const panels = [tab.$at(spaceId, objects), tab.$at(spaceId, objects)] as const;
    const [list, page] = panels;
    const shown = await Promise.all(
        panels.map(async (each) => await each.viewer.create({ party: each.$party })),
    );
    const parties = async () => (await tab.viewer.findMany()).map(({ party }) => party).toSorted();
    const both = [list.$party, page.$party].toSorted();
    await vi.waitFor(async () => expect(await parties()).toEqual(both));

    // leave the board in one panel, as its view does, and close it
    await list.viewer.delete({ id: present(shown[0], "the list's viewer").id });
    await list.$close();

    // expect the other panel's alone
    await vi.waitFor(async () => expect(await parties()).toEqual([page.$party]));
});

test("declare described types through the device", async () => {
    // open a device and a tab of local drafts
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const { connection } = await serveNotes({ simulation, node: "browser" });
    const alice = Identifier.create("user", world);
    const environment = new BrowserSimulation(simulation).environment("browser");
    const objects = { draft };
    const caller = principal.user.reference("universe", alice);
    const browser = principal.device.reference("universe", Identifier.create("device", world));
    const election = openElection(
        deviceWorker({
            database: await deviceDatabase(objects, environment),
            objects,
            caller,
            device: browser,
            remote: (scope: string) => connection(alice).at(scope),
            environment,
        }),
        environment,
    );
    const tab = ChannelReplica.open({
        package: import.meta.destack.package.id,
        actor: undefined,
        environment,
        name: "notes",
        objects,
        scope: spaceId,
        caller,
        election,
    });
    onTestFinished(() => tab.$close());
    await tab.$ready;

    // declare the notes package's described types
    const description = await tab.$describe(tab.$scope);
    const types = await description.types(notesPackage.id);
    const type = present(types["note"], "the described note");

    // declare them in the tab with an engine type, twice at once, and follow the notes
    const references = [...Object.values(types), relationship].map((each) => each.typeReference);
    await Promise.all([tab.$declare(references), tab.$declare(references)]);
    const followed = tab.$collection(type).findMany().subscribe();
    await followed.ready;
    const before = await followed.read();

    // create a note through its described type
    await tab.$call(type, "create", { title: "Packing list" });
    const after = await followed.read();
    await followed.close();

    // list the package's types and the tab's, and read none first, then the created note
    expect({
        types: Object.keys(types).toSorted(),
        held: tab.$objects.value.map((each) => each.name).toSorted(),
        isDescribed: type !== note,
        before: before.map((row) => row["title"]),
        after: after.map((row) => row["title"]),
    }).toEqual({
        types: ["edit", "note", "notebook", "reader"],
        held: ["draft", "edit", "note", "notebook", "reader", "relationship", "space"],
        isDescribed: true,
        before: [],
        after: ["Packing list"],
    });
});

test("read through a device restart", async () => {
    // serve a device over one database
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const { connection } = await serveNotes({ simulation, node: "browser" });
    const alice = Identifier.create("user", world);
    const environment = new BrowserSimulation(simulation).environment("browser");
    const database = await deviceDatabase({ draft }, environment);
    const serve = async () =>
        await deviceWorker({
            database,
            objects: { draft },
            caller: principal.user.reference("universe", alice),
            device: principal.device.reference("universe", Identifier.create("device", world)),
            remote: (scope: string) => connection(alice).at(scope),
            environment,
        })(() => undefined, new AbortController().signal);
    const stop = await serve();

    // declare notebooks and follow them
    const party = new ObjectChannel(
        broadcastChannel("destack:notes", environment),
        RequestId.create(environment),
        environment,
    );
    onTestFinished(() => party.close());
    await party.declare(spaceId, [notebook.typeReference], []);
    const followed = party.reads(spaceId, new AbortController().signal).rows(notebook, {});
    onTestFinished(() => followed.close());
    const names = async () => (await followed.read()).map((row) => row["name"]);
    const before = await names();

    // restart the device with unsupported types
    await stop();
    await database.transaction(async (transaction) => {
        await transaction.update(typeDeclaration).set({ description: { format: "another" } });
    });
    const stopNext = await serve();
    onTestFinished(() => stopNext());
    const reopened = await names();

    // write after the restart
    await party.mutate(spaceId, notebook, "create", { name: "Travel" }, undefined);
    await expect.poll(names).toEqual(["Travel"]);
    expect({ before, reopened }).toEqual({ before: [], reopened: [] });
});

test("describe the declared types a party lacks", async () => {
    // serve a device, and declare a package's types for a party that knows none
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const { connection } = await serveNotes({ simulation, node: "browser" });
    const alice = Identifier.create("user", world);
    const environment = new BrowserSimulation(simulation).environment("browser");
    const stop = await deviceWorker({
        database: await deviceDatabase({ draft }, environment),
        objects: { draft },
        caller: principal.user.reference("universe", alice),
        device: principal.device.reference("universe", Identifier.create("device", world)),
        remote: (scope: string) => connection(alice).at(scope),
        environment,
    })(() => undefined, new AbortController().signal);
    onTestFinished(() => stop());
    const declare = async (known: readonly string[]) => {
        // ask as a party of its own
        const party = new ObjectChannel(
            broadcastChannel("destack:notes", environment),
            RequestId.create(environment),
            environment,
        );
        onTestFinished(() => party.close());
        const described = await party.declare(spaceId, [notebook.typeReference], known);

        return described.map((each) => each.name).toSorted();
    };

    // describe the type and those it reads, up to what the party knows, and nothing for a known type
    const [notebookKey, noteKey, spaceKey] = [notebook, note, space].map((each) =>
        ObjectTypeReference.key(each.typeReference),
    );
    expect({
        none: await declare([]),
        reference: await declare([present(spaceKey, "the space's key")]),
        sibling: await declare([present(noteKey, "the note's key")]),
        requested: await declare([present(notebookKey, "the notebook's key")]),
    }).toEqual({
        none: ["note", "notebook", "space"],
        reference: ["note", "notebook"],
        sibling: ["notebook", "space"],
        requested: [],
    });
});

test("describe a store and every type in an outage", async () => {
    // serve notes to the devices of two people in one browser
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const { connection } = await serveNotes({ simulation, node: "browser" });
    const environment = new BrowserSimulation(simulation).environment("browser");
    const outage = ObjectError.of("SERVER_UNAVAILABLE", "server 'notes' is unavailable: it is off");
    const openDevice = async (name: string) => {
        // open the device of a person over a remote that can fail
        const id = Identifier.create("user", world);
        const remote = connection(id).at(spaceId);
        const channel = `destack:${name}`;
        const database = await deviceDatabase({ draft }, environment);
        await DeviceReplica.migrate(database, id, { draft });
        const opened = await BrowserDevice.open({
            database,
            channel: broadcastChannel(channel, environment),
            objects: { draft },
            scope: id,
            caller: principal.user.reference("universe", id),
            remote,
            publisher: (home) => connection(id).at(home),
            deliver: async () => {},
            environment,
        });
        onTestFinished(() => opened.close());
        const party = new ObjectChannel(
            broadcastChannel(channel, environment),
            RequestId.create(environment),
            environment,
        );
        onTestFinished(() => party.close());

        return {
            party,
            fail: (error: Error) => {
                vi.spyOn(remote, "describe").mockRejectedValue(error);
                vi.spyOn(remote, "types").mockRejectedValue(error);
            },
        };
    };
    const first = await openDevice("first");
    const second = await openDevice("second");

    // describe the store and every type, then again in an outage
    const describe = async ({ party }: typeof first) => {
        const types = await party.types(spaceId);

        return {
            store: await party.describe(spaceId),
            types: new Map(types.map((each) => [ObjectDescription.key(each), each])),
        };
    };
    const described = await describe(first);
    await first.party.reconnect();
    first.fail(outage);
    second.fail(outage);
    const offline = await describe(first);

    // describe a type beside the known ones, then one the store does not have
    const noteKey = ObjectTypeReference.key(note.typeReference);
    const known = [...described.types.keys()].filter((key) => key !== noteKey);
    const listed = await first.party.types(spaceId, { types: [note.typeReference], known });
    const unavailable = [
        "SERVICE_UNAVAILABLE",
        "SERVER_UNAVAILABLE",
        "server 'notes' is unavailable: it is off",
    ];
    const refusals = async ({ party }: typeof first) => [
        await refusal(party.describe(spaceId)),
        await refusal(party.types(spaceId)),
    ];
    const other = await refusal(first.party.types(spaceId, { types: [draft.typeReference] }));
    const unread = await refusals(second);

    // refuse what the server refuses
    first.fail(ObjectError.of("FIELD_REQUIRED", "the scope is required"));
    const refused = ["BAD_REQUEST", "FIELD_REQUIRED", "the scope is required"];
    expect({
        offline,
        listed: listed.map((each) => ObjectDescription.key(each)),
        other,
        second: unread,
        refused: await refusals(first),
    }).toEqual({
        offline: described,
        listed: [noteKey],
        other: unavailable,
        second: [unavailable, unavailable],
        refused: [refused, refused],
    });
});

test("forget a removed type offline", async () => {
    // describe two types, then only one
    const simulation = testSimulation();
    const environment = new BrowserSimulation(simulation).environment("browser");
    const { connection } = await serveNotes({ simulation, node: "browser" });
    const id = Identifier.create("user", simulation.environment("test"));
    const remote = connection(id).at(spaceId);
    const person = principal.user.reference("universe", id);
    const [first, second] = await remote.types(spaceId);
    const types = vi.spyOn(remote, "types");
    onTestFinished(() => types.mockRestore());
    const descriptions = new ObjectDescriptionCache(remote, person, environment);
    types.mockResolvedValueOnce([present(first, "a type"), present(second, "another type")]);
    await descriptions.types(spaceId);
    types.mockResolvedValueOnce([present(first, "a type")]);
    await descriptions.types(spaceId);

    // expect the one type offline
    types.mockRejectedValue(ObjectError.of("SERVER_UNAVAILABLE", "server is unavailable"));
    expect(await descriptions.types(spaceId)).toEqual([first]);
});

test("describe a store again over a description of another shape", async () => {
    // store the descriptions of a store and its types
    const simulation = testSimulation();
    const environment = new BrowserSimulation(simulation).environment("browser");
    const { connection } = await serveNotes({ simulation, node: "browser" });
    const id = Identifier.create("user", simulation.environment("test"));
    const remote = connection(id).at(spaceId);
    const person = principal.user.reference("universe", id);
    const read = async () => {
        const descriptions = new ObjectDescriptionCache(remote, person, environment);
        const store = await descriptions.describe(spaceId);
        const types = await descriptions.types(spaceId);
        await descriptions.close();

        return { store, types };
    };
    const described = await read();

    // write each as an engine with another shape does
    const cache = await environment.storage.cache(CACHE_NAMES.description);
    const stored = await cache.keys();
    for (const { url } of stored) {
        await cache.put(url, Response.json({ shape: "other" }));
    }

    expect({ stored: stored.length, again: await read() }).toEqual({
        stored: 2,
        again: described,
    });
});

test("join concurrent type reads on the full answer before filtering known types", async () => {
    // set up two types and hold the single server fetch
    const simulation = testSimulation();
    const environment = new BrowserSimulation(simulation).environment("browser");
    const { connection } = await serveNotes({ simulation, node: "browser" });
    const id = Identifier.create("user", simulation.environment("test"));
    const remote = connection(id).at(spaceId);
    const person = principal.user.reference("universe", id);
    const [first, second] = await remote.types(spaceId);
    const firstType = present(first, "first type");
    const secondType = present(second, "second type");
    const requested = [
        ObjectDescription.reference(firstType),
        ObjectDescription.reference(secondType),
    ];
    const pending = Promise.withResolvers<ObjectDescription[]>();
    const types = vi.spyOn(remote, "types").mockReturnValue(pending.promise);
    onTestFinished(() => types.mockRestore());

    // start one caller knowing the first type and a concurrent caller knowing nothing
    const descriptions = new ObjectDescriptionCache(remote, person, environment);
    const knowingFirst = descriptions.types(spaceId, {
        types: requested,
        known: [ObjectDescription.key(firstType)],
    });
    const knowingNone = descriptions.types(spaceId, { types: requested });
    pending.resolve([firstType, secondType]);

    // expect one server call and each caller filtered by its own known set
    expect(await knowingFirst).toEqual([secondType]);
    expect(await knowingNone).toEqual([firstType, secondType]);
    expect(types).toHaveBeenCalledTimes(1);
    await descriptions.close();
});

test("deliver joined type reads when the first caller aborts", async () => {
    // hold one shared server type read
    const simulation = testSimulation();
    const environment = new BrowserSimulation(simulation).environment("browser");
    const { connection } = await serveNotes({ simulation, node: "browser" });
    const id = Identifier.create("user", simulation.environment("test"));
    const remote = connection(id).at(spaceId);
    const person = principal.user.reference("universe", id);
    const [first] = await remote.types(spaceId);
    const firstType = present(first, "first type");
    const pending = Promise.withResolvers<ObjectDescription[]>();
    const types = vi.spyOn(remote, "types").mockReturnValue(pending.promise);
    onTestFinished(() => types.mockRestore());

    // start two callers, abort the first, then resolve the shared fetch
    const descriptions = new ObjectDescriptionCache(remote, person, environment);
    const cancelled = new AbortController();
    const firstRead = descriptions.types(spaceId, {}, cancelled.signal);
    const secondRead = descriptions.types(spaceId, {});
    cancelled.abort(new DOMException("aborted", "AbortError"));
    await expect(firstRead).rejects.toThrow("aborted");
    pending.resolve([firstType]);

    // expect the second caller to receive the types from the single fetch
    expect(await secondRead).toEqual([firstType]);
    expect(types).toHaveBeenCalledTimes(1);
    await descriptions.close();
});

test("merge concurrent partial and whole type reads in both completion orders", async () => {
    // test both orders: part then whole, and whole then part
    for (const order of ["part-first", "whole-first"] as const) {
        const simulation = testSimulation();
        const environment = new BrowserSimulation(simulation).environment("browser");
        const { connection } = await serveNotes({ simulation, node: "browser" });
        const id = Identifier.create("user", simulation.environment("test"));
        const remote = connection(id).at(spaceId);
        const person = principal.user.reference("universe", id);
        const [first, second] = await remote.types(spaceId);
        const firstType = present(first, "first type");
        const secondType = present(second, "second type");
        const descriptions = new ObjectDescriptionCache(remote, person, environment);
        await descriptions.describe(spaceId);

        // hold both the partial and whole server reads
        const partPending = Promise.withResolvers<ObjectDescription[]>();
        const wholePending = Promise.withResolvers<ObjectDescription[]>();
        const typesSpy = vi
            .spyOn(remote, "types")
            .mockImplementation((_scope, asked) =>
                asked?.types === undefined ? wholePending.promise : partPending.promise,
            );
        onTestFinished(() => typesSpy.mockRestore());

        const partRead = descriptions.types(spaceId, {
            types: [ObjectDescription.reference(firstType)],
        });
        const wholeRead = descriptions.types(spaceId);
        if (order === "part-first") {
            partPending.resolve([firstType]);
            await partRead;
            wholePending.resolve([firstType, secondType]);
            await wholeRead;
        } else {
            wholePending.resolve([firstType, secondType]);
            await wholeRead;
            partPending.resolve([firstType]);
            await partRead;
        }

        // next full read is served from the merged in-memory record with zero server calls
        const after = await descriptions.types(spaceId);
        expect(after.map((each) => ObjectDescription.key(each)).toSorted()).toEqual(
            [ObjectDescription.key(firstType), ObjectDescription.key(secondType)].toSorted(),
        );
        expect(typesSpy).toHaveBeenCalledTimes(2);
        await descriptions.close();
    }
});

test("preserve starting types and do not overwrite a newer version when store digest changes mid-read", async () => {
    // warm a partial read under digest D1 so a subsequent whole read sends known=[first]
    const simulation = testSimulation();
    const environment = new BrowserSimulation(simulation).environment("browser");
    const { connection } = await serveNotes({ simulation, node: "browser" });
    const id = Identifier.create("user", simulation.environment("test"));
    const remote = connection(id).at(spaceId);
    const person = principal.user.reference("universe", id);
    const [first, second] = await remote.types(spaceId);
    const firstType = present(first, "first type");
    const secondType = present(second, "second type");
    const descriptions = new ObjectDescriptionCache(remote, person, environment);
    const storeV1 = await descriptions.describe(spaceId);
    const typesSpy = vi.spyOn(remote, "types");
    const describeSpy = vi.spyOn(remote, "describe");
    onTestFinished(() => {
        typesSpy.mockRestore();
        describeSpy.mockRestore();
    });
    typesSpy.mockResolvedValueOnce([firstType]);
    await descriptions.types(spaceId, { types: [ObjectDescription.reference(firstType)] });

    // start a whole read under D1 (sending known=[first]), then advance to D2 while it is in flight
    const stalePending = Promise.withResolvers<ObjectDescription[]>();
    typesSpy.mockReturnValueOnce(stalePending.promise);
    const staleWhole = descriptions.types(spaceId);

    const storeV2 = { ...storeV1, digest: Digest.parse("b".repeat(64)) };
    describeSpy.mockResolvedValueOnce(storeV2);
    await descriptions.describe(spaceId);
    typesSpy.mockResolvedValueOnce([secondType]);
    expect(await descriptions.types(spaceId)).toEqual([secondType]);

    // resolve the older D1 whole read: caller still gets [first, second], and D2 stays intact
    stalePending.resolve([secondType]);
    const staleAnswer = await staleWhole;
    expect(staleAnswer.map((each) => ObjectDescription.key(each)).toSorted()).toEqual(
        [ObjectDescription.key(firstType), ObjectDescription.key(secondType)].toSorted(),
    );
    expect(await descriptions.types(spaceId)).toEqual([secondType]);
    expect(typesSpy).toHaveBeenCalledTimes(3);
    await descriptions.close();
});

test("reuse stored types while the store digest matches and refetch when it changes", async () => {
    // warm the cache once from the live store
    const simulation = testSimulation();
    const environment = new BrowserSimulation(simulation).environment("browser");
    const { connection } = await serveNotes({ simulation, node: "browser" });
    const id = Identifier.create("user", simulation.environment("test"));
    const remote = connection(id).at(spaceId);
    const person = principal.user.reference("universe", id);
    const first = new ObjectDescriptionCache(remote, person, environment);
    const storedStore = await first.describe(spaceId);
    const storedTypes = await first.types(spaceId);
    await first.close();

    // reopen while the server holds the background store check
    const pendingStore = Promise.withResolvers<Awaited<ReturnType<typeof remote.describe>>>();
    const describeSpy = vi.spyOn(remote, "describe").mockReturnValue(pendingStore.promise);
    const typesSpy = vi.spyOn(remote, "types");
    onTestFinished(() => {
        describeSpy.mockRestore();
        typesSpy.mockRestore();
    });
    const reopened = new ObjectDescriptionCache(remote, person, environment);

    // expect stored store and types at once with zero server type reads
    expect(await reopened.describe(spaceId)).toEqual(storedStore);
    expect(await reopened.types(spaceId)).toEqual(storedTypes);
    expect(describeSpy).toHaveBeenCalledTimes(1);
    expect(typesSpy).toHaveBeenCalledTimes(0);

    // resolve the background check with a new store digest and expect fresh types on next read
    const updatedStore = { ...storedStore, digest: Digest.parse("b".repeat(64)) };
    const updatedTypes = storedTypes.slice(0, 1);
    typesSpy.mockResolvedValueOnce(updatedTypes);
    const refreshing = reopened.describe(spaceId);
    pendingStore.resolve(updatedStore);
    expect(await refreshing).toEqual(updatedStore);
    expect(await reopened.types(spaceId)).toEqual(updatedTypes);
    expect(typesSpy).toHaveBeenCalledTimes(1);
    await reopened.close();
});

test("describe a store with a full disk", async () => {
    // refuse every write of the browser cache
    const simulation = testSimulation();
    const environment = new BrowserSimulation(simulation).environment("browser");
    const full = new Error("quota exceeded");
    vi.spyOn(MemoryResponseCache.prototype, "put").mockRejectedValue(full);
    const report = vi.spyOn(globalThis, "reportError").mockImplementation(() => {});
    onTestFinished(() => void vi.restoreAllMocks());

    // read from a server that answers
    const { connection } = await serveNotes({ simulation, node: "browser" });
    const id = Identifier.create("user", simulation.environment("test"));
    const remote = connection(id).at(spaceId);
    const descriptions = new ObjectDescriptionCache(
        remote,
        principal.user.reference("universe", id),
        environment,
    );
    const described = await descriptions.describe(spaceId);

    // expect the answer of the server and one report
    expect({ described, reports: report.mock.calls }).toEqual({
        described: await remote.describe(spaceId),
        reports: [[full]],
    });
});

test("keep changes through a device restart, each once", async () => {
    // serve a device over one database, its home answering pushes once told
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const { connection, connect } = await serveNotes({ simulation, node: "browser" });
    const alice = Identifier.create("user", world);
    const environment = new BrowserSimulation(simulation).environment("browser");
    const database = await deviceDatabase({ draft }, environment);
    const answering = Promise.withResolvers<void>();
    const serve = async () =>
        await deviceWorker({
            database,
            objects: { draft },
            caller: principal.user.reference("universe", alice),
            device: principal.device.reference("universe", Identifier.create("device", world)),
            remote: (scope: string) =>
                holdRemote(connection(alice).at(scope), answering.promise, new Set(["push"])),
            environment,
        })(() => undefined, new AbortController().signal);
    let stop = await serve();
    onTestFinished(() => stop());
    const restart = async () => {
        await stop();
        stop = await serve();
    };
    const party = new ObjectChannel(
        broadcastChannel("destack:notes", environment),
        RequestId.create(environment),
        environment,
    );
    onTestFinished(() => party.close());
    await party.declare(spaceId, [notebook.typeReference], []);

    // restart while a call is on its way
    const early = party.mutate(spaceId, notebook, "create", { name: "Early" }, undefined);
    await restart();
    const created = await early.predicted;

    // restart between two calls of one change, and before it is committed
    const several = party.mutation(
        spaceId,
        async ({ call }) => {
            const first = await call(notebook, "create", { name: "First" });
            await restart();
            const second = await call(notebook, "create", { name: "Second" });
            await restart();

            return [first, second];
        },
        undefined,
    );
    const both = await several.predicted;

    // restart once each is predicted, then let the home answer
    await restart();
    answering.resolve();
    const answered = [await early, ...(await several)];

    // expect each change once at its home, as it was predicted
    const listed = await connect(alice).notebook.findMany({
        scope: spaceId,
        orderBy: { name: "asc" },
    });
    const identified = schema.array(
        schema.looseObject({ id: schema.string(), name: schema.string() }),
    );
    const read = (values: unknown) => identified.parse(values).map(({ id, name }) => [id, name]);
    const home = read(listed);
    expect(home.map(([, name]) => name)).toEqual(["Early", "First", "Second"]);
    expect({ predicted: read([created, ...both]), answered: read(answered) }).toEqual({
        predicted: home,
        answered: home,
    });
});

test("push changes that fit a message, and refuse one over the limit", async () => {
    // queue five notes of 60,000 letters, one change of 9 MB, and a short note
    const { openDevice, simulation } = await serveNotes();
    const phone = await openDevice(users.alice);
    const { client } = phone;
    for (const title of ["1", "2", "3", "4", "5"]) {
        await client.note.create({ title, text: "a".repeat(60_000) }).predicted;
    }
    const long = client.$mutation(async (batch) => {
        for (let index = 0; index < 90; index += 1) {
            await batch.collection(note).create({ title: "long", text: "a".repeat(100_000) });
        }
    });
    const refused = refusal(long);
    await long.predicted;
    const short = client.note.create({ title: "6" });
    await short.predicted;

    // push them
    phone.online();
    await short;
    const pushes = simulation.telemetry.spans
        .filter((span) => span.name === "destack.outbox.push")
        .map((span) => span.attributes["destack.outbox.mutations"]);

    // expect two long notes in a push at most, and the short one after the refused change
    expect({ pushes, refused: await refused, titles: await phone.titles() }).toEqual({
        pushes: [2, 2, 1, 1, 1],
        refused: ["BAD_REQUEST", "BODY_SIZE_INVALID", "'a push' is invalid: exceeds 8388608 bytes"],
        titles: ["1", "2", "3", "4", "5", "6"],
    });
});

test("push a change after its type became unsupported", async () => {
    // serve a device over one database, its home answering pushes once told
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const { connection, connect } = await serveNotes({ simulation, node: "browser" });
    const alice = Identifier.create("user", world);
    const environment = new BrowserSimulation(simulation).environment("browser");
    const database = await deviceDatabase({ draft }, environment);
    const answering = Promise.withResolvers<void>();
    const opened: BrowserDevice[] = [];
    const serve = async () =>
        await deviceWorker({
            database,
            objects: { draft },
            caller: principal.user.reference("universe", alice),
            device: principal.device.reference("universe", Identifier.create("device", world)),
            remote: (scope: string) =>
                holdRemote(connection(alice).at(scope), answering.promise, new Set(["push"])),
            served: (each) => opened.push(each),
            environment,
        })(() => undefined, new AbortController().signal);
    let stop = await serve();
    onTestFinished(() => stop());
    const party = () => {
        const channel = new ObjectChannel(
            broadcastChannel("destack:notes", environment),
            RequestId.create(environment),
            environment,
        );
        onTestFinished(() => channel.close());

        return channel;
    };

    // create a notebook while its home does not answer
    const tab = party();
    await tab.declare(spaceId, [notebook.typeReference], []);
    const created = tab.mutate(spaceId, notebook, "create", { name: "Travel" }, undefined);
    await created.predicted;

    // restart with an unsupported type
    await stop();
    await database.transaction(async (transaction) => {
        await transaction.update(typeDeclaration).set({ description: { format: "another" } });
    });
    stop = await serve();
    const queued = await database.snapshot().read(mutation).findMany({});

    // declare the type again
    const next = party();
    await next.declare(spaceId, [notebook.typeReference], []);
    const followed = next.reads(spaceId, new AbortController().signal).rows(notebook, {});
    onTestFinished(() => followed.close());
    const shown = (await followed.read()).map((row) => row["name"]);

    // let the home answer
    answering.resolve();
    const state = async () => ({
        waiting: ObjectSync.waiting(nth(opened, 1).client.$sync.value),
        home: (await connect(alice).notebook.findMany({ scope: spaceId })).map(({ name }) => name),
    });
    await expect.poll(state).toEqual({ waiting: 0, home: ["Travel"] });
    expect({ queued: queued.length, shown }).toEqual({ queued: 1, shown: ["Travel"] });
});

test("keep a follow whole through a device restart", async () => {
    // serve a device over one database, its home answering once told
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const { connection } = await serveNotes({ simulation, node: "browser" });
    const alice = Identifier.create("user", world);
    const environment = new BrowserSimulation(simulation).environment("browser");
    const database = await deviceDatabase({ draft }, environment);
    const serve = async (answering: Promise<void>) =>
        await deviceWorker({
            database,
            objects: { draft },
            caller: principal.user.reference("universe", alice),
            device: principal.device.reference("universe", Identifier.create("device", world)),
            remote: (scope: string) =>
                holdRemote(connection(alice).at(scope), answering, new Set(["stream"])),
            environment,
        })(() => undefined, new AbortController().signal);
    const stop = await serve(Promise.resolve());
    const party = new ObjectChannel(
        broadcastChannel("destack:notes", environment),
        RequestId.create(environment),
        environment,
    );
    onTestFinished(() => party.close());
    await party.declare(spaceId, [notebook.typeReference], []);

    // follow a notebook whole, recording each value
    await party.mutate(spaceId, notebook, "create", { name: "Travel" }, undefined);
    const followed = party.reads(spaceId, new AbortController().signal).rows(notebook, {});
    onTestFinished(() => followed.close());
    await followed.ready;
    const seen: (readonly unknown[])[] = [];
    followed.listen({
        next: ({ value }) => void seen.push(value.map((row) => row["name"])),
        error: () => undefined,
        complete: () => undefined,
    });

    // start the next device with its home silent, then answering
    await stop();
    const answering = Promise.withResolvers<void>();
    const stopNext = await serve(answering.promise);
    onTestFinished(() => stopNext());
    for (let turn = 0; turn < 50; turn += 1) {
        await environment.clock.sleep(0);
    }
    const silent = [...seen];
    answering.resolve();
    await party.mutate(spaceId, notebook, "create", { name: "Work" }, undefined).predicted;
    await expect.poll(() => seen.at(-1)?.length).toBe(2);

    expect({ silent, last: seen.at(-1) }).toEqual({
        silent: [["Travel"]],
        last: ["Travel", "Work"],
    });
});

test("send a tab a count once it is complete", async () => {
    // serve a device whose home answers once told, with one notebook in the space
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const { connection } = await serveNotes({ simulation, node: "browser" });
    const alice = Identifier.create("user", world);
    const environment = new BrowserSimulation(simulation).environment("browser");
    const objects = { notebook, note };
    const answering = Promise.withResolvers<void>();
    const stop = await deviceWorker({
        database: await deviceDatabase(objects, environment),
        objects,
        caller: principal.user.reference("universe", alice),
        device: principal.device.reference("universe", Identifier.create("device", world)),
        remote: (scope: string) =>
            holdRemote(connection(alice).at(scope), answering.promise, new Set(["stream"])),
        environment,
    })(() => undefined, new AbortController().signal);
    const party = new ObjectChannel(
        broadcastChannel("destack:notes", environment),
        RequestId.create(environment),
        environment,
    );
    onTestFinished(async () => {
        await party.close();
        await stop();
    });

    // count the notebooks from a tab while the home is silent, then answering
    const source = {
        ...party.reads(spaceId, new AbortController().signal),
        ...ObjectSource.readOnly("a party's query"),
    };
    const query = ObjectCollection.each(source, objects, () => ({
        subject: undefined,
        scope: "space-1",
        installation: undefined,
        moment: { now: environment.clock.now(), timeZone: "UTC" },
    }));
    const counted = query.notebook
        .aggregate({ values: { notebooks: { function: "count" } } })
        .subscribe();
    onTestFinished(() => counted.close());
    const seen: boolean[] = [];
    counted.listen({
        next: ({ isComplete }) => void seen.push(isComplete),
        error: () => undefined,
        complete: () => undefined,
    });
    for (let turn = 0; turn < 50; turn += 1) {
        await environment.clock.sleep(0);
    }
    const silent = [...seen];
    answering.resolve();
    await counted.ready;

    expect({ silent, seen }).toEqual({ silent: [], seen: [true] });
});

test("keep the follows of another scope's types through a device restart", async () => {
    // serve a device in alice's own scope, following notebooks of the space
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const { connection } = await serveNotes({ simulation, node: "browser" });
    const alice = Identifier.create("user", world);
    const environment = new BrowserSimulation(simulation).environment("browser");
    const database = await deviceDatabase({ draft }, environment);
    const serve = async () => {
        const served: BrowserDevice[] = [];
        const stop = await deviceWorker({
            database,
            objects: { draft },
            caller: principal.user.reference("universe", alice),
            device: principal.device.reference("universe", Identifier.create("device", world)),
            scope: alice,
            remote: (scope: string) => connection(alice).at(scope),
            served: (opened) => served.push(opened),
            environment,
        })(() => undefined, new AbortController().signal);

        return { client: nth(served, 0).client, stop };
    };
    const first = await serve();
    await (await first.client.$at(spaceId)).$declare([notebook.typeReference]);
    await first.client.$store.follow("client:tab", [
        { scope: spaceId, queries: [{ object: "notebook", package: notebook.package.id }] },
    ]);

    // stop it, and run the next one before any tab asks for the space
    await first.stop();
    const next = await serve();
    onTestFinished(() => next.stop());
    await next.client.$store.idle();

    // expect the follow, still asked of the space's home
    const followers = (await next.client.$store.followers())
        .filter(({ scope }) => scope === spaceId)
        .flatMap(({ queries }) => queries.map(({ object }) => object));
    expect(followers).toEqual(["notebook"]);
});

test("read and write at a home of an earlier release", async () => {
    // open a page and a device later than their home, whose lanes have no note
    const { openPage, lanesAtHome, declared, telemetry, simulation } = await openLanePages(
        notedLane,
        sourcedLane,
    );
    const earlier = openPage("first", sourcedLane);
    const { id } = await earlier.lane.create({ spaceId, title: "One", source: { kind: "file" } });
    const page = openPage("second", notedLane);
    await page.lane.update({ spaceId, id, title: "One here" });
    const lanes = await page.lane.findMany();

    // change the note, which the home does not know, then this lane and another one
    const other = await page.lane.create({ spaceId, title: "Two", source: { kind: "file" } });
    await page.lane.update({ spaceId, id, note: "New" }).predicted;
    await page.lane.update({ spaceId, id, title: "One later" }).predicted;
    await page.lane.update({ spaceId, id: other.id, title: "Two later" });
    await simulation.sleep(60_000);
    const { push } = page.$sync.value;

    // expect the other lane at the home, and this one's changes waiting in their order
    const reports = new Set(telemetry.take().map(({ message }) => message));
    expect({
        lanes: lanes.map(laneFields),
        home: (await lanesAtHome()).map(laneFields),
        declared: await declared(),
        waiting: ObjectSync.waiting(page.$sync.value),
        refusals: push.refusals,
        failing: push.failing?.error.message,
        reports: [...reports],
    }).toEqual({
        lanes: [{ title: "One here", source: { kind: "file" }, note: null }],
        home: [
            { title: "One here", source: { kind: "file" }, note: null },
            { title: "Two later", source: { kind: "file" }, note: null },
        ],
        declared: [],
        waiting: 2,
        refusals: [],
        failing: 'invalid input: unrecognized key: "note"',
        reports: ['invalid input: unrecognized key: "note"'],
    });
});

test("reopen a device with waiting and refused changes of another scope's type", async () => {
    // serve a device of drafts in alice's own scope, over one database
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const { connection, database: home } = await serveNotes({ simulation, node: "browser" });
    const alice = Identifier.create("user", world);
    const environment = new BrowserSimulation(simulation).environment("browser");
    const database = await deviceDatabase({ draft }, environment);
    const caller = principal.user.reference("universe", alice);
    const browser = principal.device.reference("universe", Identifier.create("device", world));
    const serve = async () => {
        const served: BrowserDevice[] = [];
        const stop = await deviceWorker({
            database,
            objects: { draft },
            caller,
            device: browser,
            scope: alice,
            remote: (scope: string) => connection(alice).at(scope),
            served: (opened) => served.push(opened),
            environment,
        })(() => undefined, new AbortController().signal);

        return { client: nth(served, 0).client, stop };
    };

    // declare notebooks in the space alone, then stop with two changes of them
    const first = await serve();
    await (await first.client.$at(spaceId)).$declare([notebook.typeReference]);
    await first.stop();
    const callsOf = (name: string) => [
        notebook.call("create", {
            id: Identifier.create("notebook", world),
            name,
            ...notebook.scoped("create", spaceId),
        }),
    ];
    const error = Failure.of(
        ObjectError.of("DATABASE_UNAVAILABLE", "database 'notes' is unavailable: it is full"),
    );
    await database.insert(mutation).values([
        { id: RequestId.create(environment), origin: "tab", position: 1, calls: callsOf("Travel") },
        {
            id: RequestId.create(environment),
            origin: "tab",
            position: 2,
            calls: callsOf("Work"),
            state: "rejected",
            error,
        },
    ]);

    // open the device again
    const { client, stop } = await serve();
    onTestFinished(() => stop());

    // expect the waiting change at home, and the refused one listed with its title
    const state = async () => ({
        waiting: ObjectSync.waiting(client.$sync.value),
        refusals: client.$sync.value.push.refusals.map(({ title }) => title),
        home: (await home.select({ name: notebook.table.name }).from(notebook.table)).map(
            ({ name }) => name,
        ),
    });
    await expect.poll(state).toEqual({
        waiting: 0,
        refusals: [notebook.message("create", "failure", notebook.amount(1))],
        home: ["Travel"],
    });
});

test("write the caller again after a connection lost meanwhile", async () => {
    // serve a device whose first answer of its caller is lost with its connection
    const simulation = testSimulation();
    const { connection } = await serveNotes({ simulation });
    const environment = simulation.environment("device");
    const alice = Identifier.create("user", environment);
    const home = connection(alice).at(spaceId);
    const state = new Observable<ObjectConnectionState>(ObjectConnectionState.connecting);
    let asked = 0;
    const storage = await TestDatabase.create(DeviceReplica.tables({ note }), {
        environment,
        dialect: "sqlite",
    });
    onTestFinished(() => storage.close());
    await DeviceReplica.migrate(storage.database, spaceId, { note });

    // open it, noting the errors it reports
    const reported: unknown[] = [];
    const report = vi.spyOn(globalThis, "reportError").mockImplementation((error) => {
        reported.push(error);
    });
    onTestFinished(() => report.mockRestore());
    const client = await DeviceReplica.open({
        environment,
        database: storage.database,
        scope: spaceId,
        caller: principal.user.reference("universe", alice),
        remote: {
            ...holdRemote(home, Promise.resolve(), new Set()),
            connection: state,
            caller: async (scope, signal) => {
                asked += 1;
                if (asked === 1) {
                    throw SyncError.of("CONNECTION_UNAVAILABLE", "connection is unavailable");
                }

                return home.caller(scope, signal);
            },
        },
        objects: { note },
    });
    onTestFinished(() => client.$close());

    // connect, lose the connection, and connect again
    for (const next of ["online", "connecting", "online"] as const) {
        state.set(ObjectConnectionState[next]);
        await simulation.idle();
    }

    expect({ asked, reported }).toEqual({ asked: 2, reported: [] });
});

test("take back a refused creation of a type declared after the device opened", async () => {
    // serve a device of drafts whose home refuses every change
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const { connection } = await serveNotes({ simulation, node: "browser" });
    const alice = Identifier.create("user", world);
    const environment = new BrowserSimulation(simulation).environment("browser");
    const error = Failure.http("FORBIDDEN", "the notebook is forbidden");
    const seen = Promise.withResolvers<void>();
    const served: BrowserDevice[] = [];
    const stop = await deviceWorker({
        database: await deviceDatabase({ draft }, environment),
        objects: { draft },
        caller: principal.user.reference("universe", alice),
        device: principal.device.reference("universe", Identifier.create("device", world)),
        scope: alice,
        remote: (scope: string) => {
            const home = connection(alice).at(scope);

            return {
                ...holdRemote(home, Promise.resolve(), new Set()),
                push: async (_scope, { mutations }) => {
                    await seen.promise;

                    return {
                        outcomes: mutations.map(({ id }) => ({ id, outcome: { error } })),
                        queued: [],
                        watermark: await home.store.watermark({ scope, homes: [] }),
                    };
                },
            };
        },
        served: (opened) => served.push(opened),
        environment,
    })(() => undefined, new AbortController().signal);
    onTestFinished(() => stop());

    // declare notebooks once it is open, and create one
    const client = await nth(served, 0).client.$at(spaceId);
    await client.$declare([notebook.typeReference]);
    const notebooks = client.$collection(notebook);
    const created = notebooks.create({ name: "Travel" });
    const names = async () => (await notebooks.findMany()).map(({ name }) => name);
    const refused = refusal(created);
    await created.predicted;
    const predicted = await names();
    seen.resolve();

    // expect it until its home refuses it
    expect({ predicted, refused: await refused, after: await names() }).toEqual({
        predicted: ["Travel"],
        refused: ["FORBIDDEN", "FORBIDDEN", "the notebook is forbidden"],
        after: [],
    });
});

test("open a device with a refused change of a type nothing describes", async () => {
    // serve a device of drafts in alice's own scope
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const { connection } = await serveNotes({ simulation, node: "browser" });
    const alice = Identifier.create("user", world);
    const environment = new BrowserSimulation(simulation).environment("browser");
    const database = await deviceDatabase({ draft }, environment);
    const browser = principal.device.reference("universe", Identifier.create("device", world));
    const serve = async () => {
        const served: BrowserDevice[] = [];
        const stop = await deviceWorker({
            database,
            objects: { draft },
            caller: principal.user.reference("universe", alice),
            device: browser,
            scope: alice,
            remote: (scope: string) => connection(alice).at(scope),
            served: (opened) => served.push(opened),
            environment,
        })(() => undefined, new AbortController().signal);

        return { client: nth(served, 0).client, stop };
    };

    // stop it with a refused change of a notebook, whose type no client declared
    const first = await serve();
    await first.stop();
    const create = notebook.call("create", {
        id: Identifier.create("notebook", world),
        name: "Travel",
        ...notebook.scoped("create", spaceId),
    });
    const error = Failure.of(
        ObjectError.of("DATABASE_UNAVAILABLE", "database 'notes' is unavailable: it is full"),
    );
    await database.insert(mutation).values([
        {
            id: RequestId.create(environment),
            origin: "tab",
            position: 1,
            calls: [create],
            state: "rejected",
            error,
        },
    ]);

    // open it again, listing the change with a general title
    const { client, stop } = await serve();
    onTestFinished(() => stop());
    const titles = () => client.$sync.value.push.refusals.map(({ title }) => title);
    await expect.poll(titles).toEqual([t`Could not save a change`]);

    // title it by its type once a client declares that
    await (await client.$at(spaceId)).$declare([notebook.typeReference]);
    expect(titles()).toEqual([notebook.message("create", "failure", notebook.amount(1))]);
});

test("read a principal's type through the device", async () => {
    // serve a device of agents
    const agent = defineObject({
        name: "agent",
        plural: "agents",
        title: t`${plural(argument("count"), { one: "agent", other: "agents" })}`,
        scope: user,
        storage: "local",
        fields: { name: field.string() },
        access: { represents: principal.agent, permissions: ["read", "write"] },
    });
    const { party } = await openParty({ agent });
    const followed = party.reads(spaceId, new AbortController().signal).rows(agent, {});
    onTestFinished(() => followed.close());

    expect({ package: agent.typeReference.packageId, rows: await followed.read() }).toEqual({
        package: principal.agent.package.id,
        rows: [],
    });
});

test("refuse a local method without a handler", async () => {
    // declare a local lamp whose switch has no code
    const lamp = defineObject(
        {
            name: "lamp",
            plural: "lamps",
            title: t`${plural(argument("count"), { one: "lamp", other: "lamps" })}`,
            scope: device,
            storage: "local",
            fields: { isOn: field.boolean().default(false) },
            access: {
                permissions: {
                    read: through("device", "use"),
                    create: through("device", "use"),
                    write: through("device", "use"),
                },
            },
        },
        (method) => ({
            create: method.create(),
            toggle: method.mutation({ title: t`Toggle`, permission: "write" }),
        }),
    );

    // open it on a device without a server
    const environment = testSimulation().environment("test");
    const database = await connectBunSqlite(":memory:", [], { environment });
    onTestFinished(() => database.close());
    const self = principal.device.reference("universe", Identifier.create("device", environment));
    await DeviceReplica.migrate(database, self.id, { lamp });
    const client = await DeviceReplica.open({
        environment,
        database,
        objects: { lamp },
        scope: self.id,
        caller: self,
        device: self,
        remote: ObjectRemote.local(() => new TypeError("a lamp has no server")),
    });
    onTestFinished(() => client.$close());

    // create one, then switch it
    const { id } = await client.lamp.create({}).predicted;
    expect(() => client.lamp.toggle({ id })).toThrow(
        new TypeError("method 'lamp.toggle' of a local object has no handler"),
    );
});

test("declare a type with those it reads", async () => {
    // open a device and a tab of local drafts
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const { connection } = await serveNotes({ simulation, node: "browser" });
    const alice = Identifier.create("user", world);
    const environment = new BrowserSimulation(simulation).environment("browser");
    const objects = { draft };
    const caller = principal.user.reference("universe", alice);
    const browser = principal.device.reference("universe", Identifier.create("device", world));
    const election = openElection(
        deviceWorker({
            database: await deviceDatabase(objects, environment),
            objects,
            caller,
            device: browser,
            remote: (scope: string) => connection(alice).at(scope),
            environment,
        }),
        environment,
    );
    const tab = ChannelReplica.open({
        package: import.meta.destack.package.id,
        actor: undefined,
        environment,
        name: "notes",
        objects,
        scope: spaceId,
        caller,
        election,
    });
    onTestFinished(() => tab.$close());
    await tab.$ready;

    // declare the notebook alone
    const description = await tab.$describe(tab.$scope);
    const types = await description.types(notesPackage.id);
    const described = present(types["notebook"], "the described notebook");
    await tab.$declare([described.typeReference]);

    // expect its notes and its space
    expect(tab.$objects.value.map((each) => each.name).toSorted()).toEqual([
        "draft",
        "note",
        "notebook",
        "space",
    ]);
});

test("decide a permission that a declared type adds to a held one", async () => {
    // serve reports, and bulletins that go on archivable objects
    const report = defineObject(
        {
            name: "report",
            plural: "reports",
            title: t`${plural(argument("count"), { one: "report", other: "reports" })}`,
            scope: space,
            fields: { owner: field.subject().caller().hidden() },
            access: { permissions: { read: relation("owner"), write: relation("owner") } },
            traits: [archivable({ by: "write" })],
        },
        (method) => ({ create: method.create() }),
    );
    const bulletin = defineObject(
        {
            name: "bulletin",
            plural: "bulletins",
            title: t`${plural(argument("count"), { one: "bulletin", other: "bulletins" })}`,
            scope: space,
            fields: {},
            access: { permissions: { read: through("parent", "read") } },
            on: [{ trait: "archivable", by: "read" }],
            traits: [nested({ in: "any", add: "announce" })],
        },
        (method) => ({ list: method.list() }),
    );
    const bulletins = definePackage({ ...testIdentity, objects: [report, bulletin] });
    const simulation = testSimulation();
    const alice = Identifier.create("user", simulation.environment("test"));
    const caller = principal.user.reference(Scope.universe.id, alice);
    await using home = await TestObjectStore.open({
        packages: [bulletins],
        scope: space.reference(Scope.universe.id, spaceId),
        owners: [caller],
        simulation,
    });

    // open a device of plain reports, and create one
    const { environment, scope } = home;
    const storage = await TestDatabase.create([], { environment, dialect: "sqlite" });
    onTestFinished(() => storage.close());
    await DeviceReplica.migrate(storage.database, scope, { report });
    const client = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects: { report },
        scope,
        caller,
        remote: home.as(alice).connect(bulletins, { scope }),
    });
    onTestFinished(() => client.$close());
    const tasks = new TaskGroup();
    tasks.run((signal) => client.$run(signal));
    onTestFinished(() => tasks.close());
    const reports = client.report.findMany().subscribe();
    onTestFinished(() => reports.close());
    await reports.ready;
    const { id } = await client.report.create({});

    // declare bulletins, then ask to add one to the report
    await client.$declare([bulletin.typeReference]);
    const parent = report.reference(scope, id);
    const { permission } = bulletin.creationCheck(scope, parent);
    const { permissions } = await client.$permissions(parent).read();

    expect(permissions.includes(permission)).toBe(true);
});

test("permit what the person has yet to confirm", async () => {
    // keep keys that are deleted after a confirmation, in a space of alice's
    const key = defineObject(
        {
            name: "key",
            plural: "keys",
            title: t`${plural(argument("count"), { one: "key", other: "keys" })}`,
            scope: space,
            fields: {},
            access: {
                permissions: {
                    read: through("scope", "read"),
                    create: through("scope", "read"),
                    delete: through("scope", "read"),
                },
                elevated: { delete: { assurance: 2, maxAge: 60_000 } },
            },
        },
        (method) => ({ list: method.list(), create: method.create(), delete: method.delete() }),
    );
    const simulation = testSimulation();
    const alice = principal.user.reference(
        Scope.universe.id,
        Identifier.create("user", simulation.environment("test")),
    );
    const keys = definePackage({ ...testIdentity, objects: [key] });
    await using home = await TestObjectStore.open({
        packages: [keys],
        scope: space.reference(Scope.universe.id, spaceId),
        owners: [alice],
        simulation,
    });

    // let one app delete her keys, and another read them alone
    const { environment, scope } = home;
    const { id } = await home.as(alice).client(keys).key.create({ spaceId: scope });
    const access = new TestAccess(home.database, environment);
    const permits = async (name: string, permissions: readonly ("read" | "delete")[]) => {
        // ask on the app's page whether it may delete the key
        const app = principal.client.reference(Scope.universe.id, name);
        await access.replicateGrant(
            alice,
            app,
            permissions.map((each) => ({ permission: key.permission(each), scope })),
        );
        const storage = await TestDatabase.create([], { environment, dialect: "sqlite" });
        onTestFinished(() => storage.close());
        await DeviceReplica.migrate(storage.database, scope, { key });
        const client = await DeviceReplica.open({
            environment,
            database: storage.database,
            objects: { key },
            scope,
            caller: alice,
            remote: new TestCaller(home, alice, false, [app]).connect(keys, { scope }),
        });
        onTestFinished(() => client.$close());
        const tasks = new TaskGroup();
        tasks.run((signal) => client.$run(signal));
        onTestFinished(() => tasks.close());
        const listed = client.key.findMany().subscribe();
        onTestFinished(() => listed.close());
        await listed.ready;

        // decide every permission of the key with one authorization
        const authorize = vi.spyOn(client.$store, "authorize");
        const isPermitted = await client.$check(key, id, "delete").read();

        return { isPermitted, authorized: authorize.mock.calls.length };
    };

    expect([await permits("keyring", ["read", "delete"]), await permits("list", ["read"])]).toEqual(
        [
            { isPermitted: true, authorized: 1 },
            { isPermitted: false, authorized: 1 },
        ],
    );
});

test("permit a new object of the package", async () => {
    // pin any object in a space of alice's, each pin of the package of its target
    const pin = defineObject(
        {
            name: "pin",
            plural: "pins",
            title: t`${plural(argument("count"), { one: "pin", other: "pins" })}`,
            scope: space,
            fields: { target: field.reference() },
            access: {
                package: "target-package-id",
                permissions: { read: through("scope", "read"), write: through("scope", "write") },
            },
        },
        (method) => ({ list: method.list(), create: method.create() }),
    );
    const simulation = testSimulation();
    const alice = principal.user.reference(
        Scope.universe.id,
        Identifier.create("user", simulation.environment("test")),
    );
    const pins = definePackage({ ...testIdentity, objects: [pin] });
    await using home = await TestObjectStore.open({
        packages: [pins],
        scope: space.reference(Scope.universe.id, spaceId),
        owners: [alice],
        simulation,
    });

    // ask on an app's page whether it may create a pin
    const { environment, scope } = home;
    const access = new TestAccess(home.database, environment);
    const permits = async (name: string, permission: GrantPermission["permission"]) => {
        const app = principal.client.reference(Scope.universe.id, name);
        await access.replicateGrant(alice, app, [{ permission, scope }]);
        const storage = await TestDatabase.create([], { environment, dialect: "sqlite" });
        onTestFinished(() => storage.close());
        await DeviceReplica.migrate(storage.database, scope, { pin });
        const client = await DeviceReplica.open({
            environment,
            database: storage.database,
            objects: { pin },
            scope,
            caller: alice,
            remote: new TestCaller(home, alice, false, [app]).connect(pins, { scope }),
        });
        onTestFinished(() => client.$close());
        const tasks = new TaskGroup();
        tasks.run((signal) => client.$run(signal));
        onTestFinished(() => tasks.close());
        const listed = client.pin.findMany().subscribe();
        onTestFinished(() => listed.close());
        await listed.ready;
        const { permission: create, ...target } = pin.creationCheck(scope);
        const { permissions } = await client.$permissions(target).read();

        return permissions.includes(create);
    };

    // permit it to an app with its package, and refuse an app that reads alone
    const notes = PackageVersion.parse({
        id: "package-01996ab0-0000-7000-8000-0000000000c5",
        name: "@example/notes",
        version: "2026.9.0",
    });
    expect([
        await permits("notes", { packageId: notes.id }),
        await permits("reader", pin.permission("read")),
    ]).toEqual([true, false]);
});

test("declare the types that a type counts", async () => {
    // open a device
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const { connection } = await serveNotes({ simulation, node: "browser" });
    const alice = Identifier.create("user", world);
    const environment = new BrowserSimulation(simulation).environment("browser");
    const database = await deviceDatabase({ draft }, environment);
    const served: BrowserDevice[] = [];
    const stop = await deviceWorker({
        database,
        objects: { draft },
        caller: principal.user.reference("universe", alice),
        device: principal.device.reference("universe", Identifier.create("device", world)),
        scope: alice,
        remote: (scope: string) => connection(alice).at(scope),
        served: (opened) => served.push(opened),
        environment,
    })(() => undefined, new AbortController().signal);
    onTestFinished(stop);
    const { client } = nth(served, 0);

    // declare notebooks in two spaces
    await (await client.$at(spaceId)).$declare([notebook.typeReference]);
    const other = await client.$at(Identifier.create("space", world));
    await other.$declare([notebook.typeReference]);
    expect(other.$objects.value.map((each) => each.name).toSorted()).toEqual([
        "draft",
        "note",
        "notebook",
        "space",
    ]);
});

test("declare one type in two clients at once", async () => {
    // open two clients of the notes' space over one store
    const { client } = await openAlice();
    const notes = await client.$at(spaceId);
    const other = await client.$at(spaceId);

    // declare notebooks in both, reading their table as soon as each has them
    const read = await Promise.all(
        [notes, other].map(async (each) => {
            await each.$declare([notebook.typeReference]);

            return await each.$database.snapshot().read(notebook.table).findMany({});
        }),
    );
    expect(read).toEqual([[], []]);

    // create a notebook in the first
    await notes.$call(notebook, "create", { name: "Travel" }).predicted;
    const notebooks = await notes.$collection(notebook).findMany({});
    expect(notebooks.map(({ name }) => name)).toEqual(["Travel"]);
});

test("ask once for each declared type", async () => {
    // open the notes' space, recording the types it asks its home for
    const asked: string[][] = [];
    const { client } = await openAlice((remote) => ({
        ...remote,
        types: (scope, query, signal) => {
            asked.push((query?.types ?? []).map(({ type }) => type));

            return remote.types(scope, query, signal);
        },
    }));
    const notes = await client.$at(spaceId);

    // declare the notes package's types one by one at once
    await Promise.all([notebook, note, edit].map((type) => notes.$declare([type.typeReference])));
    expect(asked).toEqual([["notebook"], ["note"], ["edit"]]);
});

test("request a type again after a failed request", async () => {
    // fail the first request for types
    const requested: string[][] = [];
    const { client } = await openAlice((remote) => ({
        ...remote,
        types: async (scope, query, signal) => {
            requested.push((query?.types ?? []).map(({ type }) => type));
            if (requested.length === 1) {
                throw ObjectError.of("TYPE_NOT_FOUND", "object type 'notebook' not found");
            }

            return await remote.types(scope, query, signal);
        },
    }));
    const notes = await client.$at(spaceId);

    // declare notebooks beside notes, which the second request leaves to the first
    const settled = await Promise.allSettled([
        notes.$declare([notebook.typeReference]),
        notes.$declare([notebook.typeReference, note.typeReference]),
    ]);

    expect(settled.map(({ status }) => status)).toEqual(["rejected", "fulfilled"]);
    expect(requested).toEqual([["notebook"], ["note"], ["notebook", "note"]]);
});

test("declare a type after a declaration that failed", async () => {
    // open two spaces, the first at a home that describes nothing
    const { client, world } = await openAlice((remote, scope) =>
        scope === spaceId ? remote : { ...remote, types: () => Promise.resolve([]) },
    );
    const broken = await client.$at(Identifier.create("space", world));
    const working = await client.$at(spaceId);

    // declare notebooks in both, the failing one first
    const missing = `object type notebook of '${notebook.package.id}' not found`;
    const [failed, declared] = await Promise.allSettled([
        broken.$declare([notebook.typeReference]),
        working.$declare([notebook.typeReference]),
    ]);

    // expect the second to have them
    expect({ failed, declared }).toEqual({
        failed: { status: "rejected", reason: ObjectError.of("TYPE_NOT_FOUND", missing) },
        declared: { status: "fulfilled", value: undefined },
    });
    expect(working.$objects.value.map((each) => each.name).toSorted()).toEqual([
        "draft",
        "note",
        "notebook",
        "space",
    ]);
});

test("end a declaration before closing", async () => {
    // close the notes' space while it asks for notebooks
    const { client } = await openAlice();
    const notes = await client.$at(spaceId);
    const outcomes: string[] = [];
    void notes.$declare([notebook.typeReference]).then(
        () => outcomes.push("declared"),
        (error: unknown) => outcomes.push(String(error)),
    );
    await notes.$close();

    expect(outcomes).toEqual(["AbortError: the client closed"]);
});

test("write nothing for a declared type", async () => {
    // declare notebooks, then again while watching the writes
    const { client } = await openAlice();
    const notes = await client.$at(spaceId);
    await notes.$declare([notebook.typeReference]);
    const transaction = vi.spyOn(notes.$database, "transaction");
    onTestFinished(() => transaction.mockRestore());
    await notes.$declare([notebook.typeReference]);

    expect(transaction.mock.calls).toEqual([]);
});

test("leave a lent connection open", async () => {
    // replicate notebooks over a connection of alice
    const { connection, connect, simulation } = await serveNotes();
    const environment = simulation.environment("device");
    const alice = Identifier.create("user", environment);
    const caller = principal.user.reference("universe", alice);
    const lent = connection(alice).at(spaceId);
    const first = await connect(alice).notebook.create({ spaceId, name: "Research" });
    const replicate = async () => {
        await using stack = new AsyncDisposableStack();
        const objects = { notebook, note };
        const storage = await TestDatabase.create([], { environment, dialect: "sqlite" });
        stack.defer(() => storage.close());
        await DeviceReplica.migrate(storage.database, spaceId, objects);
        const { database } = storage;
        const client = await DeviceReplica.start(
            { environment, database, objects, scope: spaceId, caller, remote: lent },
            stack,
        );

        return (await client.notebook.findMany({})).map(({ id }) => id);
    };

    // replicate them again over it once the first replica closed
    expect([await replicate(), await replicate()]).toEqual([[first.id], [first.id]]);
});

test("ready space tabs after chains", async () => {
    // open a device whose machine answers only once the tab asked for the space's access rows
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const { connection } = await serveNotes({ simulation, node: "browser" });
    const alice = Identifier.create("user", world);
    const environment = new BrowserSimulation(simulation).environment("browser");
    const objects = { notebook, note, draft };
    const caller = principal.user.reference("universe", alice);
    const browser = principal.device.reference("universe", Identifier.create("device", world));
    const answering = Promise.withResolvers<void>();
    const reached = connection(alice);
    const served: BrowserDevice[] = [];
    const worker = deviceWorker({
        database: await deviceDatabase(objects, environment),
        objects,
        caller,
        device: browser,
        remote: (scope: string) =>
            holdRemote(reached.at(scope), answering.promise, new Set(["stream", "push"])),
        environment,
        served: (opened) => served.push(opened),
    });

    // open the tab on the space, then let the machine answer
    const tab = ChannelReplica.open({
        package: import.meta.destack.package.id,
        actor: undefined,
        environment,
        name: "notes",
        objects,
        scope: spaceId,
        caller,
        election: openElection(worker, environment),
    });
    answering.resolve();
    await tab.$ready;

    // read the space's chain at the device once the tab is ready
    expect(await readChain(nth(served, 0).client.$database)).toEqual([spaceId, Scope.universe.id]);
    await tab.$close();
});

test("reconnect the device's remote from a tab", async () => {
    // open a device whose remote counts its reconnects
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const { connection } = await serveNotes({ simulation, node: "browser" });
    const alice = Identifier.create("user", world);
    const environment = new BrowserSimulation(simulation).environment("browser");
    const objects = { notebook, note, draft };
    const caller = principal.user.reference("universe", alice);
    const browser = principal.device.reference("universe", Identifier.create("device", world));
    const reached = connection(alice);
    let reconnects = 0;
    const worker = deviceWorker({
        database: await deviceDatabase(objects, environment),
        objects,
        caller,
        device: browser,
        remote: (scope: string) => {
            // count the reconnects of the real remote
            const remote = reached.at(scope);
            const reconnect = remote.reconnect.bind(remote);
            remote.reconnect = async () => {
                reconnects += 1;
                await reconnect();
            };

            return remote;
        },
        environment,
    });
    const tab = ChannelReplica.open({
        package: import.meta.destack.package.id,
        actor: undefined,
        environment,
        name: "notes",
        objects,
        scope: spaceId,
        caller,
        election: openElection(worker, environment),
    });
    await tab.$ready;

    // reconnect once through the tab, as a page does after its person consents
    await tab.$reconnect();
    expect(reconnects).toBe(1);
    await tab.$close();
});

test("ready personal tabs after chains", async () => {
    // serve the person's own scope, answering the device only once its tab asked
    const { caller, alice, open, answer, devices } = await openOwnScope();
    const { tab } = open();
    answer();
    await tab.$ready;

    // read the person's chain at the device once the tab is ready
    const { $database: database } = nth(devices, 0).client;
    expect((await Scope.chain(database.snapshot(), alice)).map((link) => link.object.id)).toEqual([
        caller.id,
        Scope.universe.id,
    ]);
    await tab.$close();
});

test("follow memos after local drafts", async () => {
    // write a memo at the person's home, and open a tab reading only local drafts first
    const { alice, open, answer, home } = await openOwnScope();
    answer();
    await home.memo.create({
        userId: alice,
        text: "Call the bank",
    });
    const { tab } = open();
    await tab.$ready;
    const drafts = tab.draft.findMany().subscribe();
    await drafts.ready;

    // read the memo, which the device relays once its replica arrives
    const memos = tab.memo.findMany({ where: { scope: alice } }).subscribe();
    await memos.ready;
    expect((await memos.read()).map((row) => row.text)).toEqual(["Call the bank"]);
    await memos.close();
    await drafts.close();
    await tab.$close();
});

test("hide local objects across users", async () => {
    // run in a world of its own
    const simulation = testSimulation();
    const world = simulation.environment("test");

    const { connection, environment } = await serveNotes({ simulation });
    const [alice, bob] = [Identifier.create("user", world), Identifier.create("user", world)];
    const [laptop, phone] = [
        Identifier.create("device", world),
        Identifier.create("device", world),
    ];

    // open the users' object clients over one local database, as the laptop and as the phone
    const objects = { notebook, note, draft, panel };
    const storage = await TestDatabase.create([], { environment, dialect: "sqlite" });
    await DeviceReplica.migrate(storage.database, "test", objects);
    const openClient = (person: Identifier<"user">, on: string) =>
        DeviceReplica.open({
            environment,
            database: storage.database,
            objects,
            scope: spaceId,
            caller: principal.user.reference("universe", person),
            device: principal.device.reference("universe", on),
            remote: connection(person).at(spaceId),
        });
    const aliceLaptop = await openClient(alice, laptop);
    const bobLaptop = await openClient(bob, laptop);
    const alicePhone = await openClient(alice, phone);

    // write alice's draft and the laptop's panel width as alice on the laptop
    await aliceLaptop.draft.create({ text: "Alice's draft" });
    await aliceLaptop.panel.create({ width: 320 });

    // read both types as each user on each device
    const read = {
        aliceLaptop: await readLocal(aliceLaptop),
        bobLaptop: await readLocal(bobLaptop),
        alicePhone: await readLocal(alicePhone),
    };
    expect(read).toEqual({
        aliceLaptop: { drafts: ["Alice's draft"], panels: [320] },
        bobLaptop: { drafts: [], panels: [320] },
        alicePhone: { drafts: ["Alice's draft"], panels: [] },
    });
    await storage.close();
});

test("refuse foreign local objects", async () => {
    // run in a world of its own
    const simulation = testSimulation();
    const world = simulation.environment("test");

    const { database, environment } = await serveNotes({ simulation });
    const local = { scope: device, storage: "local", fields: {}, permissions: [] } as const;
    const events = await testEvents(database, world);

    // refuse a server for a local type, and local types in the universe, in several scopes or with durable traits
    const draftPackage = definePackage({
        ...testIdentity,
        objects: [draft],
    });
    const drafts = testLocal(defineServer(draftPackage, {}));
    expect([
        failure(() =>
            nth(
                new ObjectStore({
                    servers: [drafts],
                    chain: async () => undefined,
                    environment: environment,
                    origin: { package: draft.package },
                    principal: spacePrincipal(spaceId),
                    callKey: testCallKey,
                    events,
                }).packages,
                0,
            ),
        ),
        failure(() =>
            ObjectDescription.of(
                defineObject({
                    ...local,
                    name: "shared",
                    plural: "shared",
                    title: t`${plural(argument("count"), { one: "shared", other: "shared" })}`,
                    scope: "universe",
                }),
            ),
        ),
        failure(() =>
            ObjectDescription.of(
                defineObject({
                    ...local,
                    name: "spread",
                    plural: "spreads",
                    title: t`${plural(argument("count"), { one: "spread", other: "spreads" })}`,
                    scope: [user, notebook],
                }),
            ),
        ),
        failure(() =>
            ObjectDescription.of(
                defineObject({
                    ...local,
                    name: "sticky",
                    plural: "stickies",
                    title: t`${plural(argument("count"), { one: "sticky", other: "stickies" })}`,
                    traits: [propagated({})],
                }),
            ),
        ),
        failure(() =>
            ObjectDescription.of(
                defineObject(
                    {
                        ...local,
                        name: "remote",
                        plural: "remotes",
                        title: t`${plural(argument("count"), { one: "remote", other: "remotes" })}`,
                        fields: { text: field.string() },
                        access: {
                            permissions: ["write"],
                        },
                    },
                    (method) => ({
                        create: method.create({ isPredicted: false }),
                    }),
                ),
            ),
        ),
    ]).toEqual([
        "local object draft only exists in its scope's store",
        "local object 'shared' must belong to one scope type",
        "local object 'spread' must belong to one scope type",
        "local object 'sticky' cannot have 'propagated'",
        "local object 'remote' cannot run method 'create' outside the client",
    ]);
});

/** Call as a signed-in user who lives inside the given subjects. */
function newCaller(id: string, inside: readonly Subject[], clock: Clock): AccessContext {
    const person = Caller.of(principal.user.reference(Scope.universe.id, id));

    return AccessContext.of({ ...person, groups: [...person.groups, ...inside] }, clock.now());
}

test("serve local objects to signed-in people", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // store a laptop's stickies
    const [ada, bob] = [Identifier.create("user", world), Identifier.create("user", world)];
    const laptop = device.reference(Scope.universe.id, Identifier.create("device", world));
    const storage = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage],
            follows: [],
            tables: [...accessTables, sticky.table],
        }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await new TestAccess(storage.database, world).replicateScope(laptop, device.policy);

    // serve them at the laptop's store
    const store = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        principal: principal.device.reference(Scope.universe.id, laptop.id),
        servers: serversOf([sticky]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: sticky.package },
    });

    // call as ada signed in on the laptop, who lives inside it, and as bob signed in elsewhere
    const callers = {
        ada: newCaller(ada, [{ ...laptop, relation: CONTAINED }], world.clock),
        bob: newCaller(bob, [], world.clock),
    };
    const write = (caller: AccessContext, text: string) =>
        refusal(
            store.mutate(caller, {
                id: RequestId.create(world),
                calls: [sticky.call("create", { deviceId: laptop.id, text })],
            }),
        );
    const list = async (caller: AccessContext) => {
        const listed = store.query(caller, sticky.call("list", { deviceId: laptop.id }));

        return listed.then((page) => page.items.map((row) => row.text), readRefusal);
    };

    // write and list a sticky as each, bob seeing no laptop at all
    expect({
        adaWrites: await write(callers.ada, "Water the plants"),
        bobWrites: await write(callers.bob, "Call home"),
        adaLists: await list(callers.ada),
        bobLists: await list(callers.bob),
    }).toEqual({
        adaWrites: "done",
        bobWrites: ["NOT_FOUND", "OBJECT_NOT_FOUND", "sticky not found"],
        adaLists: ["Water the plants"],
        bobLists: ["NOT_FOUND", "SCOPE_NOT_FOUND", `scope '${laptop.id}' not found`],
    });
});

test("scope local objects to a device", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // store a laptop's stickies
    const laptop = device.reference(Scope.universe.id, Identifier.create("device", world));
    const desk = principal.device.reference(Scope.universe.id, Identifier.create("device", world));
    const storage = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage],
            follows: [],
            tables: [...accessTables, sticky.table],
        }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await new TestAccess(storage.database, world).replicateScope(laptop, device.policy);

    // serve them at the laptop's store, as the laptop
    const itself = principal.device.reference(Scope.universe.id, laptop.id);
    const store = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        principal: itself,
        servers: serversOf([sticky]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: sticky.package },
    });

    // write and list a sticky as the laptop itself and as the desk
    const write = (caller: AccessContext, text: string) =>
        refusal(
            store.mutate(caller, {
                id: RequestId.create(world),
                calls: [sticky.call("create", { deviceId: laptop.id, text })],
            }),
        );
    const list = async (caller: AccessContext) => {
        const listed = store.query(caller, sticky.call("list", { deviceId: laptop.id }));

        return listed.then((page) => page.items.map((row) => row.text), readRefusal);
    };
    const callers = {
        laptop: AccessContext.of(Caller.of(itself), world.clock.now()),
        desk: AccessContext.of(Caller.of(desk), world.clock.now()),
    };

    // let the laptop write and list its own sticky, the desk seeing no laptop at all
    expect({
        laptopWrites: await write(callers.laptop, "Update the drivers"),
        deskWrites: await write(callers.desk, "Back up"),
        laptopLists: await list(callers.laptop),
        deskLists: await list(callers.desk),
    }).toEqual({
        laptopWrites: "done",
        deskWrites: ["NOT_FOUND", "OBJECT_NOT_FOUND", "sticky not found"],
        laptopLists: ["Update the drivers"],
        deskLists: ["NOT_FOUND", "SCOPE_NOT_FOUND", `scope '${laptop.id}' not found`],
    });
});

/** Read the drafts and panel widths a device shows its caller. */
async function readLocal(
    access: Pick<ObjectClient<{ draft: typeof draft; panel: typeof panel }>, "draft" | "panel">,
) {
    // follow both types until read
    const drafts = access.draft.findMany().subscribe();
    const panels = access.panel.findMany().subscribe();
    await Promise.all([drafts.ready, panels.ready]);
    const values = {
        drafts: (await drafts.read()).map((row) => row.text),
        panels: (await panels.read()).map((row) => row.width),
    };
    await Promise.all([drafts.close(), panels.close()]);

    return values;
}

/** Read a call's refusal as its code, reason and message. */
function readRefusal(error: unknown): Promise<"done" | readonly [string, string, string]> {
    return refusal(Promise.reject(error));
}

/** Read the message a definition or construction fails with. */
function failure(build: () => unknown): string {
    try {
        build();
    } catch (error) {
        return error instanceof Error ? error.message : String(error);
    }

    throw new Error("the build did not fail");
}

test("report why a database failed", async () => {
    // let the browser's device worker fail to open its database, as a second holder of its storage does
    const simulation = testSimulation();
    const world = simulation.environment("test");
    simulation.workers.define(DEVICE_WORKER, (scope) => {
        scope.addEventListener("message", () =>
            scope.postMessage({ kind: "failed", message: "InvalidStateError: the handle is held" }),
        );
    });

    // open a tab leading the device through the real worker start
    const alice = Identifier.create("user", world);
    const environment = new BrowserSimulation(simulation).environment("browser");
    const tab = ChannelReplica.open({
        package: import.meta.destack.package.id,
        actor: undefined,
        environment,
        name: "notes",
        objects: { notebook, note, draft },
        scope: spaceId,
        caller: principal.user.reference("universe", alice),
        election: openElection(
            DeviceElection.worker(
                DEVICE_WORKER,
                "notes",
                Promise.resolve({ name: "notes" }),
                environment,
            ),
            environment,
        ),
    });

    expect(await refusal(tab.$ready)).toEqual([
        "SERVICE_UNAVAILABLE",
        "DATABASE_UNAVAILABLE",
        "database 'notes' is unavailable: its worker failed: InvalidStateError: the handle is held",
    ]);
});

/** Read the space's chain as a database holds its scope rows, nearest first. */
async function readChain(database: DatabaseConnection): Promise<string[]> {
    return (await Scope.chain(database.snapshot(), spaceId)).map((link) => link.object.id);
}

/** Open alice's device of drafts in her own scope, reaching each scope as given. */
async function openAlice(
    reach: (remote: ObjectRemote, scope: string) => ObjectRemote = (remote) => remote,
) {
    // serve notes, and a device beside them
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const { connection } = await serveNotes({ simulation, node: "browser" });
    const alice = Identifier.create("user", world);
    const environment = new BrowserSimulation(simulation).environment("browser");
    const served: BrowserDevice[] = [];
    const reached = connection(alice);
    const open = (scope: string) => holdRemote(reached.at(scope), Promise.resolve(), new Set());
    const stop = await deviceWorker({
        database: await deviceDatabase({ draft }, environment),
        objects: { draft },
        caller: principal.user.reference("universe", alice),
        device: principal.device.reference("universe", Identifier.create("device", world)),
        scope: alice,
        remote: (scope: string) => reach(open(scope), scope),
        served: (opened) => served.push(opened),
        environment,
    })(() => undefined, new AbortController().signal);
    onTestFinished(stop);

    return { client: nth(served, 0).client, world };
}

/** Serve a person's own scope with memos, opening tabs over a device answered once told. */
async function openOwnScope() {
    // serve memos at the person's own scope
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const alice = Identifier.create("user", world);
    const caller = principal.user.reference("universe", alice);
    const served = await TestObjectStore.open({
        packages: [memosPackage],
        scope: caller,
        simulation,
        node: "browser",
    });
    onTestFinished(() => served[Symbol.asyncDispose]());

    // open the person's device on their own scope, its machine answering once told
    const environment = new BrowserSimulation(simulation).environment("browser");
    const objects = { memo, draft };
    const browser = principal.device.reference("universe", Identifier.create("device", world));
    const answering = Promise.withResolvers<void>();
    const reached = served.as(alice).connect(memosPackage, { scope: alice });
    const devices: BrowserDevice[] = [];
    const worker = deviceWorker({
        database: await deviceDatabase(objects, environment),
        objects,
        caller,
        device: browser,
        scope: alice,
        remote: (scope: string) =>
            holdRemote(reached.at(scope), answering.promise, new Set(["stream", "push"])),
        environment,
        served: (opened) => devices.push(opened),
    });
    const open = () => ({
        tab: ChannelReplica.open({
            package: import.meta.destack.package.id,
            actor: undefined,
            environment,
            name: "notes",
            objects,
            scope: alice,
            caller,
            election: openElection(worker, environment),
        }),
    });

    return {
        caller,
        alice,
        open,
        answer: () => answering.resolve(),
        devices,
        home: served.as(alice).client(memosPackage),
        world,
    };
}

/** The objects a tab of this device picks under a key, the latest replacing the one before. */
const pick = defineObject(
    {
        name: "pick",
        plural: "picks",
        title: t`${plural(argument("count"), { one: "pick", other: "picks" })}`,
        scope: device,
        storage: "local",
        fields: {
            entry: field.string().immutable(),
            items: field.json(schema.array(ObjectReference)),
        },
        constraints: { entry: { kind: "index", on: ["scope", "entry"], unique: true } },
        access: {
            permissions: {
                read: through("device", "use"),
                create: through("device", "use"),
                write: through("device", "use"),
            },
        },
    },
    (method) => ({ set: method.create({ onConflict: { key: "entry", update: ["items"] } }) }),
);

/** Cards of a space, read by whoever reads the space, nested under each other. */
const card = defineObject(
    {
        name: "card",
        plural: "cards",
        title: t`${plural(argument("count"), { one: "card", other: "cards" })}`,
        scope: space,
        fields: { title: field.string() },
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "read") },
        },
        traits: [nested({ in: "self", optional: true, add: "write" })],
    },
    (method) => ({ create: method.create() }),
);

/** The package serving the cards. */
const cardsPackage = definePackage({ ...testIdentity, objects: [card] });

/** Sheets of a space, whose body whoever reads the space writes. */
const sheet = defineObject(
    {
        name: "sheet",
        plural: "sheets",
        title: t`${plural(argument("count"), { one: "sheet", other: "sheets" })}`,
        scope: space,
        fields: { body: field.text() },
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "read") },
        },
    },
    (method) => ({ create: method.create(), update: method.update() }),
);

/** Shelves of a space, which a page of sheets declares later. */
const shelf = defineObject(
    {
        name: "shelf",
        plural: "shelves",
        title: t`${plural(argument("count"), { one: "shelf", other: "shelves" })}`,
        scope: space,
        fields: {},
        access: { permissions: { read: through("scope", "read") } },
    },
    () => ({}),
);

/** The package serving the sheets and shelves. */
const sheetsPackage = definePackage({ ...testIdentity, objects: [sheet, shelf] });

test("leave typed text on a page once a later build leads its device", async () => {
    // serve a private space alice reads
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const alice = Identifier.create("user", world);
    const caller = principal.user.reference("universe", alice);
    const objects = await TestObjectStore.open({
        packages: [sheetsPackage],
        scope: space.reference(Scope.universe.id, spaceId),
        visibility: "private",
        simulation,
        node: "machine",
    });
    onTestFinished(() => objects[Symbol.asyncDispose]());
    const access = new TestAccess(objects.database, world);
    await access.replicateRelationship(
        space.reference(Scope.universe.id, spaceId),
        "reader",
        caller,
        0,
    );

    // open a page of sheets through alice's device
    const environment = new BrowserSimulation(simulation).environment("browser");
    const types = { sheet };
    const worker = deviceWorker({
        database: await deviceDatabase(types, environment),
        objects: types,
        caller,
        device: principal.device.reference("universe", Identifier.create("device", world)),
        remote: (scope: string) => objects.as(alice).connect(sheetsPackage, { scope }),
        environment,
    });
    const open = async (build: string) => {
        const page = ChannelReplica.open({
            package: import.meta.destack.package.id,
            actor: undefined,
            environment,
            name: "notes",
            objects: types,
            scope: spaceId,
            caller,
            election: openElection(worker, environment, build),
        });
        onTestFinished(() => page.$close());
        await page.$ready;

        return page;
    };
    const earlier = await open("build-1");

    // type into a sheet there
    const { id } = await earlier.sheet.create({ spaceId });
    const body = earlier.$text(sheet, id, "body");
    onTestFinished(() => body.close());
    await body.ready;
    await body.edit((transaction) => transaction.change({ from: 0, to: 0, insert: "Ship it" }));

    // follow its sheets, collecting their failures
    const live = earlier.sheet.findMany().subscribe();
    onTestFinished(() => live.close());
    await live.ready;
    const failures: unknown[] = [];
    const stop = live.listen({
        next: () => undefined,
        error: (error) => failures.push(error),
        complete: () => undefined,
    });
    onTestFinished(stop);

    // write from a page of a later build, which leads the device
    await simulation.sleep(1);
    const later = await open("build-2");
    await later.sheet.create({ spaceId });

    // expect the earlier page's text and sheets as they were, and its later sends refused
    const refused = [
        "CONFLICT",
        "BUILD_CONFLICT",
        "cannot lead device 'notes': a later page runs build 'build-2'",
    ];
    const written = await refusal(earlier.sheet.create({ spaceId }).predicted);
    const read = await refusal(earlier.sheet.get({ id }));
    const typed = await refusal(
        Promise.try(() =>
            body.edit((transaction) => transaction.change({ from: 0, to: 0, insert: "Now " })),
        ),
    );
    expect({
        text: body.read().read().text(),
        sheets: live.latest()?.value.map((row) => row.id),
        failures,
        written,
        read,
        typed,
    }).toEqual({
        text: "Ship it",
        sheets: [id],
        failures: [],
        written: refused,
        read: refused,
        typed: refused,
    });
});

test("write and read a text field through a tab", async () => {
    // serve a private space alice reads
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const alice = Identifier.create("user", world);
    const caller = principal.user.reference("universe", alice);
    const objects = await TestObjectStore.open({
        packages: [sheetsPackage],
        scope: space.reference(Scope.universe.id, spaceId),
        visibility: "private",
        simulation,
        node: "machine",
    });
    onTestFinished(() => objects[Symbol.asyncDispose]());
    const access = new TestAccess(objects.database, world);
    await access.replicateRelationship(
        space.reference(Scope.universe.id, spaceId),
        "reader",
        caller,
        0,
    );

    // open a tab of sheets through alice's device
    const environment = new BrowserSimulation(simulation).environment("browser");
    const types = { sheet };
    const browser = principal.device.reference("universe", Identifier.create("device", world));
    const worker = deviceWorker({
        database: await deviceDatabase(types, environment),
        objects: types,
        caller,
        device: browser,
        remote: (scope: string) => objects.as(alice).connect(sheetsPackage, { scope }),
        environment,
    });
    const tab = ChannelReplica.open({
        package: import.meta.destack.package.id,
        actor: undefined,
        environment,
        name: "notes",
        objects: types,
        scope: spaceId,
        caller,
        election: openElection(worker, environment),
    });
    onTestFinished(() => tab.$close());
    await tab.$ready;

    // create a sheet, follow it as its page does, and write its body through the tab
    const { id } = await tab.sheet.create({ spaceId });
    const followed = tab.sheet.findMany().subscribe();
    onTestFinished(() => followed.close());
    await followed.ready;
    const body = tab.$text(sheet, id, "body");
    onTestFinished(() => body.close());

    // type into the empty body key by key at once, without waiting, as an editor does
    const typed = "Ship it"
        .split("")
        .map((key, index) =>
            body.edit((transaction) => transaction.change({ from: index, to: index, insert: key })),
        );
    await Promise.all(typed);

    // hold shelves too while following the body, as a page reading another type does
    const texts: string[] = [];
    const watching = new AbortController();
    const watched = (async () => {
        for await (const rope of body.watch(watching.signal)) {
            texts.push(rope.read().text());
        }
    })().catch((error: unknown) => {
        // end once aborted
        if (error !== watching.signal.reason) {
            throw error;
        }
    });
    await tab.$declare([shelf.typeReference]);
    const shelves = tab.$collection(shelf).findMany().subscribe();
    onTestFinished(() => shelves.close());
    await shelves.ready;
    // stop recording
    watching.abort();
    await watched;

    // read the reasons the device's predictions rebased
    const rebased = simulation.telemetry.logs
        .filter((record) => record.eventName === "destack.prediction.rebased")
        .map((record) => record.attributes?.["destack.prediction.reason"]);

    // expect the tab to hold the declared types, and the body to keep its text throughout
    expect({
        held: tab.$objects.value.map((each) => each.name),
        text: body.read().read().text(),
        texts: [...new Set(texts)],
        divergences: rebased.filter((reason) => reason === "divergence").length,
    }).toEqual({
        held: ["sheet", "text-chunk", "text-node", "shelf"],
        text: "Ship it",
        texts: ["Ship it"],
        divergences: 0,
    });
});

test("write a text once while a hidden tab gives the device away", async () => {
    // serve a space alice reads
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const alice = Identifier.create("user", world);
    const caller = principal.user.reference("universe", alice);
    const objects = await TestObjectStore.open({
        packages: [sheetsPackage],
        scope: space.reference(Scope.universe.id, spaceId),
        simulation,
        node: "machine",
    });
    onTestFinished(() => objects[Symbol.asyncDispose]());

    // define the device's worker, which serves for the tab that started it
    const browsers = new BrowserSimulation(simulation);
    const types = { sheet };
    const browser = principal.device.reference("universe", Identifier.create("device", world));
    const database = await deviceDatabase(types, browsers.environment("first"));
    const led: string[] = [];
    const open = async (message: unknown) => {
        const { tab } = schema.object({ tab: schema.string() }).parse(message);
        led.push(tab);
        const environment = browsers.environment(tab);
        await DeviceReplica.migrate(database, alice, types);
        const remote = (home: string) => objects.as(alice).connect(sheetsPackage, { scope: home });

        return await BrowserDevice.open({
            database,
            channel: broadcastChannel("destack:notes", environment),
            objects: types,
            scope: spaceId,
            caller,
            device: browser,
            remote: remote(spaceId),
            publisher: remote,
            deliver: async () => {},
            environment,
        });
    };
    simulation.workers.define(DEVICE_WORKER, (scope) => {
        scope.addEventListener(
            "message",
            (event) => void BrowserDevice.start(scope, open, event.data),
            { once: true },
        );
    });

    // open a tab that leads the device, then a second one
    const openTab = async (tab: string) => {
        const environment = browsers.environment(tab);
        const worker = DeviceElection.worker(
            DEVICE_WORKER,
            "notes",
            Promise.resolve({ tab }),
            environment,
        );
        const opened = ChannelReplica.open({
            package: import.meta.destack.package.id,
            actor: undefined,
            environment,
            name: "notes",
            objects: types,
            scope: spaceId,
            caller,
            election: openElection(worker, environment),
        });
        onTestFinished(() => opened.$close());
        await opened.$ready;

        return { environment, client: opened };
    };
    const first = await openTab("first");
    const second = await openTab("second");

    // open a sheet's body in the second tab
    const { id } = await second.client.sheet.create({ spaceId });
    const body = second.client.$text(sheet, id, "body");
    onTestFinished(() => body.close());
    const type = async (key: string, index: number) =>
        await body.edit((transaction) =>
            transaction.change({ from: index, to: index, insert: key }),
        );

    // type while the hidden first tab is asked for the device
    first.environment.display.turn("hidden");
    const typed = "Ship it on Friday".split("").map(async (key, index) => {
        const written = type(key, index);
        if (index === 8) {
            second.environment.broadcast.open("destack:notes:handover").send(null);
        }
        await written;
    });
    await Promise.all(typed);

    // expect the second tab to lead, and every key once in the tab and at the home
    const sheets = await second.client.sheet.findMany();
    expect({ led, text: body.read().read().text(), sheets: sheets.length }).toEqual({
        led: ["first", "second"],
        text: "Ship it on Friday",
        sheets: 1,
    });
});

/** Errands of a space, with what each needs. */
const errand = defineObject(
    {
        name: "errand",
        plural: "errands",
        title: t`${plural(argument("count"), { one: "errand", other: "errands" })}`,
        scope: space,
        fields: { name: field.string() },
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "read") },
        },
    },
    (method) => ({ create: method.create() }),
);

/** Something an errand needs. */
const need = defineObject(
    {
        name: "need",
        plural: "needs",
        title: t`${plural(argument("count"), { one: "need", other: "needs" })}`,
        scope: space,
        fields: {
            errand: field.reference(errand, { delete: "cascade" }).local().inverse("needs"),
            name: field.string(),
        },
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "read") },
        },
    },
    (method) => ({ create: method.create() }),
);

/** A type of the errands' package that its home lacks. */
const ghost = defineObject(
    {
        name: "ghost",
        plural: "ghosts",
        title: t`${plural(argument("count"), { one: "ghost", other: "ghosts" })}`,
        scope: space,
        fields: { name: field.string() },
        access: { permissions: { read: through("scope", "read") } },
    },
    () => ({}),
);

/** The package serving the errands and their needs. */
const errandsPackage = definePackage({ ...testIdentity, objects: [errand, need] });

/** Open tabs over a device that knows no errands, whose home describes only requested types. */
async function openErrands() {
    // serve an errand with a need
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const alice = Identifier.create("user", world);
    const caller = principal.user.reference("universe", alice);
    const served = await TestObjectStore.open({
        packages: [errandsPackage],
        scope: space.reference(Scope.universe.id, spaceId),
        simulation,
        node: "machine",
    });
    onTestFinished(() => served[Symbol.asyncDispose]());
    const home = served.as(alice).client(errandsPackage);
    const packing = await home.errand.create({ spaceId, name: "Pack" });
    const parent = errand.reference(spaceId, packing.id);
    await home.need.create({ spaceId, errand: parent, name: "Suitcase" });

    // record the types the device requests, and skip their siblings
    const requested: string[][] = [];
    let isOffline = false;
    const remote = (scope: string): ObjectRemote => {
        if (isOffline) {
            return ObjectRemote.unanswered();
        }
        const connected = served.as(alice).connect(errandsPackage, { scope });

        return {
            ...holdRemote(connected, Promise.resolve(), new Set()),
            types: async (of, query, signal) => {
                const names = (query?.types ?? []).map(({ type }) => type);
                requested.push(names);
                const described = await connected.types(of, query, signal);

                return described.filter(({ name }) => name !== "need" || names.includes(name));
            },
        };
    };

    // share the device between tabs
    const environment = new BrowserSimulation(simulation).environment("browser");
    const worker = deviceWorker({
        database: await deviceDatabase({ draft }, environment),
        objects: { draft },
        caller,
        device: principal.device.reference("universe", Identifier.create("device", world)),
        remote,
        environment,
    });
    const open = <const Objects extends Record<string, ObjectType>>(objects: Objects) => {
        const tab = ChannelReplica.open({
            package: import.meta.destack.package.id,
            actor: undefined,
            environment,
            name: "notes",
            objects,
            scope: spaceId,
            caller,
            election: openElection(worker, environment),
        });
        onTestFinished(() => tab.$close());

        return tab;
    };

    const disconnect = () => {
        isOffline = true;
    };

    return { open, requested, disconnect };
}

/** Read the errands of a tab with the names of their needs. */
async function readErrands(tab: Pick<ObjectReplica, "$source" | "$context">): Promise<unknown> {
    const errands = ObjectCollection.each(tab.$source, { errand, need }, () => tab.$context());
    const found = errands.errand.findMany({ with: { needs: true } }).subscribe();
    try {
        await found.ready;

        return (await found.read()).map((row) => [row.name, row.needs.map(({ name }) => name)]);
    } finally {
        await found.close();
    }
}

test("include a relation of a listed type", async () => {
    const { open, requested } = await openErrands();
    const read = await readErrands(open({ errand, need }));

    // expect both types in one request
    expect({ read, requested }).toEqual({
        read: [["Pack", ["Suitcase"]]],
        requested: [["errand", "need"]],
    });
});

test("include a relation of a type declared later", async () => {
    const { open, requested } = await openErrands();
    const tab = open({ errand });
    await tab.$declare([need.typeReference]);
    const read = await readErrands(tab);

    expect({ read, requested }).toEqual({
        read: [["Pack", ["Suitcase"]]],
        requested: [["errand", "need"]],
    });
});

test("read types beside an unknown one", async () => {
    const { open } = await openErrands();
    const tab = open({ errand, ghost, need });
    const read = await readErrands(tab);
    const missing = await refusal(tab.ghost.findMany().subscribe().ready);

    // expect only the unknown one refused
    expect({ read, missing }).toEqual({
        read: [["Pack", ["Suitcase"]]],
        missing: [
            "NOT_FOUND",
            "TYPE_NOT_FOUND",
            `object type ghost of '${ghost.package.id}' not found`,
        ],
    });
});

test("include a relation once another tab leads", async () => {
    const { open } = await openErrands();
    const first = open({ errand });
    await first.$ready;
    const second = open({ errand, need });
    await second.$ready;
    await first.$close();

    expect(await readErrands(second)).toEqual([["Pack", ["Suitcase"]]]);
});

test("include a relation offline", async () => {
    // read online, then open another tab offline
    const { open, requested, disconnect } = await openErrands();
    const first = open({ errand, need });
    await readErrands(first);
    await first.$close();
    disconnect();
    const read = await readErrands(open({ errand, need }));

    expect({ read, requested }).toEqual({
        read: [["Pack", ["Suitcase"]]],
        requested: [["errand", "need"]],
    });
});

/** List lanes' names in order. */
function laneNames(lanes: readonly { readonly name: string }[]): string[] {
    return lanes.map((lane) => lane.name).toSorted();
}

/** Connect a caller to a package's store over sockets that a test ends. */
function openLink(caller: TestCaller, handle: Package, environment: Environment) {
    // end the open sockets, as a lost network does
    const authorize = caller.authorize(handle);
    const network = caller.network(handle);
    const sockets: ReturnType<typeof network.websocket>[] = [];
    let isOff = false;
    const end = () => {
        for (const socket of sockets.splice(0)) {
            socket.close();
        }
    };

    return {
        /** Connect to a scope's store. */
        connect: (scope: string) =>
            ObjectConnection.open({
                scope,
                url: TEST_CONNECTION_URL,
                authorize: async (upgrade) => {
                    if (isOff) {
                        throw homeOff();
                    }

                    return await authorize(upgrade);
                },
                network: {
                    ...network,
                    websocket: (url, protocols = []) => {
                        const socket = network.websocket(url, protocols);
                        sockets.push(socket);

                        return socket;
                    },
                },
                environment,
            }),
        /** Turn the home off. */
        disconnect: () => {
            isOff = true;
            end();
        },
        /** Turn the home on again. */
        reconnect: () => {
            isOff = false;
        },
    };
}

/** Serve a release of lanes to pages on a device that has a release of them. */
async function openLanePages(local: ObjectType, served: ObjectType) {
    // serve lanes whose title became a name
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const caller = principal.user.reference("universe", users.alice);
    const lanes = definePackage(
        { ...testIdentity, objects: [served] },
        { package: served.package },
    );
    const objects = await TestObjectStore.open({
        packages: [lanes],
        scope: space.reference(Scope.universe.id, spaceId),
        simulation,
        node: "machine",
    });
    onTestFinished(() => objects[Symbol.asyncDispose]());

    // define the device's worker with the release it has
    const browsers = new BrowserSimulation(simulation);
    const types = { lane: local };
    const database = await deviceDatabase(types, browsers.environment("first"));
    const link = openLink(objects.as(users.alice), lanes, objects.environment);
    const open = async () => {
        const environment = browsers.environment("first");
        await DeviceReplica.migrate(database, users.alice, types);

        return await BrowserDevice.open({
            database,
            channel: broadcastChannel("destack:lanes", environment),
            objects: types,
            scope: spaceId,
            caller,
            device: principal.device.reference("universe", Identifier.create("device", world)),
            remote: link.connect(spaceId),
            publisher: link.connect,
            deliver: async () => {},
            environment,
        });
    };
    simulation.workers.define(DEVICE_WORKER, (scope) => {
        scope.addEventListener(
            "message",
            (event) => void BrowserDevice.start(scope, open, event.data),
            { once: true },
        );
    });

    // open a page with its own release of the lanes
    const openPage = <Lane extends ObjectType>(
        page: string,
        lane: Lane,
        packageId = lane.package.id,
    ) => {
        const environment = browsers.environment(page);
        const worker = DeviceElection.worker(
            DEVICE_WORKER,
            "lanes",
            Promise.resolve({}),
            environment,
        );
        const opened = ChannelReplica.open({
            package: packageId,
            actor: undefined,
            environment,
            name: "lanes",
            objects: { lane },
            scope: spaceId,
            caller,
            election: openElection(worker, environment),
        });
        onTestFinished(() => opened.$close());

        return opened;
    };

    // read the names at the home
    const named = definePackage(
        { ...testIdentity, objects: [labelledLane] },
        { package: labelledLane.package },
    );
    const home = objects.as(users.alice).client(named).lane;
    const atHome = async () => laneNames(await home.findMany({ scope: spaceId }));

    const { disconnect } = link;

    // list the releases of the types the device stored
    const declared = async () => {
        const records = await database.select().from(typeDeclaration);
        const versions = records.map((record) => ObjectDescription.parse(record.description));

        return versions.filter(({ name }) => name === "lane").map((each) => each.package.version);
    };

    // read the lanes at the home in its own release
    const lanesAtHome = async () =>
        await objects.as(users.alice).connect(lanes, { scope: spaceId }).list(served);

    return {
        openPage,
        atHome,
        lanesAtHome,
        declared,
        disconnect,
        telemetry: worldTelemetry(world),
        simulation,
    };
}

test("show a queued change throughout an upgrade", async () => {
    // change a lane of an earlier page without a connection
    const { openPage, disconnect, telemetry, simulation } = await openLanePages(
        sourcedLane,
        sourcedLane,
    );
    const page = openPage("first", sourcedLane);
    const { id } = await page.lane.create({ spaceId, title: "One", source: { kind: "file" } });
    await page.lane.findMany();
    disconnect();
    await page.lane.update({ spaceId, id, title: "Two" }).predicted;

    // follow the lanes while a later page upgrades the device
    const names: unknown[] = [];
    const stopping = new AbortController();
    const following = (async () => {
        for await (const lanes of page.lane.findMany().watch(stopping.signal)) {
            names.push(lanes.map(({ title }) => title));
        }
    })().catch((error: unknown) => {
        if (!stopping.signal.aborted) {
            throw error;
        }
    });
    await simulation.sleep(1000);
    const later = openPage("second", notedLane);
    const upgraded = (await later.lane.findMany()).map(laneFields);
    await simulation.sleep(1000);
    telemetry.take();
    stopping.abort();
    await following;

    // expect the change in every value
    expect({
        isRepeated: names.length > 1,
        names: [...new Set(names.map(String))],
        upgraded,
    }).toEqual({
        isRepeated: true,
        names: ["Two"],
        upgraded: [{ title: "Two", source: { kind: "file" }, note: null }],
    });
});

test("convert the calls of an earlier page", async () => {
    // open a page of each release on a device with the later one
    const { openPage, atHome } = await openLanePages(labelledLane, labelledLane);
    const later = openPage("first", labelledLane);
    await later.$ready;
    const earlier = openPage("second", titledLane);

    // write from both pages, the earlier one by single calls and in one mutation
    const { id } = await later.lane.create({ spaceId, name: "Later" });
    await earlier.lane.create({ spaceId, title: "Earlier" });
    await earlier.lane.update({ spaceId, id, title: "Renamed" });
    await earlier.$mutation(async (context) => {
        await context.collection(titledLane).create({ title: "Together" });
    });

    // expect the names on the device and at the home
    expect({
        device: laneNames(await later.lane.findMany()),
        home: await atHome(),
    }).toEqual({
        device: ["Earlier", "Renamed", "Together"],
        home: ["Earlier", "Renamed", "Together"],
    });
});

test("upgrade a device to the release of a later page", async () => {
    // open a page of each release on a device with the earlier one
    const { openPage, atHome } = await openLanePages(titledLane, labelledLane);
    const earlier = openPage("first", titledLane);
    await earlier.$ready;
    const later = openPage("second", labelledLane);

    // write a mutation as the later page's first action
    await later.$mutation(async (context) => {
        await context.collection(labelledLane).create({ name: "Together" });
    });

    // expect the name on the device and at the home
    expect({
        device: laneNames(await later.lane.findMany()),
        home: await atHome(),
    }).toEqual({ device: ["Together"], home: ["Together"] });
});

test("upgrade the types of the page's package alone", async () => {
    // open a view of another package with later lanes, then one of the lanes' package
    const { openPage, declared } = await openLanePages(titledLane, titledLane);
    const other = openPage("first", labelledLane, objectPackage.id);
    await other.$ready;
    const others = await declared();
    const own = openPage("second", labelledLane);
    await own.$ready;

    // expect the device to replace the lanes for their own package alone
    expect({ others, own: await declared() }).toEqual({ others: [], own: ["2026.9.1"] });
});

test("upgrade a device offline", async () => {
    // read a lane on a device with the earlier release, then lose the home
    const { openPage, disconnect, telemetry } = await openLanePages(titledLane, titledLane);
    const earlier = openPage("first", titledLane);
    await earlier.lane.create({ spaceId, title: "Cached" });
    await earlier.lane.findMany();
    disconnect();

    // write from a later page as its first action
    const later = openPage("second", labelledLane);
    await later.lane.create({ spaceId, name: "Offline" }).predicted;

    // expect both lanes on the later page, and one report of the lost home
    const names = laneNames(await later.lane.findMany());
    const reports = telemetry.take().map(({ message }) => message);
    expect({ names, reports }).toEqual({
        names: ["Cached", "Offline"],
        reports: [
            `connection is unavailable: the credential for '${TEST_CONNECTION_URL}' did not arrive: server is unavailable: it is off`,
        ],
    });
});

test("run a step before opening changes the tables", async () => {
    // store a lane of the earlier release
    const environment = testSimulation().environment("device");
    const storage = await TestDatabase.create([], { environment });
    const plans: boolean[] = [];
    let stop: Error | undefined;
    const openLanes = async (lane: ObjectType) => {
        const opened = await DeviceReplica.open({
            environment,
            database: storage.database,
            objects: { lane },
            scope: spaceId,
            caller: principal.user.reference("universe", users.alice),
            remote: ObjectRemote.unanswered(),
            beforeApply: async ({ isAdding }) => {
                plans.push(isAdding);
                if (stop !== undefined) {
                    throw stop;
                }
            },
        });
        await opened.$close();
    };
    await openLanes(titledLane);

    // fail before the later release's change, open the earlier release again, then change it
    stop = new Error("stopped");
    await expect(openLanes(labelledLane)).rejects.toBe(stop);
    stop = undefined;
    await openLanes(titledLane);
    await openLanes(labelledLane);

    // expect the new tables, no step for the same tables, and the change twice
    expect(plans).toEqual([true, false, false]);
});

test("open an earlier page offline over later types", async () => {
    // store a lane of the later release on a device without the type, then close it
    const { openPage, disconnect, declared, telemetry } = await openLanePages(draft, labelledLane);
    const first = openPage("first", labelledLane);
    await first.lane.create({ spaceId, name: "Cached" });
    await first.lane.findMany();
    await first.$close();
    disconnect();

    // write from an earlier page, which starts the device again
    const earlier = openPage("second", titledLane);
    await earlier.lane.create({ spaceId, title: "Offline" }).predicted;

    // expect both lanes in the later release, which the device still has, and one report of the lost home
    const later = openPage("third", labelledLane);
    const names = laneNames(await later.lane.findMany());
    const reports = telemetry.take().map(({ message }) => message);
    expect({ names, declared: await declared(), reports }).toEqual({
        names: ["Cached", "Offline"],
        declared: ["2026.9.1"],
        reports: [
            `connection is unavailable: the credential for '${TEST_CONNECTION_URL}' did not arrive: server is unavailable: it is off`,
        ],
    });
});

/** Define a later release of lanes with names, each converted from an expression. */
function namedLane(version: string, name: Expression) {
    return defineObject(
        {
            name: "lane",
            plural: "lanes",
            title: t`${plural(argument("count"), { one: "lane", other: "lanes" })}`,
            scope: space,
            convert: { 2: { name } },
            fields: { name: field.string(), note: field.string().optional() },
            traits: [shareable({})],
        },
        (method) => ({ create: method.create(), update: method.update() }),
        { package: PackageVersion.parse({ ...LANES, version }) },
    );
}

test("refuse reads after a failed upgrade", async () => {
    // read a lane on a device
    const { openPage } = await openLanePages(labelledLane, labelledLane);
    const earlier = openPage("first", labelledLane);
    await earlier.lane.create({ spaceId, name: "Cached" });
    await earlier.lane.findMany();

    // open a page with another conversion, then upgrade the device in another scope of the page
    const later = openPage("second", namedLane("2026.9.2", Expression.column("id")));
    const refused = await refusal(later.$ready);
    const noted = namedLane("2026.9.3", Expression.column("title"));
    later.$at(users.alice, { lane: noted }).$ready.catch(() => undefined);
    const lanes = openPage("third", noted).lane;
    const upgraded = laneNames(await lanes.findMany());

    // expect the refusal of the page's own scope still
    expect({ refused, upgraded, read: await refusal(later.lane.findMany()) }).toEqual({
        refused: [
            "PRECONDITION_FAILED",
            "PLAN_BLOCKED",
            "cannot reach the desired state: table/example__lanes__lane: changes the conversion to edition 2 that release 2026.9.1 applied: add a new edition",
        ],
        upgraded: ["Cached"],
        read: refused,
    });
});

/** Define a release of lanes whose letter has a schema. */
function letteredLane(release: PackageVersion, letter: schema.Schema<string>) {
    return defineObject(
        {
            name: "lane",
            plural: "lanes",
            title: t`${plural(argument("count"), { one: "lane", other: "lanes" })}`,
            scope: space,
            fields: {
                title: field.string().labeled(t.context("label")`title`),
                sign: field.json(schema.object({ letter })),
            },
            traits: [shareable({})],
        },
        (method) => ({ create: method.create(), update: method.update() }),
        { package: release },
    );
}

/** The earlier lanes with any letter, and the later ones with a single character. */
const [wordLane, letterLane] = [
    letteredLane(LANES, schema.string()),
    letteredLane(LANES_NEXT, schema.string().max(1)),
];

/** Open a device with a lane whose letter is a word, which its home did not get. */
async function openWordLane() {
    // serve lanes at the home
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const lanes = definePackage(
        { ...testIdentity, objects: [wordLane] },
        { package: wordLane.package },
    );
    const objects = await TestObjectStore.open({
        packages: [lanes],
        scope: space.reference(Scope.universe.id, spaceId),
        simulation,
        node: "machine",
    });
    onTestFinished(() => objects[Symbol.asyncDispose]());

    // open a device that has the lanes by their description alone
    const local = await TestDatabase.create(DeviceReplica.tables({ draft }), {
        environment: world,
        dialect: "sqlite",
        storage: "file",
    });
    onTestFinished(() => local.close());
    await DeviceReplica.migrate(local.database, spaceId, { draft });
    const open = async () => {
        const client = await DeviceReplica.open({
            environment: world,
            database: local.database,
            objects: { draft },
            scope: spaceId,
            caller: principal.user.reference("universe", users.alice),
            remote: objects.as(users.alice).connect(lanes, { scope: spaceId }),
        });
        onTestFinished(() => client.$close());

        return client;
    };
    const client = await open();
    await simulation.wait(client.$declare([wordLane.typeReference]));
    const written = client
        .$collection(wordLane)
        .create({ spaceId, title: "Cached", sign: { letter: "Word" } });
    await simulation.wait(written.predicted);

    return { client, open, simulation };
}

test("load rows again after an incompatible release", async () => {
    // open a device with a lane
    const { client, open, simulation } = await openWordLane();
    const read = async (reader: Awaited<ReturnType<typeof open>>) => {
        const lanes = reader
            .$collection(reader.$type(wordLane.typeReference))
            .findMany()
            .subscribe();
        onTestFinished(() => lanes.close());
        const { value, isComplete } = await new Promise<QuerySnapshot<readonly unknown[]>>(
            (resolve, reject) => {
                lanes.listen({ next: resolve, error: reject, complete: () => undefined });
            },
        );

        return { lanes: value.length, isComplete };
    };

    // expect the lanes unfinished after a release whose letters refuse them, and once opened again
    await simulation.wait(
        client.$upgrade(
            [letterLane, ...ObjectType.dependencies([letterLane])].map((type) =>
                ObjectDescription.of(type),
            ),
        ),
    );
    const upgraded = await simulation.wait(read(client));
    await client.$close();
    const reopened = await simulation.wait(read(await open()));
    expect({ upgraded, reopened }).toEqual({
        upgraded: { lanes: 0, isComplete: false },
        reopened: { lanes: 0, isComplete: false },
    });
});

/** The package version serving crates. */
const CRATES = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-0000000000c5",
    name: "@example/crates",
    version: "2026.12.0",
});

/** Crates of a space in another package. */
const crate = defineObject(
    {
        name: "crate",
        plural: "crates",
        title: t`${plural(argument("count"), { one: "crate", other: "crates" })}`,
        scope: space,
        fields: {},
        traits: [
            presentable(),
            customizable(),
            orderable({ within: [] }),
            archivable({ by: "write" }),
        ],
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "read") },
        },
    },
    (method) => ({ create: method.create() }),
    { package: CRATES },
);

/** The package serving crates. */
const cratesPackage = definePackage({ ...testIdentity, objects: [crate] }, { package: CRATES });

test("read another package's object after a declare", async () => {
    // serve a private space alice reads
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const alice = Identifier.create("user", world);
    const caller = principal.user.reference("universe", alice);
    const objects = await TestObjectStore.open({
        packages: [sheetsPackage, cratesPackage],
        scope: space.reference(Scope.universe.id, spaceId),
        visibility: "private",
        simulation,
        node: "machine",
    });
    onTestFinished(() => objects[Symbol.asyncDispose]());
    const access = new TestAccess(objects.database, world);
    await access.replicateRelationship(
        space.reference(Scope.universe.id, spaceId),
        "reader",
        caller,
        0,
    );

    // grant the frame sheets and PRESENT
    const app = principal.client.reference(Scope.universe.id, "sheets-frame");
    await access.replicateGrant(caller, app, [
        { permission: sheet.permission("read"), scope: spaceId },
        { permission: sheet.permission("write"), scope: spaceId },
        { permission: PRESENT, scope: spaceId },
    ]);
    const frame = new TestCaller(objects, alice, false, [app]);

    // open a tab of sheets through the frame
    const environment = new BrowserSimulation(simulation).environment("browser");
    const types = { sheet };
    const browser = principal.device.reference("universe", Identifier.create("device", world));
    const worker = deviceWorker({
        database: await deviceDatabase(types, environment),
        objects: types,
        caller,
        device: browser,
        remote: (at: string) => frame.connect(sheetsPackage, { scope: at }),
        environment,
    });
    const tab = ChannelReplica.open({
        package: import.meta.destack.package.id,
        actor: undefined,
        environment,
        name: "notes",
        objects: types,
        scope: spaceId,
        caller,
        election: openElection(worker, environment),
    });
    onTestFinished(() => tab.$close());
    await tab.$ready;
    const crateId = (await objects.as(alice).client(cratesPackage).crate.create({ spaceId })).id;

    // record each value of a live sheet query
    const sheetId = (await tab.sheet.create({ spaceId })).id;
    const sheets = tab.sheet.findMany({ where: { id: { in: [sheetId] } } }).subscribe();
    onTestFinished(() => sheets.close());
    await sheets.ready;
    const values: string[] = [];
    const stop = new AbortController();
    const recording = (async () => {
        for await (const snapshot of Subscription.watch(sheets, stop.signal)) {
            values.push(`${snapshot.value.length}:${snapshot.isComplete}`);
        }
    })().catch((error: unknown) => {
        // end once stopped
        if (error !== stop.signal.reason) {
            throw error;
        }
    });

    // wait for the first value
    await expect.poll(() => values.length).toBeGreaterThan(0);

    // follow a crate of another package by id
    await tab.$declare([crate.typeReference]);
    const crates = tab
        .$collection(crate)
        .findMany({
            ...crate.lifecycle.everyPhase,
            where: { id: { in: [crateId] } },
            with: crate.extended,
        })
        .subscribe();
    onTestFinished(() => crates.close());
    await crates.ready;

    stop.abort();
    await recording;

    // expect the crate and the sheet in every value
    expect({
        crates: (await crates.read()).map((each) => each.id),
        sheets: [...new Set(values)],
    }).toEqual({ crates: [crateId], sheets: ["1:true"] });
});

test("follow nested cards through reopen", async () => {
    // serve a private space alice reads, with one card written at the machine
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const alice = Identifier.create("user", world);
    const caller = principal.user.reference("universe", alice);
    const objects = await TestObjectStore.open({
        packages: [cardsPackage],
        scope: space.reference(Scope.universe.id, spaceId),
        visibility: "private",
        simulation,
        node: "machine",
    });
    onTestFinished(() => objects[Symbol.asyncDispose]());
    const access = new TestAccess(objects.database, world);
    await access.replicateRelationship(
        space.reference(Scope.universe.id, spaceId),
        "reader",
        caller,
        0,
    );
    const machine = objects.as(alice).client(cardsPackage);
    await machine.card.create({ spaceId, title: "Milk" });

    // open a tab through the device, then close it, as a page load and its unload do
    const environment = new BrowserSimulation(simulation).environment("browser");
    const types = { card };
    const browser = principal.device.reference("universe", Identifier.create("device", world));
    const memory = await WasmClient.memory(environment);
    const open = async () => {
        const worker = deviceWorker({
            database: connectWasmSqlite(memory, DeviceReplica.tables(types), {
                name: "notes",
                environment,
            }),
            objects: types,
            caller,
            device: browser,
            remote: (scope: string) => objects.as(alice).connect(cardsPackage, { scope }),
            environment,
        });
        const tab = ChannelReplica.open({
            package: import.meta.destack.package.id,
            actor: undefined,
            environment,
            name: "notes",
            objects: types,
            scope: spaceId,
            caller,
            election: openElection(worker, environment),
        });
        await tab.$ready;
        const cards = tab.card.findMany().subscribe();
        await cards.ready;
        const titles = (await cards.read()).map((row) => row.title);
        await cards.close();
        await tab.$close();

        return titles;
    };
    const first = await open();

    // open it again over the same device database, as the next page load does
    const second = await open();
    expect({ first, second }).toEqual({ first: ["Milk"], second: ["Milk"] });
});

test("show the rows the replica has through a reopen after the follows lapsed", async () => {
    // serve alice's notes with a notebook, and follow it on a device
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const { connect, connection, environment } = await serveNotes({ simulation });
    const alice = Identifier.create("user", world);
    const machine = connect(alice);
    await machine.notebook.create({ spaceId, name: "Travel" });
    const objects = { notebook, note, relationship };
    const storage = await TestDatabase.create([], { environment, dialect: "sqlite" });
    onTestFinished(() => storage.close());
    await DeviceReplica.migrate(storage.database, spaceId, objects);
    const open = async () => {
        const stack = new AsyncDisposableStack();
        const client = await DeviceReplica.start(
            {
                environment,
                database: storage.database,
                objects,
                scope: spaceId,
                caller: principal.user.reference("universe", alice),
                remote: connection(alice).at(spaceId),
            },
            stack,
        );

        return { client, stack };
    };
    const first = await open();
    const followed = first.client.notebook.findMany().subscribe();
    await followed.ready;
    await followed.close();
    const related = first.client.relationship.findMany().subscribe();
    await related.ready;
    await related.close();
    await first.stack.disposeAsync();

    // lapse its follows, open the device again with another query, then follow the notebooks
    await storage.database.transaction(async (transaction) => {
        await transaction.delete(shapeFollower);
    });
    const second = await open();
    onTestFinished(() => second.stack.disposeAsync());
    const kept = (await second.client.$store.followers()).flatMap(({ queries }) =>
        queries.map(({ object }) => object),
    );
    const notes = second.client.note.findMany().subscribe();
    onTestFinished(() => notes.close());
    const notebooks = second.client.notebook.findMany().subscribe();
    onTestFinished(() => notebooks.close());

    // read every list until the home's next notebook arrives
    const lists: string[] = [];
    const stopping = new AbortController();
    onTestFinished(() => stopping.abort());
    await notes.ready;
    const adding = machine.notebook.create({ spaceId, name: "Recipes" });
    for await (const { value, isComplete } of Subscription.watch(notebooks, stopping.signal)) {
        const names = value.map(({ name }) => name).toSorted();
        const list = `${isComplete ? "complete" : "partial"}: ${names.join(", ")}`;
        if (lists.at(-1) !== list) {
            lists.push(list);
        }
        if (names.length === 2) {
            break;
        }
    }
    await adding;
    expect({ kept: [...new Set(kept)].toSorted(), lists }).toEqual({
        kept: [],
        lists: ["complete: Travel", "complete: Recipes, Travel"],
    });
});

/** Define a card of the notes' package, another object each time. */
const defineCard = () =>
    defineObject(
        {
            name: "card",
            plural: "cards",
            title: t`${plural(argument("count"), { one: "card", other: "cards" })}`,
            scope: space,
            fields: { name: field.string() },
            access: {
                permissions: { read: through("scope", "read"), write: through("scope", "read") },
            },
        },
        (method) => ({ create: method.create() }),
        { package: notebook.package },
    );

test("show rows of a type served anew", async () => {
    // define the cards for two versions of their package
    const pack = (type: ReturnType<typeof defineCard>) =>
        Package.of(type.package, { objects: [type] });
    const first = defineCard();
    const packages = [pack(first), pack(defineCard())] as const;
    const serve = async (handle: (typeof packages)[number]) => [
        await testBuiltin(serveObject()),
        await testBuiltin(defineServer(handle, {})),
    ];

    // serve them, and follow them on a device
    const home = await TestObjectStore.open({
        packages: await serve(packages[0]),
        scope: space.reference(Scope.universe.id, spaceId),
    });
    onTestFinished(() => home[Symbol.asyncDispose]());
    const { environment } = home;
    const objects = { card: first };
    const storage = await TestDatabase.create([], { environment, dialect: "sqlite" });
    onTestFinished(() => storage.close());
    await DeviceReplica.migrate(storage.database, spaceId, objects);
    const stack = new AsyncDisposableStack();
    onTestFinished(() => stack.disposeAsync());
    const client = await DeviceReplica.start(
        {
            environment,
            database: storage.database,
            objects,
            scope: spaceId,
            caller: principal.user.reference("universe", users.alice),
            remote: new TestCaller(home, users.alice, false, []).connect(packages[0]).at(spaceId),
        },
        stack,
    );
    const create = async (index: 0 | 1, name: string) =>
        await home.as(users.alice).client(packages[index]).card.create({ spaceId, name });
    await create(0, "Before");
    const followed = client.card.findMany().subscribe();
    onTestFinished(() => followed.close());
    await followed.ready;

    // take each list the page shows while the home serves the cards anew and gets another
    const lists: string[] = [];
    const stop = followed.listen({
        next: ({ value, isComplete }) => {
            const names = value.map(({ name }) => name).toSorted();
            lists.push(`${isComplete ? "complete" : "partial"}: ${names.join(", ")}`);
        },
        error: reportError,
        complete: () => undefined,
    });
    onTestFinished(stop);
    home.apply(await serve(packages[1]));
    await create(1, "After");
    await home.simulation.until(() => lists.at(-1)?.includes("After") === true);

    // expect both cards, with neither a blank list nor a failure between
    expect({
        lists: [...new Set(lists)],
        failures: worldTelemetry(environment).exceptions(),
    }).toEqual({
        lists: ["complete: Before", "complete: After, Before"],
        failures: [],
    });
});

test.for([{ followers: "kept" }, { followers: "dropped" }] as const)(
    "declare the runtime types and those they refer to after a reload, its followers $followers",
    async ({ followers }) => {
        // serve alice's notes, and keep one device database of local drafts across page loads
        const simulation = testSimulation();
        const world = simulation.environment("test");
        const { connection } = await serveNotes({ simulation, node: "browser" });
        const alice = Identifier.create("user", world);
        const caller = principal.user.reference("universe", alice);
        const environment = new BrowserSimulation(simulation).environment("browser");
        const browser = principal.device.reference("universe", Identifier.create("device", world));
        const objects = { draft };
        const memory = await WasmClient.memory(environment);
        const devices: BrowserDevice[] = [];
        const open = () => {
            const worker = deviceWorker({
                database: connectWasmSqlite(memory, DeviceReplica.tables(objects), {
                    name: "notes",
                    environment,
                }),
                objects,
                caller,
                device: browser,
                remote: (scope: string) => connection(alice).at(scope),
                environment,
                served: (served) => devices.push(served),
            });

            return ChannelReplica.open({
                package: import.meta.destack.package.id,
                actor: undefined,
                environment,
                name: "notes",
                objects,
                scope: spaceId,
                caller,
                election: openElection(worker, environment),
            });
        };

        // declare the note type at runtime and follow notes, then unload with the follow open
        const first = open();
        await first.$ready;
        const types = await (await first.$describe(first.$scope)).types(notesPackage.id);
        const described = present(types["note"], "the described note");
        await first.$declare([described.typeReference]);
        const notes = first.$collection(described).findMany().subscribe();
        await notes.ready;
        const firstDevice = present(devices.at(-1), "the first device");
        const declared = firstDevice.client.$objects.value.map((each) => each.name).toSorted();
        await first.$close();

        // drop the follower rows, as a store that drops them before the reload leaves them
        if (followers === "dropped") {
            const database = connectWasmSqlite(memory, DeviceReplica.tables(objects), {
                name: "notes",
                environment,
            });
            await database.transaction(async (transaction) => {
                await transaction.delete(shapeFollower);
            });
        }

        // load again, and declare, write and read notebooks as the page does
        const second = open();
        onTestFinished(() => second.$close());
        await second.$ready;
        const reloadedDevice = present(devices.at(-1), "the reloaded device");
        const redeclared = reloadedDevice.client.$objects.value.map((each) => each.name).toSorted();
        await second.$declare(Object.values(types).map((each) => each.typeReference));
        const reloaded = second.$type(present(types["notebook"], "the notebook").typeReference);
        await second.$call(reloaded, "create", { name: "Travel" });
        const listed = second.$collection(reloaded).findMany().subscribe();
        await listed.ready;
        const names = await listed.read();
        expect({ declared, redeclared, names: names.map((row) => row["name"]) }).toEqual({
            declared: ["draft", "note", "notebook", "space"],
            redeclared: ["draft", "note", "notebook", "space"],
            names: ["Travel"],
        });
    },
);

test("declare a stored type without its home", async () => {
    // declare notes on a device that reads none
    const simulation = testSimulation();
    const alice = Identifier.create("user", simulation.environment("test"));
    const { connection, environment } = await serveNotes({ simulation });
    const storage = await TestDatabase.create([], { environment, dialect: "sqlite" });
    onTestFinished(() => storage.close());
    await DeviceReplica.migrate(storage.database, spaceId, { draft });
    const remote = connection(alice).at(spaceId);
    const described = vi.spyOn(remote, "types");
    const open = () =>
        DeviceReplica.open({
            environment,
            database: storage.database,
            objects: { draft },
            scope: spaceId,
            caller: principal.user.reference("universe", alice),
            remote,
        });
    const first = await open();
    await first.$declare([note.typeReference]);
    await first.$close();
    const asked = described.mock.calls.length;

    // open the device twice, and declare the notes again
    const second = await open();
    await second.$close();
    const third = await open();
    onTestFinished(() => third.$close());
    await third.$declare([note.typeReference]);
    expect([asked, described.mock.calls.length]).toEqual([1, 1]);
});

test("drop unsupported types on open", async () => {
    // declare notes on a device
    const simulation = testSimulation();
    const alice = Identifier.create("user", simulation.environment("test"));
    const { connection, environment } = await serveNotes({ simulation });
    const storage = await TestDatabase.create([], { environment, dialect: "sqlite" });
    onTestFinished(() => storage.close());
    await DeviceReplica.migrate(storage.database, spaceId, { draft });
    const open = () =>
        DeviceReplica.open({
            environment,
            database: storage.database,
            objects: { draft },
            scope: spaceId,
            caller: principal.user.reference("universe", alice),
            remote: connection(alice).at(spaceId),
        });
    const read = () => storage.database.snapshot().read(typeDeclaration).findMany({});
    const first = await open();
    await first.$declare([note.typeReference]);
    await first.$close();
    const declared = (await read()).length;

    // make the notebook unsupported and reopen
    await storage.database.transaction(async (transaction) => {
        await transaction
            .update(typeDeclaration)
            .set({ description: { format: "another" } })
            .where(eq(typeDeclaration.key, ObjectTypeReference.key(notebook.typeReference)));
    });
    const second = await open();
    onTestFinished(() => second.$close());
    const kept = await read();
    await second.$declare([note.typeReference]);

    expect({ declared, kept, again: (await read()).length }).toEqual({
        declared: 3,
        kept: [],
        again: 3,
    });
});

/** Serve Alice's device to a party on the tabs' channel, querying the space's notes through it. */
async function openParty(extra: Readonly<Record<string, ObjectType>> = {}) {
    // serve Alice's notes, and open her device on the browser
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const { connection } = await serveNotes({ simulation, node: "browser" });
    const alice = Identifier.create("user", world);
    const environment = new BrowserSimulation(simulation).environment("browser");
    const objects = { notebook, note, draft };
    const served = { ...objects, ...extra };
    const caller = principal.user.reference("universe", alice);
    const browser = principal.device.reference("universe", Identifier.create("device", world));
    openElection(
        deviceWorker({
            database: await deviceDatabase(served, environment),
            objects: served,
            caller,
            device: browser,
            remote: (scope: string) => connection(alice).at(scope),
            environment,
        }),
        environment,
    );

    // join the tabs' channel as a party, querying the space through the device
    const party = new ObjectChannel(
        broadcastChannel("destack:notes", environment),
        RequestId.create(environment),
        environment,
    );
    onTestFinished(() => party.close());
    const source = {
        ...party.reads(spaceId, new AbortController().signal),
        ...ObjectSource.readOnly("a party's query"),
    };
    const query = ObjectCollection.each(source, objects, () => ({
        subject: undefined,
        scope: "space-1",
        installation: undefined,
        moment: { now: environment.clock.now(), timeZone: "UTC" },
    }));

    return { simulation, environment, party, query };
}

/** Check whether a span's kind is its caller's. */
function isCaller(kind: number): boolean {
    return kind === CLIENT_KIND;
}

/** Stand for the notes device's election with a worker for the rest of the test. */
function openElection(
    worker: BrowserTabWorker,
    environment: Environment<"locks" | "broadcast" | "display">,
    build = "build-1",
): DeviceElection {
    const election = DeviceElection.start("notes", build, worker, environment);
    onTestFinished(() => election.close());

    return election;
}

/** Memoirs with a long text. */
const memoir = defineObject(
    {
        name: "memoir",
        plural: "memoirs",
        title: t`${plural(argument("count"), { one: "memoir", other: "memoirs" })}`,
        scope: space,
        fields: { owner: field.reference(principal.user).caller(), body: field.text() },
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
        },
    },
    (method) => ({ create: method.create({ permission: "read" }), update: method.update() }),
);

/** Labels with names unique in their space, created and trashed many at a time by their owner. */
const label = defineObject(
    {
        name: "label",
        plural: "labels",
        title: t`${plural(argument("count"), { one: "label", other: "labels" })}`,
        scope: space,
        fields: {
            owner: field.reference(principal.user).caller(),
            name: field.string(schema.string().min(1)),
            color: field.string(),
        },
        constraints: { name: { kind: "unique", on: ["scope", "name"] } },
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
        },
        traits: [trashable({ by: "write" })],
    },
    (method) => ({
        create: method.create({ fields: ["name", "color"] }),
        createMany: method.createMany({ fields: ["name", "color"] }),
        deleteMany: method.deleteMany({ match: ["color"] }),
        recolor: method.updateItems({ fields: ["color"] }),
    }),
);

/** The database with the labels, their access and the journal. */
const labelDatabase = defineDatabase({
    name: "main",
    ...tablesOf({
        packages: [objectPackage, { objects: { label }, tables: [] }],
        follows: [],
        tables: [],
    }),
});

/** Serve the labels of the space to the user of each call. */
async function serveLabels(world: Environment) {
    // open the space and its store
    const storage = await TestDatabase.create(labelDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([label]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: label.package },
    });

    // call as a user, and read every label as name, color, owner and trash state
    const call = <Name extends CallableName<typeof label>>(
        frank: Identifier<"user">,
        name: Name,
        input: NoInfer<RequestInput<typeof label, Name>>,
    ) =>
        request(
            store,
            label,
            name,
            spaceId,
            { requestId: RequestId.create(world), ...input },
            userContext(frank, spaceId, { environment: world }),
        );
    const read = async () =>
        (await rows(storage.database)).map(
            (row) =>
                `${userName(row.owner?.id)} ${row.name} ${row.color} ${row.deletedAt === null ? "live" : "trashed"}`,
        );

    return { storage, store, call, read };
}

/** Read every label by name. */
async function rows(database: DatabaseConnection) {
    const read = await database.select().from(label.table).orderBy(asc(label.table.name));

    return read.map((row) => Table.record(label.table, row));
}

/** Read every label's identifier and whether it is live. */
async function labelsIn(database: DatabaseConnection) {
    return (await rows(database)).map((row) => [row.id, row.deletedAt === null]);
}

test("create many in order", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const { storage, call } = await serveLabels(world);

    // create three labels, one under a chosen identifier
    const chosen = label.generateId(world);
    const created = await call(users.frank, "createMany", {
        items: [
            { name: "urgent", color: "red" },
            { id: chosen, name: "later", color: "blue" },
            { name: "done", color: "green" },
        ],
    });

    // write each as a separate creation would: with the caller as owner at the first revision
    const written = (await rows(storage.database)).map((row) => [
        row.id,
        row.name,
        row.color,
        row.owner?.id,
        row.revision,
        row.createdBy,
    ]);
    const urgent = nth(created.ids, 0);
    const done = nth(created.ids, 2);
    const author = principal.user.reference("universe", users.frank);
    expect(created.ids[1]).toBe(chosen);
    expect(written).toEqual([
        [done, "done", "green", users.frank, 1, author],
        [chosen, "later", "blue", users.frank, 1, author],
        [urgent, "urgent", "red", users.frank, 1, author],
    ]);
});

test("refuse batches with bad items", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const { call, read } = await serveLabels(world);
    await call(users.frank, "create", { name: "urgent", color: "red" });

    // refuse a name another label has, one the batch takes twice, and an empty name
    const refusals = [
        await refusal(
            call(users.frank, "createMany", {
                items: [
                    { name: "later", color: "blue" },
                    { name: "urgent", color: "red" },
                ],
            }),
        ),
        await refusal(
            call(users.frank, "createMany", {
                items: [
                    { name: "later", color: "blue" },
                    { name: "done", color: "green" },
                    { name: "later", color: "red" },
                ],
            }),
        ),
        await refusal(
            call(users.frank, "createMany", {
                items: [
                    { name: "later", color: "blue" },
                    { name: "", color: "green" },
                ],
            }),
        ),
    ];

    // leave only the first label
    expect([refusals, await read()]).toEqual([
        [
            [
                "CONFLICT",
                "OBJECT_EXISTS",
                "items.1: 'label' with the same 'scope and name' already exists",
            ],
            [
                "CONFLICT",
                "OBJECT_EXISTS",
                "items.2: 'label' with the same 'scope and name' already exists",
            ],
            [
                "BAD_REQUEST",
                "INPUT_INVALID",
                "invalid input: items.1.name: too small: expected string to have >=1 characters",
            ],
        ],
        ["frank urgent red live"],
    ]);
});

test("trash matching objects", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const { call, read } = await serveLabels(world);

    // create two red and one blue label of frank, and a red one of grace
    await call(users.frank, "createMany", {
        items: [
            { name: "urgent", color: "red" },
            { name: "late", color: "red" },
            { name: "later", color: "blue" },
        ],
    });
    await call(users.grace, "create", { name: "alarm", color: "red" });

    // trash frank's red labels once, finding none the second time
    const deleted = [
        await call(users.frank, "deleteMany", { where: { color: "red" } }),
        await call(users.frank, "deleteMany", { where: { color: "red" } }),
    ];
    expect([deleted, await read()]).toEqual([
        [{ count: 2 }, { count: 0 }],
        [
            "grace alarm red live",
            "frank late red trashed",
            "frank later blue live",
            "frank urgent red trashed",
        ],
    ]);
});

test("undo a bulk creation", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // serve the labels of a space
    const { storage } = await serveLabels(world);
    const labels = definePackage({
        ...testIdentity,
        objects: [label],
    });
    const served = TestObjectStore.serve(
        await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
            servers: [testLocal(defineServer(labels, {}))],
            chain: async () => undefined,
            environment: world,
            origin: { package: PackageVersion.of(labels) },
            principal: spacePrincipal(spaceId),
            callKey: testCallKey,
            events: await testEvents(storage.database, world),
        }),
    );
    onTestFinished(() => served[Symbol.asyncDispose]());

    // store the space's labels on a device that pushes and follows
    const local = await TestDatabase.create(DeviceReplica.tables({ label }), {
        environment: world,
        dialect: "sqlite",
        storage: "file",
    });
    onTestFinished(() => local.close());
    await DeviceReplica.migrate(local.database, spaceId, { label });
    const client = await DeviceReplica.open({
        environment: world,
        database: local.database,
        objects: { label },
        scope: spaceId,
        caller: principal.user.reference("universe", users.alice),
        remote: served.as(users.alice).connect(labels, { scope: spaceId }),
    });
    client.$collection(label).findMany().subscribe();
    const tasks = new TaskGroup();
    tasks.run((signal) => client.$follow(signal));
    tasks.run((signal) => client.$push(signal));

    // create two labels under the identifiers the device predicted
    const created = client.label.createMany({
        items: [
            { name: "urgent", color: "red" },
            { name: "later", color: "blue" },
        ],
    });
    const { ids } = await created.predicted;
    await created;
    const before = [await labelsIn(client.$database), await labelsIn(storage.database)];

    // undo the creation into the trash on the device and through the server
    await client.$undoStack.undo();
    await tasks.close();
    expect([
        before,
        await labelsIn(client.$database),
        await labelsIn(storage.database),
        worldTelemetry(client.$environment).exceptions(),
    ]).toEqual([
        [
            [
                [ids[1], true],
                [ids[0], true],
            ],
            [
                [ids[1], true],
                [ids[0], true],
            ],
        ],
        [],
        [
            [ids[1], false],
            [ids[0], false],
        ],
        [],
    ]);
    await client.$close();
});

test("run a repeated createMany once", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // deliver the same sent mutation twice as frank
    const { store, read } = await serveLabels(world);
    const sent = {
        id: RequestId.create(store.environment),
        calls: [
            label.call("createMany", {
                spaceId: spaceId,
                items: [
                    { name: "red", color: "red" },
                    { name: "blue", color: "blue" },
                ],
            }),
        ],
    };
    const frank = principal.user.reference("universe", users.frank);
    const remote = store.asRemote(Caller.of(frank));
    await ObjectRemote.mutate(remote, spaceId, sent);
    await ObjectRemote.mutate(remote, spaceId, sent);

    expect(await read()).toEqual(["frank blue blue live", "frank red red live"]);
});

/** Build labels of one color for a bulk creation of a size. */
function items(size: number) {
    return Array.from({ length: size }, (_, index) => ({
        name: `label-${String(size)}-${String(index)}`,
        color: `color-${String(size)}`,
    }));
}

test("create and trash in bulk efficiently", async () => {
    // run in a world of its own
    const simulation = testSimulation();
    const { storage, call } = await serveLabels(simulation.environment("test"));

    // listen to other writers' commits as a serving store does, then create two labels, warming the first reads
    await storage.database.log.listening();
    await call(users.frank, "createMany", { items: items(2) });

    // count the statements of a call once earlier work settled
    const counted = async (run: () => Promise<unknown>) => {
        await simulation.idle();
        const before = await Recording.read(simulation.telemetry);
        await run();

        return (await Recording.read(simulation.telemetry))
            .since(before)
            .count(TestDatabase.statements(storage.database));
    };
    const create = (size: number) =>
        counted(() => call(users.frank, "createMany", { items: items(size) }));
    const trash = (size: number) =>
        counted(() =>
            call(users.frank, "deleteMany", { where: { color: `color-${String(size)}` } }),
        );
    const [createOne, createHalf, createThousand] = [
        await create(1),
        await create(500),
        await create(1000),
    ];
    const [trashHalf, trashThousand] = [await trash(500), await trash(1000)];

    // create and trash any batch for as many statements as one
    expect({ create: [createHalf, createThousand], trash: trashThousand }).toEqual({
        create: [createOne, createOne],
        trash: trashHalf,
    });
});

test("update many at revisions", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const { storage, call, read } = await serveLabels(world);
    const { ids } = await call(users.frank, "createMany", {
        items: [
            { name: "urgent", color: "red" },
            { name: "later", color: "blue" },
        ],
    });
    const urgent = nth(ids, 0);
    const later = nth(ids, 1);
    const { ids: alarms } = await call(users.grace, "createMany", {
        items: [{ name: "alarm", color: "red" }],
    });

    // recolor both labels at their first revision, then refuse one stale revision and another's label
    const updated = await call(users.frank, "recolor", {
        items: [
            { id: urgent, revision: 1, color: "green" },
            { id: later, revision: 1, color: "green" },
        ],
    });
    const refusals = [
        await refusal(
            call(users.frank, "recolor", {
                items: [
                    { id: urgent, revision: 2, color: "white" },
                    { id: later, revision: 1, color: "white" },
                ],
            }),
        ),
        await refusal(
            call(users.frank, "recolor", {
                items: [
                    { id: urgent, revision: 2, color: "white" },
                    { id: nth(alarms, 0), revision: 1, color: "white" },
                ],
            }),
        ),
    ];

    // take the first update alone, each label at its next revision
    const revisions = (await rows(storage.database)).map((row) => [row.name, row.revision]);
    expect({ updated, refusals, labels: await read(), revisions }).toEqual({
        updated: { count: 2 },
        refusals: [
            ["CONFLICT", "REVISION_CONFLICT", "cannot update label: its revision changed"],
            ["NOT_FOUND", "OBJECT_NOT_FOUND", `label '${nth(alarms, 0)}' not found`],
        ],
        labels: ["grace alarm red live", "frank later green live", "frank urgent green live"],
        revisions: [
            ["alarm", 1],
            ["later", 2],
            ["urgent", 2],
        ],
    });
});

/** Jobs of a space, each named, open or taken, with who took it. */
const job = defineObject(
    {
        name: "job",
        plural: "jobs",
        title: t`${plural(argument("count"), { one: "job", other: "jobs" })}`,
        scope: space,
        fields: {
            name: field.string(schema.string()),
            status: field.enum(["open", "taken"]).default("open"),
            takenBy: field.subject(principal.user).optional(),
        },
        traits: [shareable({})],
    },
    (method) => ({
        create: method.create(),
        update: method.update(),
        /** Take the job in the call's transaction, as the same action. */
        grab: method.mutation({ title: t`Grab`, permission: "write" }),
    }),
);

/** Take open jobs oneself, marking each by its name. */
const take = defineAction({
    name: "job.take",
    title: t`Take`,
    icon: "circle",
    input: { jobs: selected(job, { status: "open" }) },
    call: ({ jobs }) => jobs.prepare("update", { status: "taken", takenBy: me, name: jobs.name }),
});

test("perform an action as one", async () => {
    // serve the jobs of a space, whose grab performs the action in its transaction
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "main",
            ...tablesOf({
                packages: [objectPackage, { objects: { job }, tables: [] }],
                follows: [],
                tables: [],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const jobs = definePackage({ ...testIdentity, objects: [job] });
    const grabbing = job.implement({
        methods: {
            grab: async (call) => {
                await call.perform(call.caller, take, { values: { jobs: call.reference() } });

                return call.target;
            },
        },
    });
    const served = TestObjectStore.serve(
        await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
            servers: [testLocal(defineServer(jobs, { types: [grabbing] }))],
            chain: async () => undefined,
            environment: world,
            origin: { package: PackageVersion.of(jobs) },
            principal: spacePrincipal(spaceId),
            callKey: testCallKey,
            events: await testEvents(storage.database, world),
        }),
    );
    onTestFinished(() => served[Symbol.asyncDispose]());

    // follow them on a device of Alice's
    const local = await TestDatabase.create(DeviceReplica.tables({ job }), {
        environment: world,
        dialect: "sqlite",
        storage: "file",
    });
    onTestFinished(() => local.close());
    await DeviceReplica.migrate(local.database, spaceId, { job });
    const client = await DeviceReplica.open({
        environment: world,
        database: local.database,
        objects: { job },
        scope: spaceId,
        caller: principal.user.reference("universe", users.alice),
        remote: served.as(users.alice).connect(jobs, { scope: spaceId }),
    });
    onTestFinished(() => client.$close());
    client.$collection(job).findMany().subscribe();
    const tasks = new TaskGroup();
    tasks.run((signal) => client.$follow(signal));
    tasks.run((signal) => client.$push(signal));
    const ids: string[] = [];
    for (const name of ["Paint", "Sweep", "Mend"]) {
        const created = client.job.create({ name });
        ids.push((await created.predicted).id);
        await created;
    }
    const state = async () =>
        (await client.$collection(job).findMany({ orderBy: { name: "asc" } })).map((row) => [
            row.name,
            row.status,
            row.takenBy?.id,
        ]);

    // take the first two on the device, then the third in the store's transaction
    const references = ids.map((id) => job.policy.reference(spaceId, id));
    await client.$undoStack.close();
    const taken = client.$perform(take, { values: { jobs: references.slice(0, 2) } });
    await taken.predicted;
    const predicted = await state();
    await taken;
    const refused = await refusal(
        () => client.$perform(take, { values: { jobs: references.slice(0, 1) } }).predicted,
    );
    await client.$undoStack.undo();
    const undone = await state();
    const grab = job.action("grab");
    const grabbed = await client.$perform(grab, { values: grab.on(references.slice(2)) });
    await expect.poll(async () => (await state())[0]).toEqual(["Mend", "taken", users.alice]);
    await tasks.close();

    const answered = schema
        .array(schema.looseObject({ id: schema.string(), name: schema.string() }))
        .parse(grabbed)
        .map((row) => [row.id, row.name]);
    expect({ predicted, undone, refused, answered, stored: await state() }).toEqual({
        // the store's own answer
        answered: ids.slice(2).map((id) => [id, "Mend"]),
        // both taken at once, before the store confirmed
        predicted: [
            ["Mend", "open", undefined],
            ["Paint", "taken", users.alice],
            ["Sweep", "taken", users.alice],
        ],
        // both open again after one undo
        undone: [
            ["Mend", "open", undefined],
            ["Paint", "open", undefined],
            ["Sweep", "open", undefined],
        ],
        refused: [
            "PRECONDITION_FAILED",
            "CALL_BLOCKED",
            `cannot call 'job.update': does not apply to job '${ids[0]}'`,
        ],
        // the third taken by the same action on the store
        stored: [
            ["Mend", "taken", users.alice],
            ["Paint", "open", undefined],
            ["Sweep", "open", undefined],
        ],
    });
    expect(worldTelemetry(client.$environment).exceptions()).toEqual([]);
});

test("read an include from another scope's replica", async () => {
    // serve the tracker, beside a team of another space
    const objects = await TestObjectStore.open({
        packages: [trackerPackage],
        scope: space.reference(Scope.universe.id, spaceId),
    });
    onTestFinished(() => objects[Symbol.asyncDispose]());
    const { database, environment } = objects;
    const other = Identifier.create("space", environment);
    const client = objects.as(users.alice).client(trackerPackage);
    const ops = await client.team.create({ spaceId, key: "OPS" });

    // store the team in a replica of the other space, decided for alice, as a follow for her writes it
    const alice = principal.user.reference("universe", users.alice);
    const table = team.table[TABLE].sqlName;
    await database.transaction(async (replicating) => {
        await replicating.update(team.table).set({ scope: other }).where(eq(team.table.id, ops.id));
        await replicating
            .insert(replica)
            .values(
                Table.completeRow(
                    replica,
                    Table.values(replica, { name: "teams", scope: other, tables: [table] }),
                ),
            );
        await replicating.insert(replicaScope).values(
            Table.completeRow(
                replicaScope,
                Table.values(replicaScope, {
                    name: "teams",
                    scope: other,
                    table,
                    living: other,
                }),
            ),
        );
        await replicating.insert(replicaSubscription).values(
            ReplicaSet.subscriptionColumns(
                { name: "teams", scope: other },
                {
                    name: "teams",
                    publication: DURABLE_PUBLICATION,
                    scope: other,
                    target: spaceId,
                    subject: alice,
                    parameters: {},
                },
                "caller",
                "pull",
            ),
        );
        await replicating.insert(replicaKey).values(
            Table.completeRow(
                replicaKey,
                Table.values(replicaKey, {
                    name: "teams",
                    scope: other,
                    table,
                    key: JSON.stringify([table, ops.id]),
                    concealed: [],
                }),
            ),
        );
    });

    // file an issue of that team in alice's home
    const filed = await client.issue.create({ spaceId, team: { id: ops.id }, title: "Ship" });

    // follow the home on a device
    const storage = await TestDatabase.create([], { environment, dialect: "sqlite" });
    onTestFinished(() => storage.close());
    const objectsOf = { issue, team, milestone, cycle };
    await DeviceReplica.migrate(storage.database, spaceId, objectsOf);
    const home = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects: objectsOf,
        scope: spaceId,
        caller: alice,
        remote: objects.store.asRemote(Caller.of(alice)),
    });
    const tasks = new TaskGroup();
    tasks.run((signal) => home.$follow(signal));
    onTestFinished(async () => {
        await tasks.close();
        await home.$close();
    });

    // follow the issues with their teams, then read them on the device as the server reads them
    const followed = home
        .$collection(issue)
        .findMany({ with: { team: true } })
        .subscribe();
    onTestFinished(() => followed.close());
    await followed.ready;
    const read = async () =>
        (await home.issue.findMany({ with: { team: true } })).map((row) => [
            row.id,
            row.team?.key ?? null,
        ]);
    expect(await read()).toEqual([[filed.id, "OPS"]]);
});

/** A copyable task. */
const chore = defineObject(
    {
        name: "chore",
        plural: "chores",
        title: t`${plural(argument("count"), { one: "chore", other: "chores" })}`,
        scope: space,
        fields: { name: field.string(schema.string()) },
        traits: [shareable({})],
    },
    (method) => ({
        create: method.create(),
        /** Create a chore of the same name. */
        copy: method.mutation({ title: t`Copy`, permission: "write" }),
        /** Mark the chore on its home only. */
        stamp: method.mutation({ title: t`Stamp`, permission: "write", isPredicted: false }),
        /** Count the chores by a field that no chore has, on the home. */
        count: method.mutation({ title: t`Count`, permission: "write" }),
        /** Check the chore, which fails on the home by the chore's name. */
        inspect: method.mutation({ title: t`Inspect`, permission: "write" }),
        /** Stamp the chore through a nested call. */
        restamp: method.mutation({ title: t`Restamp`, permission: "write" }),
    }),
).implement({
    methods: {
        copy: {
            handle: async (call) => {
                // create the copy in the call's own transaction
                const [created] = await call.mutate(call.caller, [
                    call.object.call("create", {
                        ...call.object.in(call.target.scope),
                        name: call.target.name,
                    }),
                ]);

                // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- the create returns a chore, the target's own type
                return created as typeof call.target;
            },
        },
        stamp: { handle: async (call) => call.target },
        inspect: {
            handle: async (call) => {
                // fail in the code, or as a lost connection does
                if (!call.isPredicted && call.target.name === "Broken") {
                    throw new TypeError("the chore has no room");
                } else if (!call.isPredicted) {
                    throw Object.assign(new TypeError("the connection closed"), {
                        code: "ConnectionClosed",
                    });
                }

                return call.target;
            },
        },
        count: {
            handle: async (call) => {
                // break on the home alone
                if (!call.isPredicted) {
                    const where = { name: "Sweep", room: "Hall" };
                    await call.read(call.object).findMany({ where });
                }

                return call.target;
            },
        },
        restamp: {
            handle: async (call) => {
                // stamp the chore in the call's own transaction
                await call.mutate(call.caller, [
                    call.object.call("stamp", {
                        ...call.object.in(call.target.scope),
                        id: call.target.id,
                    }),
                ]);

                return call.target;
            },
        },
    },
});

/** Open a device on a space with one chore, whose home may fail a push. */
async function openChores(
    answer: (mutations: readonly Mutation[]) => Promise<void> = async () => undefined,
) {
    // serve the chores of a space
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "main",
            ...tablesOf({
                packages: [objectPackage, { objects: { chore }, tables: [] }],
                follows: [],
                tables: [],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const chores = definePackage({ ...testIdentity, objects: [chore] });
    const served = TestObjectStore.serve(
        await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
            servers: [testLocal(defineServer(chores, {}))],
            chain: async () => undefined,
            environment: world,
            origin: { package: PackageVersion.of(chores) },
            principal: spacePrincipal(spaceId),
            callKey: testCallKey,
            events: await testEvents(storage.database, world),
        }),
    );
    onTestFinished(() => served[Symbol.asyncDispose]());

    // follow them on a device of Alice's, whose pushes may fail
    const home = served.as(users.alice).connect(chores, { scope: spaceId });
    const push: ObjectRemote["push"] = async (...given) => {
        await answer(given[1].mutations);

        return await home.push(...given);
    };
    const local = await TestDatabase.create(DeviceReplica.tables({ chore }), {
        environment: world,
        dialect: "sqlite",
        storage: "file",
    });
    onTestFinished(() => local.close());
    await DeviceReplica.migrate(local.database, spaceId, { chore });
    const client = await DeviceReplica.open({
        environment: world,
        database: local.database,
        objects: { chore },
        scope: spaceId,
        caller: principal.user.reference("universe", users.alice),
        remote: { ...holdRemote(home, Promise.resolve(), new Set()), push },
    });
    onTestFinished(() => client.$close());
    client.$collection(chore).findMany().subscribe();
    const tasks = new TaskGroup();
    onTestFinished(() => tasks.close());
    tasks.run((signal) => client.$follow(signal));
    tasks.run((signal) => client.$push(signal));
    const original = await client.chore.create({ ...chore.in(spaceId), name: "Sweep" });

    return { client, original, simulation, tasks, world };
}

test("predict a nested create under its home's identifier", async () => {
    // open a device with a chore
    const { client, original, tasks } = await openChores();

    // copy it and read the prediction's identifier first
    const copying = client.chore.copy({ ...chore.in(spaceId), id: original.id });
    const predicted = (await copying.predicted).id;
    const stored = (await copying).id;
    const listed = async () =>
        (await client.$collection(chore).findMany({ orderBy: { id: "asc" } })).map((row) => row.id);
    await expect.poll(listed).toEqual([original.id, stored].toSorted());

    // refuse to predict a predicted call that nests an unpredicted one
    const restamped = client.chore.restamp({ ...chore.in(spaceId), id: original.id });
    const refused = await restamped.predicted.then(
        () => "predicted",
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );
    await restamped.then(
        () => undefined,
        () => undefined,
    );
    await tasks.close();

    // see one copy under the home's identifier
    expect({ predicted, rows: await listed(), refused }).toEqual({
        predicted: stored,
        rows: [original.id, stored].toSorted(),
        refused:
            "method 'chore.restamp' is broken: cannot predict 'chore.stamp' inside a predicted call: it is unpredicted",
    });
});

test("refuse a broken method and send the next change", async () => {
    // call a method that breaks on the home, then create another chore
    const { client, original, simulation, world } = await openChores();
    const counted = client.chore.count({ ...chore.in(spaceId), id: original.id });
    const predicted = (await counted.predicted).id;
    const created = client.chore.create({ ...chore.in(spaceId), name: "Dust" });
    const refused = await simulation.wait(refusal(counted.then(() => undefined)));
    const { name } = await simulation.wait(created);

    // expect one refusal, whose cause the home reports
    const reported = worldTelemetry(world)
        .take()
        .map(({ message }) => message);
    expect({ predicted, refused, name, reported }).toEqual({
        predicted: original.id,
        refused: ["INTERNAL_SERVER_ERROR", "INTERNAL_SERVER_ERROR", "internal server error"],
        name: "Dust",
        reported: ["method 'chore.count' is broken: condition is invalid: missing field 'room'"],
    });
});

test("refuse a fault in a method and retry a lost connection", async () => {
    // inspect a chore that breaks the method, then create another one
    const { client, simulation, world } = await openChores();
    const broken = await simulation.wait(
        client.chore.create({ ...chore.in(spaceId), name: "Broken" }),
    );
    const inspected = client.chore.inspect({ ...chore.in(spaceId), id: broken.id });
    const refused = await simulation.wait(refusal(inspected.then(() => undefined)));
    const lost = await simulation.wait(client.chore.create({ ...chore.in(spaceId), name: "Lost" }));

    // inspect the other one, whose home loses its connection
    let outcome = "waiting";
    client.chore.inspect({ ...chore.in(spaceId), id: lost.id }).then(
        () => (outcome = "stored"),
        () => (outcome = "refused"),
    );
    await simulation.wait(world.clock.sleep(10_000, new AbortController().signal));

    // expect the first one refused, and the second one waiting
    const reported = worldTelemetry(world)
        .take()
        .map(({ message }) => message);
    expect({
        refused,
        outcome,
        waiting: ObjectSync.waiting(client.$sync.value),
        reported: [...new Set(reported)],
    }).toEqual({
        refused: ["INTERNAL_SERVER_ERROR", "INTERNAL_SERVER_ERROR", "internal server error"],
        outcome: "waiting",
        waiting: 1,
        reported: [
            "method 'chore.inspect' is broken: the chore has no room",
            "the connection closed",
        ],
    });
});

test("refuse a call only its home runs once it keeps failing", async () => {
    // open a device whose home fails on every stamp
    let tries = 0;
    const { client, original, simulation, world } = await openChores(async (mutations) => {
        if (mutations.some(({ calls }) => calls.some(({ method }) => method === "stamp"))) {
            tries += 1;
            throw Failure.error(Failure.http("INTERNAL_SERVER_ERROR", "the home is broken"));
        }
    });

    // stamp the chore, then create another one
    const stamped = refusal(
        client.chore.stamp({ ...chore.in(spaceId), id: original.id }).then(() => undefined),
    );
    const refused = await simulation.wait(stamped);
    const created = client.chore.create({ ...chore.in(spaceId), name: "Dust" });
    await simulation.wait(created);

    // answer the page, and let the next change pass
    expect({ refused, tries, push: client.$sync.value.push.failing }).toEqual({
        refused: ["INTERNAL_SERVER_ERROR", "INTERNAL_SERVER_ERROR", "the home is broken"],
        tries: 3,
        push: null,
    });

    // log the first failed push, and no recovery
    const telemetry = worldTelemetry(world);
    const recovered = telemetry
        .records()
        .filter(({ event }) => event === "destack.outbox.recovered");
    const messages = telemetry.take().map(({ message }) => message);
    expect({ messages, recovered }).toEqual({ messages: ["the home is broken"], recovered: [] });
});

/** The namespace of the chimes' derived identifiers. */
const CHIME_NAMESPACE: Uuid = "0b9f3c1e-5d2a-8c4b-9e7f-1a2b3c4d5e6f";

/** The field a chime's identifier comes from in its space: its name. */
const CHIME_KEY = schema.looseObject({ name: schema.string() });

/** Chimes of a space, each identified by its space and its name. */
const chime = defineObject(
    {
        name: "chime",
        plural: "chimes",
        title: t`${plural(argument("count"), { one: "chime", other: "chimes" })}`,
        scope: space,
        fields: { name: field.string(schema.string()) },
        traits: [shareable({})],
        identify: async (
            input: JsonObject,
            scope: string,
            crypto: DigestCrypto,
        ): Promise<string> => {
            const { name } = CHIME_KEY.parse(input);

            return Identifier.hash("chime", CHIME_NAMESPACE, `${scope}/${name}`, crypto);
        },
    },
    (method) => ({ create: method.create() }),
);

test("predict a create under its declared identifier", async () => {
    // serve the chimes of a space
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "main",
            ...tablesOf({
                packages: [objectPackage, { objects: { chime }, tables: [] }],
                follows: [],
                tables: [],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const chimes = definePackage({ ...testIdentity, objects: [chime] });
    const served = TestObjectStore.serve(
        await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
            servers: [testLocal(defineServer(chimes, {}))],
            chain: async () => undefined,
            environment: world,
            origin: { package: PackageVersion.of(chimes) },
            principal: spacePrincipal(spaceId),
            callKey: testCallKey,
            events: await testEvents(storage.database, world),
        }),
    );
    onTestFinished(() => served[Symbol.asyncDispose]());

    // follow them on a device of Alice's
    const local = await TestDatabase.create(DeviceReplica.tables({ chime }), {
        environment: world,
        dialect: "sqlite",
        storage: "file",
    });
    onTestFinished(() => local.close());
    await DeviceReplica.migrate(local.database, spaceId, { chime });
    const client = await DeviceReplica.open({
        environment: world,
        database: local.database,
        objects: { chime },
        scope: spaceId,
        caller: principal.user.reference("universe", users.alice),
        remote: served.as(users.alice).connect(chimes, { scope: spaceId }),
    });
    onTestFinished(() => client.$close());
    client.$collection(chime).findMany().subscribe();
    const tasks = new TaskGroup();
    tasks.run((signal) => client.$follow(signal));
    tasks.run((signal) => client.$push(signal));

    // create one and read the prediction's identifier first
    const creating = client.chime.create({ ...chime.in(spaceId), name: "Dawn" });
    const predicted = (await creating.predicted).id;
    const stored = (await creating).id;
    const listed = async () => (await client.$collection(chime).findMany()).map((row) => row.id);
    await expect.poll(listed).toEqual([stored]);

    // refuse a chosen identifier the input does not derive
    const chosen = chime.generateId(world);
    const refused = await client.chime
        .create({ ...chime.in(spaceId), id: chosen, name: "Dusk" })
        .then(
            () => "created",
            (error: unknown) => (error instanceof Error ? error.message : String(error)),
        );
    await tasks.close();

    // see the device and the home agree on the derived identifier
    const derived = await chime.assignId({ name: "Dawn" }, spaceId, world);
    expect({ predicted, stored, rows: await listed(), refused }).toEqual({
        predicted: derived,
        stored: derived,
        rows: [derived],
        refused: `invalid input: id: its input identifies it as '${await chime.assignId({ name: "Dusk" }, spaceId, world)}', not '${chosen}'`,
    });
});

test("leave a call on a row the replica lacks to its home", async () => {
    // serve the chores of a space
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "main",
            ...tablesOf({
                packages: [objectPackage, { objects: { chore }, tables: [] }],
                follows: [],
                tables: [],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const chores = definePackage({ ...testIdentity, objects: [chore] });
    const served = TestObjectStore.serve(
        await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
            servers: [testLocal(defineServer(chores, {}))],
            chain: async () => undefined,
            environment: world,
            origin: { package: PackageVersion.of(chores) },
            principal: spacePrincipal(spaceId),
            callKey: testCallKey,
            events: await testEvents(storage.database, world),
        }),
    );
    onTestFinished(() => served[Symbol.asyncDispose]());

    // follow them on a device of Alice's
    const local = await TestDatabase.create(DeviceReplica.tables({ chore }), {
        environment: world,
        dialect: "sqlite",
        storage: "file",
    });
    onTestFinished(() => local.close());
    await DeviceReplica.migrate(local.database, spaceId, { chore });
    const client = await DeviceReplica.open({
        environment: world,
        database: local.database,
        objects: { chore },
        scope: spaceId,
        caller: principal.user.reference("universe", users.alice),
        remote: served.as(users.alice).connect(chores, { scope: spaceId }),
    });
    onTestFinished(() => client.$close());
    const tasks = new TaskGroup();
    tasks.run((signal) => client.$follow(signal));
    tasks.run((signal) => client.$push(signal));

    // create a chore straight at the space, which the device never reads
    const remote = served.as(users.alice).client(chores);
    const original = await remote.chore.create({ spaceId, name: "Sweep" });

    // copy it on the device and answer it at the home
    const copying = client.chore.copy({ ...chore.in(spaceId), id: original.id });
    const predicted = await copying.predicted;
    const stored = await copying;
    await tasks.close();

    // see the home's copy, beside the original
    const listed = await remote.chore.findMany({ scope: spaceId, orderBy: { name: "asc" } });
    expect({ predicted, names: listed.map((row) => row.name), copied: stored.name }).toEqual({
        predicted: undefined,
        names: ["Sweep", "Sweep"],
        copied: "Sweep",
    });
});

test.for([
    { reached: "connection", written: "before" },
    { reached: "connection", written: "while" },
    { reached: "store", written: "before" },
    { reached: "store", written: "while" },
] as const)(
    "roll up issues over a $reached, written $written following",
    async ({ reached, written }) => {
        // serve the tracker
        const objects = await TestObjectStore.open({
            packages: [trackerPackage],
            scope: space.reference(Scope.universe.id, spaceId),
        });
        onTestFinished(() => objects[Symbol.asyncDispose]());
        const alice = objects.as(users.alice).client(trackerPackage);

        // plan two issues of a team toward a milestone and into a cycle
        const plan = async () => {
            const trk = await alice.team.create({ spaceId, key: "TRK" });
            const beta = await alice.milestone.create({
                spaceId,
                team: { id: trk.id },
                name: "Beta",
            });
            const now = await alice.cycle.create({ spaceId, name: "Now" });
            for (const title of ["Plan", "Ship"]) {
                await alice.issue.create({
                    spaceId,
                    team: { id: trk.id },
                    milestone: { id: beta.id },
                    cycle: { id: now.id },
                    title,
                });
            }
        };
        if (written === "before") {
            await plan();
        }

        // follow the space on a device over a connection or the store in process
        const { environment } = objects;
        const caller = principal.user.reference("universe", users.alice);
        const remote =
            reached === "connection"
                ? objects.as(users.alice).connect(trackerPackage)
                : objects.store.asRemote(Caller.of(caller));
        const storage = await TestDatabase.create([], { environment, dialect: "sqlite" });
        onTestFinished(() => storage.close());
        await DeviceReplica.migrate(storage.database, spaceId, { issue, team, milestone, cycle });
        const client = await DeviceReplica.open({
            environment,
            database: storage.database,
            objects: { issue, team, milestone, cycle },
            scope: spaceId,
            caller,
            remote,
        });
        const tasks = new TaskGroup();
        tasks.run((signal) => client.$follow(signal));
        onTestFinished(async () => {
            await tasks.close();
            await client.$close();
        });

        // read its teams, milestones, cycles and issues, planned now if not before
        for (const object of [team, milestone, cycle, issue]) {
            await client.$collection(object).findMany().subscribe().ready;
        }
        if (written === "while") {
            await plan();
        }

        // count the issues of each parent at the server, and on the device once it has them all
        const server = {
            teams: (await alice.team.findMany({ scope: spaceId })).map((row) => row.issueCount),
            milestones: (await alice.milestone.findMany({ scope: spaceId })).map(
                (row) => row.issueCount,
            ),
            cycles: (await alice.cycle.findMany({ scope: spaceId })).map((row) => row.issueCount),
        };
        const counted = async () => ({
            issues: (await client.issue.findMany()).length,
            teams: (await client.team.findMany()).map((row) => row.issueCount),
            milestones: (await client.milestone.findMany()).map((row) => row.issueCount),
            cycles: (await client.cycle.findMany()).map((row) => row.issueCount),
        });
        const isFollowed = async () => {
            const { issues, teams, milestones, cycles } = await counted();

            return issues === 2 && teams.length + milestones.length + cycles.length === 3;
        };
        await storage.database.log.waitUntil(isFollowed, environment.clock.timeout(60_000));
        expect({ server, device: await counted() }).toEqual({
            server: { teams: [2], milestones: [2], cycles: [2] },
            device: { issues: 2, teams: [2], milestones: [2], cycles: [2] },
        });
    },
);

test("take a transition input a later release adds", async () => {
    // serve lanes of the first release
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "main",
            ...tablesOf({
                packages: [objectPackage, { objects: { closingLane }, tables: [] }],
                follows: [],
                tables: [],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const served = TestObjectStore.serve(
        await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
            servers: [testLocal(defineServer(closingPackage, {}))],
            chain: async () => undefined,
            environment: world,
            origin: { package: PackageVersion.of(closingPackage) },
            principal: spacePrincipal(spaceId),
            callKey: testCallKey,
            events: await testEvents(storage.database, world),
        }),
    );
    onTestFinished(() => served[Symbol.asyncDispose]());

    // store a lane on a syncing device
    const local = await TestDatabase.create(DeviceReplica.tables({ closingLane }), {
        environment: world,
        dialect: "sqlite",
        storage: "file",
    });
    onTestFinished(() => local.close());
    await DeviceReplica.migrate(local.database, spaceId, { closingLane });
    const client = await DeviceReplica.open({
        environment: world,
        database: local.database,
        objects: { closingLane },
        scope: spaceId,
        caller: principal.user.reference("universe", users.alice),
        remote: served.as(users.alice).connect(closingPackage, { scope: spaceId }),
    });
    const tasks = new TaskGroup();
    tasks.run((signal) => client.$follow(signal));
    tasks.run((signal) => client.$push(signal));
    onTestFinished(() => tasks.close());
    const lane = await client.$collection(closingLane).create({ spaceId, title: "Today" });

    // read the lane back from the home
    await client.$collection(closingLane).findMany();

    // apply the later release, then close the lane with a new title
    served.apply([testLocal(defineServer(renamingPackage, {}))]);
    await simulation.wait(
        client.$upgrade(
            [renamingLane, ...ObjectType.dependencies([renamingLane])].map((type) =>
                ObjectDescription.of(type),
            ),
        ),
    );
    const closing = client.$collection(renamingLane).close({ id: lane.id, title: "Done" });
    const closed = await simulation.wait(closing.predicted);
    await simulation.wait(closing);
    const { lane: lanes } = served.as(users.alice).client(renamingPackage);
    const [stored] = await simulation.wait(lanes.findMany({ scope: spaceId }));

    // expect the later release on the device and the title at the home
    expect({
        status: closed.status,
        release: client.$type(renamingLane.typeReference).package.version,
        title: stored?.title,
    }).toEqual({ status: "closed", release: LANES_NEXT.version, title: "Done" });
});

/** Define the database of a space serving a release's lanes. */
function laneTables(...lanes: readonly ObjectType[]) {
    return defineDatabase({
        name: "main",
        ...tablesOf({
            packages: [
                objectPackage,
                {
                    objects: Object.fromEntries(lanes.map((lane) => [lane.name, lane])),
                    tables: [],
                },
            ],
            follows: [],
            tables: [],
        }),
    });
}

/** Read what a person writes in a lane, its note null in a release without notes. */
function laneFields(row: Readonly<Record<string, unknown>>) {
    return { title: row["title"], source: row["source"], note: row["note"] ?? null };
}

/** Order lanes by title. */
function byTitle(left: { readonly title: unknown }, right: { readonly title: unknown }): number {
    return String(left.title).localeCompare(String(right.title));
}

test("upgrade once for homes of different releases", async () => {
    // serve lanes at a home of each release
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const [earlier, later] = await Promise.all(
        [titledLane, labelledLane].map(async (lane, index) => {
            const lanes = definePackage(
                { ...testIdentity, objects: [lane] },
                { package: lane.package },
            );
            const home = await TestObjectStore.open({
                packages: [lanes],
                scope: space.reference(Scope.universe.id, spaceId),
                simulation,
                node: `home-${index}`,
            });
            onTestFinished(() => home[Symbol.asyncDispose]());

            return home.as(users.alice).connect(lanes, { scope: spaceId });
        }),
    );

    // open a device that has the earlier lanes and a local type of their package
    const laneFilter = defineObject(
        {
            name: "lane-filter",
            plural: "laneFilters",
            title: t`${plural(argument("count"), { one: "lane filter", other: "lane filters" })}`,
            scope: device,
            storage: "local",
            fields: { text: field.string() },
            permissions: [],
        },
        () => ({}),
        { package: titledLane.package },
    );
    const browser = principal.device.reference("universe", Identifier.create("device", world));
    const objects = { draft, laneFilter };
    const local = await TestDatabase.create(DeviceReplica.tables(objects), {
        environment: world,
        dialect: "sqlite",
        storage: "file",
    });
    onTestFinished(() => local.close());
    await DeviceReplica.migrate(local.database, spaceId, objects);

    // connect it to a home, and read the release it stored and its lane's columns
    const connect = async (remote: ObjectRemote) => {
        const client = await DeviceReplica.open({
            environment: world,
            database: local.database,
            objects,
            scope: spaceId,
            device: browser,
            caller: principal.user.reference("universe", users.alice),
            remote,
        });
        await simulation.wait(client.$declare([titledLane.typeReference]));
        const tasks = new TaskGroup();
        tasks.run((signal) => client.$follow(signal));
        const type = client.$type(titledLane.typeReference);
        const query = client.$collection(type).findMany();
        await simulation.wait(query);
        await simulation.sleep(20_000);
        await simulation.idle();
        const { package: release, fields } = client.$type(titledLane.typeReference);
        await tasks.close();
        await client.$close();

        return [release.version, "name" in fields];
    };

    // expect the later release from its first connection on
    const releases = [];
    for (const remote of [earlier, later, earlier, later]) {
        releases.push(await connect(present(remote, "the home's connection")));
    }
    expect(releases).toEqual([
        ["2026.9.0", false],
        ["2026.9.1", true],
        ["2026.9.1", true],
        ["2026.9.1", true],
    ]);
});

test("upgrade the types two scopes share", async () => {
    // declare a bulletin that goes on lanes, in both releases
    const [earlier, later] = [titledLane, labelledLane].map((lane) =>
        defineObject(
            {
                name: "bulletin",
                plural: "bulletins",
                title: t`${plural(argument("count"), { one: "bulletin", other: "bulletins" })}`,
                scope: space,
                fields: {},
                access: { permissions: { read: through("parent", "read") } },
                on: [{ object: lane, by: "read" }],
                traits: [nested({ in: "any", add: "announce" })],
            },
            (method) => ({ list: method.list() }),
            { package: lane.package },
        ),
    );
    const objects = { lane: titledLane, bulletin: present(earlier, "the earlier bulletin") };

    // open a device in two spaces
    const world = testSimulation().environment("test");
    const local = await TestDatabase.create(DeviceReplica.tables(objects), {
        environment: world,
        dialect: "sqlite",
        storage: "file",
    });
    onTestFinished(() => local.close());
    await DeviceReplica.migrate(local.database, spaceId, objects);
    const client = await DeviceReplica.open({
        environment: world,
        database: local.database,
        objects,
        scope: spaceId,
        caller: principal.user.reference("universe", users.alice),
        remote: ObjectRemote.unanswered(),
    });
    onTestFinished(() => client.$close());
    const other = await client.$at(Identifier.create("space", world));
    onTestFinished(() => other.$close());

    // upgrade it to the later release
    const types = [labelledLane, present(later, "the later bulletin")];
    await client.$upgrade(
        [...types, ...ObjectType.dependencies(types)].map((type) => ObjectDescription.of(type)),
    );

    // expect each type once in both spaces, at the later release
    const upgraded = [client, other].map(({ $objects }) =>
        $objects.value
            .filter((type) => type.package.id === LANES.id)
            .map((type) => `${type.name} ${type.package.version}`)
            .toSorted(),
    );
    const expected = ["bulletin 2026.9.1", "lane 2026.9.1"];
    expect(upgraded).toEqual([expected, expected]);
});

test("serve the earlier types after a failed upgrade", async () => {
    // change a lane on a device without a home
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const local = await TestDatabase.create(DeviceReplica.tables({ lane: titledLane }), {
        environment: world,
        dialect: "sqlite",
        storage: "file",
    });
    onTestFinished(() => local.close());
    await DeviceReplica.migrate(local.database, spaceId, { lane: titledLane });
    const client = await DeviceReplica.open({
        environment: world,
        database: local.database,
        objects: { lane: titledLane },
        scope: spaceId,
        caller: principal.user.reference("universe", users.alice),
        remote: ObjectRemote.unanswered(),
    });
    onTestFinished(() => client.$close());
    await client.lane.create({ spaceId, title: "One" }).predicted;

    // fail the transaction of an upgrade at its end, then write another lane
    const prediction = client.$prediction;
    const rebase = prediction.rebase.bind(prediction);
    vi.spyOn(prediction, "rebase").mockImplementationOnce(async (...options) => {
        await rebase(...options);
        throw new Error("the disk is full");
    });
    const described = [labelledLane, ...ObjectType.dependencies([labelledLane])].map((type) =>
        ObjectDescription.of(type),
    );
    const refused = await client.$upgrade(described).catch(String);
    await client.lane.create({ spaceId, title: "Two" }).predicted;
    const failed = {
        release: client.$type(titledLane.typeReference).package.version,
        stored: client.$packages.find(({ id }) => id === titledLane.package.id)?.version,
        titles: (await client.$database.select().from(titledLane.table)).map(({ title }) => title),
    };

    // upgrade again
    await client.$upgrade(described);
    const upgraded = client.$type(labelledLane.typeReference);
    const names = laneNames(await client.$database.select().from(labelledLane.table));

    // expect the earlier release until the second upgrade, and both lanes in each
    expect({ refused, failed, names, release: upgraded.package.version }).toEqual({
        refused: "Error: the disk is full",
        failed: { release: "2026.9.0", stored: "2026.9.0", titles: ["One", "Two"] },
        names: ["One", "Two"],
        release: "2026.9.1",
    });
});

test("load the rows a later release refuses from their home", async () => {
    // serve a lane with a word at the home
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const first = definePackage({ ...testIdentity, objects: [wordLane] }, { package: LANES });
    const second = definePackage(
        { ...testIdentity, objects: [letterLane] },
        { package: LANES_NEXT },
    );
    const storage = await TestDatabase.create(laneTables(wordLane), {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const served = TestObjectStore.serve(
        await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
            servers: [testLocal(defineServer(first, {}))],
            chain: async () => undefined,
            environment: world,
            origin: { package: PackageVersion.of(first) },
            principal: spacePrincipal(spaceId),
            callKey: testCallKey,
            events: await testEvents(storage.database, world),
        }),
    );
    onTestFinished(() => served[Symbol.asyncDispose]());
    const home = served.as(users.alice).client(first).lane;
    const { id } = await simulation.wait(
        home.create({ spaceId, title: "One", sign: { letter: "Word" } }),
    );

    // read it on a device, and close the device with a change it did not send
    const local = await TestDatabase.create(DeviceReplica.tables({ draft }), {
        environment: world,
        dialect: "sqlite",
        storage: "file",
    });
    onTestFinished(() => local.close());
    await DeviceReplica.migrate(local.database, spaceId, { draft });
    const open = async () => {
        const client = await DeviceReplica.open({
            environment: world,
            database: local.database,
            objects: { draft },
            scope: spaceId,
            caller: principal.user.reference("universe", users.alice),
            remote: served.as(users.alice).connect(first, { scope: spaceId }),
        });
        const tasks = new TaskGroup();
        tasks.run((signal) => client.$follow(signal));

        return {
            client,
            tasks,
            close: async () => {
                await tasks.close();
                await client.$close();
            },
        };
    };
    const away = await open();
    await simulation.wait(away.client.$declare([wordLane.typeReference]));
    const read = async ({ client }: Awaited<ReturnType<typeof open>>) => {
        const type = client.$type(wordLane.typeReference);
        const lanes = await simulation.wait(client.$collection(type).findMany());

        return lanes.map((lane) => {
            const { title, sign } = schema.looseObject({}).parse(lane);

            return { title, sign };
        });
    };
    const cached = await read(away);
    const changed = away.client.$collection(wordLane).update({ spaceId, id, title: "One here" });
    await simulation.wait(changed.predicted);
    await away.close();

    // correct the lane at the home, and release letters
    await simulation.wait(home.update({ spaceId, id, sign: { letter: "W" } }));
    await storage.database.migrate(laneTables(letterLane).tables, { scope: TEST_SCOPE });
    served.apply([testLocal(defineServer(second, {}))]);

    // open the device again, and send the change
    const back = await open();
    onTestFinished(() => back.close());
    const loading = new AbortController();
    const loadedAll = simulation
        .sleep(20_000)
        .then(() => simulation.idle())
        .finally(() => loading.abort());

    // read at each step until then
    const reads: Promise<unknown>[] = [];
    while (!loading.signal.aborted) {
        const lanes = back.client.$collection(back.client.$type(wordLane.typeReference));
        reads.push(Promise.resolve(lanes.findMany()));
        await new Promise<void>((resolve) => {
            setImmediate(resolve);
        });
    }
    await loadedAll;
    const outcomes = await simulation.wait(Promise.allSettled(reads));
    const failed = outcomes.filter(({ status }) => status === "rejected");
    const loaded = await read(back);
    back.tasks.run((signal) => back.client.$push(signal));
    await simulation.sleep(20_000);
    await simulation.idle();
    const atHome = await simulation.wait(
        served.as(users.alice).client(second).lane.findMany({ scope: spaceId }),
    );

    // expect the corrected lane with the change, on the device and at the home
    const corrected = { title: "One here", sign: { letter: "W" } };
    expect({
        cached,
        failed,
        loaded,
        sent: await read(back),
        refused: await back.client.$prediction.refused(local.database),
        home: atHome.map(({ title, sign }) => ({ title, sign })),
    }).toEqual({
        cached: [{ title: "One", sign: { letter: "Word" } }],
        failed: [],
        loaded: [corrected],
        sent: [corrected],
        refused: [],
        home: [corrected],
    });
});

/** Serve lanes at a home in one release, followed by a device, until the home releases another. */
async function openReleases(first: readonly ObjectType[], second: readonly ObjectType[]) {
    // serve lanes at the home in a first release
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const firstPackage = definePackage(
        { ...testIdentity, objects: [...first] },
        { package: LANES },
    );
    const secondPackage = definePackage(
        { ...testIdentity, objects: [...second] },
        { package: LANES_NEXT },
    );
    const storage = await TestDatabase.create(laneTables(...first), {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const served = TestObjectStore.serve(
        await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
            servers: [testLocal(defineServer(firstPackage, {}))],
            chain: async () => undefined,
            environment: world,
            origin: { package: PackageVersion.of(firstPackage) },
            principal: spacePrincipal(spaceId),
            callKey: testCallKey,
            events: await testEvents(storage.database, world),
        }),
    );
    onTestFinished(() => served[Symbol.asyncDispose]());

    // follow the lanes on a device, pushing later
    const link = openLink(served.as(users.alice), firstPackage, world);
    const local = await TestDatabase.create(DeviceReplica.tables({ draft }), {
        environment: world,
        dialect: "sqlite",
        storage: "file",
    });
    onTestFinished(() => local.close());
    await DeviceReplica.migrate(local.database, spaceId, { draft });
    const client = await DeviceReplica.open({
        environment: world,
        database: local.database,
        objects: { draft },
        scope: spaceId,
        caller: principal.user.reference("universe", users.alice),
        remote: link.connect(spaceId),
    });
    onTestFinished(() => client.$close());
    const tasks = new TaskGroup();
    tasks.run((signal) => client.$follow(signal));
    onTestFinished(() => tasks.close());
    await simulation.wait(client.$declare(first.map((type) => type.typeReference)));

    return {
        simulation,
        client,
        database: local.database,
        link,
        tasks,
        served,
        /** Release the later lanes at the home. */
        release: async () => {
            await storage.database.migrate(laneTables(...second).tables, { scope: TEST_SCOPE });
            served.apply([testLocal(defineServer(secondPackage, {}))]);
        },
        /** Run until the device and the home rest. */
        settle: async () => {
            await simulation.sleep(20_000);
            await simulation.idle();
        },
    };
}

test("read rows again after a later release", async () => {
    // follow the lanes of a home on a device, pushing later
    const opened = await openReleases([sourcedLane], [notedLane]);
    const { simulation, client, link, tasks, served, settle } = opened;
    const former = served
        .as(users.alice)
        .client(
            definePackage({ ...testIdentity, objects: [sourcedLane] }, { package: LANES }),
        ).lane;
    const one = await simulation.wait(
        former.create({ spaceId, title: "One", source: { kind: "file" } }),
    );

    // count the lanes by title, as the home measures them
    const counted = client
        .$collection(sourcedLane)
        .aggregate({ groupBy: ["title"], values: { lanes: { function: "count" } } })
        .subscribe();
    onTestFinished(() => counted.close());
    let counts: unknown;
    counted.listen({
        next: ({ value }) => {
            counts = value
                .map(({ group, values }) => ({ title: group.title, lanes: values.lanes }))
                .toSorted(byTitle);
        },
        error: (error) => {
            counts = error;
        },
        complete: () => {
            counts = "closed";
        },
    });
    await simulation.wait(counted.ready);

    // list the lanes
    const subscription = client.$collection(sourcedLane).findMany().subscribe();
    onTestFinished(() => subscription.close());
    let listed: unknown;
    subscription.listen({
        next: ({ value }) => {
            listed = value.map(laneFields).toSorted(byTitle);
        },
        error: (error) => {
            listed = error;
        },
        complete: () => {
            listed = "closed";
        },
    });
    await simulation.wait(subscription.ready);

    // read the lanes on the device and at the home
    const home = served
        .as(users.alice)
        .client(
            definePackage({ ...testIdentity, objects: [notedLane] }, { package: LANES_NEXT }),
        ).lane;
    const stored = async () => {
        const { table } = client.$type(sourcedLane.typeReference);
        const lanes = await client.$database.select().from(table);

        return {
            lanes: lanes.map(laneFields).toSorted(byTitle),
            gaps: (await client.$inspect()).replica.gaps,
            listed,
            counts,
        };
    };
    const atHome = async () =>
        (await simulation.wait(home.findMany({ scope: spaceId })))
            .map(laneFields)
            .toSorted(byTitle);

    // show the first release while the home is off
    link.disconnect();
    await opened.release();
    await simulation.wait(home.update({ spaceId, id: one.id, note: "New" }));
    await simulation.wait(home.create({ spaceId, title: "Two", source: { kind: "web" } }));
    await settle();
    expect(await stored()).toEqual({
        lanes: [{ title: "One", source: { kind: "file" }, note: null }],
        gaps: 0,
        listed: [{ title: "One", source: { kind: "file" }, note: null }],
        counts: [{ title: "One", lanes: 1 }],
    });

    // change a lane without sending it, then connect again
    const snapshots = () =>
        simulation.telemetry.spans.filter(
            (span) =>
                span.name === "destack.replica.apply" &&
                span.attributes["destack.replica.name"] === client.$replica.name &&
                span.attributes["destack.replica.snapshot"] === true,
        ).length;
    const before = snapshots();
    const changed = client
        .$collection(sourcedLane)
        .update({ spaceId, id: one.id, title: "One here" });
    await simulation.wait(changed.predicted);
    link.reconnect();
    await simulation.wait(home.update({ spaceId, id: one.id, note: "Newer" }));
    await settle();
    const two = { title: "Two", source: { kind: "web" }, note: null };
    const upgraded = { title: "One here", source: { kind: "file" }, note: "Newer" };
    expect({ ...(await stored()), home: await atHome(), snapshots: snapshots() - before }).toEqual({
        lanes: [upgraded, two],
        listed: [upgraded, two],
        gaps: 0,
        counts: [
            { title: "One here", lanes: 1 },
            { title: "Two", lanes: 1 },
        ],
        home: [{ ...upgraded, title: "One" }, two],
        snapshots: 1,
    });

    // send the change, and follow on without another snapshot
    tasks.run((signal) => client.$push(signal));
    await simulation.wait(changed);
    await simulation.wait(home.update({ spaceId, id: one.id, note: "Newest" }));
    await settle();
    const last = [{ ...upgraded, note: "Newest" }, two];
    expect({ ...(await stored()), home: await atHome(), snapshots: snapshots() - before }).toEqual({
        lanes: last,
        listed: last,
        gaps: 0,
        counts: [
            { title: "One here", lanes: 1 },
            { title: "Two", lanes: 1 },
        ],
        home: last,
        snapshots: 1,
    });
});

/** Read a lane's title and effort. */
function effortFields(row: Readonly<Record<string, unknown>>) {
    return { title: row["title"], effort: row["effort"] };
}

test("list a refused change before it stops waiting", async () => {
    // follow the lanes of a home, then queue a copy of one alone
    const opened = await openReleases([estimatedLane], [effortLane]);
    const { simulation, client, link, tasks, settle } = opened;
    const lanes = client.$collection(estimatedLane);
    tasks.run((signal) => client.$push(signal));
    const following = lanes.findMany().subscribe();
    onTestFinished(() => following.close());
    await simulation.wait(following.ready);
    const one = await simulation.wait(lanes.create({ spaceId, title: "One", estimate: 1 }));
    link.disconnect();
    await opened.release();
    const copied = lanes.copy({ spaceId, id: one.id, title: "One again" });
    const refused = refusal(copied);
    await simulation.wait(copied.predicted);

    // connect to the later release, which refuses it
    const counts = new Set<string>();
    const stop = client.$sync.listen((state) => {
        counts.add(
            `${String(ObjectSync.waiting(state))} waiting, ${String(state.push.refusals.length)} refused`,
        );
    });
    onTestFinished(stop);
    link.reconnect();
    await settle();
    await simulation.wait(refused);

    // expect the change counted at every moment
    expect([...counts]).toEqual([
        "1 waiting, 0 refused",
        "1 waiting, 1 refused",
        "0 waiting, 1 refused",
    ]);
});

test("refuse calls of removed methods", async () => {
    // follow the lanes of a home, then queue a copy of one before other changes
    const opened = await openReleases([estimatedLane], [effortLane]);
    const { simulation, client, link, tasks, served, settle } = opened;
    const lanes = client.$collection(estimatedLane);
    tasks.run((signal) => client.$push(signal));
    const following = lanes.findMany().subscribe();
    onTestFinished(() => following.close());
    await simulation.wait(following.ready);
    const one = await simulation.wait(lanes.create({ spaceId, title: "One", estimate: 1 }));
    link.disconnect();
    await opened.release();
    const copied = lanes.copy({ spaceId, id: one.id, title: "One again", note: "unlabeled" });
    const written = [
        lanes.create({ spaceId, title: "Two", estimate: 2 }),
        lanes.update({ spaceId, id: one.id, estimate: 6 }),
    ];
    await simulation.wait(Promise.all([copied, ...written].map((each) => each.predicted)));
    const refused = refusal(copied);

    // connect to the later release
    link.reconnect();
    await settle();

    // expect the copy refused with its text, and the changes behind it on the device and at the home
    const { table } = client.$type(effortLane.typeReference);
    const later = definePackage(
        { ...testIdentity, objects: [effortLane] },
        { package: LANES_NEXT },
    );
    const home = served.as(users.alice).client(later).lane;
    const { waiting, refusals } = client.$sync.value.push;
    const expected = [
        { title: "One", effort: 6 },
        { title: "Two", effort: 2 },
    ];
    expect({
        refused: await simulation.wait(refused),
        waiting,
        refusals: refusals.map(({ title, text, error }) => [title, text, error.reason]),
        device: (await client.$database.select().from(table)).map(effortFields).toSorted(byTitle),
        home: (await simulation.wait(home.findMany({ scope: spaceId })))
            .map(effortFields)
            .toSorted(byTitle),
    }).toEqual({
        refused: [
            "BAD_REQUEST",
            "METHOD_INVALID",
            "'mutating' method 'lane.copy' is invalid: unknown",
        ],
        waiting: {},
        refusals: [[t`Could not save a change`, "One again", "METHOD_INVALID"]],
        device: expected,
        home: expected,
    });
});

test("answer repeated calls after a release", async () => {
    // push a creation and a copy to the first release
    const opened = await openReleases([estimatedLane], [effortLane]);
    const { simulation, served } = opened;
    const id = "lane-01996ab0-0000-7000-8000-000000000001";
    const connection = () =>
        served
            .as(users.alice)
            .connect(
                definePackage({ ...testIdentity, objects: [estimatedLane] }, { package: LANES }),
                {
                    scope: spaceId,
                },
            );
    const calls = [
        estimatedLane.call("create", { spaceId, id, title: "One", estimate: 1 }),
        estimatedLane.call("copy", { spaceId, id, title: "One again" }),
    ];
    const mutations = calls.map((call) => ({
        id: RequestId.create(simulation.environment("test")),
        calls: [call],
    }));
    const push = async () => {
        const { outcomes } = await simulation.wait(
            connection().push(spaceId, { mutations, chain: [spaceId], isQueued: true }),
        );

        return outcomes.map(({ outcome }) => ("value" in outcome ? outcome.value : outcome.error));
    };
    const first = await push();

    // push them again to the later release
    await opened.release();
    expect(await push()).toEqual(first);
});

/** Define a release of boards with a heading, from the title once it converts. */
function headedBoard(handle: PackageVersion, name: string, convert?: Expression) {
    return defineObject(
        {
            name: "board",
            plural: "boards",
            title: t`${plural(argument("count"), { one: "board", other: "boards" })}`,
            scope: space,
            ...(convert === undefined ? {} : { convert: { 2: { [name]: convert } } }),
            fields: { [name]: field.string() },
            traits: [shareable({})],
        },
        (method) => ({ create: method.create(), update: method.update() }),
        { package: handle },
    );
}

test("empty a refused table alone under open lists", async () => {
    // list the lanes and boards of a home, then change a lane without sending it
    const [board, headed] = [
        headedBoard(LANES, "title"),
        headedBoard(LANES_NEXT, "heading", Expression.column("title")),
    ];
    const opened = await openReleases([wordLane, board], [letterLane, headed]);
    const { simulation, client, link, tasks, served, settle } = opened;
    const former = served
        .as(users.alice)
        .client(definePackage({ ...testIdentity, objects: [wordLane, board] }, { package: LANES }));
    const { id } = await simulation.wait(
        former.lane.create({ spaceId, title: "One", sign: { letter: "Word" } }),
    );
    await simulation.wait(former.board.create({ spaceId, title: "Plan" }));
    const lists = [wordLane, board].map((type) => {
        const subscription = client.$collection(type).findMany().subscribe();
        onTestFinished(() => subscription.close());
        const seen: unknown[] = [];
        subscription.listen({
            next: ({ value }) => {
                const listed = schema.array(schema.looseObject({})).parse(value);
                seen.push(listed.map(({ title, heading, sign }) => ({ title, heading, sign })));
            },
            error: (error) => {
                seen.push(error);
            },
            complete: () => {
                seen.push("closed");
            },
        });

        return { subscription, seen };
    });
    await simulation.wait(Promise.all(lists.map(({ subscription }) => subscription.ready)));
    const changed = client.$collection(wordLane).update({ spaceId, id, title: "One here" });
    await simulation.wait(changed.predicted);
    const state = () => ({
        lists: lists.map(({ seen }) => seen.at(-1)),
        waiting: Object.values(client.$sync.value.push.waiting),
        refusals: client.$sync.value.push.refusals.length,
    });

    // upgrade the device alone, to letters its lane does not have
    link.disconnect();
    await simulation.wait(former.lane.update({ spaceId, id, sign: { letter: "W" } }));
    await opened.release();
    const later = [letterLane, headed];
    await simulation.wait(
        client.$upgrade(
            [...later, ...ObjectType.dependencies(later)].map((type) => ObjectDescription.of(type)),
        ),
    );
    await settle();
    const upgraded = state();

    // connect it again, sending the change
    link.reconnect();
    await settle();
    const loaded = state();
    tasks.run((signal) => client.$push(signal));
    await simulation.wait(changed);
    await settle();

    // expect the boards throughout, and the lane again with its change
    const boards = [{ title: undefined, heading: "Plan", sign: undefined }];
    const lanes = [{ title: "One here", heading: undefined, sign: { letter: "W" } }];
    expect({ upgraded, loaded, sent: state() }).toEqual({
        upgraded: { lists: [[], boards], waiting: [1], refusals: 0 },
        loaded: { lists: [lanes, boards], waiting: [1], refusals: 0 },
        sent: { lists: [lanes, boards], waiting: [], refusals: 0 },
    });
});

/** Define a release of boxes, whose size is a number and later a text. */
function sizedBox(release: PackageVersion, isLater: boolean) {
    return defineObject(
        {
            name: "box",
            plural: "boxes",
            title: t`${plural(argument("count"), { one: "box", other: "boxes" })}`,
            scope: space,
            ...(isLater ? { convert: { 2: { size: Expression.literal("small") } } } : {}),
            fields: {
                title: field.string().labeled(t.context("label")`title`),
                size: isLater ? field.string() : field.integer(),
            },
            traits: [shareable({})],
        },
        (method) => ({
            create: method.create(),
            update: method.update(),
            delete: method.delete(),
        }),
        { package: release },
    );
}

test("send past a refused call of an earlier edition", async () => {
    // follow a box on a device, then change it and add another without sending them
    const [former, later] = [sizedBox(LANES, false), sizedBox(LANES_NEXT, true)];
    const { simulation, client, link, tasks, served, settle, release } = await openReleases(
        [former],
        [later],
    );
    const home = served
        .as(users.alice)
        .client(definePackage({ ...testIdentity, objects: [former] }, { package: LANES }));
    const { id } = await simulation.wait(home.box.create({ spaceId, title: "One", size: 1 }));
    const boxes = client.$collection(former);
    await simulation.wait(boxes.findMany());
    await settle();
    link.disconnect();
    const changed = boxes.update({ spaceId, id, title: "One here", size: 5 });
    await simulation.wait(changed.predicted);
    const added = boxes.create({ spaceId, title: "Two", size: 2 });
    await simulation.wait(added.predicted);
    const outcomes = Promise.allSettled([changed, added]);

    // delete the box at the home, then update the app at the home and on the device
    await simulation.wait(home.box.delete({ spaceId, id }));
    await release();
    await simulation.wait(
        client.$upgrade(
            [later, ...ObjectType.dependencies([later])].map((type) => ObjectDescription.of(type)),
        ),
    );

    // send both changes
    link.reconnect();
    tasks.run((signal) => client.$push(signal));
    await settle();

    // expect the first refused with its text, and the second at the home
    const { waiting, refusals } = client.$sync.value.push;
    const current = served
        .as(users.alice)
        .client(definePackage({ ...testIdentity, objects: [later] }, { package: LANES_NEXT }));
    const sent = await simulation.wait(current.box.findMany({ scope: spaceId }));
    expect({
        waiting: Object.values(waiting),
        refusals: refusals.map(({ text }) => text),
        sent: sent.map(({ title, size }) => [title, size]),
    }).toEqual({ waiting: [], refusals: ["One here"], sent: [["Two", "small"]] });
    await simulation.wait(outcomes);
});

test("end queries of removed fields", async () => {
    // follow lanes by an estimate, by a note and by title, then leave the estimate and the note
    const opened = await openReleases([estimatedLane], [effortLane]);
    const { simulation, client, tasks, served, settle } = opened;
    const lanes = client.$collection(estimatedLane);
    tasks.run((signal) => client.$push(signal));
    await simulation.wait(lanes.create({ spaceId, title: "One", estimate: 1, note: "Ask" }));
    const queries = {
        filtered: lanes.findMany({ where: { estimate: { gt: 0 } } }),
        sorted: lanes.findMany({ orderBy: { estimate: "asc" } }),
        noted: lanes.findMany({ where: { note: "Ask" } }),
        titled: lanes.findMany({ where: { title: { ne: "Off" } } }),
        totalled: lanes.aggregate({ values: { total: { function: "sum", column: "estimate" } } }),
    };
    const seen: Record<string, { rows?: number; end?: string }> = {};
    const subscriptions = Object.entries(queries).map(([name, query]) => {
        const subscription: Subscription<readonly object[]> = query.subscribe();
        onTestFinished(() => subscription.close());
        subscription.listen({
            next: ({ value }) => {
                seen[name] = { rows: value.length };
            },
            error: (error) => {
                seen[name] = { ...seen[name], end: String(error) };
            },
            complete: () => {
                seen[name] = { ...seen[name], end: "complete" };
            },
        });

        return subscription;
    });
    await simulation.wait(Promise.all(subscriptions.map((each) => each.ready)));

    // leave a query of the estimate, whose follow lasts a while longer
    const left = lanes.findMany({ where: { estimate: { gt: 5 } } }).subscribe();
    await simulation.wait(left.ready);
    await simulation.wait(left.close());

    // release the later lanes, and write one
    await opened.release();
    const later = definePackage(
        { ...testIdentity, objects: [effortLane] },
        { package: LANES_NEXT },
    );
    const home = served.as(users.alice).client(later).lane;
    await simulation.wait(home.create({ spaceId, title: "Two", effort: 2 }));
    await settle();

    // expect the queries of the estimate and the note ended with their rows, and the title's ongoing
    const { table } = client.$type(effortLane.typeReference);
    const followers = await client.$store.followers();
    const ended = { rows: 1, end: "complete" };
    expect({
        seen,
        device: (await client.$database.select().from(table)).map(effortFields).toSorted(byTitle),
        followed: followers.flatMap(({ queries: each }) => each.map(({ where }) => where)),
    }).toEqual({
        seen: {
            filtered: ended,
            sorted: ended,
            noted: ended,
            titled: { rows: 2 },
            totalled: ended,
        },
        device: [
            { title: "One", effort: 1 },
            { title: "Two", effort: 2 },
        ],
        followed: [{ title: { ne: "Off" } }],
    });
});

test("show changes of removed types", async () => {
    // follow the lanes of a home, and queue one without a connection
    const opened = await openReleases([estimatedLane], []);
    const { simulation, client, link, tasks, settle } = opened;
    const lanes = client.$collection(estimatedLane);
    tasks.run((signal) => client.$push(signal));
    await simulation.wait(lanes.create({ spaceId, title: "One", estimate: 1 }));
    const following = lanes.findMany().subscribe();
    onTestFinished(() => following.close());
    let seen: readonly string[] = [];
    const ends: string[] = [];
    following.listen({
        next: ({ value }) => {
            seen = value.map(({ title }) => title);
        },
        error: (error) => void ends.push(String(error)),
        complete: () => void ends.push("complete"),
    });
    await simulation.wait(following.ready);
    link.disconnect();
    const two = lanes.create({ spaceId, title: "Two", estimate: 2 });
    await simulation.wait(two.predicted);
    const ended = Promise.allSettled([two]);

    // release the package without lanes, and connect to it
    await opened.release();
    link.reconnect();
    await settle();
    const { waiting, refusals, failing } = client.$sync.value.push;
    const captured = worldTelemetry(simulation.environment("test")).take();
    const messages = new Set(captured.map(({ message }) => message));

    // close the device, which ends the change's submission
    await simulation.wait(tasks.close());
    await simulation.wait(client.$close());
    await simulation.wait(ended);

    // expect the queued lane alone in the list, waiting with its text and the home's reason
    const message = "'mutating' method 'lane.create' is invalid: unknown";
    expect({
        seen,
        ends,
        waiting: Object.values(waiting),
        refusals,
        failing: [failing?.text, failing?.error.reason, failing?.error.message],
        messages: [...messages],
    }).toEqual({
        seen: ["Two"],
        ends: [],
        waiting: [1],
        refusals: [],
        failing: ["Two", "METHOD_INVALID", message],
        messages: [message],
    });
});

test("open with calls of removed methods", async () => {
    // queue a copy before another change, without a connection
    const opened = await openReleases([estimatedLane], [effortLane]);
    const { simulation, client, link, tasks, database } = opened;
    const lanes = client.$collection(estimatedLane);
    link.disconnect();
    const one = lanes.create({ spaceId, title: "One", estimate: 1 });
    const { id } = await simulation.wait(one.predicted);
    const written = [
        lanes.copy({ spaceId, id, title: "One again", note: "Ask Ana" }),
        lanes.update({ spaceId, id, estimate: 6 }),
    ];
    await simulation.wait(Promise.all(written.map((each) => each.predicted)));
    const ended = Promise.allSettled([one, ...written]);
    await simulation.wait(tasks.close());
    await simulation.wait(client.$close());
    await simulation.wait(ended);

    // open the later release twice, still without a connection
    const states = [];
    for (let count = 0; count < 2; count += 1) {
        const objects = { draft, lane: effortLane };
        await DeviceReplica.migrate(database, spaceId, objects);
        const later = await simulation.wait(
            DeviceReplica.open({
                environment: simulation.environment("test"),
                database,
                objects,
                scope: spaceId,
                caller: principal.user.reference("universe", users.alice),
                remote: link.connect(spaceId),
            }),
        );
        const pushing = new TaskGroup();
        pushing.run((signal) => later.$push(signal));
        await opened.settle();
        const { waiting, refusals } = later.$sync.value.push;
        states.push({
            lanes: (await database.select().from(effortLane.table)).map(effortFields),
            waiting: Object.values(waiting),
            refusals: refusals.map(({ title, text, error }) => [title, text, error.reason]),
        });
        await simulation.wait(pushing.close());
        await simulation.wait(later.$close());
    }

    // skip the reports of the missing connection
    worldTelemetry(simulation.environment("test")).take();

    // expect every change shown and waiting for its home
    const state = {
        lanes: [
            { title: "One", effort: 6 },
            { title: "One again", effort: 1 },
        ],
        waiting: [3],
        refusals: [],
    };
    expect(states).toEqual([state, state]);
});

/** Define a release of files that a permission alone lets its owner write. */
function ownedFile(handle: PackageVersion, write: AccessExpression) {
    return defineObject(
        {
            name: "file",
            plural: "files",
            title: t`${plural(argument("count"), { one: "file", other: "files" })}`,
            scope: space,
            fields: { owner: field.subject().caller() },
            access: { permissions: { read: relation("owner"), write } },
        },
        (method) => ({ create: method.create(), update: method.update() }),
        { package: handle },
    );
}

test("check again after a later release", async () => {
    // serve files their owner may write
    const earlier = ownedFile(LANES, relation("owner"));
    const files = definePackage({ ...testIdentity, objects: [earlier] }, { package: LANES });
    const simulation = testSimulation();
    const alice = Identifier.create("user", simulation.environment("test"));
    const caller = principal.user.reference(Scope.universe.id, alice);
    await using home = await TestObjectStore.open({
        packages: [files],
        scope: space.reference(Scope.universe.id, spaceId),
        simulation,
    });

    // create a file on a device that follows them
    const { environment, scope } = home;
    const storage = await TestDatabase.create([], { environment, dialect: "sqlite" });
    onTestFinished(() => storage.close());
    await DeviceReplica.migrate(storage.database, scope, { file: earlier });
    const client = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects: { file: earlier },
        scope,
        caller,
        remote: home.as(alice).connect(files, { scope }),
    });
    onTestFinished(() => client.$close());
    const tasks = new TaskGroup();
    tasks.run((signal) => client.$run(signal));
    onTestFinished(() => tasks.close());
    const listed = client.file.findMany().subscribe();
    onTestFinished(() => listed.close());
    await listed.ready;
    const { id } = await client.file.create({});

    // follow whether alice may write it, through a release that lets nobody
    const closing = new AbortController();
    onTestFinished(() => closing.abort());
    const values = Subscription.values(client.$check(earlier, id, "write"), closing.signal);
    const before = await values.next();
    const later = ownedFile(LANES_NEXT, none());
    await client.$upgrade(
        [later, ...ObjectType.dependencies([later])].map((type) => ObjectDescription.of(type)),
    );
    const after = await values.next();

    expect([before.value, after.value]).toEqual([true, false]);
});

test("follow a live check as the caller leaves a group", async () => {
    // share alice's notebook with a group of bob
    const writers = { ...principal.group.reference("universe", "writers"), relation: "member" };
    const { access, connect, openDevice } = await serveNotes({
        groups: new Map([[users.bob, [writers]]]),
    });
    const plans = await connect(users.alice).notebook.create({ spaceId, name: "Plans" });
    await access(users.alice).relationship.create({
        object: notebook.reference(spaceId, plans.id),
        role: Role.EDITOR,
        subject: writers,
    });

    // follow whether bob may write on a device
    const phone = await openDevice(users.bob);
    phone.online();
    const check = () => phone.client.$check(notebook, plans.id, "write");
    await phone.waitFor(() => check().read(), true);
    const closing = new AbortController();
    onTestFinished(() => closing.abort());
    const values = Subscription.values(check(), closing.signal);
    const before = await values.next();

    // take bob out of the group
    await phone.client.$database.transaction((transaction) =>
        transaction.update(replica).set({ subjects: [] }).execute(),
    );
    const after = await values.next();

    expect([before.value, after.value]).toEqual([true, false]);
});

test("end left queries past QUERY_TTL", async () => {
    // serve notebooks and notes on one space
    const { simulation, environment, connect, connection, openDevice } = await serveNotes();
    const initial = await openDevice(users.alice);
    const database = initial.client.$database;
    const home = connect(users.alice);
    const board = await home.notebook.create({ spaceId, name: "Board" });
    await home.note.create({
        spaceId,
        parent: notebook.reference(spaceId, board.id),
        title: "First",
    });
    await initial.client.$close();

    // open a fresh client on the same database and sync until stopped
    const open = async () => {
        const client = await DeviceReplica.open({
            environment,
            database,
            objects: { notebook, note },
            scope: spaceId,
            caller: principal.user.reference("universe", users.alice),
            remote: connection(users.alice).at(spaceId),
        });
        const tasks = new TaskGroup();
        tasks.run((signal) => client.$follow(signal));

        return { client, stop: () => tasks.close() };
    };

    // follow three queries, then stop abruptly
    const first = await open();
    const subscriptions = [
        first.client.notebook.findMany().subscribe(),
        first.client.note.findMany().subscribe(),
        first.client.note.findMany({ where: { title: "First" } }).subscribe(),
    ];
    await Promise.all(subscriptions.map((each) => each.ready));
    await first.stop();

    // reopen within QUERY_TTL
    const warm = await open();
    const warmRead = await warm.client.notebook.findMany();
    const warmFollowers = await warm.client.$store.followers();
    await warm.stop();

    // reload 20 times
    let maxFollowers = 0;
    for (let index = 0; index < 20; index += 1) {
        const reloaded = await open();
        const subscription = reloaded.client.notebook.findMany().subscribe();
        await subscription.ready;
        maxFollowers = Math.max(maxFollowers, (await reloaded.client.$store.followers()).length);
        await reloaded.stop();
    }

    // wait past QUERY_TTL, then open one query
    await simulation.jump(environment.clock.now() + Duration.milliseconds(QUERY_TTL) + 1000);
    const afterTtl = await open();
    const onlyNotebooks = afterTtl.client.notebook.findMany().subscribe();
    await onlyNotebooks.ready;
    const readDurableQueries = async () => {
        const subs = await ReplicaSet.subscriptions(database.snapshot(), "pull");
        const durable = subs.find((each) => each.name === "durable");

        return durable === undefined
            ? []
            : Object.values(DurableParameters.parse(durable.parameters).queries ?? {});
    };
    await simulation.wait(
        database.log.waitUntil(async () => {
            const queries = await readDurableQueries();

            return queries.length === 1 && queries[0]?.object === "notebook";
        }, environment.clock.timeout(10_000)),
    );
    const activeQueries = (await readDurableQueries()).map((each) => each.object);
    await afterTtl.stop();

    expect({
        warmCount: warmRead.length,
        warmQueryFollowers: warmFollowers.filter((each) => each.queries.length > 0).length,
        maxFollowersBounded: maxFollowers <= 8,
        activeQueriesAfterTtl: activeQueries,
    }).toEqual({
        warmCount: 1,
        warmQueryFollowers: 3,
        maxFollowersBounded: true,
        activeQueriesAfterTtl: ["notebook"],
    });
});

test("skip known types", async () => {
    // open a device serving only note so notebook is missing
    const { environment, connection } = await serveNotes();
    const database = await connectBunSqlite(":memory:", [], { environment });
    onTestFinished(() => database.close());
    await DeviceReplica.migrate(database, spaceId, { note });
    const client = await DeviceReplica.open({
        environment,
        database,
        objects: { note },
        scope: spaceId,
        caller: principal.user.reference("universe", users.alice),
        remote: connection(users.alice).at(spaceId),
    });
    onTestFinished(() => client.$close());

    // declare and upgrade a known type in the same edition
    const apply = vi.spyOn(client.$store, "apply");
    const relationsBefore = client.$relations;
    const objectsBefore = client.$objects.value;
    await client.$declare([note.typeReference]);
    await client.$upgrade([ObjectDescription.of(note)]);

    // keep the same graph and store without reapplying
    expect({
        applyCalls: apply.mock.calls.length,
        sameRelations: client.$relations === relationsBefore,
        sameObjects: client.$objects.value === objectsBefore,
    }).toEqual({
        applyCalls: 0,
        sameRelations: true,
        sameObjects: true,
    });

    // declare a missing type, then upgrade a known type to a later edition
    await client.$declare([notebook.typeReference]);
    const hasNotebook = client.$objects.value.some((each) => each.same(notebook));
    const upgraded = {
        ...ObjectDescription.of(note),
        package: { ...note.package, version: "2099.1.0" },
    };
    await client.$upgrade([upgraded]);
    const version = client.$objects.value.find((each) => each.same(note))?.package.version;

    expect({
        hasNotebook,
        replacedRelations: client.$relations !== relationsBefore,
        upgradedVersion: version,
    }).toEqual({
        hasNotebook: true,
        replacedRelations: true,
        upgradedVersion: "2099.1.0",
    });
});

test("settle batched ChannelReplica.$declare calls independently when one type is unknown", async () => {
    // open a tab over a device serving notes
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const { connection } = await serveNotes({ simulation, node: "browser" });
    const alice = Identifier.create("user", world);
    const caller = principal.user.reference("universe", alice);
    const environment = new BrowserSimulation(simulation).environment("browser");
    const browser = principal.device.reference("universe", Identifier.create("device", world));
    const objects = { draft };
    const memory = await WasmClient.memory(environment);
    const worker = deviceWorker({
        database: connectWasmSqlite(memory, DeviceReplica.tables(objects), {
            name: "notes",
            environment,
        }),
        objects,
        caller,
        device: browser,
        remote: (scope: string) => connection(alice).at(scope),
        environment,
    });
    const tab = ChannelReplica.open({
        package: import.meta.destack.package.id,
        actor: undefined,
        environment,
        name: "notes",
        objects,
        scope: spaceId,
        caller,
        election: openElection(worker, environment),
    });
    onTestFinished(() => tab.$close());
    await tab.$ready;

    // declare one known type and one unknown type in the same microtask
    const unknown = { packageId: notesPackage.id, type: "nonexistent" };
    const [good, bad] = await Promise.allSettled([
        tab.$declare([note.typeReference]),
        tab.$declare([unknown]),
    ]);

    expect({
        good: good.status,
        hasNote: tab.$objects.value.some((each) => each.isTypeOf(note.typeReference)),
        bad: bad.status === "rejected" && ObjectError.is(bad.reason, "TYPE_NOT_FOUND"),
    }).toEqual({
        good: "fulfilled",
        hasNote: true,
        bad: true,
    });
});

test("coalesce six concurrent ChannelReplica.$declare calls into one remote declare", async () => {
    // open a tab over a device serving notes
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const { connection } = await serveNotes({ simulation, node: "browser" });
    const alice = Identifier.create("user", world);
    const caller = principal.user.reference("universe", alice);
    const environment = new BrowserSimulation(simulation).environment("browser");
    const browser = principal.device.reference("universe", Identifier.create("device", world));
    const objects = { draft };
    const memory = await WasmClient.memory(environment);
    const worker = deviceWorker({
        database: connectWasmSqlite(memory, DeviceReplica.tables(objects), {
            name: "notes",
            environment,
        }),
        objects,
        caller,
        device: browser,
        remote: (scope: string) => connection(alice).at(scope),
        environment,
    });
    const tab = ChannelReplica.open({
        package: import.meta.destack.package.id,
        actor: undefined,
        environment,
        name: "notes",
        objects,
        scope: spaceId,
        caller,
        election: openElection(worker, environment),
    });
    onTestFinished(() => tab.$close());
    await tab.$ready;

    // issue six concurrent $declare calls in one microtask and count remote declare RPCs
    const remoteDeclare = vi.spyOn(ObjectChannel.prototype, "declare");
    onTestFinished(() => remoteDeclare.mockRestore());
    await Promise.all([
        tab.$declare([note.typeReference]),
        tab.$declare([notebook.typeReference]),
        tab.$declare([edit.typeReference]),
        tab.$declare([note.typeReference]),
        tab.$declare([notebook.typeReference]),
        tab.$declare([edit.typeReference]),
    ]);

    expect({
        remoteDeclareCalls: remoteDeclare.mock.calls.length,
        hasNote: tab.$objects.value.some((each) => each.isTypeOf(note.typeReference)),
        hasNotebook: tab.$objects.value.some((each) => each.isTypeOf(notebook.typeReference)),
        hasEdit: tab.$objects.value.some((each) => each.isTypeOf(edit.typeReference)),
    }).toEqual({
        remoteDeclareCalls: 1,
        hasNote: true,
        hasNotebook: true,
        hasEdit: true,
    });
});

test("skip follower writes on warm open", async () => {
    // open a device replica once so its access follower is stored
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const { connection } = await serveNotes({ simulation, node: "browser" });
    const alice = Identifier.create("user", world);
    const caller = principal.user.reference("universe", alice);
    const environment = new BrowserSimulation(simulation).environment("browser");
    const objects = { note };
    const memory = await WasmClient.memory(environment);
    const first = await DeviceReplica.open({
        database: connectWasmSqlite(memory, DeviceReplica.tables(objects), {
            name: "notes",
            environment,
        }),
        objects,
        scope: spaceId,
        caller,
        remote: connection(alice).at(spaceId),
        environment,
    });
    await first.$close();

    // reopen on the same database and verify no log writes occur
    const database = connectWasmSqlite(memory, DeviceReplica.tables(objects), {
        name: "notes",
        environment,
    });
    const before = await database.log.position();
    const second = await DeviceReplica.open({
        database,
        objects,
        scope: spaceId,
        caller,
        remote: connection(alice).at(spaceId),
        environment,
    });
    onTestFinished(() => second.$close());
    const after = await database.log.position();

    expect({
        sequenceDelta: after.sequence - before.sequence,
        followers: (await second.$store.followers()).map(({ follower, expiresAt }) => ({
            follower,
            expiresAt,
        })),
    }).toEqual({
        sequenceDelta: 0,
        followers: [{ follower: "access", expiresAt: null }],
    });
});

test("leave access follower intact when one of two open clients closes", async () => {
    // open two device replicas over the same database
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const { connection } = await serveNotes({ simulation, node: "browser" });
    const alice = Identifier.create("user", world);
    const caller = principal.user.reference("universe", alice);
    const environment = new BrowserSimulation(simulation).environment("browser");
    const objects = { note };
    const memory = await WasmClient.memory(environment);
    const first = await DeviceReplica.open({
        database: connectWasmSqlite(memory, DeviceReplica.tables(objects), {
            name: "notes",
            environment,
        }),
        objects,
        scope: spaceId,
        caller,
        remote: connection(alice).at(spaceId),
        environment,
    });
    const second = await DeviceReplica.open({
        database: connectWasmSqlite(memory, DeviceReplica.tables(objects), {
            name: "notes",
            environment,
        }),
        objects,
        scope: spaceId,
        caller,
        remote: connection(alice).at(spaceId),
        environment,
    });
    onTestFinished(() => second.$close());

    // close the first client and verify the shared access follower stays open
    await first.$close();

    expect(
        (await second.$store.followers()).map(({ follower, expiresAt }) => ({
            follower,
            expiresAt,
        })),
    ).toEqual([{ follower: "access", expiresAt: null }]);
});

test("seed single-row get synchronously from an active sibling list query", async () => {
    // create a notebook and wait for a list query in the same party to hold it
    const { party, query } = await openParty();
    await party.mutate(spaceId, notebook, "create", { name: "Instant title" }, undefined);
    const listed = query.notebook.findMany().subscribe();
    onTestFinished(() => listed.close());
    await listed.ready;
    const { id } = nth(await listed.read(), 0);

    // open a single-row get and expect latest() synchronously before any channel round-trip
    const single = query.notebook.get({ scope: spaceId, id }).subscribe();
    onTestFinished(() => single.close());
    const seeded = single.latest();
    expect(seeded?.value.name).toBe("Instant title");
    expect(seeded?.isComplete).toBe(false);

    // expect the real worker subscription to settle complete behind it
    await single.ready;
    expect(single.latest()?.isComplete).toBe(true);
    expect(single.latest()?.value.name).toBe("Instant title");

    // expect a deleted-only read not to seed from a live row
    const deletedOnly = query.notebook.findFirst({ where: { id }, deleted: "only" }).subscribe();
    onTestFinished(() => deletedOnly.close());
    expect(deletedOnly.latest()).toBeUndefined();
});

test("resolve stored types of another version identically in open, $at and $declare", async () => {
    // serve a later release of files from a home
    const earlier = ownedFile(LANES, relation("owner"));
    const later = ownedFile(LANES_NEXT, relation("owner"));
    const laterPackage = definePackage(
        { ...testIdentity, objects: [later] },
        { package: LANES_NEXT },
    );
    const simulation = testSimulation();
    const alice = Identifier.create("user", simulation.environment("test"));
    const caller = principal.user.reference(Scope.universe.id, alice);
    const otherScope = "space-01996ab0-0000-7000-8000-000000000099";
    await using home = await TestObjectStore.open({
        packages: [laterPackage],
        scope: space.reference(Scope.universe.id, spaceId),
        simulation,
    });

    // store the later release in the device database under both scopes
    const { environment } = home;
    const storage = await TestDatabase.create([], { environment, dialect: "sqlite" });
    onTestFinished(() => storage.close());
    await DeviceReplica.migrate(storage.database, spaceId, { file: later });
    const first = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects: { file: later },
        scope: spaceId,
        caller,
        remote: home.as(alice).connect(laterPackage, { scope: spaceId }),
    });
    const firstOther = await first.$at(otherScope);
    await first.$declare([later.typeReference]);
    await firstOther.$declare([later.typeReference]);
    await firstOther.$close();
    await first.$close();

    // reopen with the earlier release as own and compare open, $at and $declare
    const reopened = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects: { file: earlier },
        scope: spaceId,
        caller,
        remote: home.as(alice).connect(laterPackage, { scope: spaceId }),
    });
    onTestFinished(() => reopened.$close());
    const atOther = await reopened.$at(otherScope);
    onTestFinished(() => atOther.$close());
    const beforeDeclare = reopened.$objects.value.map(
        (type) => `${type.package.id}:${type.name}@${type.package.version}`,
    );
    const fromAt = atOther.$objects.value.map(
        (type) => `${type.package.id}:${type.name}@${type.package.version}`,
    );
    await reopened.$declare([later.typeReference]);
    const afterDeclare = reopened.$objects.value.map(
        (type) => `${type.package.id}:${type.name}@${type.package.version}`,
    );

    expect([beforeDeclare, fromAt]).toEqual([afterDeclare, afterDeclare]);
});

test("see a concurrent declaration when $at opens a scope", async () => {
    // serve notes on a home and open a base replica on another scope
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const { connection } = await serveNotes({ simulation, node: "browser" });
    const alice = Identifier.create("user", world);
    const caller = principal.user.reference("universe", alice);
    const environment = new BrowserSimulation(simulation).environment("browser");
    const storage = await TestDatabase.create([], { environment, dialect: "sqlite" });
    onTestFinished(() => storage.close());
    const userScope = `user-${alice}`;
    const base = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects: { draft },
        scope: userScope,
        caller,
        remote: connection(alice).at(userScope),
        publisher: (scope) => connection(alice).at(scope),
    });
    onTestFinished(() => base.$close());

    // put note into the shared catalog pool so the space declaration enters #migrateNext at once
    await base.$declare([note.typeReference]);

    // start a declaration on spaceId and open a second $at(spaceId) while its migration runs
    const first = await base.$at(spaceId);
    onTestFinished(() => first.$close());
    const declaring = first.$declare([note.typeReference]);
    await Promise.resolve();
    const second = await base.$at(spaceId);
    onTestFinished(() => second.$close());
    await declaring;

    expect(second.$objects.value.some((type) => type.same(note))).toBe(true);
});
