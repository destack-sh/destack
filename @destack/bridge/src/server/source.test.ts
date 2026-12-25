import type { PackageExport, RunFunction } from "@destack/object/workload";
import { accessRelationship, principal, Role, through } from "@destack/access";
import { TestAccess } from "@destack/access/test";
import { space } from "@destack/account/object";
import { loan } from "@destack/connection/object";
import { eq, sql, Table } from "@destack/db";
import { TaskGroup } from "@destack/environment";
import { InstallationError } from "@destack/installation/error";
import installationPackage from "@destack/installation/package";
import { argument, plural, t } from "@destack/locale";
import {
    authored,
    comment,
    defineObject,
    field,
    nested,
    Package,
    RICH_TEXT,
    shareable,
    trashable,
} from "@destack/object";
import objectPackage from "@destack/object/package";
import { defineServer } from "@destack/object/server";
import {
    installation,
    testInstalled,
    testLocal,
    TestObjectStore,
    testServerContext,
    worldTelemetry,
} from "@destack/object/test";
import { PackageVersion } from "@destack/package";
import { MemoryBuild } from "@destack/package/manifest";
import { Identifier, JsonValue, nth, present, schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, refusal, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import {
    type Busy,
    COLLECTION_KIND,
    defineCollection,
    defineSource,
    type ProviderResponse,
    SOURCE_KIND,
    SourceDescription,
    type Write,
} from "../declare/index.ts";
import { source, sourceRecord } from "../object/index.ts";
import bridgePackage from "../package.ts";
import { defineRecord } from "../record/index.ts";
import { BridgeError } from "../error/error.ts";
import { SourceAccount } from "./account.ts";
import { SourceMapping } from "./mapping.ts";
import { controlSource, sourceRecordServer } from "./record.ts";
import { sourceServer } from "./source.ts";

/** The person who follows a file. */
const ADA = schema.identifier("user").parse("user-01996ab0-0000-7000-8000-000000000001");

/** Another person. */
const BOB = schema.identifier("user").parse("user-01996ab0-0000-7000-8000-000000000002");

/** The space. */
const SPACE = space.reference(Scope.universe.id, "space-01996ab0-0000-7000-8000-000000000330");

/** The installation of the app. */
const APP = schema
    .identifier("installation")
    .parse("installation-01996ab0-0000-7000-8000-0000000000aa");

/** The installation of the bridge. */
const BRIDGE = schema
    .identifier("installation")
    .parse("installation-01996ab0-0000-7000-8000-0000000000bb");

/** The installations as a space stores them. */
const { installation: stored } = installationPackage.objects;

/** A minute in milliseconds. */
const MINUTE = 60_000;

/** An hour in milliseconds. */
const HOUR = 60 * MINUTE;

/** The host of the file. */
const HOST = "holidays.example.org";

/** The app declaring the types. */
const AGENDA = {
    package: PackageVersion.parse({
        id: "package-01996ab0-0000-7000-8000-0000000000a9",
        name: "@example/agenda",
        version: "2026.10.0",
    }),
};

/** The bridge. */
const FILES = {
    package: PackageVersion.parse({
        id: "package-01996ab0-0000-7000-8000-0000000000b9",
        name: "@example/files",
        version: "2026.10.0",
    }),
};

/** An app's calendar. */
const agenda = defineObject(
    {
        name: "agenda",
        plural: "agendas",
        title: t`${plural(argument("count"), { one: "agenda", other: "agendas" })}`,
        scope: space,
        fields: { name: field.string().labeled(t.context("label")`name`) },
        attachments: [comment.attach({ by: "comment" })],
        access: { permissions: {} },
        traits: [
            shareable({}),
            authored({ by: "write" }),
            trashable({ within: { days: 30 }, by: "write" }),
        ],
    },
    (method) => ({
        create: method.create({ permission: "write" }),
        update: method.update({ permission: "write" }),
        list: method.list(),
    }),
    AGENDA,
);

/** Access as the parent gives it. */
const BELOW = {
    permissions: { read: through("parent", "read"), write: through("parent", "write") },
} as const;

/** An app's event. */
const entry = defineObject(
    {
        name: "entry",
        plural: "entries",
        title: t`${plural(argument("count"), { one: "entry", other: "entries" })}`,
        scope: space,
        fields: {
            // guard it, which leaves it out of the history
            title: field
                .string()
                .guard({ read: "write" })
                .labeled(t.context("label")`title`),
            notes: field.text(RICH_TEXT).labeled(t.context("label")`notes`),
            place: field
                .string()
                .optional()
                .labeled(t.context("label")`place`),
            topic: field
                .string()
                .optional()
                .labeled(t.context("label")`topic`),
        },
        access: BELOW,
        traits: [nested({ in: agenda, add: "write", delete: "trash" }), authored({ by: "write" })],
    },
    (method) => ({
        create: method.create({ permission: "write" }),
        update: method.update({ permission: "write" }),
        list: method.list(),
    }),
    AGENDA,
);

/** An app's guest of an event. */
const guest = defineObject(
    {
        name: "guest",
        plural: "guests",
        title: t`${plural(argument("count"), { one: "guest", other: "guests" })}`,
        scope: space,
        fields: { address: field.string().labeled(t.context("label")`address`) },
        access: BELOW,
        traits: [nested({ in: entry, add: "write", delete: "trash" }), authored({ by: "write" })],
    },
    (method) => ({
        create: method.create({ permission: "write" }),
        update: method.update({ permission: "write" }),
        list: method.list(),
    }),
    AGENDA,
);

/** A followed file. */
const ListRecord = defineRecord(
    { name: "list", values: schema.object({ name: schema.string() }) },
    FILES,
);

/** An event of a file, with a value that no app takes. */
const EventRecord = defineRecord(
    {
        name: "event",
        values: schema.object({
            title: schema.string(),
            notes: schema.string(),
            place: schema.string().exactOptional(),
            topic: schema.string().exactOptional(),
        }),
    },
    FILES,
);

/** A guest of an event of a file. */
const GuestRecord = defineRecord(
    { name: "guest", values: schema.object({ address: schema.string() }) },
    FILES,
);

/** What fills agendas. */
const agendaSource = defineSource(
    {
        name: "agenda",
        object: agenda,
        record: ListRecord,
        fields: ["name"],
        inside: [
            {
                object: entry,
                record: EventRecord,
                fields: ["title", "topic", { name: "notes", format: "markdown" }],
            },
            { object: guest, record: GuestRecord, fields: ["address"] },
        ],
    },
    AGENDA,
);

/** The items of a file. */
const ITEMS = schema.array(
    schema.object({
        /** The key. */
        key: schema.string(),
        /** The values. */
        values: EventRecord.values,
        /** The guests' addresses. */
        guests: schema.array(schema.string()),
        /** Where the file has the event, before its guests by default. */
        event: schema.enum(["before", "after", "missing"]).exactOptional(),
    }),
);
/** An item of a file. */
type Item = schema.Infer<typeof ITEMS>[number];

/** The events of a file, listed whole each time. */
const events = defineCollection(
    { name: "event", record: EventRecord },
    (method) => ({ list: method.list() }),
    FILES,
);

/** The files themselves. */
const lists = defineCollection(
    { name: "list", record: ListRecord },
    (method) => ({ list: method.list() }),
    FILES,
);

/** The code of the events. */
const { list } = events.handle({
    list: async ({ address, cursor }, { fetch }) => {
        // ask for a newer file, else list nothing
        const { status, headers, body } = await fetch(address, {
            headers: cursor === null ? {} : { "if-none-match": cursor },
        });
        if (status === 304) {
            return {
                root: null,
                changed: [],
                gone: [],
                refused: [],
                cursor,
                hasMore: false,
                interval: null,
            };
        } else if (status !== 200) {
            throw new Error(`the file answered ${status}`);
        }

        // describe each event before its guests
        return {
            root: { name: "Holidays" },
            changed: ITEMS.parse(JSON.parse(body)).flatMap(
                ({ key, values, guests, event = "before" }) => {
                    const listed = guests.map((guestAddress) => ({
                        record: GuestRecord.reference,
                        key: `${key}/${guestAddress}`,
                        parent: EventRecord.key(key),
                        values: { address: guestAddress },
                        version: null,
                        fields: null,
                        isRemovable: true,
                    }));
                    const own = events.entry(key, values);

                    return {
                        before: [own, ...listed],
                        after: [...listed, own],
                        missing: listed,
                    }[event];
                },
            ),
            gone: headers["etag"]?.startsWith('"unknown') === true ? "unknown" : "unseen",
            refused: [],
            cursor: headers["etag"] ?? null,
            hasMore: /^"(stuck|endless)/u.test(headers["etag"] ?? ""),
            interval: null,
        };
    },
});

/** The API of a person's account. */
const API = "https://api.example.org/v1";

/** The account that ada lent. */
const LOAN = loan.reference(
    "space-01996ab0-0000-7000-8000-000000000440",
    "loan-01996ab0-0000-7000-8000-000000000441",
);

/** The items of an account, which people change on both sides. */
const items = defineCollection(
    {
        name: "item",
        record: EventRecord,
        account: { issuer: "https://auth.example.org", resource: API, scopes: ["items"] },
    },
    (method) => ({
        list: method.list(),
        create: method.create(),
        update: method.update({ fields: ["title", "notes"] }),
        remove: method.remove(),
    }),
    FILES,
);

/** An item as the API has it. */
const ApiItem = schema.object({
    key: schema.string(),
    values: EventRecord.values,
    version: schema.number(),
    isLocked: schema.boolean(),
});
/** An item as the API has it. */
type ApiItem = schema.Infer<typeof ApiItem>;

/** Describe an item of the API as an entry. */
const entryOf = ({ key, values, version, isLocked }: ApiItem) =>
    items.entry(key, values, {
        version: String(version),
        ...(isLocked ? { fields: [], isRemovable: false } : {}),
    });

/** Read what the API answers to a write. */
const writeOf = ({ status, body }: ProviderResponse): Write | Busy => {
    if (status === 403) {
        return { kind: "busy" };
    } else if (status === 409 || status === 412) {
        return { kind: "changed" };
    } else if (status === 422) {
        return { kind: "refused", message: body };
    } else if (status === 204) {
        return { kind: "written", entry: null };
    } else if (status === 200) {
        return { kind: "written", entry: entryOf(ApiItem.parse(JSON.parse(body))) };
    } else {
        throw new TypeError(`answer is invalid: status ${status}`);
    }
};

/** The code of the items. */
const itemHandler = items.handle({
    list: async (_input, { fetch }) => {
        const { status, body } = await fetch(`${API}/items`);
        if (status === 403) {
            return { kind: "busy" };
        }

        return {
            root: null,
            changed: schema.array(ApiItem).parse(JSON.parse(body)).map(entryOf),
            gone: "unseen",
            refused: [],
            cursor: null,
            hasMore: false,
            interval: null,
        };
    },
    create: async ({ key, values }, { fetch }) =>
        writeOf(
            await fetch(`${API}/items/${key}`, { method: "POST", body: JSON.stringify(values) }),
        ),
    update: async ({ key, values, version }, { fetch }) =>
        writeOf(
            await fetch(`${API}/items/${key}`, {
                method: "PATCH",
                headers: { "if-match": version ?? "" },
                body: JSON.stringify(values),
            }),
        ),
    remove: async ({ key, version }, { fetch }) =>
        writeOf(
            await fetch(`${API}/items/${key}`, {
                method: "DELETE",
                headers: { "if-match": version ?? "" },
            }),
        ),
});

/** The app. */
const agendaPackage = Package.of(agenda.package, { objects: [agenda, entry, guest] });

/** The account, leased for each pass. */
const ACCOUNT = new SourceAccount({
    protocol: { kind: "key", header: "authorization" },
    credential: { material: { kind: "key", key: "key-of-ada" } },
    resource: API,
});

/** Describe an item of a file. */
const item = (key: string, title: string, given: Partial<Item & { notes: string }> = {}): Item => ({
    key,
    values: { title, notes: given.notes ?? "A holiday." },
    guests: given.guests ?? [],
});

/** Run a bridge's code as a space does, its input and results as JSON. */
async function run(
    exported: PackageExport,
    input: readonly JsonValue[],
    functions: Readonly<Record<string, RunFunction>>,
): Promise<JsonValue> {
    const { signal } = new AbortController();
    const [asked = null] = input;

    // take the code of the file, or a method of the items
    const { subpath, name: method } = exported;
    const isItem = subpath.includes("item");
    const code = isItem ? new Map(Object.entries(itemHandler)).get(method) : list;
    if (code === undefined) {
        throw new TypeError(`method '${method}' does not exist`);
    }

    return await code(
        asked,
        async (name, given) =>
            await present(functions[name], `the function ${name}`)(given, signal),
    );
}

/** Open a space with the app, an agenda, and a file at an address. */
async function open() {
    // serve the file, its version counted
    const simulation = testSimulation();
    const served: {
        items: string | readonly Item[];
        status: number;
        version: number;
        reads: number;
        isInstalled: boolean;
        /** How a listing ends, as the start of its version. */
        ending: "unseen" | "unknown" | "stuck" | "endless";
    } = {
        items: [item("new-year", "New Year")],
        status: 200,
        version: 1,
        reads: 0,
        isInstalled: true,
        ending: "unseen",
    };
    simulation.network.server(HOST).http({
        hostname: HOST,
        port: 443,
        fetch: (request) => {
            served.reads += 1;
            const page = served.ending === "endless" ? `-${served.reads}` : "";
            const etag = `"${served.ending}-${served.version}${page}"`;
            const isRead = request.headers.get("if-none-match") === etag;
            if (isRead && served.ending !== "stuck") {
                return new Response(null, { status: 304 });
            }
            const body =
                typeof served.items === "string" ? served.items : JSON.stringify(served.items);

            return new Response(body, {
                status: served.status,
                headers: { etag },
            });
        },
    });

    // serve an API whose items have versions, refusing titles that shout, and losing some answers
    const api = new Map<string, ApiItem>();
    const lost: {
        /** The answers still to lose. */
        answers: number;
        /** The writes that arrived. */
        writes: number;
        /** Whether the loan is taken back. */
        isTaken: boolean;
        /** The account of the loan. */
        account: string;
        /** What is over the limit of the provider. */
        limited: "nothing" | "writes" | "all";
        /** What happens as a write arrives. */
        onWrite: (() => Promise<void>) | undefined;
    } = {
        answers: 0,
        writes: 0,
        isTaken: false,
        account: "ada@example.org",
        limited: "nothing",
        onWrite: undefined,
    };
    simulation.network.server("api.example.org").http({
        hostname: "api.example.org",
        port: 443,
        fetch: async (request) => {
            const key = new URL(request.url).pathname.split("/")[3];
            if (request.headers.get("authorization") !== "key-of-ada") {
                return new Response(null, { status: 401 });
            } else if (lost.limited === "all" || (lost.limited === "writes" && key !== undefined)) {
                return new Response(null, { status: 403 });
            } else if (key === undefined) {
                return Response.json([...api.values()]);
            }

            // compare the version, one that is gone being removed already
            const known = api.get(key);
            const { method } = request;
            lost.writes += 1;
            await lost.onWrite?.();
            if (method === "DELETE" && known === undefined) {
                return new Response(null, { status: 204 });
            } else if (method === "POST" ? known !== undefined : known === undefined) {
                return new Response(null, { status: 409 });
            } else if (
                known !== undefined &&
                request.headers.get("if-match") !== String(known.version)
            ) {
                return new Response(null, { status: 412 });
            }

            // write it, a title without the spaces around it
            if (method === "DELETE") {
                api.delete(key);
            } else {
                const given = EventRecord.values.partial().parse(await request.json());
                if (
                    given.title === given.title?.toUpperCase() &&
                    /[A-Z]/u.test(given.title ?? "")
                ) {
                    return new Response("Titles must not shout.", { status: 422 });
                }
                if (given.title === "Teapot") {
                    return new Response(null, { status: 418 });
                }
                const values = EventRecord.values.parse({
                    title: "",
                    notes: "",
                    ...known?.values,
                    ...given,
                });
                api.set(key, {
                    key,
                    values: { ...values, title: values.title.trim() },
                    version: (known?.version ?? 0) + 1,
                    isLocked: false,
                });
            }

            // lose the answer of a write that was done
            if (lost.answers > 0) {
                lost.answers -= 1;

                return new Response(null, { status: 503 });
            }

            return method === "DELETE"
                ? new Response(null, { status: 204 })
                : Response.json(api.get(key));
        },
    });

    // serve the app and the sources, each as an installation of its own
    const environment = simulation.environment("store");
    const app = await testServerContext(PackageVersion.of(agendaPackage), SPACE.id, environment);
    const host = await testServerContext(PackageVersion.of(bridgePackage), SPACE.id, environment);
    const kindPackageId = bridgePackage.id;
    const declared = [
        {
            owner: agenda.package,
            kind: SOURCE_KIND.name,
            name: "agenda",
            description: agendaSource.description,
        },
        {
            owner: FILES.package,
            kind: COLLECTION_KIND.name,
            name: "event",
            description: events.description,
        },
        {
            owner: FILES.package,
            kind: COLLECTION_KIND.name,
            name: "item",
            description: items.description,
        },
        {
            owner: FILES.package,
            kind: COLLECTION_KIND.name,
            name: "list",
            description: lists.description,
        },
    ];
    const builds = new Map(
        await Promise.all(
            [agenda.package, FILES.package, PackageVersion.of(bridgePackage)].map(
                async (owner) =>
                    [
                        owner.id,
                        await MemoryBuild.of(
                            owner,
                            declared
                                .filter((each) => each.owner === owner)
                                .map(({ kind, name, description }) => ({
                                    kind,
                                    kindPackageId,
                                    name,
                                    description,
                                })),
                            environment.crypto,
                        ),
                    ] as const,
            ),
        ),
    );
    const appBuild = present(builds.get(agendaPackage.id), "the build of the app");
    const { network, clock, crypto } = environment;
    const objects = await TestObjectStore.open({
        simulation,
        release: async (_view, _scope, packageId) => builds.get(packageId),
        tables: [...stored.tables],
        packages: [
            Package.of(PackageVersion.of(objectPackage), {
                objects: [...Object.values(objectPackage.objects), installation],
            }),
            ...testInstalled({ ...app, installation: APP, build: appBuild }, [
                testLocal(defineServer(agendaPackage, {})),
            ]),
            ...testInstalled(host, [
                testLocal(
                    defineServer(bridgePackage, {
                        objects: {
                            source: sourceServer({
                                network,
                                clock,
                                crypto,
                                lease: async () => {
                                    if (lost.isTaken) {
                                        throw BridgeError.of(
                                            "SOURCE_UNAVAILABLE",
                                            "source is unavailable: 'Unauthorized'",
                                            {
                                                data: { problem: "Unauthorized" },
                                            },
                                        );
                                    }

                                    return { account: ACCOUNT, title: lost.account };
                                },
                                run: async (_packageId, exported, input, functions) => {
                                    if (!served.isInstalled) {
                                        throw InstallationError.of(
                                            "INSTALLATION_NOT_FOUND",
                                            "installation not found",
                                        );
                                    }

                                    return await run(exported, input, functions);
                                },
                            }),
                            sourceRecord: sourceRecordServer,
                        },
                        kinds: [
                            {
                                kind: SOURCE_KIND,
                                controllers: (store, description) =>
                                    controlSource(store, SourceDescription.parse(description)),
                            },
                        ],
                    }),
                ),
            ]),
        ],
        scope: SPACE,
        visibility: "private",
        owners: [principal.user.reference(Scope.universe.id, ADA)],
    });
    for (const [id, name, packageId] of [
        [APP, "agenda", agenda.package.id],
        [host.installation, "bridge", bridgePackage.id],
        [BRIDGE, "files", FILES.package.id],
    ] as const) {
        const row = { id, scope: SPACE.id, createdAt: 0, updatedAt: 0, packageId, name };
        await objects.database.transaction(async (transaction) => {
            await transaction
                .insert(installation.table)
                .values(Table.completeRow(installation.table, row));

            // list them in the space's own table too
            await transaction.insert(stored.table).values(
                Table.completeRow(stored.table, {
                    ...row,
                    source: { kind: "distribution" },
                }),
            );
        });
    }
    const access = new TestAccess(objects.database, objects.environment);
    await access.approve(principal.installation.reference(SPACE.id, APP));
    await access.approve(principal.installation.reference(SPACE.id, host.installation));

    // run the controllers through the test
    const tasks = new TaskGroup();
    tasks.run((signal) => objects.store.run(signal));
    const running = new AsyncDisposableStack();
    running.use(objects);
    running.defer(async () => {
        await tasks.close().catch(() => {});
    });

    // follow the file for an agenda as ada
    const ada = objects.as(ADA);
    const { scope } = objects;
    const parent = await ada
        .client(agendaPackage)
        .agenda.create({ spaceId: scope, name: "Holidays" });
    const settle = async () => await objects.store.idle();
    const follow = async (person = ADA) => {
        const followed = await objects
            .as(person)
            .client(bridgePackage)
            .source.follow({
                spaceId: scope,
                parent: agenda.reference(scope, parent.id),
                definition: agendaSource.reference,
                collection: { packageId: FILES.package.id, name: "event" },
                address: `https://${HOST}/holidays`,
            });
        await settle();

        return followed;
    };

    // follow the items of the account for the agenda as ada
    const connect = async (person: string = ADA) => {
        await objects
            .as(person)
            .client(bridgePackage)
            .source.follow({
                spaceId: scope,
                parent: agenda.reference(scope, parent.id),
                definition: agendaSource.reference,
                collection: { packageId: FILES.package.id, name: "item" },
                address: "mine",
                loan: LOAN,
            });
        await settle();
    };

    // read what a person sees of the entries and of the source
    const read = async () => {
        const client = ada.client(agendaPackage);
        const entries = await client.entry.findMany({ scope });
        const guests = await client.guest.findMany({ scope });
        const [followed] = await ada.client(bridgePackage).source.findMany({ scope });
        const { status, reason } = followed?.conditions["synced"] ?? {};

        return {
            entries: entries
                .toSorted((one, other) => (one.title ?? "").localeCompare(other.title ?? ""))
                .map(({ title, notes }) => [title, notes]),
            guests: guests.map(({ address }) => address).toSorted(),
            synced: [status, reason],
            wait: (present(followed?.dueAt, "the next read") - simulation.clock.now()) / MINUTE,
        };
    };

    // change the file, and wait for the source to read it
    const serve = async (changed: Partial<typeof served>, wait = HOUR) => {
        Object.assign(served, { version: served.version + 1, ...changed });
        await simulation.jump(simulation.clock.now() + wait);
        await settle();
    };

    return {
        running,
        settle,
        simulation,
        objects,
        access,
        served,
        api,
        lost,
        ada,
        scope,
        parent,
        follow,
        connect,
        read,
        serve,
    };
}

/** The start of a paragraph. */
const PARAGRAPH = { node: { type: "paragraph", value: null, depth: 0 } };

/** The notes of an item. */
const NOTES = [PARAGRAPH, { text: "A holiday." }];

/** The state of a source that is up to date. */
const UP_TO_DATE = { synced: ["true", "Synced"], wait: 60 };

test("fill an object with the records of a file", async () => {
    const { running, follow, read } = await open();
    await using _ = running;
    await follow();
    expect(await read()).toEqual({ entries: [["New Year", NOTES]], guests: [], ...UP_TO_DATE });
});

test("write only what changed in a file", async () => {
    // read three items, one with two guests
    const { running, follow, read, serve, served, ada, scope } = await open();
    await using _ = running;
    const guests = ["ada@example.org", "bob@example.org"];
    served.items = [item("a", "One", { guests }), item("b", "Two"), item("c", "Three")];
    await follow();
    const client = ada.client(agendaPackage);
    const revisions = async () =>
        Object.fromEntries(
            (await client.entry.findMany({ scope })).map(
                ({ title = "", revision }) => [title, revision] as const,
            ),
        );
    const first = await read();
    const before = await revisions();

    // leave the same file alone, and one whose items stayed the same
    await serve({ version: 1 });
    await serve({});
    expect(await revisions()).toEqual(before);

    // change one with its notes and a guest, remove one, add one
    await serve({
        items: [
            item("a", "One", { guests: ["bob@example.org", "eve@example.org"] }),
            item("b", "Second", { notes: "**Moved.**" }),
            item("d", "Four"),
        ],
    });
    const second = await read();

    // bring the removed one back from the trash
    await serve({ items: [item("c", "Three again")] });
    expect({ first, second, third: await read(), reads: served.reads }).toEqual({
        first: {
            entries: [
                ["One", NOTES],
                ["Three", NOTES],
                ["Two", NOTES],
            ],
            guests,
            ...UP_TO_DATE,
        },
        second: {
            entries: [
                ["Four", NOTES],
                ["One", NOTES],
                ["Second", [PARAGRAPH, { text: "Moved.", marks: { bold: true } }]],
            ],
            guests: ["bob@example.org", "eve@example.org"],
            ...UP_TO_DATE,
        },
        third: { entries: [["Three again", NOTES]], guests: [], ...UP_TO_DATE },
        reads: 5,
    });
});

test("say why a source is not up to date, and keep its objects", async () => {
    // read a file, then answer each failure in turn
    const { running, objects, follow, read, serve } = await open();
    await using _ = running;
    await follow();
    const found = [];
    for (const failure of [
        { status: 401 },
        { status: 404 },
        { status: 500 },
        { status: 500 },
        { status: 500 },
        { status: 500 },
        { status: 200, items: "<html>" },
        { status: 200, items: [] },
        { isInstalled: false },
    ]) {
        const { wait } = await read();
        await serve(failure, wait * MINUTE);
        const { synced, wait: next, entries } = await read();
        found.push([...synced, next, entries.length]);
    }

    // report what only the bridge's author can correct
    const captured = worldTelemetry(objects.store.environment).take();
    expect(captured.map(({ message }) => message)).toEqual(["source is unavailable: 'Invalid'"]);

    // read the file again once it is back
    const { wait } = await read();
    await serve({ isInstalled: true, items: [item("new-year", "Back")] }, wait * MINUTE);
    expect({ found, after: await read() }).toEqual({
        // wait anew for each reason
        found: [
            ["false", "Unauthorized", 15, 1],
            ["false", "Missing", 15, 1],
            ["false", "Unreachable", 15, 1],
            ["false", "Unreachable", 15, 1],
            ["false", "Unreachable", 30, 1],
            ["false", "Unreachable", 60, 1],
            ["false", "Invalid", 15, 1],
            ["false", "Emptied", 15, 1],
            ["false", "Uninstalled", 15, 1],
        ],
        after: { entries: [["Back", NOTES]], guests: [], ...UP_TO_DATE },
    });
});

test("ask before removing most of what a file had", async () => {
    // follow forty days, then lose twenty, and most of the rest
    const { running, objects, served, ada, scope, follow, read, serve, settle } = await open();
    await using _ = running;
    const days = Array.from({ length: 40 }, (_each, index) => item(`${index}`, `Day ${index}`));
    served.items = days;
    const { id } = await follow();
    const seen = async () => {
        const { entries, synced } = await read();

        return [entries.length, synced[1]];
    };
    await serve({ items: days.slice(0, 20) });
    const half = await seen();
    await serve({ items: days.slice(0, 9) });
    const most = await seen();

    // let it remove them, which counts for this time alone
    await ada.client(bridgePackage).source.accept({ spaceId: scope, id });
    await settle();
    const accepted = await seen();
    const row = await objects.database.snapshot().read(source.table).findFirst({ where: { id } });

    // lose most of a few without a question
    await serve({ items: days.slice(0, 1) });
    expect({ half, most, accepted, acceptedAt: row?.acceptedAt, few: await seen() }).toEqual({
        half: [20, "Synced"],
        most: [20, "Emptied"],
        accepted: [9, "Synced"],
        acceptedAt: null,
        few: [1, "Synced"],
    });
});

test("refuse a listing that never ends", async () => {
    // follow a file whose pages lead back to themselves, then one that has another page each time
    const { running, objects, served, follow, read, serve } = await open();
    await using _ = running;
    await follow();
    served.reads = 0;
    await serve({ ending: "stuck" });
    const stuck = [served.reads, (await read()).synced];
    served.reads = 0;
    await serve({ ending: "endless" });
    const endless = [served.reads, (await read()).synced];
    const captured = worldTelemetry(objects.store.environment).take();
    expect({ stuck, endless, captured: captured.map(({ message }) => message) }).toEqual({
        stuck: [2, ["false", "Invalid"]],
        endless: [1000, ["false", "Invalid"]],
        captured: [
            "listing is invalid: page 2 must lead to another one or be the last",
            "listing is invalid: page 1000 must lead to another one or be the last",
        ],
    });
});

test("keep what a listing lacks where the provider does not tell of deletions", async () => {
    // follow three items, then list one of them alone and changed
    const { running, objects, served, follow, read, serve } = await open();
    await using _ = running;
    served.items = [item("a", "One"), item("b", "Two"), item("c", "Three")];
    served.ending = "unknown";
    await follow();
    await serve({ items: [item("a", "Changed")] });
    const kept = await read();

    // list a guest without its event: wait for it, then refuse it once everything is listed again
    const guests = ["ada@example.org"];
    await serve({ items: [{ ...item("d", "Four", { guests }), event: "missing" }] });
    const waiting = await read();
    await serve({});
    const refused = await read();
    const captured = worldTelemetry(objects.store.environment).take();
    const titles = ({ entries }: typeof kept) =>
        entries
            .map(([title]) => schema.string().parse(title))
            .toSorted((one, other) => one.localeCompare(other));
    expect({
        kept: [titles(kept), kept.synced],
        waiting: [titles(waiting), waiting.synced],
        refused: [titles(refused), refused.synced],
        captured: captured.map(({ message }) => message),
    }).toEqual({
        waiting: [
            ["Changed", "Three", "Two"],
            ["true", "Synced"],
        ],
        kept: [
            ["Changed", "Three", "Two"],
            ["true", "Synced"],
        ],
        refused: [
            ["Changed", "Three", "Two"],
            ["false", "Invalid"],
        ],
        captured: [
            "entry 'd/ada@example.org' is invalid: needs an entry that the listing does not have",
        ],
    });
});

test("write an entry once the one it is in is here, refusing one without", async () => {
    // list a guest before its entry
    const { running, objects, served, follow, read, serve } = await open();
    await using _ = running;
    const guests = ["ada@example.org"];
    served.items = [{ ...item("b", "Two", { guests }), event: "after" }, item("a", "One")];
    await follow();
    const first = await read();

    // list one whose entry is missing, writing the others
    await serve({
        items: [
            { ...item("c", "Three", { guests }), event: "missing" },
            item("a", "Changed"),
            item("b", "Two", { guests }),
        ],
    });
    const second = await read();
    const captured = worldTelemetry(objects.store.environment).take();
    const titles = ({ entries }: typeof first) =>
        entries
            .map(([title]) => schema.string().parse(title))
            .toSorted((one, other) => one.localeCompare(other));
    expect({
        first: [titles(first), first.synced],
        second: [titles(second), second.synced],
        captured: captured.map(({ message }) => message),
    }).toEqual({
        first: [
            ["One", "Two"],
            ["true", "Synced"],
        ],
        second: [
            ["Changed", "Two"],
            ["false", "Invalid"],
        ],
        captured: [
            "entry 'c/ada@example.org' is invalid: needs an entry that the listing does not have",
        ],
    });
});

/** The records of each entry, a relation that the app of the entries does not know. */
const NESTED = { with: Object.fromEntries([["sourceRecords", true]]) };

/** Entries with their records. */
const Nested = schema.array(
    schema.looseObject({
        /** The records. */
        sourceRecords: schema.array(schema.looseObject({})).min(1),
    }),
);

test("give nobody a record, which has what an object hides from some", async () => {
    // let bob read the agenda, and follow a file with a secret
    const { running, objects, access, served, ada, scope, parent, follow, serve } = await open();
    await using _ = running;
    const bob = principal.user.reference(Scope.universe.id, BOB);
    await access.relate({
        id: Identifier.create("relationship", objects.environment),
        object: agenda.reference(scope, parent.id),
        role: Role.VIEWER.id,
        subject: bob,
        createdAt: 0,
        expiresAt: null,
    });
    served.items = [
        item("a", "One", { guests: ["zinc@example.org"] }),
        { ...item("b", "Two"), values: { title: "Two", notes: "", place: "zinc" } },
    ];
    await follow();

    // follow the records on a device of each, and change the secret meanwhile
    const devices = await Promise.all(
        [ADA, BOB].map(async (user) => {
            const caller = principal.user.reference(Scope.universe.id, user);
            const device = await objects.replicate({ sourceRecord, entry }, { scope, caller });
            device.sourceRecord.findMany({}).subscribe();
            device.entry.findMany(NESTED).subscribe();

            return device;
        }),
    );
    await serve({
        items: [{ ...item("b", "Two"), values: { title: "Two", notes: "", place: "zinc two" } }],
    });

    // expect the records, without what they have, by every way to read them
    const found = [];
    for (const [index, client] of [ada, objects.as(BOB)].entries()) {
        const listed = await client.client(bridgePackage).sourceRecord.findMany({ scope });
        const device = present(devices[index], "the device");
        const synced = await device.sourceRecord.findMany({});

        // read each entry with its records, at the home and on the device
        const { entry: entries } = client.client(agendaPackage);
        const included = await entries.findMany({ scope, ...NESTED });
        const followed = await device.entry.findMany(NESTED);
        const records = Nested.parse([...included, ...followed]).map(
            ({ sourceRecords }) => sourceRecords.length,
        );
        const kept = await device.$database.select().from(sourceRecord.table);
        found.push([
            listed.length > 0,
            synced.length > 0,
            records,
            JSON.stringify([listed, synced, kept, included, followed]).includes("zinc"),
        ]);
    }
    expect(found).toEqual([
        [true, true, [1, 1], false],
        [true, true, [1, 1], false],
    ]);
});

test("refuse a person what the source decides, and leave them the rest", async () => {
    const { running, follow, ada, scope, parent } = await open();
    await using _ = running;
    await follow();
    const { entry: entries } = ada.client(agendaPackage);
    const [kept] = await entries.findMany({ scope });
    const target = { spaceId: scope, id: present(kept, "the entry of the file").id };
    const text = [{ text: "Mine" }];
    const place = { spaceId: scope, parent: { id: parent.id } };
    const blocked = [
        "PRECONDITION_FAILED",
        "DECLARATION_BLOCKED",
        "cannot change 'entry': managed by its declaration, so detach it first",
    ];
    expect([
        await refusal(entries.update({ ...target, title: "Mine" })),
        await refusal(entries.replace({ ...target, field: "notes", text, run: "a" })),
        await refusal(entries.delete(target)),
        await refusal(entries.update({ ...target, place: "Home" })),
        await refusal(entries.create({ ...place, title: "Mine", notes: [] })),
    ]).toEqual([blocked, blocked, blocked, "done", "done"]);
});

test("stop when the person loses their access, and go on with another's", async () => {
    // let bob edit the agenda, and follow the file as bob
    const { running, objects, settle, access, scope, parent, follow, read, serve } = await open();
    await using _ = running;
    const bob = principal.user.reference(Scope.universe.id, BOB);
    const id = Identifier.create("relationship", objects.environment);
    await access.relate({
        id,
        object: agenda.reference(scope, parent.id),
        role: Role.EDITOR.id,
        subject: bob,
        createdAt: 0,
        expiresAt: null,
    });
    const target = { spaceId: scope, id: (await follow(BOB)).id };
    const allowed = await read();

    // take the access away: nothing is written, though the file changed
    await objects.database.transaction(
        async (transaction) =>
            await transaction.delete(accessRelationship).where(eq(accessRelationship.id, id)),
    );
    await serve({ items: [item("new-year", "Changed")] });
    const stopped = await read();

    // go on as ada, who followed nothing
    const { source: own } = objects.as(ADA).client(bridgePackage);
    const denied = await refusal(objects.as(BOB).client(bridgePackage).source.connect(target));
    await own.connect(target);
    await settle();
    const [changed] = await own.findMany({ scope });
    const seen = ({ entries, synced }: typeof stopped) => [entries[0]?.[0], synced[1]];
    expect({
        allowed: seen(allowed),
        stopped: seen(stopped),
        denied: denied[0],
        connected: seen(await read()),
        delegator: changed?.delegator.id,
    }).toEqual({
        allowed: ["New Year", "Synced"],
        stopped: ["New Year", "Forbidden"],
        denied: "NOT_FOUND",
        connected: ["Changed", "Synced"],
        delegator: ADA,
    });
});

test("follow again without doubles, keeping what a person changed", async () => {
    // stop following four items, then change the title of one and the notes of another here
    const { running, settle, objects, follow, read, served, ada, scope } = await open();
    await using _ = running;
    served.items = [item("a", "One"), item("b", "Two"), item("c", "Three"), item("e", "Five")];
    const first = await follow();
    const { source: sources } = ada.client(bridgePackage);
    await sources.unfollow({ spaceId: scope, id: first.id });
    await settle();
    const { entry: entries } = ada.client(agendaPackage);
    const listed = await entries.findMany({ scope });
    const target = (named: string) => ({
        spaceId: scope,
        id: present(
            listed.find(({ title }) => title === named),
            "the entry",
        ).id,
    });
    await entries.update({ ...target("One"), title: "Mine" });
    const text = [{ text: "Mine" }];
    await entries.replace({ ...target("Five"), field: "notes", text, run: "a" });
    const { reads } = served;

    // refuse another person, who may not write here, and follow again
    const denied = await refusal(follow(BOB));
    Object.assign(served, {
        items: [
            item("a", "One there"),
            item("b", "Two there"),
            item("c", "Three"),
            item("d", "Four"),
            item("e", "Five there", { notes: "Theirs." }),
        ],
        version: 2,
    });
    const second = await follow();
    const { entries: after, synced } = await read();
    const managed = await objects.database.snapshot().read(entry.table).findMany({});
    expect({
        isSame: second.id === first.id,
        reads,
        denied: denied[0],
        titles: after.map(([title]) => title),
        own: managed
            .filter(({ managerName }) => managerName === null)
            .map(({ title }) => title)
            .toSorted(),
        synced,
        records: (await objects.database.snapshot().read(sourceRecord.table).findMany({})).length,
    }).toEqual({
        isSame: true,
        reads: 1,
        denied: "NOT_FOUND",
        titles: ["Five", "Four", "Mine", "Three", "Two there"],
        own: ["Five", "Mine"],
        synced: ["true", "Synced"],
        records: 5,
    });
});

test("read nothing while paused, and leave the objects when it ends then", async () => {
    // pause a source while its file changes
    const { running, objects, served, ada, scope, follow, read, serve, settle } = await open();
    await using _ = running;
    const { id } = await follow();
    const target = { spaceId: scope, id };
    const { source: sources } = ada.client(bridgePackage);
    await sources.suspend(target);
    await serve({ items: [item("new-year", "Changed")] });
    const paused = await read();

    // end it while it is paused, then follow again
    await sources.unfollow(target);
    await settle();
    const [left] = await objects.database.snapshot().read(entry.table).findMany({});
    const { reads } = served;
    await follow();
    expect({
        paused: paused.entries.map(([title]) => title),
        manager: left?.managerName,
        reads,
        followed: (await read()).entries.map(([title]) => title),
    }).toEqual({ paused: ["New Year"], manager: null, reads: 1, followed: ["Changed"] });
});

test("rest while the object is in the trash, and go on once it is back", async () => {
    // delete the agenda, which takes the entries along
    const { running, served, follow, read, serve, ada, scope, parent } = await open();
    await using _ = running;
    await follow();
    const { agenda: agendas } = ada.client(agendaPackage);
    const target = { spaceId: scope, id: parent.id };
    await agendas.delete(target);
    await serve({ items: [item("new-year", "Changed")] });
    const { reads } = served;
    const resting = await read();

    // bring it back
    await agendas.restore(target);
    const restored = await read();
    await serve({ version: 2 });
    const titles = ({ entries }: typeof resting) => entries.map(([title]) => title);
    expect({
        reads,
        titles: [resting, restored, await read()].map((each) => titles(each)),
    }).toEqual({ reads: 1, titles: [[], ["New Year"], ["Changed"]] });
});

/** The refusal of an address with a problem. */
const problem = (name: string) => [
    "SERVICE_UNAVAILABLE",
    "SOURCE_UNAVAILABLE",
    `source is unavailable: '${name}'`,
];

test("list the installed collections that fill an app's objects", async () => {
    // take the events of the installed bridge, whose files fill no object in an agenda
    const { running, ada, scope } = await open();
    await using _ = running;
    const { source: sources } = ada.client(bridgePackage);
    const asked = { spaceId: scope, definition: agendaSource.reference };
    expect(await sources.collections(asked)).toEqual({
        collections: [{ packageId: FILES.package.id, name: "event" }],
    });
});

test("preview an address without keeping it", async () => {
    // read what a person would follow, and refuse an address of the host's own network
    const { running, objects, access, served, ada, scope, parent } = await open();
    await using _ = running;
    served.items = [item("a", "A title only the file has")];
    const { source: sources } = ada.client(bridgePackage);
    const asked = {
        spaceId: scope,
        collection: { packageId: FILES.package.id, name: "event" },
        values: {},
    };
    const found = await sources.preview({ ...asked, address: `webcal://${HOST}/holidays` });
    const denied = await refusal(sources.preview({ ...asked, address: "https://127.0.0.1/" }));
    served.status = 404;
    const missing = await refusal(
        sources.preview({ ...asked, address: `https://${HOST}/holidays` }),
    );

    // let bob preview for an agenda they may edit, and for nothing else
    served.status = 200;
    const { source: others } = objects.as(BOB).client(bridgePackage);
    const place = { ...asked, address: `https://${HOST}/holidays` };
    const own = { ...place, parent: agenda.reference(scope, parent.id) };
    const stranger = [await refusal(others.preview(own)), await refusal(others.preview(place))];
    await access.relate({
        id: Identifier.create("relationship", objects.environment),
        object: agenda.reference(scope, parent.id),
        role: Role.EDITOR.id,
        subject: principal.user.reference(Scope.universe.id, BOB),
        createdAt: 0,
        expiresAt: null,
    });
    const editor = [await refusal(others.preview(own)), await refusal(others.preview(place))];

    // leave nothing of the file in the log or the tables
    const log = await objects.database.all(sql`SELECT * FROM "__destack_log"`).catch(String);
    expect({
        stranger: stranger.map(([code]) => code),
        editor: editor.map((each) => (each === "done" ? each : each[0])),
        root: found.root,
        keys: found.entries.map(({ key }) => key),
        denied,
        missing,
        sources: (await objects.database.snapshot().read(source.table).findMany({})).length,
        isLogged: JSON.stringify(log).includes("A title only the file has"),
        isRead: Array.isArray(log) && log.length > 0,
        captured: worldTelemetry(objects.store.environment).take().length,
    }).toEqual({
        stranger: ["FORBIDDEN", "FORBIDDEN"],
        editor: ["done", "FORBIDDEN"],
        root: { name: "Holidays" },
        keys: ["a"],
        denied: problem("Unreachable"),
        missing: problem("Missing"),
        sources: 0,
        isLogged: false,
        isRead: true,
        captured: 0,
    });
});

test("send what people change here, and take what they change there", async () => {
    // follow two items, one of them locked
    const { running, connect, settle, simulation, api, lost, ada, scope, parent, read } =
        await open();
    await using _ = running;
    const given = { version: 1, isLocked: false };
    api.set("a", { key: "a", values: { title: "One", notes: "" }, ...given });
    api.set("b", { key: "b", values: { title: "Two", notes: "" }, ...given, isLocked: true });
    await connect();
    const { entry: entries } = ada.client(agendaPackage);
    const find = async (title: string) =>
        present(
            (await entries.findMany({ scope })).find((each) => each.title === title),
            `the entry '${title}'`,
        );
    const titles = () => [...api.values()].map(({ values }) => values.title).toSorted();
    const spaces = { spaceId: scope };

    // change one, create one with spaces around its title, and lose the answer of the creation
    const one = await find("One");
    await entries.update({ ...spaces, id: one.id, revision: one.revision, title: "First" });
    await settle();
    lost.answers = 1;
    await entries.create({ ...spaces, parent: { id: parent.id }, title: " Three ", notes: NOTES });
    await settle();
    await simulation.jump(simulation.clock.now() + HOUR);
    await settle();
    const sent = { here: (await read()).entries.map(([title]) => title), there: titles() };

    // refuse a change of the locked one, and a title that the provider does not take
    const two = await find("Two");
    const locked = await refusal(
        entries.update({ ...spaces, id: two.id, revision: two.revision, title: "Second" }),
    );
    const first = await find("First");
    await entries.update({ ...spaces, id: first.id, revision: first.revision, title: "LOUD" });
    await settle();
    expect({ sent, locked: locked[1], there: titles() }).toEqual({
        sent: { here: ["First", "Three", "Two"], there: ["First", "Three", "Two"] },
        locked: "DECLARATION_BLOCKED",
        there: ["First", "Three", "Two"],
    });
});

test("remove nothing there that a person did not delete by itself", async () => {
    // follow five items
    const { running, connect, settle, simulation, api, lost, ada, scope, parent } = await open();
    await using _ = running;
    for (const key of ["a", "b", "c", "d", "e"]) {
        const values = { title: `Item ${key}`, notes: "" };
        api.set(key, { key, values, version: 1, isLocked: false });
    }
    await connect();
    const { entry: entries, agenda: agendas } = ada.client(agendaPackage);
    const { source: sources } = ada.client(bridgePackage);
    const target = { spaceId: scope, id: parent.id };
    const pass = async () => {
        await simulation.jump(simulation.clock.now() + HOUR);
        await settle();
        const [followed] = await sources.findMany({ scope });

        return {
            there: api.size,
            writes: lost.writes,
            synced: followed?.conditions["synced"]?.reason,
        };
    };

    // put the agenda in the trash, and take it back
    await agendas.delete(target);
    await settle();
    const trashed = await pass();
    await agendas.restore(target);
    await settle();
    const restored = await pass();
    const back = (await entries.findMany({ scope })).length;

    // put it in the trash while the first of two deletions is sent
    const two = await entries.findMany({ scope, limit: 2 });
    lost.onWrite = async () => {
        lost.onWrite = undefined;
        await agendas.delete(target);
    };
    for (const { id } of two) {
        await entries.delete({ spaceId: scope, id });
    }
    await settle();
    const during = await pass();

    // go on with the second one once it is back, and purge the agenda
    await agendas.restore(target);
    await settle();
    const after = await pass();
    await agendas.delete(target);
    await agendas.purge(target);
    await settle();
    expect({ trashed, restored, back, during, after, purged: await pass() }).toEqual({
        trashed: { there: 5, writes: 0, synced: "Synced" },
        restored: { there: 5, writes: 0, synced: "Synced" },
        back: 5,
        during: { there: 4, writes: 1, synced: "Synced" },
        after: { there: 3, writes: 2, synced: "Synced" },
        purged: { there: 3, writes: 2, synced: undefined },
    });
});

test("write nothing once the person lost the access or took the loan back", async () => {
    // let bob edit the agenda, and follow two items as bob
    const { running, connect, settle, simulation, api, lost, ada, scope, objects, access, parent } =
        await open();
    await using _ = running;
    for (const key of ["a", "b"]) {
        const values = { title: `Item ${key}`, notes: "" };
        api.set(key, { key, values, version: 1, isLocked: false });
    }
    const id = Identifier.create("relationship", objects.environment);
    await access.relate({
        id,
        object: agenda.reference(scope, parent.id),
        role: Role.EDITOR.id,
        subject: principal.user.reference(Scope.universe.id, BOB),
        createdAt: 0,
        expiresAt: null,
    });
    await connect(BOB);
    const { entry: entries } = ada.client(agendaPackage);
    const change = async (title: string) => {
        for (const { id: entryId, revision } of await entries.findMany({ scope })) {
            await entries.update({
                spaceId: scope,
                id: entryId,
                revision,
                title: `${title} ${entryId.slice(-1)}`,
            });
        }
        await settle();
        await simulation.jump(simulation.clock.now() + HOUR);
        await settle();

        return lost.writes;
    };

    // take the loan back as the first of two changes arrives
    lost.onWrite = async () => {
        lost.isTaken = true;
    };
    const taken = await change("Taken");
    lost.onWrite = undefined;
    lost.isTaken = false;
    const lent = await change("Lent");

    // take the access away as one more change arrives, then change both as ada
    lost.onWrite = async () => {
        lost.onWrite = undefined;
        await objects.database.transaction(
            async (transaction) =>
                await transaction.delete(accessRelationship).where(eq(accessRelationship.id, id)),
        );
    };
    const denied = await change("Denied");
    const later = await change("Later");
    expect({ taken, lent, denied, later }).toEqual({ taken: 1, lent: 3, denied: 4, later: 4 });
});

test("send what a person changes while a request runs", async () => {
    // follow an item, and do something as each of the next writes arrives
    const { running, connect, settle, simulation, api, lost, ada, scope, parent } = await open();
    await using _ = running;
    const values = { title: "One", notes: "" };
    api.set("a", { key: "a", values, version: 1, isLocked: false });
    await connect();
    const { entry: entries } = ada.client(agendaPackage);
    const during = async (act: () => Promise<unknown>, meanwhile: () => Promise<unknown>) => {
        lost.onWrite = async () => {
            lost.onWrite = undefined;
            await meanwhile();
        };
        await act();
        await settle();
        await simulation.jump(simulation.clock.now() + HOUR);
        await settle();
        const here = (await entries.findMany({ scope })).map(({ title = "" }) => title);

        return [here.toSorted(), [...api.values()].map((each) => each.values.title).toSorted()];
    };
    const { id } = nth(await entries.findMany({ scope }), 0);
    const rename = async (title: string) => {
        const { revision } = present(
            await entries.findFirst({ scope, where: { id } }),
            "the entry",
        );
        await entries.update({ spaceId: scope, id, revision, title });
    };

    // correct a title that is refused, take back one while it is removed, delete one while it is made
    const refused = await during(
        async () => await rename("LOUD"),
        async () => await rename("Quiet"),
    );
    const restored = await during(
        async () => await entries.delete({ spaceId: scope, id }),
        async () => await entries.restore({ spaceId: scope, id }),
    );
    let made = "";
    const deleted = await during(
        async () => {
            const { id: madeId } = await entries.create({
                spaceId: scope,
                parent: { id: parent.id },
                title: "Made",
                notes: [],
            });
            made = madeId;
        },
        async () => await entries.delete({ spaceId: scope, id: entry.identifier(made) }),
    );
    expect({ refused, restored, deleted }).toEqual({
        refused: [["Quiet"], ["Quiet"]],
        restored: [["Quiet"], ["Quiet"]],
        deleted: [["Quiet"], ["Quiet"]],
    });
});

test("leave what is the space's own, and stop as a person decides", async () => {
    // follow three items, change one of them after the source ended, and follow again
    const { running, connect, settle, simulation, api, lost, ada, scope } = await open();
    await using _ = running;
    for (const key of ["a", "b", "c"]) {
        const values = { title: `Item ${key}`, notes: "" };
        api.set(key, { key, values, version: 1, isLocked: false });
    }
    await connect();
    const { entry: entries } = ada.client(agendaPackage);
    const { source: sources } = ada.client(bridgePackage);
    const { id: sourceId } = nth(await sources.findMany({ scope }), 0);
    const target = { spaceId: scope, id: sourceId };
    const find = async (title: string) =>
        present(
            (await entries.findMany({ scope })).find((each) => each.title === title),
            title,
        );
    const rename = async (from: string, title: string) => {
        const { id, revision } = await find(from);
        await entries.update({ spaceId: scope, id, revision, title });
    };
    const titles = () => [...api.values()].map(({ values }) => values.title).toSorted();
    await sources.unfollow(target);
    await settle();
    await rename("Item a", "Mine");
    await sources.wake(target);
    await settle();

    // change and delete the one that is the space's own now
    await rename("Mine", "Still mine");
    await settle();
    await entries.delete({ spaceId: scope, id: (await find("Still mine")).id });
    await settle();
    await simulation.jump(simulation.clock.now() + HOUR);
    await settle();
    const own = { there: titles(), writes: lost.writes };

    // stop following as the first of two changes arrives
    lost.onWrite = async () => {
        lost.onWrite = undefined;
        await sources.unfollow(target);
    };
    await rename("Item b", "Item b2");
    await rename("Item c", "Item c2");
    await settle();
    await simulation.jump(simulation.clock.now() + HOUR);
    await settle();
    const [ended] = await sources.findMany({ scope });
    expect({
        own,
        writes: lost.writes,
        dueAt: ended?.dueAt,
        isEnded: ended?.endedAt !== null,
    }).toEqual({
        own: { there: ["Item a", "Item b", "Item c"], writes: 0 },
        writes: 1,
        dueAt: null,
        isEnded: true,
    });
});

test("send a change once the provider takes requests again", async () => {
    // change an item while the provider takes no writes, then no requests at all
    const { running, connect, settle, simulation, api, lost, ada, scope } = await open();
    await using _ = running;
    const values = { title: "One", notes: "" };
    api.set("a", { key: "a", values, version: 1, isLocked: false });
    await connect();
    const { entry: entries } = ada.client(agendaPackage);
    const { source: sources } = ada.client(bridgePackage);
    const { id, revision } = nth(await entries.findMany({ scope }), 0);
    const state = async () => {
        const { conditions, refused } = nth(await sources.findMany({ scope }), 0);

        return [api.get("a")?.values.title, conditions["synced"]?.reason, refused];
    };
    const states: Record<string, unknown> = {};
    lost.limited = "writes";
    await entries.update({ spaceId: scope, id, revision, title: "Two" });
    await settle();
    states["writes"] = await state();
    for (const limited of ["all", "nothing"] as const) {
        lost.limited = limited;
        await simulation.jump(simulation.clock.now() + HOUR);
        await settle();
        states[limited] = await state();
    }
    expect(states).toEqual({
        writes: ["One", "Unreachable", []],
        all: ["One", "Unreachable", []],
        nothing: ["Two", "Synced", []],
    });
});

test("go on with a new loan of the same account alone", async () => {
    // follow two items, then change one and make one while the loan is gone
    const { running, connect, settle, simulation, api, lost, ada, scope, parent } = await open();
    await using _ = running;
    const given = { version: 1, isLocked: false };
    api.set("a", { key: "a", values: { title: "One", notes: "" }, ...given });
    api.set("b", { key: "b", values: { title: "Two", notes: "" }, ...given });
    await connect();
    const { entry: entries } = ada.client(agendaPackage);
    const { source: sources } = ada.client(bridgePackage);
    const { id } = nth(await sources.findMany({ scope }), 0);
    const target = { spaceId: scope, id, loan: LOAN };
    lost.isTaken = true;
    const one = nth(
        (await entries.findMany({ scope })).filter(({ title }) => title === "One"),
        0,
    );
    await entries.update({ spaceId: scope, id: one.id, revision: one.revision, title: "First" });
    await entries.create({ spaceId: scope, parent: { id: parent.id }, title: "Three", notes: [] });
    const read = async () => {
        await settle();
        await simulation.jump(simulation.clock.now() + HOUR);
        await settle();
        const { conditions, title } = nth(await sources.findMany({ scope }), 0);
        const here = (await entries.findMany({ scope })).map((each) => each.title ?? "");

        return {
            here: here.toSorted(),
            there: [...api.values()].map(({ values }) => values.title).toSorted(),
            synced: conditions["synced"]?.reason,
            title,
        };
    };
    const gone = await read();

    // lend another account, which sees nothing of the calendar
    const kept = [...api];
    api.clear();
    Object.assign(lost, { isTaken: false, account: "bob@example.org" });
    await sources.connect(target);
    const other = await read();

    // lend the same account anew
    for (const [key, each] of kept) {
        api.set(key, each);
    }
    lost.account = "ada@example.org";
    await sources.connect(target);
    const waiting = { here: ["First", "Three", "Two"], title: "ada@example.org" };
    expect({ gone, other, again: await read() }).toEqual({
        gone: { ...waiting, there: ["One", "Two"], synced: "Unauthorized" },
        other: { ...waiting, there: [], synced: "Unauthorized" },
        again: { ...waiting, there: ["First", "Three", "Two"], synced: "Synced" },
    });
});

test("keep an account for a source that reads with one", async () => {
    // follow an item with an account, and a file without one
    const { running, connect, follow, ada, scope } = await open();
    await using _ = running;
    await connect();
    const file = await follow();
    const { source: sources } = ada.client(bridgePackage);
    const lent = nth(await sources.findMany({ scope, where: { address: "mine" } }), 0);

    // connect each as the other one, then as it is
    const refusals = [
        await refusal(sources.connect({ spaceId: scope, id: lent.id })),
        await refusal(sources.connect({ spaceId: scope, id: file.id, loan: LOAN })),
    ];
    await sources.connect({ spaceId: scope, id: file.id });
    const { loan: kept } = await sources.connect({ spaceId: scope, id: lent.id, loan: LOAN });
    expect({ refusals: refusals.map(([, , message]) => message), kept }).toEqual({
        refusals: [
            `source '${lent.id}' is invalid: must keep reading with 'an account'`,
            `source '${file.id}' is invalid: must keep reading with 'a public address'`,
        ],
        kept: LOAN,
    });
});

test("read again as somebody opens it", async () => {
    // follow an item that changes there
    const { running, connect, settle, simulation, api, ada, scope, read } = await open();
    await using _ = running;
    const given = { key: "a", isLocked: false };
    api.set("a", { ...given, values: { title: "One", notes: "" }, version: 1 });
    await connect();
    api.set("a", { ...given, values: { title: "Two", notes: "" }, version: 2 });
    const { source: sources } = ada.client(bridgePackage);
    const opened = async () => {
        const [followed] = await sources.findMany({ scope });
        await sources.open({ spaceId: scope, id: present(followed, "the source").id });
        await settle();

        return (await read()).entries.map(([title]) => title);
    };

    // leave it just after a read, and read it two minutes later
    const early = await opened();
    await simulation.jump(simulation.clock.now() + 2 * 60_000);
    expect([early, await opened()]).toEqual([["One"], ["Two"]]);
});

test("send again what a person takes back or corrects", async () => {
    // make one that the code of the bridge fails on, one that is refused, and one more
    const { running, connect, settle, simulation, objects, api, ada, scope, parent } = await open();
    await using _ = running;
    await connect();
    const { entry: entries } = ada.client(agendaPackage);
    const add = async (title: string) =>
        await entries.create({ spaceId: scope, parent: { id: parent.id }, title, notes: [] });
    const titles = () => [...api.values()].map(({ values }) => values.title).toSorted();
    const loud = await add("LOUD");
    await add("Teapot");
    const plain = await add("Plain");
    await settle();
    await simulation.jump(simulation.clock.now() + HOUR);
    await settle();
    const added = titles();
    const records = await objects.database.snapshot().read(sourceRecord.table).findMany({});
    const refusals = records.map(({ refusal: refused }) => refused?.message ?? null);
    const captured = worldTelemetry(objects.store.environment).take();

    const { source: sources } = ada.client(bridgePackage);
    const seen = async () =>
        (await sources.findMany({ scope })).flatMap(({ refused }) =>
            refused.map((each) => [
                "object" in each ? each.object.id === loud.id : each.title,
                each.reason ?? null,
            ]),
        );
    const shown = await seen();

    // correct the refused one, and delete the plain one
    const target = { spaceId: scope, id: loud.id, revision: loud.revision };
    await entries.update({ ...target, title: "Quiet" });
    await entries.delete({ spaceId: scope, id: plain.id });
    await settle();
    const corrected = titles();

    // take it back
    await entries.restore({ spaceId: scope, id: plain.id });
    await settle();
    expect({
        added,
        shown,
        shownAfter: await seen(),
        refusals: sorted(refusals.map((each) => [each ?? "none"])),
        captured: captured.map(({ message }) => message),
        corrected,
        restored: titles(),
    }).toEqual({
        added: ["Plain"],
        shown: [
            [true, "Titles must not shout."],
            [false, null],
        ],
        shownAfter: [[false, null]],
        refusals: ["Titles must not shout.", "none", "none"],
        captured: ["source is unavailable: 'Invalid'"],
        corrected: ["Quiet"],
        restored: ["Plain", "Quiet"],
    });
});

/** Order entries by their title and notes. */
function sorted(all: readonly (readonly string[])[]): string[] {
    return all.map((each) => each.join(": ")).toSorted();
}

test("make both sides equal after random changes on each", async () => {
    // follow five items
    const { running, connect, settle, simulation, api, lost, ada, scope, parent, objects } =
        await open();
    await using _ = running;
    const { random } = simulation.environment("changes");
    const chance = () => new DataView(random.bytes(4).buffer).getUint32(0) / 2 ** 32;
    const pick = <Each>(all: readonly Each[]): Each | undefined =>
        all[Math.floor(chance() * all.length)];
    for (const key of ["a", "b", "c", "d", "e"]) {
        const values = { title: `Item ${key}`, notes: "" };
        api.set(key, { key, values, version: 1, isLocked: false });
    }
    await connect();

    // change, create, remove and take back at random, losing answers, and let both sides meet now and then
    const { entry: entries } = ada.client(agendaPackage);
    const spaces = { spaceId: scope };
    const here = async () =>
        (await entries.findMany({ scope })).filter(({ deletedAt }) => deletedAt === null);
    for (let step = 0; step < 60; step += 1) {
        const own = pick(await here());
        const theirs = pick([...api.values()]);
        const title = `Title ${step}`;
        const change = pick([
            "create",
            "add",
            "add",
            "update",
            "update",
            "edit",
            "edit",
            "remove",
            "restore",
            "drop",
        ]);
        if (change === "create") {
            const notes = [PARAGRAPH, { text: `Notes ${step}.` }];
            await entries.create({ ...spaces, parent: { id: parent.id }, title, notes });
        } else if (change === "update" && own !== undefined) {
            await entries.update({ ...spaces, id: own.id, revision: own.revision, title });
        } else if (change === "remove" && own !== undefined) {
            await entries.delete({ ...spaces, id: own.id });
        } else if (change === "restore") {
            const trashed = pick(await entries.findMany({ scope, phase: "trashed" }));
            if (trashed !== undefined) {
                await entries.restore({ ...spaces, id: trashed.id });
            }
        } else if (change === "add") {
            const values = { title, notes: `Notes ${step}.` };
            api.set(`there-${step}`, { key: `there-${step}`, values, version: 1, isLocked: false });
        } else if (change === "edit" && theirs !== undefined) {
            const { version, values } = theirs;
            const edited = chance() < 0.5 ? { title } : { notes: `Edited ${step}.` };
            api.set(theirs.key, {
                ...theirs,
                version: version + 1,
                values: { ...values, ...edited },
            });
        } else if (change === "drop" && theirs !== undefined && api.size > 2) {
            api.delete(theirs.key);
        }
        lost.answers = chance() < 0.1 ? 1 : 0;
        if (chance() < 0.5) {
            await settle();
        }
        if (chance() < 0.3) {
            await simulation.jump(simulation.clock.now() + HOUR);
            await settle();
        }
    }

    // let both meet without further changes
    lost.answers = 0;
    for (let hour = 0; hour < 3; hour += 1) {
        await simulation.jump(simulation.clock.now() + HOUR);
        await settle();
    }

    // compare what each side has, leaving out what is the space's own since they removed it
    const records = await objects.database.snapshot().read(sourceRecord.table).findMany({});
    const followed = (await here()).filter((each) => each.managerObject !== null);
    const written = followed.map(({ title = "", notes }) => [
        title,
        SourceMapping.markdown(entry, "notes", JsonValue.of(notes)).trim(),
    ]);
    expect({
        here: sorted(written),
        waiting: records.filter(({ changedAt }) => changedAt !== null).length,
    }).toEqual({
        here: sorted(
            [...api.values()].map(({ values }) => [values.title, values.notes.trim()] as const),
        ),
        waiting: 0,
    });
    expect(api.size).toBeGreaterThan(2);
});
