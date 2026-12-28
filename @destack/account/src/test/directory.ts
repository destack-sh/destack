import { TestEntitlement } from "./entitlement.ts";
import { accessRelationship, Caller, principal, Relationship, universe } from "@destack/access";
import { TestAccess } from "@destack/access/test";
import { IdentityRegistry } from "../identity/registry.ts";
import { identity, operation } from "../object/identity.ts";
import { identityServer } from "../server/identity.ts";
import { operationServer } from "../server/operation.ts";
import { and, eq, Table } from "@destack/db";
import type { DatabaseConnection } from "@destack/db/database";
import { relationship } from "@destack/object";
import { type UniverseDirectory, ObjectStore, RemoteStore } from "@destack/object/server";
import { Identifier } from "@destack/schema";
import { serversOf, testCallKey, testEvents } from "@destack/object/test";
import { Scope } from "@destack/sync";
import type { ObjectRemote } from "@destack/object/client";
import { account } from "../object/account.ts";
import { region } from "../object/region.ts";
import { organization } from "../object/organization.ts";
import { space } from "../object/space.ts";
import { claim } from "../object/claim.ts";
import { machine } from "../object/machine.ts";
import { placementServer } from "../server/placement.ts";
import { spaceServer } from "../server/space.ts";
import { assignment, placement, Placement } from "../object/placement.ts";
import { PackageVersion } from "@destack/package";
import { endpoint } from "../object/endpoint.ts";
import accountPackage from "../package.ts";
import { LocalKeyring } from "@destack/identity";
import { INSTALLATIONS, UNIVERSE } from "./account.ts";
import type { Clock, Environment } from "@destack/environment";

