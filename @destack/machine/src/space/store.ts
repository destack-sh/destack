import accountPackage from "@destack/account/package";
import { Entitlement } from "@destack/finance/object";
import { installation, ObjectBindingKind, type SpaceProvider } from "@destack/installation/object";
import { KNOWN_TYPES } from "@destack/installation/stack";
import { and, eq, isNull } from "@destack/db";
import type { ControllerSet } from "@destack/db/database";
import { principal } from "@destack/access";
import * as accountObject from "@destack/account/object";
import { type Identifier, present, schema } from "@destack/schema";
import { RequestId, type Subject, Scope } from "@destack/sync";
import {
    grant,
    type ObjectType,
    type Isolate,
    relationship,
    type RowShape,
    Shape,
} from "@destack/object";
import {
    implementPackage,
    ObjectStore,
    type PackageImplementation,
    type PackageServer,
} from "@destack/object/server";
import { bucketProvider } from "@destack/bucket/provider";
import { implementBucket } from "../resource/bucket.ts";
import { settingServer } from "@destack/setting/server";
import type { BootstrapPackageName } from "@destack/installation/declare";
import objectPackage from "@destack/object/package";
import installationPackage from "@destack/installation/package";
import { implementRestore, implementSnapshot } from "../resource/snapshot.ts";
import { Binder, ResourceBindingKind } from "../resource/binding.ts";
import { implementDeployment, implementInstance } from "../deployment/deployment.ts";
import {
    followChannels,
    type InstallationOptions,
    implementInstallations,
} from "../installation/installation.ts";
import { channel, packageObject, release } from "@destack/registry/object";
import { implementInstallationRevision } from "../installation/revision.ts";
import { installationProvider, ProviderIndex } from "../resource/resource.ts";
import { implementSpace } from "./placement.ts";
import { implementTransfer, type TransferOptions, SpaceTransfer } from "../transfer/transfer.ts";
import { handoffMount } from "../transfer/handoff.ts";
import { implementBuild, pushMount } from "../installation/build.ts";
import { implementCompile } from "../installation/compile.ts";
import type { Space, SpaceStart } from "./space.ts";
import { hookMount } from "../installation/hook.ts";
import type { SocketRegistry } from "./socket.ts";
import { implementRoute } from "../access/route.ts";
import { implementRelationship, implementRole } from "../access/role.ts";

/** The universe's types a space follows: its row, its machine, and its people and their grants. */
const SPACE_FOLLOWS = [
    accountObject.space,
    accountObject.placement,
    accountObject.assignment,
    accountObject.machine,
    accountObject.user,
    grant,
];

/** Serve the stack package over the spaces' objects, next to the other packages' resources. */
function stackServer(
    space: Space,
    start: SpaceStart,
    providers: ProviderIndex,
    binder: Binder,
    transfers: TransferOptions,
): PackageImplementation {
    // serve the providers this machine lists
    const listed = providers.own;

    // serve the objects of the space's role
    const isPrimary = start.role === "primary";
    const isStandby = start.role === "standby";
    const own = isPrimary
        ? ownObjects(space, start, providers, binder, transfers)
        : stackObjects([implementRestore(transfers), implementTransfer(transfers)]);

    return implementPackage(installationPackage, {
        objects: [...own, ...externalObjects(start, own)],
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
                      ...followChannels(
                          principal.machine.reference(Scope.universe.id, space.machine.id),
                      ),
                  ]
                : []),
        ],
        // answer moving spaces' targets and installations' hook sessions
        mounts: {
            handoff: handoffMount({
                database: space.database,
                remote: start.remote,
                providers,
                keystore: space.keystore,
                runtimes: space.machine.runtimes,
                blobs: space.volume.blobs,
            }),
            push: pushMount(space.builds),
            hook: hookMount,
        },
        responseHeaders: { "Cache-Control": "no-store" },
    });
}

/** Open a start's store: the stack's, access's and settings' servers, then the installed ones. */
export function openStore(
    space: Space,
    start: SpaceStart,
    servers: readonly PackageServer[],
    isolates: readonly Isolate[],
): ObjectStore {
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
        environment: space.machine.environment,
        events: space.volume.events,
        ephemeral: space.volume.sockets.storage,
        // keep a socket of each principal's stream, recording a machine leaving with its last one
        connect: (subject) =>
            linkSocket(
                space.volume.sockets,
                schema.identifier("space").parse(space.principal.id),
                subject,
                () => store,
            ),
        origin: { package: installationPackage, machineId: space.machine.id },
        configuration: {
            runtimes: space.machine.runtimes.map((runtime) => runtime.name),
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
        // root the chain at the space's placement
        chain: async (view) => {
            // read where the space is placed, and whether it moves here
            const served = schema.identifier("space").parse(space.principal.id);
            const row = await view
                .read(accountObject.placement.table)
                .findFirst({ where: { space: { id: served } } });
            const isHere =
                row?.machine.id === space.machine.id || row?.target?.id === space.machine.id;

            // pick the chain's place from the placement
            if (row !== undefined && isHere) {
                return { kind: "home", parent: row.scope };
            } else if (row === undefined && start.role === "primary") {
                return { kind: "pending" };
            }

            return undefined;
        },
        // send through the remote and the scopes' homes, apart from a leaving space
        ...(start.role === "leaving"
            ? {}
            : {
                  remote: start.remote,
                  publisher: (scope: string) => space.remoteOf(start, scope),
              }),
        machine: space.machine.id,
        isolates,
    });

    return store;
}

