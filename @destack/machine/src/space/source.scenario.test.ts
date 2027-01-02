import { principal, through } from "@destack/access";
import { space } from "@destack/account/object";
import { defineSource, SOURCE_KIND } from "@destack/bridge/declare";
import bridgePackage from "@destack/bridge/package";
import { defineRecord } from "@destack/bridge/record";
import { TestBridge } from "@destack/bridge/test";
import { connection, loan, receiver } from "@destack/connection/object";
import connectionPackage from "@destack/connection/package";
import { eq } from "@destack/db";
import * as object from "@destack/installation/object";
import installationPackage from "@destack/installation/package";
import { argument, plural, t } from "@destack/locale";
import { authored, defineObject, definePackage, field, nested, shareable } from "@destack/object";
import { ObjectFileClient } from "@destack/object/client";
import { defineServer } from "@destack/object/server";
import { testBuild, testIdentity } from "@destack/object/test";
import { PackageVersion } from "@destack/package";
import { DeclarationReference } from "@destack/package/declare";
import { nth, present, schema } from "@destack/schema";
import { expect, refusal, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { openHome } from "../../tests/fixture/content.ts";
import { CONNECTION, FORGE, FORGE_HOME_OPTIONS, VAULT } from "../test/home.ts";
import { TestPackage, TestSpace } from "../test/index.ts";
import { SpaceExport } from "./export.ts";

/** The provider, which signs people in and signs its reports. */
const PROVIDER = "https://provider.test";

/** The redirect URI of the integration. */
const REDIRECT = "https://app.test/connect";

/** The app. */
const APP = {
    package: PackageVersion.parse({
        id: "package-01996ab0-0000-7000-8000-0000000000f9",
        name: "@example/notes",
        version: "2026.10.0",
    }),
};

/** A notebook of the app. */
const notebook = defineObject(
    {
        name: "notebook",
        plural: "notebooks",
        title: t`${plural(argument("count"), { one: "notebook", other: "notebooks" })}`,
        scope: space,
        fields: { name: field.string().labeled(t.context("label")`name`) },
        access: { permissions: {} },
        traits: [shareable({}), authored({ by: "write" })],
    },
    (method) => ({ create: method.create({ permission: "write" }), list: method.list() }),
    APP,
);

/** A note in a notebook. */
const note = defineObject(
    {
        name: "note",
        plural: "notes",
        title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
        scope: space,
        fields: { text: field.string().labeled(t.context("label")`text`) },
        access: {
            permissions: { read: through("parent", "read"), write: through("parent", "write") },
        },
        traits: [
            nested({ in: notebook, add: "write", delete: "trash" }),
            authored({ by: "write" }),
        ],
    },
    (method) => ({
        create: method.create({ permission: "write" }),
        update: method.update({ permission: "write" }),
        list: method.list(),
    }),
    APP,
);

/** The notes of an account at the provider. */
const AccountRecord = defineRecord(
    { name: "account", values: schema.object({ name: schema.string() }) },
    APP,
);

/** A note at the provider. */
const NoteRecord = defineRecord(
    { name: "note", values: schema.object({ text: schema.string() }) },
    APP,
);

/** The source that fills notebooks. */
const notes = defineSource(
    {
        name: "notes",
        object: notebook,
        record: AccountRecord,
        fields: ["name"],
        inside: [{ object: note, record: NoteRecord, fields: ["text"] }],
    },
    APP,
);

/** The package of the app. */
const appPackage = definePackage(
    {
        ...testIdentity,
        objects: [notebook, note],
        capabilities: [
            {
                name: "main",
                reason: t`Fill your notebooks`,
                on: "install",
                grants: { user: { space: [{ packageId: APP.package.id }] } },
            },
        ],
    },
    APP,
);

/** Write a space as a file, as its owner. */
async function exportSpace(fixture: TestSpace): Promise<Blob> {
    // back it up
    const owner = fixture.person(await fixture.universe.elevate(fixture.owner));
    const { backup } = owner.client(installationPackage);
    const { id } = await backup.create({ spaceId: fixture.id, title: "Notes" });
    await fixture.simulation.idle();

    // write the backup
    const { table } = object.backup;
    const [row] = await fixture.database.select().from(table).where(eq(table.id, id));

    return await new Response(
        new SpaceExport(await fixture.space).write(present(row, "the backup")),
    ).blob();
}

/** Import a file into a home as its owner. */
async function importSpace(target: TestSpace, file: Blob) {
    // upload it
    const owner = target.person(await target.universe.elevate(target.owner));
    const { url, fetch } = owner.endpoint(installationPackage);
    const { environment, simulation, id: spaceId } = target;
    const files = new ObjectFileClient({ url: schema.string().parse(url), fetch, environment });
    const content = {
        size: file.size,
        slice: (start: number, end: number) => file.slice(start, end),
    };
    const named = { name: "ada.destack", type: "application/octet-stream" };
    const uploaded = await files.upload(content, named).done;

    // restore it, calling the space until it ends
    const { backup } = owner.client(installationPackage);
    const { id } = await backup.import({ spaceId, file: uploaded });
    await simulation.idle();
    await backup.restore({ spaceId, id });
    await simulation.idle();
    const { table } = object.backup;
    for (let attempts = 0; attempts < 10; attempts += 1) {
        const [row] = await target.database.select().from(table).where(eq(table.id, id));
        if (row?.restore === null) {
            return row.omitted;
        }
        await refusal(backup.get({ scope: spaceId, id }));
        await simulation.sleep(60_000);
    }

    return [];
}

test("synchronize a space and its import", async () => {
    // serve a provider that is busy when a note is created
    const { crypto } = testHost();
    const bridge = new TestBridge(NoteRecord);
    bridge.account = { issuer: PROVIDER, resource: PROVIDER, scopes: ["notes"] };
    bridge.creates = [NoteRecord];
    bridge.records = ["One", "Two"].map((text) => NoteRecord.record(text, { text }));
    const { create } = bridge;
    bridge.create = () => ({ kind: "busy", wait: 60_000 });
    const declared = {
        kind: SOURCE_KIND.name,
        kindPackageId: bridgePackage.id,
        name: notes.name,
        description: notes.description,
    };
    const app: TestPackage = {
        handle: appPackage,
        build: await testBuild(appPackage, crypto, { declared: [declared] }),
        server: defineServer(appPackage, {}),
        connectors: [],
        providers: [],
    };
    const served = await bridge.package(crypto);
    await using world = await TestSpace.open({
        ...FORGE_HOME_OPTIONS,
        ...TestPackage.options([VAULT, CONNECTION, FORGE, served, app]),
    });
    const { simulation } = world;
    const answers: Readonly<Record<string, object>> = {
        "/profile": { account: "ada@provider.test" },
        "/token": {
            access_token: "access-1",
            refresh_token: "refresh-1",
            token_type: "Bearer",
            expires_in: 3600,
        },
    };
    simulation.network.server("provider").http({
        hostname: "provider.test",
        port: 443,
        fetch: (request) => {
            const answer = answers[new URL(request.url).pathname];

            return answer === undefined
                ? new Response(null, { status: 404 })
                : Response.json(answer);
        },
    });

    // register the client at the home of the bridge's publisher
    const office = await world.home(
        schema.identifier("account").parse(world.accountReference.id),
        world.owner,
    );
    await office.install(CONNECTION.build);
    await office
        .person(world.owner)
        .client(connectionPackage)
        .integration.create({
            scope: office.scope,
            title: "Example",
            issuer: { kind: "server", url: PROVIDER },
            endpoints: {
                authorization: `${PROVIDER}/authorize`,
                token: `${PROVIDER}/token`,
                isIssuerReturned: false,
            },
            clientId: "client-1",
            authentication: "none",
            redirectUris: [REDIRECT],
            resources: [PROVIDER],
            webhook: {
                signature: {
                    name: "jwt",
                    options: {
                        issuer: PROVIDER,
                        keys: `${PROVIDER}/keys`,
                        algorithms: ["ES256"],
                        audience: "reports",
                        claims: {},
                    },
                },
                account: { pointer: "/account" },
                identity: { url: `${PROVIDER}/profile`, pointer: "/account" },
                target: "projects/example/topics/notes",
            },
            isPublic: true,
        });

    // install the app in ada's home
    const { fixture: home } = await openHome(world, "ada@example.org");
    const installed = [];
    for (const build of [CONNECTION.build, served.build, app.build]) {
        installed.push(await home.install(build));
    }
    const [, borrower, reader] = installed.map((id) =>
        principal.installation.reference(home.id, id),
    );
    const provider = principal.installation.reference(
        home.id,
        await home.install(await bridge.build(crypto)),
    );
    await home.serve();

    // connect an account, and follow it in a notebook
    const settle = async (target: TestSpace) => {
        await simulation.idle();
        await office.settle();
        await target.settle();
    };
    const signIn = async (target: TestSpace, id: string, url: string | null) => {
        const state = new URL(present(url, "the page")).searchParams.get("state");
        const parameters = { code: "code-1", state: present(state, "the state") };
        const own = target.person(target.owner).client(connectionPackage);
        await own.connection.complete({
            scope: target.id,
            id: connection.identifier(id),
            parameters,
        });
        await settle(target);
    };
    const refresh = async (target: TestSpace) => {
        const { source } = target.person(target.owner).client(bridgePackage);
        for (const { id } of await source.findMany({ scope: target.id })) {
            await source.refresh({ spaceId: target.id, id });
        }
        await settle(target);
    };
    const ada = home.person(home.owner);
    const { connection: connections, loan: loans } = ada.client(connectionPackage);
    const scope = home.id;
    const started = await connections.connect({
        scope,
        spec: {
            resource: PROVIDER,
            scopes: ["notes"],
            protocol: { kind: "authorization-code" },
        },
        provider: { handle: "example", issuer: PROVIDER },
        redirectUri: REDIRECT,
    });
    await signIn(home, started.id, started.url ?? null);
    const lent = await loans.create({
        scope,
        parent: connection.reference(scope, started.id),
        borrower: present(borrower, "the bridge package"),
        installation: present(reader, "the app"),
        object: provider,
        scopes: ["notes"],
    });
    const followed = {
        definition: notes.reference,
        collection: DeclarationReference.of(bridge.collection.description),
        address: "mine",
    };
    const { object: book } = await ada.client(bridgePackage).source.add({
        spaceId: scope,
        ...followed,
        loan: loan.reference(scope, lent.id),
        values: { name: "Notes" },
    });
    await settle(home);

    // follow a public address too, without an account
    await ada.client(bridgePackage).source.add({
        spaceId: scope,
        ...followed,
        address: `${PROVIDER}/public`,
        values: { name: "Public" },
    });
    await settle(home);

    // write a note that the provider does not have yet, and export the home
    await ada.client(appPackage).note.create({
        spaceId: scope,
        parent: { id: book.id },
        text: "Mine",
    });
    await settle(home);
    const read = async (target: TestSpace) => {
        const person = target.person(target.owner);
        const { source, record } = person.client(bridgePackage);
        const sources = await source.findMany({ scope: target.id });
        const row = sources.find((each) => each.loan !== null);
        const found = await person.client(appPackage).note.findMany({ scope: target.id });
        const listed = found.filter(({ parent }) => parent.id === row?.parent.id);
        const stored = await record.findMany({ scope: target.id });
        const records = stored.filter((each) => each.source.id === row?.id);
        const receivers = await target.database.select().from(receiver.table);

        return {
            sources: sources.length,
            state: row?.conditions["synced"]?.reason,
            notes: listed.map(({ text }) => text).toSorted(),
            records: records.length,
            refused: records.flatMap(({ refusedReason }) => refusedReason ?? []),
            receivers: receivers.length,
        };
    };
    const before = await read(home);
    const file = await exportSpace(home);

    // import it into another home, which asks for a sign-in
    const { fixture: copy } = await openHome(world, "bob@example.org");
    const omitted = await importSpace(copy, file);
    await simulation.sleep(60_000);
    await settle(copy);
    const arrived = await read(copy);
    const own = copy.person(copy.owner).client(connectionPackage);
    const moved = nth(await own.connection.findMany({ scope: copy.id }), 0);

    // sign in there
    const page = await own.connection.authorize({
        scope: copy.id,
        id: moved.id,
        redirectUri: REDIRECT,
    });
    await signIn(copy, moved.id, page.url ?? null);
    await refresh(copy);
    const joined = await read(copy);

    // create the note of the first home, and list a new record in both
    const sent: unknown[] = [];
    bridge.create = (record, included) => {
        sent.push(record.values["text"]);

        return create(record, included);
    };
    bridge.records.push(NoteRecord.record("Three", { text: "Three" }));
    await simulation.sleep(60_000);
    await refresh(home);
    await refresh(copy);
    expect({
        before,
        omitted: omitted.map(({ kind, title }) => [kind, title]),
        account: moved.conditions["authorized"]?.reason,
        arrived,
        joined,
        sent,
        home: await read(home),
        copy: await read(copy),
    }).toEqual({
        before: {
            sources: 2,
            state: "Busy",
            notes: ["Mine", "One", "Two"],
            records: 3,
            refused: [],
            receivers: 1,
        },
        omitted: [
            ["connection", "Example"],
            ["connection", "provider.test"],
        ],
        account: "Pending",
        arrived: {
            sources: 1,
            state: "Unauthorized",
            notes: ["Mine", "One", "Two"],
            records: 3,
            refused: ["disconnected"],
            receivers: 0,
        },
        joined: {
            sources: 1,
            state: "Synced",
            notes: ["Mine", "One", "Two"],
            records: 3,
            refused: ["disconnected"],
            receivers: 1,
        },
        sent: ["Mine"],
        home: {
            sources: 2,
            state: "Synced",
            notes: ["Mine", "One", "Three", "Two"],
            records: 4,
            refused: [],
            receivers: 1,
        },
        copy: {
            sources: 1,
            state: "Synced",
            notes: ["Mine", "One", "Three", "Two"],
            records: 4,
            refused: [],
            receivers: 1,
        },
    });
});
