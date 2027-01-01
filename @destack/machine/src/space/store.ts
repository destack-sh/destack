import objectPackage from "@destack/object/package";
import { Entitlement } from "@destack/finance/object";
import {
    installation,
    ObjectBindingKind,
    type SpaceProvider,
    bucket,
    database,
} from "@destack/installation/object";
import { KNOWN_TYPES } from "@destack/installation/stack";
import { and, eq, isNull, type SelectRecord, TABLE } from "@destack/db";
import type { ControllerSet, Snapshot } from "@destack/db/database";
import { principal } from "@destack/access";
import * as accountObject from "@destack/account/object";
import { type Identifier, present, schema } from "@destack/schema";
import { RequestId, Subject, Scope } from "@destack/sync";
import {
    EVERY_SCOPE,
    grant,
    type ObjectType,
    type ObjectHandlerClient,
    Provisioned,
    relationship,
    type RowShape,
    Shape,
    TextType,
    textNode,
} from "@destack/object";
import {
    defineServer,
    ObjectStore,
    type PackageServer,
    type PackageSource,
    serveObject,
} from "@destack/object/server";
import { bucketProvider } from "@destack/bucket/provider";
import { bucketServer } from "../resource/bucket.ts";
import { serveSetting } from "@destack/setting/server";
import type { BootstrapPackageName } from "@destack/installation/declare";
import installationPackage from "@destack/installation/package";
import workflowPackage from "@destack/workflow/package";
import { jobServer } from "@destack/workflow/server";
import { restoreServer, snapshotServer } from "../resource/snapshot.ts";
import { Binder, ResourceBindingKind } from "../resource/binding.ts";
import { deploymentServer, instanceServer } from "../installation/deployment.ts";
import { type InstallationOptions, installationServer } from "../installation/installation.ts";
import { InstallationController } from "../installation/controller.ts";
import { channel, packageObject, release } from "@destack/registry/object";
import { installationRevisionServer } from "../installation/revision.ts";
import { installationProvider, ProviderIndex } from "../resource/resource.ts";
import { spaceServer, SpaceProjector } from "./placement.ts";
import { transferServer, type TransferOptions, SpaceTransfer } from "../transfer/transfer.ts";
import { handoffMount } from "../transfer/handoff.ts";
import { buildServer, pushMount } from "../installation/build.ts";
import { compileServer } from "../installation/compile.ts";
import { backupServer, exportMount } from "./backup.ts";
import { BackupIndex } from "./blobs.ts";
import type { Space, SpaceStart } from "./space.ts";
import { handlerMount } from "../installation/handler.ts";
import type { SocketRegistry } from "./socket.ts";
import { routeServer } from "../installation/route.ts";

/** The universe's types a space follows: its row, its machine, its principals and their grants. */
const SPACE_FOLLOWS = [
    accountObject.space,
    accountObject.placement,
    accountObject.assignment,
    accountObject.machine,
    accountObject.user,
    accountObject.group,
    accountObject.agent,
    accountObject.spaceSession,
    grant,
];

/** The principals a space follows when they relate to it: people, groups and agents. */
const PRINCIPALS = [accountObject.user, accountObject.group, accountObject.agent];

/** Assembles the store, system servers and providers for one partition start. */
export class SpaceStore {
    /** The hosted space partition. */
    readonly #space: Space;
    /** The active partition start. */
    readonly #start: SpaceStart;

    /** Create a store assembler for one partition start. */
    constructor(space: Space, start: SpaceStart) {
        this.#space = space;
        this.#start = start;
    }