/** The universe's claims, placements and machines as a test writes them. */
export const TestDirectory = {
    /** Serve the universe's directory over a test's account database, written as the universe. */
    async directory(
        database: DatabaseConnection,
        environment: Environment,
    ): Promise<UniverseDirectory> {
        // bind the universe as its owner once
        const { clock } = environment;
        const owner = universe.reference(Scope.universe.id, Scope.universe.id);
        const access = new TestAccess(database, environment, Scope.universe.id);
        await access.bindOwner(Scope.universe, owner, clock.now());

        // serve the claims over their table, acting as the store's principal
        const store = new ObjectStore({
            chain: async () => undefined,
            environment,
            principal: owner,
            servers: serversOf([claim]),
            policies: [placement, account, region],
            directory: { claim },
            callKey: testCallKey,
            events: await testEvents(database, environment),
            origin: { package: PackageVersion.of(accountPackage) },
        });

        return { claim, home: RemoteStore.served(store, owner, Scope.universe.id) };
    },

    /** Run the placement calls a machine sends the account package over the universe's database. */
    async remote(
        database: DatabaseConnection,
        sender: Identifier<"machine">,
        environment: Environment,
    ): Promise<ObjectRemote> {
        // serve placements, assignments and spaces under plans allowing nothing, acting as the store's principal
        const { clock } = environment;
        const entitlement = new TestEntitlement();
        const text = LocalKeyring.generate(environment);
        const keyring = await LocalKeyring.read(text, environment);
        const store = new ObjectStore({
            chain: async () => undefined,
            environment,
            principal: universe.reference(Scope.universe.id, Scope.universe.id),
            servers: serversOf([
                placement.implement(placementServer((accountId) => entitlement.of(accountId), [])),
                assignment,
                space.implement(
                    spaceServer({
                        installations: INSTALLATIONS,
                        entitlement: (accountId) => entitlement.of(accountId),
                        universe: UNIVERSE,
                        keyring,
                    }),
                ),
                relationship,
            ]),
            policies: [account, organization],
            directory: { claim },
            callKey: testCallKey,
            events: await testEvents(database, environment),
            origin: { package: PackageVersion.of(accountPackage) },
        });

        // bind the universe as its owner, as the platform does, which relates runners to spaces
        const universal = universe.reference(Scope.universe.id, Scope.universe.id);
        const access = new TestAccess(database, environment, Scope.universe.id);
        await access.bindOwner(Scope.universe, universal, clock.now());

        // act as the sending machine, else as the one a forwarded verb names
        return store.asRemote(Caller.of(principal.machine.reference(Scope.universe.id, sender)));
    },

    /** Write the rows of a space placed on a machine, moving to a target when given. */
    async writePlacement(
        database: DatabaseConnection,
        placed: Placement,
        clock: Clock,
        move: {
            /** The machine the space moves to. */
            readonly target: Identifier<"machine">;
            /** The transfer moving it. */
            readonly transferId: Identifier<"transfer">;
        } | null = null,
    ): Promise<void> {
        // write the placed space's region, organization and account once, then its placement
        const now = clock.now();
        const placedRegion = {
            id: Identifier.derive("region", Identifier.uuid(placed.scope)),
            scope: Scope.universe.id,
            code: "eu",
            name: "Europe",
            relay: "https://relay.test/",
            createdAt: now,
            updatedAt: now,
        };
        const placedOrganization = {
            id: Identifier.derive("organization", Identifier.uuid(placed.scope)),
            scope: Scope.universe.id,
            name: "Placed",
            payer: placed.scope,
            createdAt: now,
            updatedAt: now,
        };
        const placedAccount = {
            id: placed.scope,
            scope: placedOrganization.id,
            handle: `placed-${placed.scope.slice(-12)}`,
            name: "Placed",
            regionScope: Scope.universe.id,
            regionId: placedRegion.id,
            createdAt: now,
            updatedAt: now,
        };
        const stored = {
            id: placed.space,
            scope: placed.scope,
            name: `placed-${placed.space.slice(-12)}`,
            title: `placed-${placed.space.slice(-12)}`,
            installations: INSTALLATIONS,
            createdAt: now,
            updatedAt: now,
        };
        const fields = {
            scope: placed.scope,
            machineScope: Scope.universe.id,
            machineId: placed.machine,
            epoch: placed.epoch,
            targetScope: move === undefined ? null : Scope.universe.id,
            targetId: move?.target ?? null,
            transferId: move?.transferId ?? null,
            schedule: {
                kind: "stay",
                condition: { status: "true", reason: "Automatic", message: "placed by the test" },
            } as const,
        };
        await database.transaction(async (transaction) => {
            // store the region, the organization, its account and the space once, then its placement
            await transaction.insert(region.table).values(placedRegion).onConflictDoNothing();
            await transaction
                .insert(organization.table)
                .values(placedOrganization)
                .onConflictDoNothing();
            await transaction.insert(account.table).values(placedAccount).onConflictDoNothing();
            for (const [type, scope, parent, ancestors] of [
                ["organization", placedOrganization.id, Scope.universe.id, []],
                ["account", placed.scope, placedOrganization.id, [placedOrganization.id]],
            ] as const) {
                await transaction
                    .insert(Scope.table)
                    .values({
                        scope,
                        parent,
                        partition: Scope.universe.id,
                        packageId: accountPackage.id,
                        type,
                        ancestors: [...ancestors],
                    })
                    .onConflictDoNothing();
            }
            await transaction.insert(space.table).values(stored).onConflictDoNothing();
            await transaction
                .insert(placement.table)
                .values({
                    id: Identifier.derive("placement", Identifier.uuid(placed.space)),
                    spaceId: placed.space,
                    ...fields,
                    createdAt: now,
                    updatedAt: now,
                })
                .onConflictDoUpdate({ target: placement.table.spaceId, set: fields });

            // end any other machine's serving of the space
            const object = space.reference(placed.scope, placed.space);
            await transaction
                .delete(accessRelationship)
                .where(and(Relationship.on(object), eq(accessRelationship.relation, "machine")));

            // let the placed machine serve the space, as the placement relates it
            const serving = {
                id: Identifier.derive("relationship", Identifier.uuid(placed.space)),
                object,
                relation: "machine",
                subject: principal.machine.reference(Scope.universe.id, placed.machine),
                createdAt: now,
                expiresAt: null,
            };
            const scope = await Relationship.scope(transaction.snapshot(), serving);
            await transaction
                .insert(accessRelationship)
                .values(
                    Table.completeRow(
                        accessRelationship,
                        Table.values(accessRelationship, Relationship.encode(serving, scope)),
                    ),
                );

            // let it serve the space's account once, as the placement relates it
            const server = {
                id: Identifier.derive("relationship", Identifier.uuid(placed.machine), 1),
                object: account.reference(placedAccount.scope, placed.scope),
                relation: "server",
                subject: principal.machine.reference(Scope.universe.id, placed.machine),
                createdAt: now,
                expiresAt: null,
            };
            const accountScope = await Relationship.scope(transaction.snapshot(), server);
            await transaction
                .insert(accessRelationship)
                .values(
                    Table.completeRow(
                        accessRelationship,
                        Table.values(accessRelationship, Relationship.encode(server, accountScope)),
                    ),
                )
                .onConflictDoNothing();
        });
    },

    /** Write the rows of a machine answering at a URL, or answering nowhere. */
    async writeMachine(
        database: DatabaseConnection,
        id: Identifier<"machine">,
        scope: Identifier<"account">,
        url: string | null,
        clock: Clock,
    ): Promise<void> {
        // store a self-hosted machine
        const now = clock.now();
        const times = { createdAt: now, updatedAt: now };
        await database.transaction(
            async (transaction) =>
                await transaction
                    .insert(machine.table)
                    .values({
                        id,
                        scope,
                        ...times,
                        name: id.slice(-8),
                        kind: "self",
                        platform: "macOS",
                        architecture: "arm64",
                        model: "Mac",
                    })
                    .onConflictDoNothing(),
        );

        // replace its endpoint, or withdraw it
        await database.transaction(
            async (transaction) =>
                await transaction.delete(endpoint.table).where(eq(endpoint.table.parentId, id)),
        );
        if (url !== null) {
            await database.transaction(
                async (transaction) =>
                    await transaction.insert(endpoint.table).values({
                        id: Identifier.derive("endpoint", Identifier.uuid(id)),
                        parentId: id,
                        scope,
                        url,
                        relay: null,
                        ...times,
                    }),
            );
        }
    },

    /** Serve the identity registry to one machine of an account over the directory's database. */
    async registry(
        database: DatabaseConnection,
        environment: Environment,
        machineId: Identifier<"machine">,
        accountId: Identifier<"account">,
    ): Promise<IdentityRegistry> {
        // store the machine, and let machines start and extend identities as the universe's machine role does
        const { clock } = environment;
        const serving = principal.machine.reference(Scope.universe.id, machineId);
        await TestDirectory.writeMachine(database, machineId, accountId, null, clock);
        const access = new TestAccess(database, environment);
        await access.replicateRelationship(
            Scope.universe,
            "machine",
            principal.machine.reference("*", "*"),
            clock.now(),
        );
        await access.replicateRole(
            Scope.universe,
            {
                name: "machine",
                description: "Start and extend the identities of the spaces machines serve",
                permissions: [
                    identity.permission("read"),
                    identity.permission("create"),
                    identity.permission("write"),
                ],
            },
            { ...Scope.universe, relation: "machine" },
            clock.now(),
        );

        // serve the identities as the machine, the account package as the universe's own
        const store = new ObjectStore({
            chain: async () => undefined,
            environment,
            principal: serving,
            servers: serversOf([
                identity.implement(identityServer),
                operation.implement(operationServer),
            ]),
            policies: [placement, machine],
            callKey: testCallKey,
            events: await testEvents(database, environment),
            origin: { package: PackageVersion.of(accountPackage) },
        });

        return IdentityRegistry.of(store, serving);
    },
};
