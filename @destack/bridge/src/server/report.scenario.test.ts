import { principal, Role, through } from "@destack/access";
import { Account, space } from "@destack/account/object";
import { connection } from "@destack/connection/object";
import connectionPackage from "@destack/connection/package";
import { Jwk, Jwt } from "@destack/identity";
import { argument, plural, t } from "@destack/locale";
import { CONNECTION, TestPackage, TestSpace, VAULT } from "@destack/machine/test";
import { authored, defineObject, definePackage, field, nested, shareable } from "@destack/object";
import objectPackage from "@destack/object/package";
import { defineServer } from "@destack/object/server";
import { testBuild, testIdentity } from "@destack/object/test";
import { PackageVersion } from "@destack/package";
import { DeclarationReference } from "@destack/package/declare";
import { present, schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { defineSource, SOURCE_KIND } from "../declare/index.ts";
import bridgePackage from "../package.ts";
import { defineRecord } from "../record/index.ts";
import { TestBridge } from "../test/bridge.ts";

/** The provider, which signs people in and signs its reports. */
const PROVIDER = "https://provider.test";

/** The redirect URI of the integration. */
const REDIRECT = "https://app.test/connect";

/** The topic that the provider sends every report to. */
const TOPIC = "projects/example/topics/notes";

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

test("list an account after a report to its client", async () => {
    // open a space with the app and a bridge
    const { crypto } = testHost();
    const bridge = new TestBridge(NoteRecord);
    bridge.account = { issuer: PROVIDER, resource: PROVIDER, scopes: ["notes"] };
    bridge.records = [NoteRecord.record("one", { text: "One" })];
    const packages: readonly TestPackage[] = [
        VAULT,
        CONNECTION,
        await bridge.package(crypto),
        {
            handle: appPackage,
            build: await testBuild(appPackage, crypto, {
                declared: [
                    {
                        kind: SOURCE_KIND.name,
                        kindPackageId: bridgePackage.id,
                        name: notes.name,
                        description: notes.description,
                    },
                ],
            }),
            server: defineServer(appPackage, {}),
            connectors: [],
            providers: [],
        },
    ];
    await using company = await TestSpace.open(TestPackage.options(packages));
    await company.serve();
    const installed = [];
    for (const { build } of packages) {
        installed.push(await company.install(build));
    }
    const [, , borrower, app] = installed.map((id) =>
        principal.installation.reference(company.id, id),
    );
    const provider = principal.installation.reference(
        company.id,
        await company.install(await bridge.build(crypto)),
    );
    await company.serve();

    // serve the provider
    const { simulation, environment } = company;
    const pair = await crypto.generateKeyPair({ name: "ECDSA", namedCurve: "P-256" }, true, [
        "sign",
        "verify",
    ]);
    const key = { ...(await Jwk.export(pair.publicKey, crypto)), kid: "key-1" };
    const answers: Readonly<Record<string, object>> = {
        "/keys": { keys: [key] },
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
        fetch: (request) => Response.json(answers[new URL(request.url).pathname] ?? {}),
    });

    // register the client at the home of the bridge's publisher
    const office = await company.home(
        schema.identifier("account").parse(company.accountReference.id),
        company.owner,
    );
    await office.install(CONNECTION.build);
    const publisher = office.person(company.owner).client(connectionPackage);
    const registered = await publisher.integration.create({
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
            target: TOPIC,
        },
        isPublic: true,
    });

    // connect the account in ada's home
    const ada = await company.universe.signIn("ada@example.org");
    const personal = Account.personal(ada.id);
    const scope = Account.home(personal);
    const home = await company.home(personal, ada);
    await home.install(CONNECTION.build);
    const own = home.person(ada).client(connectionPackage);
    const started = await own.connection.connect({
        scope,
        spec: {
            resource: PROVIDER,
            scopes: ["notes"],
            protocol: { kind: "authorization-code" },
        },
        provider: { handle: "example", issuer: PROVIDER },
        redirectUri: REDIRECT,
    });
    const state = new URL(present(started.url, "the page")).searchParams.get("state");
    const parameters = { code: "code-1", state: present(state, "the state") };
    await own.connection.complete({ scope, id: started.id, parameters });
    await home.settle();

    // lend the account to the bridge package for the app
    await company.owner.client(objectPackage).relationship.create({
        object: space.reference(company.accountReference.id, company.scope),
        role: Role.EDITOR,
        subject: ada.subject,
    });
    const lent = await own.loan.create({
        scope,
        parent: connection.reference(scope, started.id),
        borrower: present(borrower, "the bridge package"),
        installation: present(app, "the app"),
        object: provider,
        scopes: ["notes"],
    });

    // follow the account in a notebook
    const spaceId = company.id;
    const person = company.person(ada);
    const made = await person.client(appPackage).notebook.create({ spaceId, name: "Notes" });
    await person.client(bridgePackage).source.follow({
        spaceId,
        parent: notebook.reference(spaceId, made.id),
        definition: notes.reference,
        collection: DeclarationReference.of(bridge.collection.description),
        address: "mine",
        loan: { scope, id: lent.id },
    });
    const settle = async () => {
        await simulation.idle();
        await office.settle();
        await home.settle();
        await company.settle();
    };
    await settle();
    const read = async () => {
        const [followed] = await person.client(bridgePackage).source.findMany({ scope: spaceId });
        const found = await person.client(appPackage).note.findMany({ scope: spaceId });

        return {
            state: followed?.conditions["synced"]?.reason,
            notes: found.map(({ text }) => text).toSorted(),
        };
    };
    const first = await read();

    // add a note at the provider, and report the account to the publisher's home
    bridge.records.push(NoteRecord.record("two", { text: "Two" }));
    const now = Math.floor(environment.clock.now() / 1000);
    const token = await Jwt.sign(
        { iss: PROVIDER, aud: "reports", exp: now + 60 },
        { alg: "ES256", kid: "key-1" },
        pair.privateKey,
        crypto,
    );
    const response = await office.server(connectionPackage).fetch(
        new Request(`https://office.test/webhooks/${registered.id}`, {
            method: "POST",
            headers: { authorization: `Bearer ${token}` },
            body: JSON.stringify({ account: "ada@provider.test" }),
        }),
    );
    await response.body?.cancel();
    const reportedAt = environment.clock.now();
    await settle();
    expect({
        first,
        watches: bridge.watches,
        status: response.status,
        second: await read(),
        isInstant: environment.clock.now() - reportedAt < 5000,
    }).toEqual({
        first: { state: "Synced", notes: ["One"] },
        watches: [TOPIC],
        status: 202,
        second: { state: "Synced", notes: ["One", "Two"] },
        isInstant: true,
    });
});
