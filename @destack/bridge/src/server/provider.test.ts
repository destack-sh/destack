import { AccessContext, Caller, principal } from "@destack/access";
import { connection, loan } from "@destack/connection/object";
import connectionPackage from "@destack/connection/package";
import { Table, TABLE } from "@destack/db";
import { installation } from "@destack/installation/object";
import objectPackage from "@destack/object/package";
import { defineServer } from "@destack/object/server";
import { TestObjectStore } from "@destack/object/test";
import { PackageId } from "@destack/package";
import { type ObjectReference, Scope } from "@destack/sync";
import { expect, refusal, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { type LoanAccount, Provider } from "./provider.ts";

/** The person who lends an account. */
const ADA = principal.user.reference(
    Scope.universe.id,
    "user-01996ab0-0000-7000-8000-000000000001",
);

/** Another person. */
const BOB = principal.user.reference(
    Scope.universe.id,
    "user-01996ab0-0000-7000-8000-000000000002",
);

/** An agent that acts for the person. */
const AGENT = principal.agent.reference(
    Scope.universe.id,
    "agent-01996ab0-0000-7000-8000-000000000003",
);

/** The package of the bridge that the account is lent to. */
const MAIL = PackageId.parse("package-01996ab0-0000-7000-8000-0000000000b9");

/** The package of another bridge. */
const FILES = PackageId.parse("package-01996ab0-0000-7000-8000-0000000000b8");

/** The bridge. */
const BRIDGE = "installation-01996ab0-0000-7000-8000-0000000000bb";

/** The app that the account is lent for. */
const CALENDAR = "installation-01996ab0-0000-7000-8000-0000000000aa";

/** Another app of the space. */
const TIDY = "installation-01996ab0-0000-7000-8000-0000000000ab";

/** The account, by the provider's identifier. */
const ACCOUNT: LoanAccount = { subject: "1", title: "ada@example.org" };

/** An earlier loan of the account, which ended. */
const ENDED = "loan-01996ab0-0000-7000-8000-000000000440";

/** The lease of the account. */
const LEASE = {
    protocol: { kind: "key" as const, header: "authorization" },
    credential: { material: { kind: "key" as const, key: "key-of-ada" } },
    resource: "https://mail.example.org/v1",
};

/** Write the error of a problem. */
function problem(name: string): string[] {
    return ["SERVICE_UNAVAILABLE", "SOURCE_UNAVAILABLE", `source is unavailable: '${name}'`];
}

test("read files at the origin of a public address only", async () => {
    // serve a file, and read the file at a path below the address
    const simulation = testSimulation();
    const requested: string[] = [];
    simulation.network.server("files.example.org").http({
        hostname: "files.example.org",
        port: 443,
        fetch: ({ url }) => {
            requested.push(url);

            return new Response("roses");
        },
    });
    const { network, clock, crypto, telemetry } = simulation.environment("machine");
    const read = async (path: string) => {
        const answer = { kind: "file", name: "map", type: "text/plain", size: 5, property: null };
        const provider = new Provider(
            {
                network,
                clock,
                crypto,
                telemetry,
                run: async () => await Promise.resolve({ ...answer, path }),
                lease: async () => await Promise.reject(new Error("address is public")),
                webhook: {
                    address: async () => await Promise.resolve(undefined),
                    loanAddress: async () => await Promise.resolve(undefined),
                },
                report: async () => await Promise.resolve(null),
            },
            { packageId: FILES, name: "event" },
            "https://files.example.org",
            undefined,
        );

        return await provider.read({ key: "a", file: "map" }, new AbortController().signal);
    };
    const { name, type } = await read("/map");
    const refused = "address of file 'map' is invalid: must be inside the collection";

    expect({
        found: { name, type },
        outside: [await refusal(read(".example.com/map")), await refusal(read(":8443/map"))].map(
            (each) => each.slice(1, 3),
        ),
        requested,
    }).toEqual({
        found: { name: "map", type: "text/plain" },
        outside: [
            ["ADDRESS_INVALID", refused],
            ["ADDRESS_INVALID", refused],
        ],
        requested: ["https://files.example.org/map"],
    });
});

test("lease an account for its person, app and bridge only", async () => {
    // store a loan for the calendar
    await using objects = await TestObjectStore.open({
        tables: [...installation.tables],
        packages: [
            objectPackage,
            defineServer(connectionPackage, {
                mounts: { webhooks: async () => await Promise.resolve(new Response()) },
                objects: {
                    loan: {
                        methods: {
                            lease: {
                                prepare: async () => await Promise.resolve(LEASE),
                                handle: async (call) => await Promise.resolve(call.prepared),
                            },
                            watch: {
                                prepare: async () => await Promise.resolve({ target: null }),
                                handle: async (call) => await Promise.resolve(call.prepared),
                            },
                        },
                    },
                },
            }),
        ],
    });
    const { store, scope, database } = objects;
    const app = (id: string) => principal.installation.reference(scope, id);
    const now = store.clock.now();
    const id = loan.identifier("loan-01996ab0-0000-7000-8000-000000000441");
    const parentId = connection.identifier("connection-01996ab0-0000-7000-8000-000000000442");
    await database.transaction(async (transaction) => {
        const times = { scope, createdAt: now, updatedAt: now };
        await transaction.insert(installation.table).values(
            Table.completeRow(installation.table, {
                ...times,
                id: installation.identifier(BRIDGE),
                packageId: MAIL,
                name: "mail",
                source: { kind: "distribution" },
            }),
        );
        await transaction.insert(connection.table).values(
            Table.completeRow(connection.table, {
                ...times,
                id: parentId,
                ...connection.table[TABLE].row({ owner: ADA }),
                definitionPackageId: MAIL,
                definitionVersion: "2026.10.0",
                definitionName: "mail",
                name: "ada@example.org",
                spec: {
                    resource: LEASE.resource,
                    scopes: [],
                    protocol: { kind: "key", header: "authorization", scheme: "Bearer" },
                },
            }),
        );
        await transaction.insert(loan.table).values(
            Table.completeRow(loan.table, {
                ...times,
                id,
                parentId,
                ...loan.table[TABLE].row({
                    borrower: app(BRIDGE),
                    installation: app(CALENDAR),
                    person: ADA,
                }),
                object: installation.reference(scope, BRIDGE),
                scopes: ["mail"],
                ...ACCOUNT,
                checkedAt: now,
            }),
        );
    });

    // lease it with each change
    const borrower = AccessContext.of(Caller.of(app(BRIDGE)), now);
    const lease = async (
        caller: Caller,
        packageId = MAIL,
        from: string = id,
        known: LoanAccount | null = null,
    ) =>
        await refusal(
            Provider.lease(
                loan.reference(scope, from),
                {
                    personId: caller.subject.id,
                    allows: (each: ObjectReference) => Provider.isFrom(caller, each),
                    collection: { packageId, name: "message" },
                    known,
                },
                {
                    query: (call) => store.query(borrower, call),
                    read: (table) => database.snapshot().read(table),
                },
            ),
        );
    expect({
        calendar: await lease(Caller.onBehalfOf(ADA, app(CALENDAR))),
        person: await lease(Caller.of(ADA)),
        tidy: await lease(Caller.onBehalfOf(ADA, app(TIDY))),
        agent: await lease(Caller.onBehalfOf(ADA, AGENT)),
        through: await lease({ ...Caller.of(ADA), actors: [app(CALENDAR), app(TIDY)] }),
        bob: await lease(Caller.onBehalfOf(BOB, app(CALENDAR))),
        files: await lease(Caller.onBehalfOf(ADA, app(CALENDAR)), FILES),
        // go on with it after the end of an earlier loan of the same account
        again: await lease(Caller.of(ADA), MAIL, ENDED, { ...ACCOUNT, title: "Ada" }),
        other: await lease(Caller.of(ADA), MAIL, ENDED, { ...ACCOUNT, subject: "2" }),
        unread: await lease(Caller.of(ADA), MAIL, ENDED),
        stranger: await lease(Caller.of(BOB), MAIL, ENDED, ACCOUNT),
    }).toEqual({
        calendar: "done",
        person: "done",
        tidy: problem("Unauthorized"),
        agent: problem("Unauthorized"),
        through: problem("Unauthorized"),
        bob: problem("Forbidden"),
        files: problem("Forbidden"),
        again: "done",
        other: problem("Unauthorized"),
        unread: problem("Unauthorized"),
        stranger: problem("Unauthorized"),
    });
});