    /** Open the partition's store over its servers and handler clients. */
    open(
        servers: readonly PackageSource[],
        handlerClients: readonly ObjectHandlerClient[],
    ): ObjectStore {
        // open the partition's object store over its servers, volume and machine config
        const space = this.#space;
        const start = this.#start;
        const store: ObjectStore = new ObjectStore({
            servers,
            principal: space.principal,
            partitions: start.partitions,
            // know the account's hostnames, which its spaces' routes are declared on, as replicated rows
            policies: [accountObject.hostname],
            // know the built-in types the installations refer to, such as the identities a relay follows
            known: KNOWN_TYPES,
            directory: start.directory,
            callKey: () => space.callKey(),
            refuse: (caller, mode) => space.refuse(caller, mode),
            awaitOpen: () => space.awaitOpen(),
            canApprove: (caller) => space.canApprove(caller),
            environment: space.machine.environment,
            events: space.events,
            ephemeral: space.machine.socketRegistry.storage,
            // keep a socket of each principal's stream, recording a machine leaving with its last one
            connect: (subject) =>
                linkSocket(
                    space.machine.socketRegistry,
                    schema.identifier("space").parse(space.principal.id),
                    subject,
                    () => store,
                ),
            // act as a user or an agent through the universe's token exchange
            impersonate: async (acting, subject) => {
                // exchange the acting principal's token for one as the subject
                const audience = objectPackage.id;
                const partition = schema.identifier("space").parse(space.principal.id);
                const token = await space
                    .identityOf(acting)
                    .exchange(audience, { subject, partition });

                // verify it as the space's object package reads it
                const verified = await space.machine.verifier.verify(token, {
                    audience,
                    partition,
                    now: space.machine.clock.now(),
                });

                return verified.caller;
            },
            origin: { package: installationPackage, machineId: space.machine.id },
            configuration: {
                runtimes: [space.machine.runtime.name],
                builtins: Object.fromEntries(
                    [...space.machine.distribution.builtins].map(([packageId, builtin]) => [
                        packageId,
                        builtin.image,
                    ]),
                ),
                destack: space.machine.destack,
                isEnforcingEntitlements: space.machine.isEnforcingEntitlements,
                isRunner: space.machine.isRunner,
            },
            // open the release the space runs, or the version a value names
            release: (view, scope, packageId, version) =>
                space.release(view, schema.identifier("space").parse(scope), packageId, version),
            // root the chain at the space's placement, cached by placement table version
            chain: (() => {
                // key the cached chain by the placement table's version
                const served = schema.identifier("space").parse(space.principal.id);
                const placementTable = accountObject.placement.table[TABLE].sqlName;
                let cached:
                    | {
                          readonly version: number;
                          readonly value:
                              | { readonly kind: "home"; readonly parent: string }
                              | { readonly kind: "pending" }
                              | undefined;
                      }
                    | undefined;

                return async (view: Snapshot) => {
                    // reuse the cached chain when this view reads unchanged live placements
                    const [version] = view.cacheVersions([placementTable]) ?? [];
                    if (version !== undefined && cached?.version === version) {
                        return cached.value;
                    }

                    // read where the space is placed, and whether it moves here
                    const row = await view
                        .read(accountObject.placement.table)
                        .findFirst({ where: { space: { id: served } } });
                    const isHere =
                        row?.machine.id === space.machine.id ||
                        row?.target?.id === space.machine.id;

                    // pick the chain's place from the placement
                    const value =
                        row !== undefined && isHere
                            ? ({ kind: "home", parent: row.scope } as const)
                            : row === undefined && start.role === "primary"
                              ? ({ kind: "pending" } as const)
                              : undefined;
                    if (version !== undefined) {
                        cached = { version, value };
                    }

                    return value;
                };
            })(),
            // send through the remote and the scopes' homes, apart from a leaving space
            ...(start.role === "leaving"
                ? {}
                : {
                      remote: start.remote,
                      publisher: (scope: string) => space.remoteOf(start, scope),
                  }),
            machine: space.machine.id,
            handlerClients,
        });

        return store;
    }