/** Build the stack's, access's and settings' servers over the installed providers and kinds. */
export function ownServers(
    space: Space,
    start: SpaceStart,
    installed: readonly PackageImplementation[],
    packages: ConstructorParameters<typeof ProviderIndex>[2],
): {
    readonly servers: readonly PackageServer[];
    readonly control: (store: ObjectStore) => readonly ControllerSet[];
} {
    // index the machine's providers and bindable kinds, which the stack and the installations bind with
    const bindingKinds = ObjectBindingKind.of(installed);
    const providers = new ProviderIndex(space.machine.id, spaceProviders(space, start), packages);
    const binder = new Binder(
        providers.objects().map((type) => ResourceBindingKind.of(providers.kind(type), type)),
        bindingKinds,
        space.machine.storage.replicated,
    );
    const transfers = configureTransfers(space, start, providers);

    // serve the space's own packages on a standby: the stack with its access objects
    const standby: {
        readonly [Name in Exclude<BootstrapPackageName, "setting">]: PackageImplementation;
    } = {
        stack: stackServer(space, start, providers, binder, transfers),
        object: implementPackage(objectPackage, {
            objects: [implementRole(), implementRelationship()],
        }),
    };

    // serve every own package on a primary, its settings after installations
    const primary: { readonly [Name in BootstrapPackageName]: PackageImplementation } = {
        ...standby,
        setting: settingServer({ after: [installation] }),
    };

    // serve each from the build of the distribution's release
    const served = Object.values(start.role === "primary" ? primary : standby);
    const servers = served.map((implementation): PackageServer => ({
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
        control: (store) => [spaceControl(space, start, store, binder, transfers)],
    };
}

/** List the space's process jobs: a primary's or a standby's, and the start's own. */
function spaceControl(
    space: Space,
    start: SpaceStart,
    store: ObjectStore,
    binder: Binder,
    transfers: TransferOptions,
): ControllerSet {
    // run a primary's jobs and a standby's receiver
    const isPrimary = start.role === "primary";
    const isStandby = start.role === "standby";
    const providers = space.volume.providers.filter(
        (each): each is SpaceProvider => !("connect" in each),
    );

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
                  space.placement(store, space.machine.storage.main),
                  space.assignment(start.remote),
                  ...binder.specifications(store),
              ]
            : [],
        cursors: start.cursors.map((cursor) => cursor(store)),
    };
}

/** Serve the space's own objects. */
function ownObjects(
    space: Space,
    start: SpaceStart,
    providers: ProviderIndex,
    binder: Binder,
    transfers: TransferOptions,
) {
    // run the space's deployments and this machine's instances of them on its runtimes
    const deploying = {
        providers,
        bindingKinds: binder.objects(),
        machine: space.machine.id,
        runtimes: new Map(space.machine.runtimes.map((runtime) => [runtime.name, runtime])),
        space,
        trusted: space.machine.distribution.images,
    };

    // serve the space's types with their behaviour
    const implemented = [
        implementSnapshot(transfers),
        implementRestore(transfers),
        implementSpace({
            remote: start.remote,
            isEnforcingEntitlements: space.machine.isEnforcingEntitlements,
            scope: space.machine.scope,
        }),
        implementInstallations(installationOptions(space, start, providers, binder)),
        implementInstallationRevision(),
        binder.databases(),
        implementDeployment(deploying),
        implementInstance(deploying),
        implementBuild({ space, publish: space.publish.bind(space) }),
        ...implementCompile(space).objects,
        implementTransfer(transfers),
        implementRoute(space.machine.isServingHostnames, space.universe),
    ];

    // serve each provided type no implemented one replaces
    const provided = providers
        .builtins()
        .filter((type) => !implemented.some((each) => each.same(type)));

    return stackObjects([...implemented, ...provided]);
}

