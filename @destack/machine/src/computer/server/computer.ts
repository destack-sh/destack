import type { Environment, OperatingSystem } from "@destack/environment";
import { principal, StepUp, type TableMapping } from "@destack/access";
import { assignment, placement, Platform, type SpaceRole } from "@destack/account/object";
import { SpaceAddress } from "@destack/account/address";
import type { Session, UserIdentity } from "@destack/account/client";
import {
    type CallKey,
    defineMount,
    type MethodCallOf,
    ObjectError,
    type ObjectServer,
    type ObjectType,
    Package,
} from "@destack/object";
import { eq } from "@destack/db";
import type { TunnelStatus } from "@destack/tunnel";
import { PackageVersion } from "@destack/package";
import objectServer, {
    defineServer,
    ObjectStore,
    type PackageServer,
    type PackageSource,
} from "@destack/object/server";
import type { WorkloadContext, WorkloadImplementation } from "@destack/object/workload";
import type { EventStore } from "@destack/event/store";
import { DistributionHost, serveUpdate } from "@destack/update/server";
import type { ComputerDevice } from "../device/device.ts";
import type { NativeClient } from "@destack/account/native";
import { PartitionId } from "@destack/access/token";
import { PackageId } from "@destack/package";
import { PEOPLE_PATH } from "../device/credential.ts";
import { type Identifier, present, schema } from "@destack/schema";
import { type Publisher, RequestId, Scope, SyncError } from "@destack/sync";
import { Machine } from "../../machine/index.ts";
import { MachineError } from "../../error/index.ts";
import { computer, type MachineEnrollment } from "../device/object/index.ts";
import { SignInController } from "./sign-in.ts";
import { ScopeReceiver } from "./scope.ts";
import { MachineRunner } from "../../machine/runner.ts";
import machinePackage from "../../package.ts";
import type { LocalBuildStore } from "@destack/build/store";
import { CheckoutServer } from "../checkout/server/index.ts";
import { installation } from "@destack/installation/object";
import { job } from "@destack/workflow";
import { AccountError } from "@destack/account/error";
import accountPackage from "@destack/account/package";
import * as accountObject from "@destack/account/object";

/** How long a lookup waits for the directory to sync after the machine enrolls: a minute. */
const DIRECTORY_SYNC_MILLISECONDS = 60_000;

/** When a caller asks again after the directory missed its sync: 1 s, about a follow's round. */
const DIRECTORY_RETRY_MILLISECONDS = 1000;

/** How long provisioning waits for the machine to serve: a minute, as the directory's sync. */
const SERVE_MILLISECONDS = 60_000;

/** The machine package's server on a computer: its record and the machine's own partition. */
export class ComputerServer {
    /** Authorize the machine's own store: the placements and assignments in its replica. */
    static readonly POLICIES: readonly (ObjectType | TableMapping)[] = [placement, assignment];

    /** This machine, enrolling and revoking itself at the universe. */
    readonly machine: Machine;
    /** Call as a person signed in on this computer. */
    readonly session: (login: Identifier<"login">) => Promise<Session<UserIdentity>>;
    /** Request graceful shutdown. */
    readonly shutdown: () => void;
    /** The computer the machine runs on: its system, architecture, release and name. */
    readonly platform: Environment<"host">["host"];
    /** The runner of the steps placed on this machine. */
    readonly runner: MachineRunner;
    /** What the development workflow builds with. */
    readonly build: Pick<CheckoutServer, "compilers" | "host" | "configure"> & {
        readonly builds: LocalBuildStore;
    };
    /** This computer's device, whose partition stores the computer's record and distribution. */
    readonly device: ComputerDevice<NativeClient>;
    /** The key sensitive call inputs are fingerprinted under in the journal. */
    readonly callKey: CallKey;
    /** The installed distribution the machine stages and activates, none in development. */
    readonly distribution: DistributionHost | undefined;
    /** The events of the machine's own partition: its calls and its telemetry. */
    readonly events: EventStore;
    /** The events of the device's partition: the calls to its local objects. */
    readonly deviceEvents: EventStore;
    /** The device's local object types beside the computer's record. */
    readonly localObjects: readonly ObjectType[];
    /** The running process the computer's record describes. */
    readonly process: Parameters<typeof ComputerServer.record>[2];
    /** The enrollment the universe declares for a managed machine, none for a person's machine. */
    readonly enrollment: MachineEnrollment | undefined;
    /** Receive each partition's store once it starts, as the computer waits for its device's. */
    readonly receive: {
        readonly device: (store: ObjectStore) => void;
        readonly machine: (store: ObjectStore) => void;
    };
    /** Whether the universe refuses the machine's key, whose follows it retries. */
    #isRefused = false;