    /** Build the stack, access and settings servers over the installed packages. */
    servers(
        installed: readonly PackageServer[],
        packages: ConstructorParameters<typeof ProviderIndex>[2],
    ): {
        readonly servers: readonly PackageSource[];
        readonly control: (
            store: ObjectStore,
            cursors: SpaceStart["cursors"],
        ) => readonly ControllerSet[];
    } {
        // index the machine's providers and bindable kinds, which the stack and the installations bind with
        const space = this.#space;
        const start = this.#start;
        const bindingKinds = ObjectBindingKind.of(installed);
        const providers = new ProviderIndex(space.machine.id, this.providers(), packages);
        const binder = new Binder(
            providers.objects().map((type) => ResourceBindingKind.of(providers.kind(type), type)),
            bindingKinds,
            space.machine.schema,
        );
        const transfers = this.#transfers(providers);

        // serve the space's own packages on a standby: the stack with its access objects
        const standby: {
            readonly [Name in Exclude<BootstrapPackageName, "setting">]: PackageServer;
        } = {
            stack: this.#stackServer(providers, binder, transfers),
            object: serveObject({
                // declare roles after every object their permissions may name
                objects: { role: { declaration: { after: "every" } } },
            }),
            workflow: defineServer(workflowPackage, {
                objects: { job: jobServer },
            }),
        };

        // serve every own package on a primary, its settings after installations
        const primary: { readonly [Name in BootstrapPackageName]: PackageServer } = {
            ...standby,
            setting: serveSetting({ after: [installation] }),
        };

        // serve each from the build of the distribution's release
        const served = Object.values(start.role === "primary" ? primary : standby);
        const servers = served.map((implementation): PackageSource => ({
            kind: "builtin",
            implementation,
            build: present(
                start.bootstrap.get(implementation.package.id),
                `the build of '${implementation.package.name}'`,
            ),
            // NOTE #Incomplete: bootstrap builtins describe only their root builds, since their start does not carry an image
            dependencies: async () => [],
        }));

        return {
            servers,
            control: (store, cursors) => [this.#control(store, binder, transfers, cursors)],
        };
    }

    /** List the providers of the partition's resources. */
    providers() {
        return [
            installationProvider,
            bucketProvider(
                this.#start.buckets,
                bucket.implement(bucketServer(this.#start.buckets)),
            ),
            ...this.#space.providers.filter((each): each is SpaceProvider => !("connect" in each)),
        ];
    }

    /** Serve the stack package over the partition's objects. */
    #stackServer(
        providers: ProviderIndex,
        binder: Binder,
        transfers: TransferOptions,
    ): PackageServer {
        // serve the objects of the space's role
        const space = this.#space;
        const start = this.#start;
        const listed = providers.own;
        const isPrimary = start.role === "primary";
        const isStandby = start.role === "standby";
        const types = isPrimary ? this.#types(providers, binder) : [];

        return defineServer(installationPackage, {
            objects: {
                ...(isPrimary ? this.#objects(providers, binder, transfers) : {}),
                restore: restoreServer(transfers),
                transfer: transferServer(transfers),
            },
            types: [...types, ...externalObjects(start, types)],
            external: start.external,
            providers: listed,
            // follow the space's row, and its account's plan on a primary
            follows: [
                ...(isPrimary || isStandby ? SPACE_FOLLOWS : []),
                ...(isPrimary
                    ? [...Entitlement.objects, accountObject.claim, packageObject, release, channel]
                    : []),
            ],
            shapes: [
                ...(isPrimary || isStandby ? spaceShapes(space, start) : []),
                ...(isPrimary
                    ? [
                          Entitlement.perSpace(),
                          ...InstallationController.channelShapes(
                              principal.machine.reference(Scope.universe.id, space.machine.id),
                          ),
                      ]
                    : []),
            ],
            // answer moving spaces' targets and installations' handler sessions
            mounts: {
                handoff: handoffMount({
                    database: space.database,
                    remote: start.remote,
                    providers,
                    keystore: space.keystore,
                    runtime: space.machine.runtime,
                    blobs: space.blobs,
                    schema: space.machine.schema,
                }),
                push: pushMount(space.builds),
                handler: handlerMount,
                export: exportMount(space),
            },
            responseHeaders: { "Cache-Control": "no-store" },
        });
    }

    /** List the partition's process jobs: a primary's or a standby's, and the start's own. */
    #control(
        store: ObjectStore,
        binder: Binder,
        transfers: TransferOptions,
        cursors: SpaceStart["cursors"],
    ): ControllerSet {
        // run a primary's jobs and a standby's receiver
        const space = this.#space;
        const start = this.#start;
        const isPrimary = start.role === "primary";
        const isStandby = start.role === "standby";
        const providers = space.providers.filter(
            (each): each is SpaceProvider => !("connect" in each),
        );

        // build the partition's projections
        const projector = new SpaceProjector({
            spaceId: space.id,
            machineId: space.machine.id,
            database: space.database,
            environment: space.machine.environment,
        });

        return {
            controllers: [
                ...(isPrimary ? providers.flatMap((provider) => provider.controllers ?? []) : []),
                ...(isPrimary ? binder.drains(store) : []),
                ...(isStandby ? [SpaceTransfer.controller(transfers, store)] : []),
                ...start.controllers.map((controller) => controller(store, binder)),
            ],
            projections: isPrimary
                ? [
                      SpaceTransfer.projection(transfers, store),
                      projector.placement(store, space.machine.schema.main),
                      projector.assignment(start.remote),
                      projector.claims(store),
                      projector.collaborators(store, start.remote),
                      projector.guests(store),
                      new BackupIndex(space).projection(),
                  ]
                : [],
            cursors: [...cursors, ...start.cursors].map((cursor) => cursor(store)),
        };
    }

    /** Serve a primary's own stack objects, such as its installations and deployments. */
    #objects(providers: ProviderIndex, binder: Binder, transfers: TransferOptions) {
        // run the space's deployments and this machine's instances of them on its runtime
        const space = this.#space;
        const deploying = {
            providers,
            bindingKinds: binder.objects(),
            machine: space.machine.id,
            runtime: space.machine.runtime,
            space,
            trusted: space.machine.distribution.images,
        };

        return {
            snapshot: snapshotServer(transfers),
            backup: backupServer(space),
            installation: installationServer(this.#installationOptions(providers, binder)),
            installationRevision: installationRevisionServer,
            deployment: deploymentServer(deploying),
            instance: instanceServer(deploying),
            build: buildServer({ space, publish: space.publish.bind(space) }),
            route: routeServer(space.machine.isServingHostnames, space.universe),
        };
    }

    /** List the types built elsewhere: the space, its providers' resources and its compiles. */
    #types(providers: ProviderIndex, binder: Binder): readonly ObjectType[] {
        // purge databases, and keep the space's row to what its machine enforces
        const { machine } = this.#space;
        const implemented = [
            accountObject.space.implement(
                spaceServer({
                    remote: this.#start.remote,
                    isEnforcingEntitlements: machine.isEnforcingEntitlements,
                    scope: machine.scope,
                }),
            ),
            database.implement(binder.databases()),
        ];

        // take each provider's type no implemented one replaces
        const provided = providers
            .builtins()
            .filter((type) => !implemented.some((each) => each.same(type)));

        // list each with the states of its resources, then the compiles
        const types = [...implemented, ...provided].flatMap((type) => Provisioned.types(type));

        return [...types, ...compileServer(this.#space).types];
    }

    /** Read what the partition's installations run with on this machine. */
    #installationOptions(providers: ProviderIndex, binder: Binder): InstallationOptions {
        const space = this.#space;

        return {
            resources: providers.objects(),
            space,
            blobs: space.blobs,
            binder,
            runtime: space.machine.runtime,
            known: KNOWN_TYPES,
            issuer: space.keystore.issuer(space.database, space.principal.id),
            isEnforcingEntitlements: space.machine.isEnforcingEntitlements,
            database: space.database,
        };
    }

    /** Configure transfer options for this partition. */
    #transfers(providers: ProviderIndex): TransferOptions {
        const space = this.#space;

        return {
            machine: space.machine.id,
            database: space.database,
            remote: this.#start.remote,
            source: (source, spaceId) => space.machine.handoff.bind(space.machine)(source, spaceId),
            providers,
            blobs: space.blobs,
            schema: space.machine.schema,
            builds: space.builds,
            keystore: space.keystore,
            runtime: space.machine.runtime,
            flush: async () => {
                const store = await space.store();
                await store.events.flush();
            },
            stageFirstBase: async (epoch) => {
                await space.archive?.stage(epoch);
            },
            ...(space.archive === undefined
                ? {}
                : {
                      advanceEpoch: async (epoch) => {
                          await space.archive?.advanceEpoch(epoch);
                      },
                  }),
        };
    }
}

/** Collect the external types, refusing one under the name of a type the stack stores. */
function externalObjects(start: SpaceStart, types: readonly ObjectType[]): readonly ObjectType[] {
    // refuse an external type under the name of a stored one
    const stored = Object.values(installationPackage.objects).filter(
        (type) => type.storage !== "external",
    );
    const external = start.external.objects;
    const taken = external.find((type) =>
        [...stored, ...types].some((each) => each.key === type.key),
    );
    if (taken !== undefined) {
        throw new TypeError(`object '${taken.name}' is served by the space`);
    }

    return external;
}

/** Follow the space's row and residents, and on its primary its people's profiles and grants. */
function spaceShapes(space: Space, start: SpaceStart): readonly (Shape | RowShape)[] {
    // follow the space's row as the machine
    const served = schema.identifier("space").parse(space.principal.id);
    const host = principal.machine.reference(Scope.universe.id, space.machine.id);
    const shapes: (Shape | RowShape)[] = [
        {
            scope: Scope.universe.id,
            subject: host,
            queries: [
                accountObject.space.query({ scope: EVERY_SCOPE, where: { id: served } }),
                accountObject.placement.query({
                    scope: EVERY_SCOPE,
                    where: { space: { id: served } },
                    with: { assignments: true },
                }),
                accountObject.machine.query({
                    scope: EVERY_SCOPE,
                    where: { id: space.machine.id },
                }),
            ],
        },
    ];

    // follow nothing the space signs for on a standby, which has none of its keys
    if (start.role !== "primary") {
        return shapes;
    }

    return [
        ...shapes,
        // follow the space's related principals
        Shape.per(relationship, {
            reads: [accountObject.placement.table],
            parameters: async (view) => await placement(view, served),
            where: () => ({
                subject: { packageId: accountObject.user.typeReference.packageId },
            }),
            shape: async (row, placed) => principalShape(row.subject, placed, space),
        }),
        // follow the principals its texts mention
        Shape.per(textNode, {
            reads: [accountObject.placement.table],
            parameters: async (view) => await placement(view, served),
            where: () => ({ type: TextType.mention.name }),
            shape: async (row, placed) => {
                // read the mentioned subject
                const subject = Subject.safeParse(row.value).data;

                return subject === undefined ? undefined : principalShape(subject, placed, space);
            },
        }),
        // follow the grants delegated to the space and the sessions people have at it
        Shape.per(accountObject.placement, {
            parameters: async () => undefined,
            where: () => ({ space: { id: served }, machine: { id: space.machine.id } }),
            shape: async () => ({
                scope: Scope.universe.id,
                queries: [
                    grant.query({ scope: EVERY_SCOPE, where: { delegateSpaceId: served } }),
                    accountObject.spaceSession.query({
                        scope: EVERY_SCOPE,
                        where: { space: { id: served }, revokedAt: { isNull: true } },
                    }),
                ],
            }),
        }),
        // follow the profile of each person who grants into the space
        Shape.per(grant, {
            parameters: async () => undefined,
            where: () => ({
                delegateSpaceId: served,
                delegator: {
                    packageId: accountObject.user.typeReference.packageId,
                    type: accountObject.user.name,
                },
            }),
            shape: async (row) => ({
                scope: Scope.universe.id,
                queries: [
                    accountObject.user.query({
                        scope: EVERY_SCOPE,
                        where: { id: accountObject.user.identifier(row.delegator.id) },
                    }),
                ],
            }),
        }),
    ];
}

/** Read the space's placement. */
async function placement(view: Snapshot, served: Identifier<"space">) {
    return await view
        .read(accountObject.placement.table)
        .findFirst({ where: { space: { id: served } } });
}

/** Follow a principal's row at the universe once the space is placed on this machine. */
function principalShape(
    subject: Subject,
    placed: Pick<SelectRecord<typeof accountObject.placement.table>, "machine"> | undefined,
    space: Space,
): Shape | undefined {
    // follow principals on the space's machine only
    const type = PRINCIPALS.find((each) => each.identifies(subject.id));
    if (type === undefined || placed?.machine.id !== space.machine.id) {
        return undefined;
    }

    return {
        scope: Scope.universe.id,
        queries: [type.query({ scope: EVERY_SCOPE, where: { id: type.identifier(subject.id) } })],
    };
}

/** Open a principal's socket to a space, recording a machine's leave at its last close. */
async function linkSocket(
    sockets: SocketRegistry,
    spaceId: Identifier<"space">,
    subject: Subject,
    store: () => ObjectStore,
): Promise<() => Promise<void>> {
    const lease = await sockets.link(spaceId, subject);

    return async () => {
        await lease.close();
        if (principal.machine.is(subject) && !(await sockets.isConnected(subject))) {
            await leaveMachine(store(), subject);
        }
    };
}

/** Record a machine leaving its home, where this store serves the machine's row. */
async function leaveMachine(store: ObjectStore, subject: Subject): Promise<void> {
    // leave a machine whose row lives elsewhere, or replicated here
    if (
        store.findImplementation(accountObject.machine) === undefined ||
        store.replicates(accountObject.machine)
    ) {
        return;
    }
    const [row] = await store.database
        .select({ scope: accountObject.machine.table.scope, id: accountObject.machine.table.id })
        .from(accountObject.machine.table)
        .where(
            and(
                eq(accountObject.machine.table.id, schema.identifier("machine").parse(subject.id)),
                isNull(accountObject.machine.table.deletedAt),
            ),
        );
    if (row === undefined) {
        return;
    }

    // record the leave as the store
    await store.mutate(
        store.as(accountObject.machine),
        {
            id: RequestId.create(store.environment),
            calls: [accountObject.machine.call("leave", accountObject.machine.target(row))],
        },
        { component: "presence" },
    );
}