/** Read what the space's installations run with on this machine. */
function installationOptions(
    space: Space,
    start: SpaceStart,
    providers: ProviderIndex,
    binder: Binder,
): InstallationOptions {
    return {
        resources: providers.objects(),
        space,
        blobs: space.volume.blobs,
        binder,
        runtimes: space.machine.runtimes,
        accounts: space.session(space.machine.credential).client(accountPackage),
        known: KNOWN_TYPES,
        issuer: space.keystore.issuer(space.database, space.principal.id),
        isEnforcingEntitlements: space.machine.isEnforcingEntitlements,
        database: space.database,
    };
}

/** Serve the stack's stored types, each implemented one in place, then the other served types. */
function stackObjects(served: readonly ObjectType[]): ObjectType[] {
    // refuse a type served twice
    const twice = served.find(
        (type, index) => served.findIndex((each) => each.same(type)) !== index,
    );
    if (twice !== undefined) {
        throw new TypeError(`object '${twice.name}' is served twice`);
    }

    // take each stored stack type as served, then the other served types
    const own = Object.values(installationPackage.objects)
        .filter((type) => type.storage !== "external")
        .map((type) => served.find((each) => each.same(type)) ?? type);

    return [...own, ...served.filter((type) => !own.includes(type))];
}

/** Collect the external types, refusing one under a name the space serves. */
function externalObjects(start: SpaceStart, own: readonly ObjectType[]): readonly ObjectType[] {
    // refuse an external type under a name the space serves
    const external = start.external.objects;
    const taken = external.find((type) => own.some((each) => each.key === type.key));
    if (taken !== undefined) {
        throw new TypeError(`object '${taken.name}' is served by the space`);
    }

    return external;
}

/** List the providers of a space's resources. */
export function spaceProviders(space: Space, start: SpaceStart) {
    return [
        installationProvider,
        bucketProvider(start.buckets, implementBucket(start.buckets)),
        ...space.volume.providers.filter((each): each is SpaceProvider => !("connect" in each)),
    ];
}

/** Move spaces through the universe, the sources' handoffs, the providers and the spaces' keys. */
function configureTransfers(
    space: Space,
    start: SpaceStart,
    providers: ProviderIndex,
): TransferOptions {
    return {
        machine: space.machine.id,
        database: space.database,
        remote: start.remote,
        source: (source, spaceId) => space.machine.handoff.bind(space.machine)(source, spaceId),
        providers,
        blobs: space.volume.blobs,
        builds: space.builds,
        keystore: space.keystore,
        runtimes: space.machine.runtimes,
        flush: async () => {
            const store = await space.store();
            await store.events.flush();
        },
    };
}

/** Follow the space's row and residents, and on its primary its people's profiles and grants. */
function spaceShapes(space: Space, start: SpaceStart): readonly (Shape | RowShape)[] {
    // follow the space's row as the machine wherever it is served, which it needs before acting as the space
    const served = schema.identifier("space").parse(space.principal.id);
    const host = principal.machine.reference(Scope.universe.id, space.machine.id);
    const shapes: (Shape | RowShape)[] = [
        {
            scope: Scope.universe.id,
            subject: host,
            queries: [
                accountObject.space.query({ scopes: "every", where: { id: served } }),
                accountObject.placement.query({
                    scopes: "every",
                    where: { space: { id: served } },
                    with: { assignments: true },
                }),
                accountObject.machine.query({ scopes: "every", where: { id: space.machine.id } }),
            ],
        },
    ];

    // follow nothing the space signs for on a standby, which has none of its keys
    if (start.role !== "primary") {
        return shapes;
    }

    return [
        ...shapes,
        // follow the profiles of the people related to the space once it is placed here
        Shape.per(relationship, {
            reads: [accountObject.placement.table],
            // read the space's placement once per listing
            parameters: async (view) =>
                await view
                    .read(accountObject.placement.table)
                    .findFirst({ where: { space: { id: served } } }),
            where: () => ({
                subject: {
                    packageId: accountObject.user.typeReference.packageId,
                    type: accountObject.user.name,
                },
            }),
            shape: async (row, placed) => {
                // follow a person related to the space once the space is placed on this machine
                const isPerson =
                    row.subject.relation === undefined &&
                    accountObject.user.identifies(row.subject.id);
                if (!isPerson || placed?.machine.id !== space.machine.id) {
                    return undefined;
                }

                // follow their profile at the universe
                const id = accountObject.user.identifier(row.subject.id);

                return {
                    scope: Scope.universe.id,
                    queries: [accountObject.user.query({ scopes: "every", where: { id } })],
                };
            },
        }),
        // follow the grants people delegate to the space once it is placed here
        Shape.per(accountObject.placement, {
            parameters: async () => undefined,
            shape: async (row) =>
                row.space.id === served && row.machine.id === space.machine.id
                    ? {
                          scope: Scope.universe.id,
                          queries: [
                              grant.query({
                                  scopes: "every",
                                  where: { delegate: space.principal },
                              }),
                          ],
                      }
                    : undefined,
        }),
    ];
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
