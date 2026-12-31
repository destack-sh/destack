import type { Bucket } from "@destack/bucket";
import { installation } from "@destack/installation/object";
import { testIdentity } from "@destack/object/test";
import { type ResourceDeclaration } from "@destack/resource";
import { ProcessWorkload } from "@destack/object/workload";
import { MemoryBuild } from "@destack/package/manifest";
import { eq, TABLE } from "@destack/db";
import * as accountObject from "@destack/account/object";
import { placement, Placement } from "@destack/account/object";
import { type Crypto, type Environment, RetryPolicy } from "@destack/environment";
import { PackageVersion } from "@destack/package";
import { type BuildReader, BuildManifest } from "@destack/package/manifest";
import { fixtureOutputs, workload } from "./build.ts";
import { LocalRuntime } from "./local.ts";
import { found, Identifier, present, schema } from "@destack/schema";
import { definePackage, Egress, PackageMount, defineInstallationBinding } from "@destack/object";
import { ObjectCollection } from "@destack/object/client";
import { Scope } from "@destack/sync";
import { defineWorkload, type WorkloadRunnerOptions } from "@destack/object/workload";
import * as stackObject from "@destack/installation/object";
import installationPackage from "@destack/installation/package";
import { StepUp, principal } from "@destack/access";
import { expect } from "@destack/test";
import { TestComputer, type TestRegionRelay } from "../computer/test/index.ts";
import type { DatabaseConnection } from "@destack/db/database";
import { SpaceTransfer } from "../index.ts";
import { ids, TestSpace, causeOf } from "./index.ts";
import { HOME, TestWorld } from "./world.ts";
import * as scenarios from "../scenario/home.ts";

/** The step-up a move of a space asks for: a second factor within the last 15 minutes. */
export const MOVE_STEP_UP = StepUp.schema.parse({ assurance: 2, maxAge: 900_000 });

/** The package both spaces install: one workload answering each call with its caller. */
export const echo = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-0000000000a4",
    name: "@example/echo",
    version: "2026.10.0",
});

/** The echo package's handle. */
export const echoPackage = definePackage(
    {
        ...testIdentity,
    },
    { package: echo },
);

/** The echo package's workload, answering each call with its path and caller. */
export const echoWorkload = defineWorkload(
    {
        name: "main",
        start: (context) => ({
            packages: [
                {
                    package: echoPackage,
                    router: {},
                    environment: context.environment,
                    fetch: async (request, called) =>
                        Response.json({
                            path: new URL(request.url).pathname,
                            caller: called.caller().subject.id,
                            scope: called.authentication?.credential.scope ?? null,
                        }),
                },
            ],
        }),
    },
    { package: echo },
);

/** The package that calls an echo installation of another space. */
export const visitor = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-0000000000a5",
    name: "@example/visitor",
    version: "2026.10.0",
});

/** The visitor's binding of an echo installation across spaces. */
export const peerBinding = defineInstallationBinding("peer", echoPackage, {}, { package: visitor });

/** The visitor's workload, serving nothing and calling its peer through its machine's egress. */
export const visitorWorkload = defineWorkload(
    { name: "main", start: () => ({ packages: [] }) },
    { package: visitor },
);

/** Write a package's build in memory. */
export async function workloadBuild(
    built: PackageVersion,
    resources: readonly ResourceDeclaration<unknown>[],
    dependencies: readonly BuildReader[],
    crypto: Crypto,
): Promise<BuildReader> {
    return MemoryBuild.of(
        built,
        resources.map((resource) => ({
            ...resource.kind.identity,
            provisioned: true as const,
            name: resource.name,
            description: { ...resource.describe(), ...resource.state() },
        })),
        crypto,
        {
            requires: Object.fromEntries(
                dependencies.map((each) => {
                    const { name, version } = BuildManifest.package(each.manifest);

                    return [name, version];
                }),
            ),
            outputs: fixtureOutputs({
                server: {
                    runtime: "bun",
                    emit: true,
                    workloads: {
                        main: {
                            ...workload,
                            resources: resources.map((resource) => ({
                                packageId: built.id,
                                name: resource.name,
                            })),
                        },
                    },
                    views: {},
                },
            }),
        },
    );
}

/** The echo build, declaring nothing beside its workload. */
export function echoBuild(crypto: Crypto): Promise<BuildReader> {
    return workloadBuild(echo, [], [], crypto);
}

