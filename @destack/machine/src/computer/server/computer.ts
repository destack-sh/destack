import type { Environment, OperatingSystem } from "@destack/environment";
import { principal, StepUp, type TableMapping } from "@destack/access";
import { assignment, type MachineSpaces, placement, Platform } from "@destack/account/object";
import { SPACE_NAME_LENGTH } from "@destack/account/address";
import type { Session, UserIdentity } from "@destack/account/client";
import {
    defineMount,
    type CallKey,
    type MethodContextOf,
    ObjectError,
    type ObjectType,
    Package,
} from "@destack/object";
import type { ObjectClient, ObjectsOf } from "@destack/object/client";
import { eq } from "@destack/db";
import type { TunnelStatus } from "@destack/tunnel";
import { PackageVersion } from "@destack/package";
import objectServer, {
    implementPackage,
    ObjectStore,
    type PackageImplementation,
} from "@destack/object/server";
import type { WorkloadContext, WorkloadImplementation } from "@destack/object/workload";
import type { EventStore } from "@destack/event/store";
import { DistributionHost, distributionServer } from "@destack/update/server";
import type { Device } from "../device/device.ts";
import type { NativeClient } from "@destack/account/native";
import { PEOPLE_PATH } from "../device/credential.ts";
import { type Identifier, present, schema } from "@destack/schema";
import { RequestId, Scope } from "@destack/sync";
import { Machine } from "../../machine/index.ts";
import { MachineError } from "../../error/index.ts";
import { computer, type MachineEnrollment } from "../device/object/index.ts";
import { SignInRunner } from "./sign-in.ts";
import { ScopeReceiver } from "./scope.ts";
import { Runner } from "../runner.ts";
import machinePackage from "../../package.ts";
import { CheckoutServer } from "../checkout/server/index.ts";
import { CommandLineProcess, type CommandLineHost, type CommandLineRunner } from "./line.ts";
import { installation } from "@destack/installation/object";
import type {} from "@destack/package/import-meta";
import accountPackage from "@destack/account/package";