    /** Serve the machine package on a computer. */
    constructor(
        fields: Pick<
            ComputerServer,
            | "machine"
            | "session"
            | "shutdown"
            | "platform"
            | "runner"
            | "build"
            | "device"
            | "callKey"
            | "distribution"
            | "events"
            | "deviceEvents"
            | "localObjects"
            | "process"
            | "enrollment"
            | "receive"
        >,
    ) {
        // set the machine, its verbs, its platform, its runner and its builds
        this.machine = fields.machine;
        this.session = fields.session;
        this.shutdown = fields.shutdown;
        this.platform = fields.platform;
        this.runner = fields.runner;
        this.build = fields.build;

        // set the device, the keys and events of both partitions, and what the record states
        this.device = fields.device;
        this.callKey = fields.callKey;
        this.distribution = fields.distribution;
        this.events = fields.events;
        this.deviceEvents = fields.deviceEvents;
        this.localObjects = fields.localObjects;
        this.process = fields.process;
        this.enrollment = fields.enrollment;
        this.receive = fields.receive;
    }

    /** Serve packages as builtins, each from the build of the distribution's release. */
    #builtins(implementations: readonly PackageServer[]): Promise<PackageSource[]> {
        return Promise.all(
            implementations.map(async (implementation) => ({
                kind: "builtin",
                implementation,
                build: await this.machine.cache.build(implementation.package.id),
                // NOTE #Incomplete: the device's builtins describe only their root builds
                dependencies: async () => [],
            })),
        );
    }

    /** Serve the device's partition: the computer's record, local objects and distribution. */
    async serveDevice(): Promise<WorkloadImplementation> {
        // serve the device's own objects, the computer's record and the distribution over the device's store
        const { device } = this;
        const machine = this.machine.id;
        const machineObjects = this.localObjects.filter(
            (type) => type.package.id === machinePackage.id,
        );
        const otherObjects = this.localObjects.filter(
            (type) => type.package.id !== machinePackage.id,
        );

        // serve the device and the other local types, then the distribution and the object package
        const implementations = [
            this.#deviceServer(machineObjects),
            ...(await device.implementations(otherObjects)),
            serveUpdate(this.distribution),
            objectServer,
        ];

        // serve each from the build of the distribution's release
        const servers = await this.#builtins(implementations);
        const store = await device.store(servers, this.callKey, this.deviceEvents);

        // write the computer's record and an installed distribution's as the machine
        await ComputerServer.record(
            store,
            { device: device.id, machine },
            this.process,
            this.enrollment,
        );
        if (this.distribution !== undefined) {
            await DistributionHost.record(store, device.id, this.distribution);
        }

        // hand the started store to the process
        this.receive.device(store);

        // serve the spaces while enrolled, and run sign-ins
        const control = () => [
            {
                controllers: [
                    {
                        name: "destack.computer.serve",
                        table: computer.table,
                        when: { machineId: this.machine.id },
                        follow: (_rows: unknown, following: Parameters<Machine["follow"]>[0]) =>
                            this.machine.follow(following),
                    },
                    new SignInController(this.device, store).controller(),
                ],
                projections: [],
                cursors: [],
            },
        ];

        return { packages: store.packages, store, control };
    }

    /** Serve the machine's own partition once it enrolls: checkouts and replicas. */
    async serveMachine(context: WorkloadContext): Promise<WorkloadImplementation> {
        // serve the machine's checkouts and replicas over its store, home of its partition
        const machine = this.machine.id;

        // serve each package as the machine's own, acting as the machine
        const checkouts = new CheckoutServer({
            ...this.build,
            machine: this.machine,
            builder: this.runner.builder,
        });
        const implementations = [this.#machineServer(checkouts), objectServer];

        // serve each from the build of the distribution's release
        const servers = await this.#builtins(implementations);

        // open the store, home of the machine's partition
        const store = new ObjectStore({
            servers,
            principal: principal.machine.reference(Scope.universe.id, machine),
            partitions: [machine],
            policies: ComputerServer.POLICIES,
            environment: context.environment,
            callKey: this.callKey,
            events: this.events,
            origin: { package: machinePackage, machineId: machine },
            machine,
            // follow the machine's chain above it once enrolled
            chain: () => this.machine.chain(),
            publisher: (scope) => this.#publisher(scope),
        });
        this.receive.machine(store);

        // receive the machine's scope, end revoked logins, run placed steps and expire unused builds
        const control = () => [
            {
                controllers: [
                    ScopeReceiver.controller(store, machine),
                    {
                        name: "destack.login.end",
                        table: accountObject.client.table,
                        when: { revokedAt: { isNotNull: true } },
                        reconcile: async (rows: readonly { readonly id: string }[]) => {
                            for (const { id } of rows) {
                                await this.device.credential.end(
                                    accountObject.client.identifier(id),
                                );
                            }
                        },
                    },
                    ...this.runner.controllers(store),
                    checkouts.controller(store),
                    this.build.builds.cache.controller(),
                ],
                projections: [],
                cursors: [],
            },
        ];

        return { packages: store.packages, store, control };
    }

    /** Publish a scope to the machine, refreshing the logins once its key is refused. */
    #publisher(scope: string): Publisher {
        // follow without opening closed spaces
        const followed = this.machine.publisher(scope, { isWaking: false });
        const refuse = async (isRefused: boolean) => {
            if (isRefused && !this.#isRefused) {
                await this.device.credential.refresh();
            }
            this.#isRefused = isRefused;
        };

        return {
            ...followed,
            stream: async function* (subscription, signal) {
                try {
                    for await (const page of followed.stream(subscription, signal)) {
                        await refuse(false);
                        yield page;
                    }
                } catch (error) {
                    // refresh the logins, whose end a deleted machine does not receive
                    if (SyncError.is(error, "FOLLOWER_UNAUTHENTICATED")) {
                        await refuse(true);
                    }
                    throw error;
                }
            },
        };
    }

    /** Serve the computer's record in its device, beside this package's local objects. */
    #deviceServer(objects: readonly ObjectType[]): PackageServer {
        // declare the record beside the device's local types under this package
        const handle = Package.of(PackageVersion.of(machinePackage), {
            objects: [computer, ...objects],
            // forward the owner's calls as a person signed in here: /people/<login>/<target>
            mounts: [
                defineMount({ name: "people", path: PEOPLE_PATH, callers: [principal.device] }),
            ],
        });

        return defineServer(handle, {
            objects: { computer: this.#computer() },
            mounts: { people: (request) => this.#people(request) },
        });
    }

    /** Serve the machine's partition once enrolled: checkouts, replicas, jobs and builds. */
    #machineServer(checkouts: CheckoutServer): PackageServer {
        // follow the machine's replicas, jobs and builds, and serve its checkouts
        const { id } = this.machine;
        const { hasJobs } = this.runner;

        return defineServer(machinePackage, {
            objects: { checkout: checkouts.checkout() },
            follows: [
                ...Machine.follows,
                accountObject.client,
                ...(hasJobs ? [job] : []),
                installation,
            ],
            shapes: [
                // follow the directory, the identities and this machine's placements
                ...Machine.shapes(id),
                // follow the clients of the people signed in here
                accountObject.Client.shape(id),
                // follow the jobs placed on this machine and the installations selecting its checkouts
                ...MachineRunner.shapes(id, hasJobs),
                ...CheckoutServer.shapes(id),
            ],
            mounts: { development: (request, caller) => checkouts.development(request, caller) },
        });
    }

    /** Answer a call below `/people/<login>` as that person, forwarding all but its own paths. */
    async #people(request: Request): Promise<Response> {
        // read the login and the target below the mount's path
        const { pathname } = new URL(request.url);
        const [, segment, ...target] = pathname.split("/");
        const loginId = schema.identifier("login").safeParse(segment);

        // forward as that person, refusing a path without a login
        if (!loginId.success) {
            throw MachineError.of("TARGET_INVALID", `'${pathname}' is invalid: missing login`);
        }
        const [kind] = target;

        // forget the person signed out by a program of this computer, their login ended or not
        if (kind === "forget" && request.method === "POST") {
            const { client } = schema
                .object({ client: schema.identifier("client") })
                .parse(await request.json());
            const signedOut = principal.client.reference(Scope.universe.id, client);
            await this.device.forget({
                ...(await this.device.row(loginId.data)),
                client: signedOut,
            });

            return Response.json({});
        }
        const login = await this.device.signedIn(loginId.data);

        // answer the person's account or package token for this computer's programs
        if (kind === "token") {
            const stepUp = StepUp.ofQuery(new URL(request.url).searchParams);
            if (request.method === "POST") {
                const body = schema
                    .object({
                        audience: PackageId,
                        binding: schema
                            .object({
                                partition: PartitionId.exactOptional(),
                                access: schema.literal("read").exactOptional(),
                                lifetime: schema.number().exactOptional(),
                            })
                            .exactOptional(),
                    })
                    .parse(await request.json());

                return Response.json({
                    token: await login.user.token(body.audience, body.binding ?? {}, stepUp),
                });
            }

            return Response.json({ token: await login.user.accountToken(stepUp) });
        }
        // answer a proof of the person's client
        else if (kind === "proof") {
            return Response.json({ proof: await login.prove() });
        }
        // forward anything else to its target
        else {
            const { client } = login.row;
            const clientId = accountObject.client.identifier(client.id);
            const revocation = await this.device.credential.revocation(clientId);
            const signals = [request.signal, ...(revocation === undefined ? [] : [revocation])];
            const signal = AbortSignal.any(signals);
            const session = await this.session(loginId.data);

            return this.device.forward(session, new Request(request, { signal }), target);
        }
    }

    /** Record the running machine process on this computer's record, as the device storing it. */
    static async record(
        objects: Pick<ObjectStore, "database" | "mutate" | "clock" | "as" | "environment">,
        computerOf: {
            readonly device: Identifier<"device">;
            readonly machine: Identifier<"machine">;
        },
        process: { readonly version: string; readonly pid: number; readonly startedAt: number },
        enrollment: MachineEnrollment | undefined,
    ): Promise<void> {
        // record the process without a tunnel yet, and a declared enrollment, as the device
        const started = { ...process, tunnel: "none" as const };
        const recorded = enrollment === undefined ? started : { ...started, enrollment };
        const [row] = await objects.database
            .select()
            .from(computer.table)
            .where(eq(computer.table.machineId, computerOf.machine));
        const now = objects.clock.now();
        const context = objects.as(computer, now);

        // start the stored record, else create it in the device
        const call =
            row === undefined
                ? computer.call("create", {
                      ...computer.in(computerOf.device),
                      machine: principal.machine.reference(Scope.universe.id, computerOf.machine),
                      ...recorded,
                  })
                : computer.call("start", { ...computer.target(row), ...recorded });
        await objects.mutate(context, { id: RequestId.create(objects.environment), calls: [call] });
    }

    /** Record whether the machine process's relay tunnel is open or dialing, as the device. */
    static async link(
        objects: Pick<ObjectStore, "database" | "mutate" | "clock" | "as" | "environment">,
        machine: Identifier<"machine">,
        tunnel: TunnelStatus,
    ): Promise<void> {
        // update the record started already
        const [row] = await objects.database
            .select()
            .from(computer.table)
            .where(eq(computer.table.machineId, machine));
        const recorded = present(row, `the record of machine ${machine}`);
        const call = computer.call("link", { ...computer.target(recorded), tunnel });
        const context = objects.as(computer, objects.clock.now());
        await objects.mutate(context, { id: RequestId.create(objects.environment), calls: [call] });
    }

    /** Read a computer's operating system as machines record it, refusing other systems. */
    static platform(os: OperatingSystem): Platform {
        const name = Platform.ofNode(os);
        if (name === undefined) {
            throw MachineError.of(
                "CONFIGURATION_BROKEN",
                `the machine does not run on '${os}' computers`,
            );
        }

        return name;
    }

    /** Serve the computer's record: enroll, revoke, locate spaces, and stop. */
    #computer(): ObjectServer<typeof computer> {
        return {
            methods: {
                locate: async (call) => {
                    // read the directory once it is a complete snapshot, which follows the enrollment
                    const { machine } = this;
                    const timeout = machine.clock.timeout(DIRECTORY_SYNC_MILLISECONDS);
                    await machine.synced(timeout).catch((error: unknown) => {
                        if (!timeout.aborted) {
                            throw error;
                        }
                        throw ObjectError.of(
                            "REPLICA_UNAVAILABLE",
                            "the machine's directory is unavailable: missing complete snapshot yet",
                            { retryAfter: DIRECTORY_RETRY_MILLISECONDS, cause: error },
                        );
                    });

                    // answer where the space's machine answers, and the space's address
                    const located = await machine.locate(call.input.space);
                    const origin = await machine.directory.origin(located.placement.space);

                    return {
                        ...located,
                        address: SpaceAddress.of(present(origin, "the space's name")),
                    };
                },
                stop: async (call) => {
                    // stop once the answer is sent
                    call.environment.clock
                        .sleep(0)
                        .then(() => this.shutdown())
                        .catch(reportError);

                    return call.target;
                },
                enroll: {
                    prepare: (context) => this.#enroll(context),
                    handle: (context) => context.update({ enrollment: context.prepared }),
                    // withdraw an enrollment this machine failed to complete, nothing when none was made
                    cancel: async (_call, prepared) => {
                        if (prepared !== undefined) {
                            await this.machine.revoke(prepared);
                        }
                    },
                },
                provision: {
                    prepare: (context) => this.#provision(context),
                    handle: async (context) => context.target,
                },
                space: async (call) => {
                    // find the person's space of the role
                    const session = await this.session(call.input.login);
                    const placed = await this.#placed(session);
                    const space = placed.get(call.input.role);
                    if (space === undefined) {
                        throw MachineError.of(
                            "SPACE_REQUIRED",
                            `'${call.input.role}' space of this computer is required: sign in on it to provision your spaces`,
                        );
                    }

                    return space;
                },
                revoke: {
                    prepare: async (context) => {
                        // require a valid enrollment
                        const { enrollment } = context.target;
                        if (enrollment?.status !== "enrolled") {
                            throw MachineError.unenrolled("revoking its enrollment");
                        }

                        // drain the machine before its enrollment goes
                        await this.machine.drain();

                        return enrollment;
                    },
                    handle: (context) =>
                        context.update({
                            enrollment: { ...context.prepared, status: "revoked" },
                        }),
                    // forget the telemetry, then revoke the machine
                    confirm: async (_call, prepared) => {
                        await (await this.device.local()).$forget();
                        await this.machine.revoke(prepared);
                    },
                    // serve again when the revoke did not commit
                    cancel: async () => {
                        await this.machine.resume();
                    },
                },
            },
        };
    }

    /** Enroll this machine with the universe as the approving person. */
    async #enroll(context: MethodCallOf<typeof computer, "enroll", unknown>) {
        // refuse enrolling twice and enrolling a revoked identity again
        const target = context.target;
        // refuse an enrolled machine
        if (target.enrollment?.status === "enrolled") {
            throw MachineError.of(
                "ENROLLMENT_BLOCKED",
                "cannot enroll the machine: already enrolled",
            );
        }
        // refuse a revoked identity
        else if (target.enrollment?.status === "revoked") {
            throw MachineError.of(
                "MACHINE_BLOCKED",
                "cannot enroll this machine: was revoked, and a revoked machine can only enroll as a new machine",
            );
        }

        // enroll as the approving person at their issuer
        const { input } = context;
        const session = await this.session(input.login);

        return this.machine.enroll(
            session.client(accountPackage),
            await session.credential.issuer.universe(),
            {
                accountId: schema.identifier("account").parse(input.accountId),
                name: input.name ?? accountObject.MachineName.slug(this.platform.hostname),
                version: target.version,
                platform: ComputerServer.platform(this.platform.os),
                architecture: this.platform.architecture,
                model: this.platform.hostname,
            },
        );
    }

    /** Host the person's account and create their sandbox space once. */
    async #provision(context: MethodCallOf<typeof computer, "provision", unknown>): Promise<{}> {
        // refuse an unenrolled or managed machine, and wait until the machine serves to place spaces on it
        const { target, input } = context;
        const { enrollment } = target;
        if (enrollment?.status !== "enrolled") {
            throw MachineError.unenrolled("provisioning its spaces");
        } else if (enrollment.kind !== "self") {
            throw MachineError.of(
                "MACHINE_INVALID",
                "machine is invalid: only a self-hosted machine provisions a person's spaces",
            );
        }
        await this.machine.health.waitUp(context.environment.clock.timeout(SERVE_MILLISECONDS));

        // host the person's account, and read the spaces it has on the machine
        const session = await this.session(input.login);
        const personal = await session.personal(session.credential.userId);
        await this.machine.host(personal.id);
        const placed = await this.#placed(session);

        // wait until the universe places the person's home, which follows the account's first host
        const { clock } = context.environment;
        const home = accountObject.Account.home(personal.id);
        await this.machine.directory.waitPlaced(home, clock, clock.timeout(SERVE_MILLISECONDS));

        // create the sandbox once
        if (!placed.has("sandbox")) {
            const machine = await this.machine.record();
            try {
                await session.client(accountPackage).space.create({
                    accountId: personal.id,
                    name: "sandbox",
                    title: `Sandbox on ${machine.name}`,
                    machine: this.machine.id,
                    role: "sandbox",
                });
            } catch (error) {
                // take the sandbox another call created
                if (!AccountError.is(error, "SPACE_EXISTS")) {
                    throw error;
                }
            }
        }

        return {};
    }

    /** Read the person's spaces of this machine placed on it, by role. */
    async #placed(session: Session<UserIdentity>): Promise<Map<SpaceRole, Identifier<"space">>> {
        // read the placements of the person's account on this machine
        const personal = await session.personal(session.credential.userId);
        const accounts = session.client(accountPackage);
        const placements = await accounts.placement.findMany({
            scope: personal.id,
            where: { machine: { id: this.machine.id } },
        });

        // take the local and sandbox spaces among them
        const spaces = await accounts.space.findMany({
            scope: personal.id,
            where: {
                id: { in: placements.map((each) => each.space.id) },
                role: { ne: "regular" },
            },
        });

        return new Map(spaces.map((each) => [present(each.role, "the space's role"), each.id]));
    }
}