/** The visitor build, declaring its peer binding of the echo package at an echo release. */
export function visitorBuild(echoRelease: BuildReader, crypto: Crypto): Promise<BuildReader> {
    return workloadBuild(visitor, [peerBinding], [echoRelease], crypto);
}

/** Run the echo scenarios' workloads in the test's own process, on a node's clock and network. */
export function workloads(environment: Environment): ReadonlyMap<string, WorkloadRunnerOptions> {
    return new Map([
        [echo.id, new ProcessWorkload(echoWorkload, {}).runner(environment)],
        [
            visitor.id,
            new ProcessWorkload(visitorWorkload, { peer: peerBinding }).runner(environment),
        ],
    ]);
}

/** A space a computer of the owner's serves with echo running in process. */
export type Echo = Awaited<ReturnType<typeof openEcho>>;

/** Serve a space on a computer of the owner's account through a relay, running echo in process. */
export async function openEcho(
    world: TestWorld,
    name: string,
    relay: TestRegionRelay,
    options?: { readonly bucket?: Bucket },
) {
    // run instances in the test's process with their packages' workloads, on the computer's node
    const node = `computer-${name}`;
    const runners = workloads(world.simulation.environment(node));
    const runtimes: LocalRuntime[] = [];
    const failures: unknown[] = [];
    const served = await TestComputer.serve(world, world.owner.account, name, {
        node,
        relay: { kind: "url", url: relay.url },
        ...(options?.bucket === undefined ? {} : { bucket: options.bucket }),
        runtime: (egress, identity, packages) => {
            const runtime = new LocalRuntime({
                telemetry: world.simulation.telemetry,
                scheduler: world.simulation.scheduler,
                egress,
                identity,
                universe: async () => "https://destack.test",
                runner: (spec) => found(runners, BuildManifest.package(spec.build.manifest).id),
                report: (error) => failures.push(error),
                root: async (image) => await packages.contents((await packages.image(image)).root),
            });
            runtimes.push(runtime);

            return runtime;
        },
    });

    return { ...served, runtime: present(runtimes[0], "the computer's runtime"), failures, node };
}

/** Connect to the object package of a computer's space as the owner signed in on its device. */
export async function objectsOf(served: Echo) {
    const { device } = served.computer;

    return ObjectCollection.http(
        installationPackage,
        (await device.session(served.login.id)).endpoint(
            installationPackage.id,
            await device.host({ space: served.space }),
        ),
        device.environment,
    );
}

/** Install a published echo release in a computer's space, bound to a peer, until it runs. */
export async function install(served: Echo, release: BuildReader, name: string, peer?: Peer) {
    // install the release as the owner
    const { space } = served;
    const released = BuildManifest.package(release.manifest);
    const service = await objectsOf(served);
    const created = await service.installation.create({
        scope: space,
        packageId: released.id,
        source: { kind: "release", version: released.version },
        name,
        trust: "untrusted",
    });

    // bind its peer declaration and wait for the instances of its workloads
    if (peer !== undefined) {
        await bind(served, created.id, peer);
    }
    const workloadNames = Object.keys(release.manifest.outputs["server"]?.workloads ?? {});
    await serving(served, created.id, workloadNames.length);

    return { id: created.id, name };
}

/** Wait until a computer runs the instances of an installation's workloads, one by default. */
export async function serving(
    served: Echo,
    installationId: Identifier<"installation">,
    workloadCount = 1,
    spaceId: Identifier<"space"> = served.space,
): Promise<void> {
    const database = (await served.computer.machine.space(spaceId)).database;
    await served.computer
        .waitUntil(
            database,
            async () =>
                (await stackObject.Instance.endpoints(database, installationId)).filter(
                    (endpoint) => served.runtime.isRunning(endpoint.instanceId),
                ).length === workloadCount,
        )
        .catch(async (error: unknown) => {
            // show the installation's reason beside the wait's failure
            const [row] = await database
                .select()
                .from(installation.table)
                .where(eq(installation.table.id, installationId));
            throw new Error(
                `'${installationId}' runs no instance: ${JSON.stringify(row && causeOf(installation, row))}`,
                {
                    cause: error,
                },
            );
        });
}

/** The installation of another space an echo installation calls as its peer. */
export interface Peer {
    /** The called installation's name in its space. */
    readonly target: string;
    /** The space of the called installation. */
    readonly targetSpaceId: Identifier<"space">;
}

