import { t } from "@destack/locale";
import { none } from "@destack/access";
import type { Insert } from "@destack/db";
import { TestDatabase } from "@destack/db/test";
import { user } from "@destack/account/object";
import { defineObject, field, provisioned } from "@destack/object";
import objectPackage from "@destack/object/package";
import { defineKind, PackageVersion } from "@destack/package";
import { schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { ConnectionProtocol } from "../declare/protocol.ts";
import { AUTHORIZED_CONDITION, Connection, connection, REFRESH_CONTROLLER } from "./connection.ts";

/** The release before a specification had its protocol. */
const EARLIER = PackageVersion.parse({ ...connection.package, version: "2026.11.0" });

/** The space the connections live in. */
const SPACE = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000001");

/** The moment the world starts at: 2026-10-01T00:00:00Z. */
const START = Date.UTC(2026, 9, 1);

/** The person who connected the accounts. */
const PERSON = user.reference(
    Scope.universe.id,
    schema.identifier("user").parse("user-01996ab0-0000-7000-8000-000000000002"),
);

/** The specification of the earlier release. */
const EarlierSpec = schema.object({
    resource: schema.string(),
    scopes: schema.array(schema.string()),
});

/** The fields both releases have, apart from what the traits add. */
const {
    access: _access,
    spec: _spec,
    expiredAt: _expiredAt,
    ...FIELDS
} = connection.declared.fields;

/** A connection of the earlier release, with its protocol beside the specification. */
const earlierConnection = defineObject(
    {
        name: "connection",
        plural: "connections",
        title: connection.declared.title,
        scope: connection.declared.scope,
        fields: { ...FIELDS, protocol: field.json(ConnectionProtocol) },
        access: { permissions: { read: none(), write: none(), declare: none() } },
        traits: [
            provisioned({
                kind: defineKind({
                    name: "connection",
                    provisioned: { spec: EarlierSpec, management: "external" },
                }),
                conditions: {
                    [AUTHORIZED_CONDITION]: { controller: REFRESH_CONTROLLER, title: t`Sign-in` },
                },
            }),
        ],
    },
    () => ({}),
    { package: EARLIER },
);

/** The tables beside the connections. */
const NEIGHBORS = Object.values(objectPackage.objects).map((each) => each.table);

test("convert connections of an earlier release", async () => {
    // store a connected and a disconnected account in the earlier release
    await using simulation = testSimulation({ seed: 1, start: START });
    const store = await TestDatabase.create([earlierConnection.table, ...NEIGHBORS], {
        environment: simulation.environment("space"),
        scope: SPACE,
    });
    const { database } = store;
    await database.migrate([earlierConnection.table, ...NEIGHBORS], { scope: SPACE });
    const protocol = { kind: "key", header: "authorization", scheme: "Bearer" } as const;
    const spec = { resource: "https://api.example.org", scopes: ["items:read"] };
    const row = (id: string, reason: string): Insert<typeof earlierConnection.table> => ({
        id: schema.identifier("connection").parse(id),
        scope: SPACE,
        name: id,
        definitionPackageId: connection.package.id,
        definitionVersion: EARLIER.version,
        definitionName: "account",
        spec,
        protocol,
        ownerPackageId: PERSON.packageId,
        ownerType: PERSON.type,
        ownerScope: PERSON.scope,
        ownerId: PERSON.id,
        conditions: {
            [AUTHORIZED_CONDITION]: {
                status: reason === "Synced" ? "true" : "false",
                reason,
                message: "",
                observedGeneration: 1,
                changedAt: START,
            },
        },
        createdAt: START,
        updatedAt: START,
    });
    const connected = "connection-01996ab0-0000-7000-8000-000000000003";
    const disconnected = "connection-01996ab0-0000-7000-8000-000000000004";
    const expired = "connection-01996ab0-0000-7000-8000-000000000005";
    await database.transaction(async (transaction) => {
        await transaction
            .insert(earlierConnection.table)
            .values([
                row(connected, "Synced"),
                row(disconnected, "Disconnected"),
                row(expired, "Expired"),
            ]);
    });

    // migrate to this release
    await database.migrate([connection.table, ...NEIGHBORS], { scope: SPACE });
    const rows = await database.select().from(connection.table).orderBy(connection.table.id);
    expect(
        rows.map(({ id, spec: converted, deletedAt, expiredAt }) => ({
            id,
            spec: converted,
            deletedAt,
            expiredAt,
        })),
    ).toEqual([
        { id: connected, spec: { ...spec, protocol }, deletedAt: null, expiredAt: null },
        { id: disconnected, spec: { ...spec, protocol }, deletedAt: START, expiredAt: null },
        { id: expired, spec: { ...spec, protocol }, deletedAt: null, expiredAt: START },
    ]);
});

test("write the redirect address of a hosted and a local universe", () => {
    // providers compare it exactly, and take only the plain host without HTTPS
    expect([
        Connection.redirectUri("https://destack.app"),
        Connection.redirectUri("http://destack.localhost:4100"),
    ]).toEqual(["https://destack.app/connect", "http://localhost:4100/connect"]);
});