/** The longest machine name taken from a computer's name: a DNS label (RFC 1035 2.3.4). */
const NAME_LENGTH = 63;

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
    /** Run a command line a client sends, as the program's command line does. */
    readonly execute: CommandLineRunner;
    /** The computer's environment, which a client's command line runs in. */
    readonly environment: CommandLineHost;
    /** The computer the machine runs on: its system, architecture, release and name. */
    readonly platform: Environment<"host">["host"];
    /** The runner of the steps placed on this machine. */
    readonly runner: Runner;
    /** What the development workflow builds with. */
    readonly build: Pick<CheckoutServer, "compilers" | "host">;
    /** This computer's device, whose partition stores the computer's record and distribution. */
    readonly device: Device<NativeClient>;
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
    /** The enrollment the universe declares for a cloud machine, none for a person's machine. */
    readonly enrollment: MachineEnrollment | undefined;
    /** Receive each partition's store once it starts, as the computer waits for its device's. */
    readonly receive: {
        readonly device: (store: ObjectStore) => void;
        readonly machine: (store: ObjectStore) => void;
    };

    /** Serve the machine package on a computer. */
    constructor(
        fields: Pick<
            ComputerServer,
            | "machine"
            | "session"
            | "shutdown"
            | "execute"
            | "environment"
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
        this.execute = fields.execute;
        this.environment = fields.environment;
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

    /** Serve the device's partition: the computer's record, local objects and distribution. */
    async serveDevice(): Promise<WorkloadImplementation> {
        // serve the device's own objects, the computer's record and the distribution over the device's store
        const { device } = this;
        const machine = this.machine.id;
        const own = this.localObjects.filter((type) => type.package.id === machinePackage.id);
        const others = this.localObjects.filter((type) => type.package.id !== machinePackage.id);
        const store = await device.store(
            [
                this.#implementDevice(own),
                ...device.servers(others),
                distributionServer(this.distribution),
                objectServer,
            ],
            this.callKey,
            this.deviceEvents,
        );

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
                    this.machine.controller(),
                    new SignInRunner(this.device, store).controller(),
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
        const servers = [this.#implementMachine(checkouts), objectServer];

        // open the store, home of the machine's partition
        const store = new ObjectStore({
            servers,
            principal: principal.machine.reference(Scope.universe.id, machine),
            partitions: [machine],
            policies: ComputerServer.POLICIES,
            database: this.machine.database,
            blobs: this.machine.builds.blobs.storage,
            environment: context.environment,
            callKey: this.callKey,
            events: this.events,
            origin: { package: machinePackage, machineId: machine },
            machine,
            // follow the machine's chain above it once enrolled
            chain: () => this.machine.chain(),
            publisher: (scope) => this.machine.publisher(scope),
        });
        this.receive.machine(store);

        // receive the machine's scope and run the steps placed here
        const control = () => [
            {
                controllers: [
                    ScopeReceiver.controller(store, machine),
                    ...this.runner.controllers(),
                    checkouts.controller(store),
                ],
                projections: [],
                cursors: [],
            },
        ];

        return { packages: store.packages, store, control };
    }

    /** Serve the computer's record in its device, beside this package's local objects. */
    #implementDevice(objects: readonly ObjectType[]): PackageImplementation {
        // declare the record beside the device's local types under this package
        const handle = Package.of(PackageVersion.of(machinePackage), {
            objects: [computer, ...objects],
            // forward the owner's calls as a person signed in here: /people/<login>/<target>
            mounts: [
                defineMount({ name: "people", path: PEOPLE_PATH, callers: [principal.device] }),
            ],
        });

        return implementPackage(handle, {
            objects: [this.#computer(), ...objects],
            mounts: { people: (request) => this.#people(request) },
        });
    }

    /** Serve the machine's partition once enrolled: checkouts, replicas and builds. */
    #implementMachine(checkouts: CheckoutServer): PackageImplementation {
        // follow the machine's replicas and its builds, and serve its checkouts
        const { id } = this.machine;
        const { steps } = this.runner;

        return implementPackage(machinePackage, {
            objects: [checkouts.checkout()],
            follows: [...Machine.follows, ...steps, installation],
            shapes: [
                // follow the directory, the identities and this machine's placements
                ...Machine.shapes(id),
                // follow the steps placed on this machine and the installations selecting its checkouts
                ...Runner.shapes(id, steps),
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
        const login = await this.device.signedIn(loginId.data);
        const [kind] = target;

        // answer the person's account token for this computer's programs
        if (kind === "token") {
            const stepUp = StepUp.ofQuery(new URL(request.url).searchParams);

            return Response.json({ token: await login.user.accountToken(stepUp) });
        }
        // answer a proof of the person's client
        else if (kind === "proof") {
            return Response.json({ proof: await login.prove() });
        }
        // forget the person signed out by a program of this computer
        else if (kind === "forget" && request.method === "POST") {
            await this.device.forget(login.row);

            return Response.json({});
        }
        // forward anything else to its target
        else {
            return this.device.forward(await this.session(loginId.data), request, target);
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

    /** Implement the computer's record: enroll, revoke, locate spaces, and stop. */
    #computer() {
        return computer.implement({
            methods: {
                locate: async (call) => {
                    // read the directory once it is a complete snapshot, which follows the enrollment
                    const { machine } = this;
                    const timeout = machine.clock.timeout(DIRECTORY_SYNC_MILLISECONDS);
                    if (!(await machine.synced(timeout))) {
                        throw ObjectError.of(
                            "REPLICA_UNAVAILABLE",
                            "the machine's directory is unavailable: missing complete snapshot yet",
                            { data: { retryAfter: DIRECTORY_RETRY_MILLISECONDS } },
                        );
                    }

                    // answer where the space's machine answers, this machine's origin for its own
                    return machine.locate(call.input.space);
                },
                stop: async (call) => {
                    // stop once the answer is sent
                    void call.environment.clock.sleep(0).then(() => this.shutdown());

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
                spaces: (call) => this.#spaces(call.input.login),
                // NOTE #Security: run as the device's current login, as the owner is the one loopback client;
                //  a computer serving several people needs the call to name its login
                execute: (call) =>
                    new CommandLineProcess(this.environment.process, call.input).execute(
                        this.execute,
                        this.device,
                        this.environment,
                    ),
                revoke: {
                    prepare: async (context) => {
                        // require a valid enrollment
                        const { enrollment } = context.target;
                        if (enrollment?.status !== "enrolled") {
                            throw MachineError.unenrolled("revoking its enrollment");
                        }

                        // drain the machine before its enrollment goes, as nothing it serves outlives it
                        await this.machine.drain();

                        return enrollment;
                    },
                    handle: (context) =>
                        context.update({
                            enrollment: { ...context.prepared, status: "revoked" },
                        }),
                    // revoke the machine at its issuer once revoked here
                    confirm: async (_call, prepared) => {
                        await this.machine.revoke(prepared);
                    },
                    // serve again when the revoke did not commit
                    cancel: async () => {
                        await this.machine.resume();
                    },
                },
            },
        });
    }

    /** Enroll this machine with the universe as the approving person. */
    async #enroll(context: MethodContextOf<typeof computer, "enroll", unknown>) {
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
                name: input.name ?? ComputerServer.#label(this.platform.hostname),
                version: target.version,
                platform: ComputerServer.platform(this.platform.os),
                architecture: this.platform.architecture,
                model: this.platform.hostname,
            },
        );
    }

    /** Admit the person's account and take its local and sandbox spaces, creating missing ones. */
    async #provision(
        context: MethodContextOf<typeof computer, "provision", unknown>,
    ): Promise<MachineSpaces> {
        // refuse an unenrolled machine, and wait until the machine serves to place spaces on it
        const { target, input } = context;
        const { enrollment } = target;
        if (enrollment?.status !== "enrolled") {
            throw MachineError.unenrolled("provisioning its spaces");
        }
        await this.machine.health.waitUp(context.environment.clock.timeout(SERVE_MILLISECONDS));

        // admit the person's account, and read the spaces the machine records for it
        const session = await this.session(input.login);
        const personal = await session.personal(session.credential.userId);
        await this.machine.admit(personal.id);
        const machine = await this.machine.record();
        const recorded = machine.spaces.find((spaces) => spaces.account === personal.id);

        // keep the person's spaces, else create and record them
        if (recorded !== undefined) {
            return recorded;
        }
        const accounts = session.client(accountPackage);
        const spaces = {
            account: personal.id,
            local: await this.#space(accounts, personal.id, machine.name, "local"),
            sandbox: await this.#space(accounts, personal.id, machine.name, "sandbox"),
        };
        await this.machine.provision(spaces);

        return spaces;
    }

    /** Read a signed-in person's spaces as the machine records them, refusing a person without. */
    async #spaces(login: Identifier<"login">): Promise<MachineSpaces> {
        // find the person's account among the machine's spaces
        const session = await this.session(login);
        const personal = await session.personal(session.credential.userId);
        const machine = await this.machine.record();
        const spaces = machine.spaces.find((each) => each.account === personal.id);
        if (spaces === undefined) {
            throw MachineError.of(
                "SPACE_REQUIRED",
                "sandbox of this computer is required: sign in on it to provision your spaces",
            );
        }

        return spaces;
    }

    /** Create a space of the person on the machine, in their account, named after the machine. */
    async #space(
        accounts: ObjectClient<ObjectsOf<typeof accountPackage>>,
        accountId: Identifier<"account">,
        machine: string,
        suffix: string,
    ): Promise<Identifier<"space">> {
        const created = await accounts.space.create({
            accountId,
            name: ComputerServer.#spaceName(machine, suffix),
            machine: this.machine.id,
        });

        return created.id;
    }

    /** Name a space of a machine: its name cut to fit, then the suffix. */
    static #spaceName(machine: string, suffix: string): string {
        const kept = machine.slice(0, SPACE_NAME_LENGTH - suffix.length - 1).replace(/-+$/u, "");

        return `${kept}-${suffix}`;
    }

    /** Make a computer's name into a machine name of 63 characters at most. */
    static #label(name: string): string {
        // leave lowercase letters and digits and turn other runs into one hyphen
        return name
            .toLowerCase()
            .replace(/[^a-z0-9]+/gu, "-")
            .slice(0, NAME_LENGTH)
            .replace(/^-+|-+$/gu, "");
    }
}