/** Bind an installation's peer declaration to an installation of another space. */
export async function bind(
    served: Echo,
    installationId: Identifier<"installation">,
    peer: Peer,
): Promise<void> {
    // open the space's database on its computer
    const { computer, space } = served;
    const database = (await computer.machine.space(space)).database;

    // select the peer for the visitor's binding, moving the generation as an update does
    const [row] = await database
        .select({
            bindings: installation.table.bindings,
            generation: installation.table.generation,
        })
        .from(installation.table)
        .where(eq(installation.table.id, installationId));
    const { bindings, generation } = present(row, `installation ${installationId}`);
    const target = { type: "installation", name: peer.target, spaceId: peer.targetSpaceId };
    await database.transaction(
        async (transaction) =>
            await transaction
                .update(installation.table)
                .set({
                    bindings: {
                        ...bindings,
                        [visitor.id]: { ...bindings[visitor.id], [peerBinding.name]: { target } },
                    },
                    generation: generation + 1,
                })
                .where(eq(installation.table.id, installationId)),
    );
}

/** Connect to the stack package of a computer's space as the owner after a second factor. */
export async function steppedUp(computer: TestComputer, space: Identifier<"space">) {
    // step the owner up to a second factor on the computer's device
    const elevated = await computer.elevate(MOVE_STEP_UP);

    return computer.stack(space, await computer.token(elevated.id, space, MOVE_STEP_UP));
}

/** Serve a source space on one of the owner's computers, archived in a bucket. */
export async function openComputer(bucket: (world: TestWorld) => Bucket) {
    // serve the owner's home, whose managed computer hosts the relay
    const world = await TestWorld.open(scenarios.home);
    const home = await world.computer(HOME);

    // serve the space through the relay
    const source = await openEcho(world, "source", home.relay(), { bucket: bucket(world) });

    return { world, source };
}

/** Serve a source space and a caller space on two of the owner's computers through a relay. */
export async function openComputers(options?: {
    readonly buckets?: {
        readonly source?: (world: TestWorld) => Bucket;
        readonly caller?: (world: TestWorld) => Bucket;
    };
}) {
    // serve the owner's home and example organization on the region's cloud computer
    const world = await TestWorld.open(scenarios.home);
    const home = await world.computer(HOME);

    // serve both spaces through the relay the home's managed computer hosts
    const relay = home.relay();
    const sourceBucket = options?.buckets?.source?.(world);
    const callerBucket = options?.buckets?.caller?.(world);
    const [source, caller] = await Promise.all([
        openEcho(
            world,
            "source",
            relay,
            sourceBucket === undefined ? undefined : { bucket: sourceBucket },
        ),
        openEcho(
            world,
            "caller",
            relay,
            callerBucket === undefined ? undefined : { bucket: callerBucket },
        ),
    ]);

    return { world, relay, source, caller };
}

/** Install echo in the source and its visitor in the caller, and call one from the other. */
export async function installPeers(world: TestWorld, source: Echo, caller: Echo) {
    // publish the echo package and the visitor as the owner of their example organization
    const home = await world.computer(HOME);
    const { crypto } = world.simulation.environment("builds");
    const echoRelease = await echoBuild(crypto);
    const visitorRelease = await visitorBuild(echoRelease, crypto);
    const { distribution } = world;
    await home.publish(await distribution.image(echoRelease), world.owner);
    await home.publish(await distribution.image(visitorRelease, [echoRelease]), world.owner);

    // run the echo package in the source and the visitor in the caller
    const called = await install(source, echoRelease, "echo");
    const calling = await install(caller, visitorRelease, "visitor", {
        target: called.name,
        targetSpaceId: source.space,
    });

    // call the source's echo service from the caller's installation
    const call = async (path: string) => {
        const response = await caller.runtime.request(
            calling.id,
            Egress.address(called.name, source.space),
            `${PackageMount.path(echo.id)}${path}`,
            { method: "POST" },
        );

        return [response.status, await response.json()];
    };

    return { called, calling, call };
}

/** A day, in milliseconds. */
export const DAY_MILLISECONDS = 24 * 60 * 60 * 1000;

/** How long an unreferenced blob stays before deletion: a blob store's hour of grace. */
export const GRACE_MILLISECONDS = 60 * 60_000;

/** A signal that never aborts, for waits the world bounds. */
export const FOREVER = new AbortController().signal;

/** A machine the universe knows nothing of. */
export const UNKNOWN_MACHINE = schema
    .identifier("machine")
    .parse("machine-01996ab0-0000-7000-8000-00000000000b");

/** The origin the target machine answers at. */
export const TARGET_ORIGIN = "http://target.test/";

/** The longest a machine may take to destroy a cancelled move's copy, in milliseconds. */
export const ABANDON_MILLISECONDS = 600_000;

/** Open the space on its region's machine and an empty target machine its owner enrolls. */
export async function openMove() {
    // enroll the target as the owner, and host an empty database there next to the space's source
    const source = await TestSpace.open();
    const enrolled = await source.universe.enroll(source.owner, ids.account, TARGET_ORIGIN);
    const target = await TestSpace.empty({
        world: source,
        owner: source.owner,
        machine: enrolled,
    });

    // wait until the source machine's directory holds the target
    const isKnown = async () =>
        (await source.machine.directory.snapshot
            .read(accountObject.machine.table)
            .findFirst({ where: { id: enrolled.id } })) !== undefined;
    await source.simulation.until(isKnown);

    return {
        source,
        target,
        targetId: enrolled.id,
        universe: source.universe.storage.database,
    };
}

/** Move the space as its owner to another machine, standing by until placed there. */
export async function moveSpace(
    source: TestSpace,
    target: TestSpace,
    targetId: Identifier<"machine">,
): Promise<void> {
    // ask for the move as the space's owner on its source after it follows the space's chain
    const isFollowed = async () =>
        (await Scope.read(source.database.snapshot(), [ids.account])).length > 0;
    await source.simulation.idle();
    await source.serve();
    await source.database.log.waitUntil(isFollowed, FOREVER);
    await source
        .as(source.owner.subject)
        .stepUp()
        .client(installationPackage)
        .transfer.create({
            spaceId: ids.space,
            id: Identifier.create("transfer", source.machine.environment),
            target: principal.machine.reference(Scope.universe.id, targetId),
        });

    // receive it on the target as a standby
    await targeted(target, targetId);
    await target.serve();
    const refused = await runMove(source, target, (placed) => placed?.machine === targetId);
    expect(refused).toEqual([]);
}

/** Run the world until a move's placement settles within the target's lag and expected retries. */
export async function runMove(
    source: TestSpace,
    target: TestSpace,
    isSettled: (placed: Placement | undefined) => boolean,
    expected = 0,
): Promise<(readonly [string, string, string])[]> {
    // allow the target's access lag and the longest waits of the retries a test expects
    const universe = source.universe.storage.database;
    const { simulation } = source;
    const policy = RetryPolicy.of();
    const placed = (await placementOf(universe))?.machine === target.machine.id ? target : source;
    let budget = (await placed.store()).authorizer.schema.lag;
    for (let failures = 1; failures <= expected; failures += 1) {
        budget += RetryPolicy.interval(policy, failures, () => 1);
    }

    // run until the placement settles, then take the target's refusals
    await simulation.until(async () => isSettled(await placementOf(universe)), budget);
    const refused = target.takeRefusals();

    // let both machines' directories show the settled placement
    const settled = JSON.stringify(await placementOf(universe));
    for (const space of [source, target]) {
        const { snapshot } = space.machine.directory;
        const isShown = async () =>
            JSON.stringify((await Placement.find(snapshot, [ids.space]))[0]) === settled;
        await snapshot.database.log.waitUntil(isShown, FOREVER);
    }

    return refused;
}

/** Wait until a target's directory shows the space moving to it. */
export async function targeted(target: TestSpace, targetId: Identifier<"machine">): Promise<void> {
    const { snapshot } = target.machine.directory;
    await snapshot.database.log.waitUntil(
        async () => (await placementRow(snapshot.database))?.targetId === targetId,
        FOREVER,
    );
}

/** Read the space's placement row a database replicates, none while unplaced. */
export async function placementRow(database: DatabaseConnection) {
    const [row] = await database
        .select()
        .from(placement.table)
        .where(eq(placement.table.spaceId, ids.space));

    return row;
}

/** Read the space's placement in the universe, none while unplaced. */
export async function placementOf(
    universe: DatabaseConnection,
    spaceId: Identifier<"space"> = ids.space,
): Promise<Placement | undefined> {
    const [placed] = await Placement.find(universe.snapshot(), [spaceId]);

    return placed;
}

/** List the SQL names of the tables a transfer moves, in order. */
export function names(transfer: SpaceTransfer): string[] {
    return transfer.space.tables.map((table) => table[TABLE].sqlName);
}
