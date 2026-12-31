import type { SandboxLimits } from "@destack/sandbox";
import signInHandler from "./device/object/sign-in.handler.ts";
import type { TunnelStatus } from "@destack/tunnel";
import { BunDistribution, Program } from "@destack/package/bun";
import {
    PackageMount,
    tablesOf,
    call,
    Egress,
    InstallationMount,
    type Package,
    SpaceMount,
    CallKey,
    type ObjectType,
    CallError,
    ObjectError,
} from "@destack/object";
import objectPackage from "@destack/object/package";
import { checkout } from "./checkout/index.ts";
import type { PackageConfigurator } from "./checkout/server/checkout.ts";
export type { PackageConfigurator };
import { defineDatabase, TABLE } from "@destack/db";
import { LOCAL_BUILD_STORE_TABLES } from "@destack/build/store";
import { join } from "node:path";
import type { Bucket } from "@destack/bucket";
import { Install } from "@destack/update";
import type { Toolchain } from "@destack/package/toolchain";
import { distribution } from "@destack/update/object";
import { client, MachineRole } from "@destack/account/object";
import { MachineKey } from "@destack/account/client";
import { login, type NativeClient } from "@destack/account/native";
import { type Server, type ObjectStore, STARTING_RETRY_MILLISECONDS } from "@destack/object/server";
import { LocalBlobStorage } from "@destack/bucket/file";
import { CompilerPool, LocalBuildStore, type LocalBuildStoreOptions } from "@destack/build";
import { BuildLayer } from "@destack/package/manifest";
import { AesColumnCipher, BlobStore, type Snapshot } from "@destack/db/database";
import { connectBunSqlite } from "@destack/db/sqlite/host";
import type { SqliteDatabase } from "@destack/db/sqlite";
import type { EventKind } from "@destack/event";
import { DatabasePersonalKeyring, EventStore } from "@destack/event/store";
import { type Deriver, type Keychain, type Keyring, LocalKeyring } from "@destack/identity";
import { BunKeychain, type KeychainStore } from "@destack/identity/bun";
import { mailConnector } from "@destack/email/transport";
import { PrintTransport } from "@destack/email/print";
import { buildCompile, installation } from "@destack/installation/object";
import { job } from "@destack/workflow";
import { ResourceContext } from "@destack/resource/context";
import { Identifier, present, schema } from "@destack/schema";
import {
    DISTRIBUTION_LAYER,
    DistributionManifest,
    DistributionPlatform,
    OriginPath,
} from "@destack/package";
import { serveProcess, type Sockets, SocketHost, WorkloadInstance } from "@destack/object/workload";
import { deviceSetting } from "@destack/setting/object";
import { discovery } from "@destack/object/client";
import { type Isolation, ProcessRuntime } from "../runtime/process.ts";
import type { Runtime } from "../runtime/runtime.ts";
import { SeverityNumber, TelemetryScope } from "@destack/telemetry";
import { observeProcess, startTelemetry } from "@destack/telemetry/bun";
import { OtlpExporter, OtlpMetricExporter } from "@destack/telemetry/otlp";
import type { DistributionHost } from "@destack/update/server";
import {
    DRAIN_TIMEOUT_MILLISECONDS,
    Machine,
    MachineAlarm,
    SpaceFollower,
    type MachineOptions,
} from "../machine/index.ts";
import { Authenticator } from "./device/authentication/index.ts";
import { ComputerDevice } from "./device/device.ts";
import { MachineError } from "../error/index.ts";
import {
    SpaceOrigin,
    LOOPBACK_DOMAIN,
    S3Origin,
    MachineAddress,
    MachineOrigin,
} from "@destack/account/address";
import { Browser } from "./browser.ts";
import { ScenarioPool } from "./scenarios.ts";
import { ComputerServer } from "./server/index.ts";
import { computer, type MachineEnrollment } from "./device/object/index.ts";
import { ENDPOINT_FORMAT, MachineProcess, LOCK_FILE, MachineHome } from "./process/index.ts";
import { Builder } from "../machine/builder.ts";
import { type JobHandler, MachineRunner } from "../machine/runner.ts";
import { computerServer, machineWorkload, deviceWorkload } from "./server/workload.ts";
import { Environment, HostAddress, Once, type ServerTls } from "@destack/environment";
import { LineExporter } from "@destack/environment/line";
import { SpaceRequest } from "../space/index.ts";

/** The origin the machine's own exports are addressed below until its owner's home is located. */
const OWN_TELEMETRY_ORIGIN = "http://machine.local";

/** The event name of a line an instance writes to standard error. */
const OUTPUT_EVENT = "runtime.output";

/** The nanoseconds of a millisecond, as OTLP times records. */
const NANOSECONDS_PER_MILLISECOND = 1_000_000n;

/** The fixed port the machine listens on, registered below the ephemeral ports (RFC 6335 6). */
export const MACHINE_PORT = 7470;

/** The package identity of the machine's authentication and telemetry. */
const MACHINE_PACKAGE = import.meta.destack.package;

/** The directory below the machine's with its keys, where it stores them in files. */
const KEYCHAIN_DIRECTORY = "keychain";

/** The file of the machine's own database, within its directory. */
const MACHINE_FILE = "machine.db";

/** The directory below the machine's with its builds' blobs and trees. */
const BUILDS_DIRECTORY = "builds";

/** The directory below the machine's with the blobs of the device's database. */
const DEVICE_BLOBS_DIRECTORY = "device-blobs";

/** The identifier schema of machines, whose partitions answer remote callers. */
const MACHINE_IDENTIFIER = schema.identifier("machine");

/** The keychain service of machine keys, by machine. */
export const MACHINE_KEYS = "app.destack.machine";

/** The keychain service of a machine's root keys, by machine. */
export const ROOT_KEYS = "app.destack.root";

/** What a machine runs with beside its state directory, which tests replace. */
export interface ComputerOptions {
    /** The directory with the machine's state, by its real path. */
    readonly directory: string;
    /** The host the machine runs on: its clock, network, files, processes, platform and server. */
    readonly environment: Environment<"files" | "process" | "host" | "server" | "workers">;
    /** The origin of the universe people sign in at. */
    readonly universe: string;
    /** The port the machine's listener answers at. */
    readonly port: number;
    /** The origin peers call the machine at, its loopback listener's by default. */
    readonly endpoint?: string;
    /** Where the spaces' databases live: SQLite files below the directory, or a Postgres URL. */
    readonly databases?: "files" | URL;
    /** Optional regional bucket storing space databases, blobs, buckets and Git data. */
    readonly bucket?: Bucket;
    /** Optional shared regional keyring replacing the per-machine local root keyring. */
    readonly keyring?: Keyring;
    /** The roles the machine serves, `["host", "runner"]` by default. */
    readonly roles?: readonly MachineRole[];
    /** Handlers the machine's runner executes for placed space jobs, by name. */
    readonly jobs?: Readonly<Record<string, JobHandler>>;
    /** The relay routing this machine's names, absent for no tunnel. */
    readonly relay?:
        | {
              /** At a relay's tunnel URL. */
              readonly kind: "url";
              /** The tunnel URL. */
              readonly url: string;
          }
        | {
              /** At the relay of the region its account stores data in. */
              readonly kind: "region";
          };
    /** The local object types the device stores beside its logins and settings, by key. */
    readonly localObjects: Readonly<Record<string, ObjectType>>;
    /** The releases the computer ships: its servers, builtins and the platform's stacks. */
    readonly manifest: DistributionManifest;
    /** The shipped releases' builds with what they run, read in place. */
    readonly layer: BuildLayer;
    /** The directory the computer's builds place their dependency trees in, and who prunes them. */
    readonly trees: LocalBuildStoreOptions["trees"];
    /** The migrated SQLite templates by migration stamp, reused across open spaces when given. */
    readonly templates?: Map<string, Promise<Uint8Array>>;
    /** Imported root modules by image and specifier, reused across computers when given. */
    readonly modules?: Map<string, Promise<unknown>>;
    /** Open the keychain of a service's secrets. */
    readonly keychain: (service: string) => Keychain;
    /** The machine to run, the stored one or a new one by default. */
    readonly machineId?: Identifier<"machine">;
    /** The enrollment the universe declares for a managed machine. */
    readonly enrollment?: MachineEnrollment;
    /** The running process the computer's record describes. */
    readonly process: {
        readonly version: string;
        readonly pid: number;
        readonly startedAt: number;
    };
    /** How the machine isolates its instances: in sandboxed processes, or in this process. */
    readonly isolation: Isolation;
    /** Whether workload network egress is restricted to public addresses only. */
    readonly isPublicOnly: boolean;
    /** Optional cgroups v2 resource ceiling for Linux sandboxes. */
    readonly sandboxLimits?: SandboxLimits;
    /** Mail connector used by spaces hosted on this computer. */
    readonly mail: ReturnType<typeof mailConnector>;
    /** Platform publisher handles whose releases are trusted on this machine. */
    readonly publishers: readonly string[];
    /** Entitlement policy for spaces hosted on this computer (`"enforce"` or `"ignore"`). */
    readonly entitlements: "enforce" | "ignore";
    /** Space origin domain served by this machine (e.g. `destack.space` or `localhost`). */
    readonly domain: string;
    /** Run the machine's instances, calling out through an egress and reading its builds. */
    readonly runtime?: (
        egress: (scope: Identifier<"space">) => string,
        identity: (scope: Identifier<"space">) => Promise<Deriver>,
        packages: LocalBuildStore,
    ) => Runtime & { readonly close: () => Promise<void> };
    /** The installed distribution the machine stages and activates. */
    readonly distribution?: DistributionHost;
    /** Read the toolchain the compilers run, once they first need it. */
    readonly toolchain: () => Promise<Toolchain>;
    /** Write tool settings when introducing a template checkout. */
    readonly configure?: PackageConfigurator;
    /** Serve loopback CLI requests on this computer until it closes, absent when disabled. */
    readonly command?: Disposable & {
        readonly fetch: (
            request: Request,
            device: ComputerDevice<NativeClient>,
        ) => Promise<Response>;
    };
    /** Stop the machine at a client's request. */
    readonly shutdown: () => void;
}

/** The Destack process on a computer: its machine, device, view origins and gateway. */
export class Computer implements AsyncDisposable {
    /** The database of the machine's own partition on a computer. */
    static readonly database = defineDatabase({
        name: "machine",
        ...tablesOf({
            packages: [objectPackage, { objects: { checkout }, tables: [] }],
            follows: [],
            // index the machine's build store, alarms, open spaces and followers beside its objects
            tables: [
                ...LOCAL_BUILD_STORE_TABLES,
                MachineAlarm.table,
                Machine.openTable,
                SpaceFollower.table,
            ],
        }),
        // replicate the directory, people's clients, placed jobs and installations selecting checkouts
        replicated: [client.table, job.table, installation.table, ...Machine.replicated],
    });

    /** The machine serving its spaces while enrolled. */
    readonly machine: Machine;
    /** This computer's device, which this machine created, with its people's keychain. */
    readonly device: ComputerDevice<NativeClient>;
    /** The authenticator of local clients and peers. */
    readonly authenticator: Authenticator;
    /** The events of this machine's own calls and telemetry. */
    readonly events: EventStore;
    /** The warm compilers compiling the builds. */
    readonly compilers: CompilerPool;
    /** The lazy headless Chromium shared across local scenario runs. */
    readonly browser: Browser;
    /** The warm scenario servers for local checkouts. */
    readonly scenarios: ScenarioPool;
    /** The machine's local store of every build, which its builds compile into with their trees. */
    readonly packages: LocalBuildStore;
    /** The runtime of the spaces' instances. */
    readonly runtime: Runtime & { readonly close: () => Promise<void> };
    /** The open WebSockets of this machine's instances. */
    readonly sockets: SocketHost;
    /** The store of the device's partition: the computer's record and local objects. */
    readonly objects: ObjectStore;
    /** The device partition's workload, serving its services and its controllers. */
    readonly instance: WorkloadInstance;
    /** Find the machine's own service of a package in a partition, the device's by default. */
    readonly #services: (
        partition: string | undefined,
        packageId: string,
    ) => Pick<Server, "fetch"> | undefined;
    /** Close what the machine opened, last opened first. */
    readonly #stack: AsyncDisposableStack;
    /** Read the store of the machine's own partition while it serves. */
    readonly #partitionObjects: () => ObjectStore | undefined;
    /** Serve loopback CLI requests on this computer, absent when disabled. */
    readonly #command: ComputerOptions["command"];

    /** Take a composed machine and what closes it. */
    private constructor(
        fields: Omit<
            Computer,
            "deliver" | "fetch" | "relay" | "machineObjects" | typeof Symbol.asyncDispose
        > & {
            readonly partitionObjects: () => ObjectStore | undefined;
            readonly services: (
                partition: string | undefined,
                packageId: string,
            ) => Pick<Server, "fetch"> | undefined;
            readonly command?: ComputerOptions["command"];
        },
        stack: AsyncDisposableStack,
    ) {
        // set the composed services and what closes them
        this.machine = fields.machine;
        this.device = fields.device;
        this.authenticator = fields.authenticator;
        this.events = fields.events;
        this.compilers = fields.compilers;
        this.browser = fields.browser;
        this.scenarios = fields.scenarios;
        this.packages = fields.packages;
        this.runtime = fields.runtime;
        this.sockets = fields.sockets;
        this.objects = fields.objects;
        this.instance = fields.instance;
        this.#services = fields.services;
        this.#stack = stack;
        this.#partitionObjects = fields.partitionObjects;
        this.#command = fields.command;
    }

    /** Compose and start the machine over its state directory. */
    static start(options: ComputerOptions): Promise<Computer> {
        // boot the computer in its span, from its state to serving
        return TelemetryScope.of(MACHINE_PACKAGE, options.environment.telemetry).span(
            "destack.computer.start",
            {},
            async () => {
                // close what opened so far once a step fails, and let the tunnel's requests wait until started
                await using stack = new AsyncDisposableStack();
                const started = Promise.withResolvers<Computer>();
                const partitions = new Map<string, ComputerPartition>();

                // record the tunnel's statuses one after another, in the order the tunnel tells them
                let recorded = Promise.resolve();

                // refuse the held requests of a start that fails, which closes the tunnel
                started.promise.catch(() => undefined);
                stack.defer(() =>
                    started.reject(
                        MachineError.of(
                            "MACHINE_UNAVAILABLE",
                            "the machine is unavailable: stopped while starting",
                        ),
                    ),
                );
                const origin = `http://127.0.0.1:${options.port}`;
                const endpoint = options.endpoint ?? origin;

                // open the machine's database, the device's objects, the sessions and the keys
                const state = await Computer.#openState(stack, options);
                const { machineId, database } = state;
                const keyring =
                    options.keyring ??
                    (await LocalKeyring.open(
                        options.keychain(ROOT_KEYS),
                        machineId,
                        options.environment,
                    ));

                // encrypt the sensitive values of both databases under the machine's root
                const cipher = await AesColumnCipher.derive(keyring, options.environment.random);
                database.key(cipher);
                state.device.database.key(cipher);

                // open the machine's own key
                const identity = new MachineKey(
                    machineId,
                    options.keychain(MACHINE_KEYS),
                    options.environment,
                );

                // read the releases the distribution ships on the host, its builtins linked to the servers the machine loads
                const platform = DistributionPlatform.of(options.environment.host);
                const releases = DistributionManifest.distribution(options.manifest, platform);
                const { builtins } = releases;

                // refuse a distribution whose layer lacks a builtin
                const missing = options.manifest.isLayered
                    ? [...builtins.values()].filter(
                          (release) => options.layer.image(release.image) === undefined,
                      )
                    : [];
                if (missing.length > 0) {
                    const names = missing.map((release) => release.package.name).join(", ");
                    throw MachineError.of(
                        "DISTRIBUTION_INVALID",
                        `distribution is invalid: its layer lacks the images of '${names}'`,
                    );
                }

                // run at the Destack version the distribution ships the machine at, as a deployed machine does
                const shipped = present(
                    builtins.get(MACHINE_PACKAGE.id),
                    "the distribution's release of the machine",
                );

                // open the machine's builds over the distribution's builds read in place, the compilers and the spaces' storage
                const builds = stack.use(await Computer.#openBuilds(options, database));

                // open the machine's call events, their segments in its builds' blobs
                const events = Computer.#openEvents(builds.blobs, keyring, options.environment);

                // share the builtins with the servers the machine loads, from its compiled table or its files
                const program = await Program.current(
                    async () =>
                        new Map(
                            [...builtins.values()].map((builtin) => [
                                builtin.package.name,
                                import.meta.dirname,
                            ]),
                        ),
                    options.environment.process.loader,
                );
                const compilers = await CompilerPool.open(builds, options.toolchain);
                stack.defer(() => compilers[Symbol.asyncDispose]());

                // run the spaces' instances, their WebSockets open through the runtime, and load trusted servers through the Bun processes' builds
                const { runtime, processes } = Computer.#startRuntime(
                    options,
                    origin,
                    {
                        packages: builds,
                        program,
                    },
                    () => machine,
                );
                stack.defer(() => runtime.close());
                // authenticate the owner, local clients and peers
                const authenticator = new Authenticator(
                    machineId,
                    state.device,
                    {
                        verify: (request, audience, partition, resource) =>
                            machine.verify(request, audience, partition, resource),
                        requirePeerActive: (caller, signal) =>
                            machine.requirePeerActive(caller, signal),
                        space: (id) => machine.space(id),
                    },
                    options.environment,
                );

                // open and serve the spaces while enrolled
                const machine: Machine = stack.use(
                    await Machine.open({
                        id: machineId,
                        environment: options.environment,
                        identity,
                        keyring,
                        database,
                        data: join(options.directory, "spaces"),
                        databases: options.databases ?? "files",
                        ...(options.bucket === undefined ? {} : { bucket: options.bucket }),
                        ...(options.templates === undefined
                            ? {}
                            : { templates: options.templates }),
                        mail: options.mail,
                        enrollment: (view) =>
                            Computer.#enrollment(
                                view ?? state.device.database.snapshot(),
                                machineId,
                            ),
                        partition: () => routed.partition(),
                        describe: async () =>
                            Computer.#describe(
                                options,
                                state.device,
                                await Computer.#enrollment(
                                    state.device.database.snapshot(),
                                    machineId,
                                ),
                            ),
                        builds,
                        types: Machine.typeCache(options.environment.telemetry),
                        publishers: options.publishers,
                        roles: options.roles ?? ["host", "runner"],
                        isEnforcingEntitlements: options.entitlements === "enforce",
                        // serve accounts' hostnames on a managed machine, which their DNS points at
                        isServingHostnames: options.enrollment?.kind === "managed",
                        isPublicOnly: options.isPublicOnly,
                        // keep the memory of its spaces and its region's relay in this process
                        memory: () => ({
                            open: (tables) =>
                                connectBunSqlite(":memory:", tables, {
                                    environment: options.environment,
                                    ...(options.templates === undefined
                                        ? {}
                                        : { images: options.templates }),
                                }),
                        }),
                        domain: options.domain,
                        runtime,
                        instances: async (instanceId, path, request) => {
                            // hand a partition's socket event to its servers, and an installation's to its runtime
                            const partition = partitions.get(instanceId);
                            const delivered = new Request(`http://instance${path}`, request);
                            if (partition === undefined) {
                                return runtime.deliver(
                                    schema.identifier("instance").parse(instanceId),
                                    path,
                                    delivered,
                                );
                            }
                            await partition.sockets.receive(delivered, partition.instance.sockets);

                            return new Response(null, { status: 204 });
                        },
                        import: (image, subpath) => processes.import(image, subpath),
                        distribution: releases,
                        endpoint,
                        destack: shipped.package.version,
                        ...(options.relay === undefined
                            ? {}
                            : {
                                  tunnel: {
                                      ...(options.relay.kind === "url"
                                          ? { url: options.relay.url }
                                          : {}),
                                      fetch: async (request: Request) =>
                                          (await started.promise).relay(request),
                                      changed: (status: TunnelStatus) => {
                                          recorded = recorded
                                              .then(async () => {
                                                  const { objects } = await started.promise;
                                                  await ComputerServer.link(
                                                      objects,
                                                      machineId,
                                                      status,
                                                  );
                                              })
                                              .catch((error: unknown) =>
                                                  Computer.capture(
                                                      options.environment.telemetry,
                                                      "computer.failed",
                                                      error,
                                                  ),
                                              );
                                      },
                                  },
                              }),
                        authenticate: (request, audience, partition, resource) =>
                            authenticator.authenticate(request, audience, partition, resource),
                        authorizeSpace: (served) => authenticator.authorizeSpace(served),
                    }),
                );

                // build on this machine, in its spaces' repository trees
                const builder = new Builder(machine, compilers, options.environment);

                // run placed jobs (including build compiles) when this machine serves the runner role
                const jobs: Readonly<Record<string, JobHandler>> = machine.isRunner
                    ? {
                          [buildCompile.name]: (input, context) =>
                              builder.build(buildCompile.input.parse(input).build, context),
                          ...options.jobs,
                      }
                    : {};
                const runner = new MachineRunner(
                    machine,
                    jobs,
                    { builder, environment: options.environment },
                    join(options.directory, "runs"),
                );

                // clear the step directories an earlier process left
                await options.environment.files.remove(join(options.directory, "runs"), {
                    recursive: true,
                    force: true,
                });

                // serve this machine's objects and origins through the gateway
                const routed = await Computer.#startServers(stack, options, partitions, {
                    ...state,
                    machine,
                    runner,
                    compilers,
                    authenticator,
                    events,
                    packages: builds,
                });

                // announce what the machine runs again each time the device's distribution changes, until closed
                const announcing = new AbortController();
                const distributed = distribution.table[TABLE].sqlName;
                const { device } = state;
                const announced = device.database.log
                    .waitUntil(
                        async (committed) => {
                            if (committed.has(distributed) && (await machine.isEnrolled())) {
                                await machine.announce(announcing.signal);
                            }

                            return false;
                        },
                        announcing.signal,
                        { generation: device.database.state.commits.generation },
                    )
                    .catch((error: unknown) => {
                        // capture failures
                        if (error !== announcing.signal.reason) {
                            Computer.capture(
                                options.environment.telemetry,
                                "machine.failed",
                                error,
                            );
                        }
                    });
                stack.defer(async () => {
                    announcing.abort();
                    await announced;
                });

                // own the lazy headless browser and warm scenario servers, disposed on shutdown
                const browser = stack.use(new Browser(options.environment));
                const scenarios = stack.use(
                    new ScenarioPool(builds, compilers, options.environment),
                );

                // close the connections of the forwarded commands
                stack.use(options.command);

                // copy up retained builds from the lower layer in the background
                if (builds.layer.lower !== undefined) {
                    const copying = Computer.#copyUpLower(builds, options.environment.telemetry);
                    stack.defer(() => copying);
                }

                // take the composed computer, and let the tunnel's held requests through
                const composed = new Computer(
                    {
                        ...state,
                        ...routed,
                        machine,
                        authenticator,
                        events,
                        compilers,
                        browser,
                        scenarios,
                        packages: builds,
                        runtime,
                        sockets: machine.sockets,
                        ...(options.command === undefined ? {} : { command: options.command }),
                    },
                    stack.move(),
                );
                started.resolve(composed);

                return composed;
            },
        );
    }

    /** Erase a machine's state, refusing while it runs. */
    static erase(
        directory: string,
        keychain: (service: string) => Keychain,
        environment: Environment<"files" | "server">,
        remove?: (path: string) => Promise<void>,
    ): Promise<void> {
        // erase the computer's state in its span
        return TelemetryScope.of(MACHINE_PACKAGE, environment.telemetry).span(
            "destack.computer.erase",
            {},
            async () => {
                // erase nothing before a first start
                const { files } = environment;
                if (!(await files.exists(directory))) {
                    return;
                }

                // forget the logins' sessions and client keys and the machine's keys while the directory is locked
                {
                    await using lock = await files.tryLock(join(directory, LOCK_FILE), "exclusive");
                    if (lock === undefined) {
                        throw MachineError.of(
                            "MACHINE_BLOCKED",
                            "cannot erase the Destack machine: running, so stop it first",
                        );
                    }
                    await ComputerDevice.forget(
                        directory,
                        keychain,
                        [MACHINE_KEYS, ROOT_KEYS],
                        environment,
                    );
                }

                // remove the directory
                if (remove === undefined) {
                    await files.remove(directory, { recursive: true, force: true });
                } else {
                    await remove(directory);
                }
            },
        );
    }

    /** Open the machine's database, its device's database and the people's sessions. */
    static async #openState(stack: AsyncDisposableStack, options: ComputerOptions) {
        // open this computer's device, its local objects beside its logins, settings and sign-ins
        const device = await ComputerDevice.create(
            {
                home: options.directory,
                environment: options.environment,
                universe: options.universe,
                ...(options.templates === undefined ? {} : { templates: options.templates }),
            },
            {
                ...options.localObjects,
                login,
                deviceSetting,
                discovery,
                signIn: signInHandler.object,
            },
            options.keychain,
        );
        stack.use(device);

        // open the machine's database
        const database: SqliteDatabase = await connectBunSqlite(
            join(options.directory, MACHINE_FILE),
            Computer.database,
            {
                environment: options.environment,
                ...(options.templates === undefined ? {} : { images: options.templates }),
            },
        );
        stack.defer(() => database.close());

        // take the machine the database belongs to, else a new one
        const scope = await database.log.scopeMaybe();
        const machineId =
            options.machineId ??
            (scope === undefined ? undefined : MACHINE_IDENTIFIER.parse(scope)) ??
            Identifier.create("machine", options.environment);

        // refuse a device whose copy of the computer is another machine's
        const [copy] = await device.database
            .select({ id: computer.table.machineId })
            .from(computer.table);
        if (copy !== undefined && copy.id !== machineId) {
            throw MachineError.of(
                "CONFIGURATION_BROKEN",
                `cannot start the machine: the device records '${copy.id}', but its database belongs to '${machineId}'`,
            );
        }

        // migrate the machine's database in the machine's scope
        await database.migrate(Computer.database.tables, { scope: machineId });

        return { machineId, database, device };
    }

    /** Describe the computer as its machine reports it: system, start, update and host. */
    static async #describe(
        options: Pick<ComputerOptions, "process" | "environment">,
        device: ComputerDevice,
        enrollment: MachineEnrollment | undefined,
    ): ReturnType<MachineOptions["describe"]> {
        // read the device's distribution, absent for a development build
        const [row] = await device.database.select().from(distribution.table);
        const update =
            row === undefined
                ? null
                : { installed: row.installed, staged: row.staged ?? null, status: row.status };

        // report the host's system, release and architecture, none for a managed machine
        const { host } = options.environment;

        return {
            osVersion: host.version,
            update,
            host:
                enrollment?.kind === "managed"
                    ? null
                    : {
                          platform: ComputerServer.platform(host.os),
                          architecture: host.architecture,
                      },
        };
    }

    /** Read the enrollment the computer's record states, declared or approved. */
    static async #enrollment(
        view: Pick<Snapshot, "read">,
        machineId: Identifier<"machine">,
    ): Promise<MachineEnrollment | undefined> {
        const row = await view
            .read(computer.table)
            .findFirst({ where: { machine: { id: machineId } } });

        return row?.enrollment ?? undefined;
    }

    /** Open the call events of a database, their segments in its blobs. */
    static #openEvents(blobs: BlobStore, keyring: Keyring, environment: Environment): EventStore {
        const kinds: readonly EventKind[] = [call.eventKind()];
        const { database } = blobs;

        return new EventStore({
            blobs,
            environment,
            kinds,
            personal: new DatabasePersonalKeyring(database, keyring, environment),
        });
    }

    /** Take the dependency trees a computer's builds own below its directory. */
    static ownedTrees(directory: string): LocalBuildStoreOptions["trees"] {
        return LocalBuildStore.ownedTrees(join(directory, BUILDS_DIRECTORY));
    }

    /** Open the machine's builds: blobs below its directory, bundled builds read in place. */
    static async #openBuilds(
        options: Pick<ComputerOptions, "directory" | "environment" | "layer" | "trees">,
        database: SqliteDatabase,
    ): Promise<LocalBuildStore> {
        // store the blobs in a directory, indexed in the machine's database, layered over the bundled builds
        const { environment } = options;
        const directory = join(options.directory, BUILDS_DIRECTORY);

        // sync each write, since the blobs hold the machine's call segments too
        const storage = await LocalBlobStorage.open(join(directory, "files"), environment, {
            synchronous: "full",
        });
        const blobs = new BlobStore({ storage, database, environment });
        const packages = await LocalBuildStore.of({
            blobs,
            directory,
            environment,
            layer: options.layer,
            trees: options.trees,
        });

        return packages;
    }

    /** Start the instances' runtime, unless replaced, and the Bun processes loading builds. */
    static #startRuntime(
        options: ComputerOptions,
        origin: string,
        builds: {
            readonly packages: LocalBuildStore;
            readonly program: Program;
        },
        machine: () => Machine,
    ): {
        readonly runtime: Runtime & { readonly close: () => Promise<void> };
        readonly processes: ProcessRuntime;
    } {
        // run each space's instances calling out through the egress of its space on this machine
        const identity = async (scope: Identifier<"space">) =>
            (await machine().space(scope)).identity();
        const egress = (scope: Identifier<"space">) =>
            `${SpaceMount.url(origin, scope)}${Egress.path}`;
        const processes = Computer.#startProcesses(
            options,
            origin,
            builds,
            egress,
            identity,
            machine,
        );

        // run them in the given runtime, else in the Bun processes
        const runtime = options.runtime?.(egress, identity, builds.packages) ?? processes;

        return { runtime, processes };
    }

    /** Start the runtime running each instance as a Bun process of its own. */
    static #startProcesses(
        options: ComputerOptions,
        origin: string,
        {
            packages,
            program,
        }: {
            readonly packages: LocalBuildStore;
            readonly program: Program;
        },
        egress: (scope: Identifier<"space">) => string,
        identity: (scope: Identifier<"space">) => Promise<Deriver>,
        machine: () => Machine,
    ): ProcessRuntime {
        return new ProcessRuntime({
            program,
            environment: options.environment,
            isolation: options.isolation,
            isPublicOnly: options.isPublicOnly,
            ...(options.sandboxLimits === undefined
                ? {}
                : { sandboxLimits: options.sandboxLimits }),
            identity,
            directory: join(options.directory, "workers"),
            packages,
            egress,
            ...(options.modules === undefined ? {} : { modules: options.modules }),
            // serve an installation below this machine's origin, where its space runs
            url: async (scope, installationId) =>
                InstallationMount.url(origin, scope, installationId),
            // name the universe the machine is enrolled in
            universe: async () => (await machine().universe()).origin,
            // batch each installation's telemetry as the machine's own variables set
            workloadTelemetry: { delay: OtlpExporter.delay(options.environment.process.variables) },
            output: (running, line) => {
                // write the line to the machine's own log, as it writes its own records
                options.environment.process.stderr.writeSync(`${line}\n`);

                // forward the line as a log record of the instance to its space's receivers
                const now = BigInt(options.environment.clock.now());
                const record = {
                    timeUnixNano: String(now * NANOSECONDS_PER_MILLISECOND),
                    eventName: OUTPUT_EVENT,
                    severityNumber: SeverityNumber.WARN,
                    body: { stringValue: line },
                    attributes: [{ key: "log.iostream", value: { stringValue: "stderr" } }],
                };
                const scope = { name: MACHINE_PACKAGE.name, version: MACHINE_PACKAGE.version };
                const exported = {
                    resourceLogs: [{ scopeLogs: [{ scope, logRecords: [record] }] }],
                };
                // skip runtime output forwarding once the machine drains or stops
                const currentMachine = machine();
                if (currentMachine.health.status !== "up") {
                    return;
                }
                currentMachine
                    .space(running.scope)
                    .then((space) => space.telemetry(running, "logs", exported))
                    .catch((error: unknown) => {
                        // skip a refusal of a machine that drained meanwhile
                        if (
                            currentMachine.health.status !== "up" &&
                            ObjectError.is(error, "SERVER_UNAVAILABLE")
                        ) {
                            return;
                        }

                        // report any other failure
                        Computer.capture(
                            options.environment.telemetry,
                            "runtime.output.failed",
                            error,
                        );
                    });
            },
        });
    }

    /** Serve the device's partition always and the machine's while enrolled. */
    static async #startServers(
        stack: AsyncDisposableStack,
        options: ComputerOptions,
        partitions: Map<string, ComputerPartition>,
        opened: Pick<Computer, "machine" | "device" | "authenticator" | "events" | "compilers"> & {
            readonly runner: MachineRunner;
            readonly packages: LocalBuildStore;
        },
    ): Promise<
        Pick<Computer, "objects" | "instance"> & {
            readonly services: (
                partition: string | undefined,
                packageId: string,
            ) => Pick<Server, "fetch"> | undefined;
            readonly partition: () => Promise<AsyncDisposable>;
            readonly partitionObjects: () => ObjectStore | undefined;
        }
    > {
        // serve the device's calls beside its local objects
        const { machine, device } = opened;
        const { environment } = options;
        const deviceBlobs = new BlobStore({
            storage: await LocalBlobStorage.open(
                join(options.directory, DEVICE_BLOBS_DIRECTORY),
                environment,
                {
                    synchronous: "full",
                },
            ),
            database: device.database,
            environment,
        });
        const deviceEvents = Computer.#openEvents(deviceBlobs, machine.keyring, environment);

        // create the machine package's server, handing each partition's store back as it starts
        const deviceStarted = Promise.withResolvers<ObjectStore>();
        let machineStarted: ObjectStore | undefined;
        const server = Computer.#server(options, opened, deviceEvents, {
            device: (store) => deviceStarted.resolve(store),
            machine: (store) => {
                machineStarted = store;
            },
        });

        // serve the device's partition from the start
        const devicePartition = await Computer.#startWorkload(
            deviceWorkload,
            options,
            server,
            opened.authenticator,
        );
        const { instance } = devicePartition;
        partitions.set(device.id, devicePartition);
        const objects = await deviceStarted.promise;
        stack.defer(async () => {
            // release its sockets at the machine's host, their clients resuming, then close it
            partitions.delete(device.id);
            machine.sockets.release(device.id);
            await instance.close();
        });

        // serve the machine's partition while it serves, its instance replaced at each start
        let partitioned: WorkloadInstance | undefined;
        const partition = async (): Promise<AsyncDisposable> => {
            // start it, routing its requests and socket events to it
            const started = await Computer.#startWorkload(
                machineWorkload,
                options,
                server,
                opened.authenticator,
            );
            partitioned = started.instance;
            partitions.set(machine.id, started);

            return {
                [Symbol.asyncDispose]: async () => {
                    // stop routing to it, release its sockets at the machine's host, then close it
                    partitioned = undefined;
                    machineStarted = undefined;
                    partitions.delete(machine.id);
                    machine.sockets.release(machine.id);
                    await started.instance.close();
                },
            };
        };

        // route each partition's requests to its store
        const services = Computer.#servicesOf((partitionId) => {
            // route the device's partition, the default, to its store
            if (partitionId === undefined || partitionId === device.id) {
                return instance;
            }
            // route the machine's partition to its store once enrolled
            else if (partitionId === machine.id && partitioned !== undefined) {
                return partitioned;
            }
            // ask to wait while the machine starts, which opens its partition once it reads its enrollment
            else if (partitionId === machine.id && machine.health.status === "starting") {
                throw MachineError.of(
                    "PARTITION_UNAVAILABLE",
                    `partition '${partitionId}' is unavailable: its machine starts`,
                    { retryAfter: STARTING_RETRY_MILLISECONDS },
                );
            }
            // refuse the machine's partition before it enrolls
            else if (partitionId === machine.id) {
                throw MachineError.unenrolled("storing checkouts");
            }

            return undefined;
        });

        return { objects, instance, services, partition, partitionObjects: () => machineStarted };
    }

    /** Create the machine package's server over this machine's state, handing each store back. */
    static #server(
        options: ComputerOptions,
        opened: Pick<Computer, "machine" | "device" | "events" | "compilers"> & {
            readonly runner: MachineRunner;
        },
        deviceEvents: EventStore,
        receive: ComputerServer["receive"],
    ): ComputerServer {
        const { machine, device } = opened;

        return new ComputerServer({
            device,
            callKey: () => Computer.#callKey(machine),
            session: (loginId) => device.session(loginId, (request) => machine.send(request)),
            machine,
            runner: opened.runner,
            shutdown: () => options.shutdown(),
            build: {
                compilers: opened.compilers,
                host: options.environment,
                configure: options.configure,
            },
            events: opened.events,
            deviceEvents,
            localObjects: [...Object.values(options.localObjects), signInHandler.object],
            process: options.process,
            platform: options.environment.host,
            enrollment: options.enrollment,
            distribution: options.distribution,
            receive,
        });
    }

    /** Derive the key this machine fingerprints sensitive request inputs under. */
    static #callKey(machine: Machine): Promise<CryptoKey> {
        return CallKey.of(machine.keyring, machine.environment.crypto);
    }

    /** Start one of the computer's partitions, its sockets kept at the machine's host. */
    static async #startWorkload(
        workload: typeof deviceWorkload,
        options: ComputerOptions,
        server: ComputerServer,
        authenticator: Authenticator,
    ): Promise<ComputerPartition> {
        // keep the partition's sockets at the machine's host under the partition, sending through it in this process
        const { machine, device } = server;
        const id = workload === deviceWorkload ? device.id : machine.id;
        const sockets = machine.sockets.instance(id);

        // start it
        const instance = await WorkloadInstance.start(workload, {
            environment: options.environment,
            sockets,
            resources: new ResourceContext().bind(computerServer, server),
            callKey: () => Computer.#callKey(machine),
            serverOptions: (handle) => ({
                environment: options.environment,
                scope: workload === deviceWorkload ? device.id : machine.id,
                drainTimeout: DRAIN_TIMEOUT_MILLISECONDS,
                authenticate: (request) =>
                    workload === deviceWorkload
                        ? authenticator.authenticateDevice(request, handle.id)
                        : authenticator.authenticate(request, handle.id, machine.id),
                authorizeMachine: (hosted) => authenticator.authorizeMachine(hosted),
            }),
        });

        return { instance, sockets };
    }

    /** Find the services of the partition a request addresses, each partition's in its store. */
    static #servicesOf(
        instanceOf: (partition: string | undefined) => WorkloadInstance | undefined,
    ): (partition: string | undefined, packageId: string) => Pick<Server, "fetch"> | undefined {
        return (partition, packageId) => {
            const instance = instanceOf(partition);
            const handle = instance?.packages.find((each) => each.id === packageId);

            return instance === undefined || handle === undefined
                ? undefined
                : Computer.#serving(instance, handle);
        };
    }

    /** Read the store of the machine's own partition, refusing before the machine serves it. */
    machineObjects(): ObjectStore {
        const store = this.#partitionObjects();
        if (store === undefined) {
            throw MachineError.unenrolled("serving the machine's partition");
        }

        return store;
    }

    /** Open the layer a distribution declares over its toolchain, else an empty one. */
    static async #layer(
        directory: string,
        manifest: DistributionManifest,
        toolchain: () => Promise<Toolchain>,
        environment: Environment<"files">,
        previous?: DistributionHost,
    ): Promise<BuildLayer> {
        const upper = manifest.isLayered
            ? await BuildLayer.open(join(directory, DISTRIBUTION_LAYER), environment, toolchain)
            : BuildLayer.empty(environment.telemetry);
        const lower =
            previous === undefined
                ? undefined
                : await Computer.#previousLayer(previous, environment);

        return lower === undefined ? upper : upper.over(lower);
    }

    /** Open the previous installed release's layer with its toolchain, absent when missing. */
    static async #previousLayer(
        installed: DistributionHost,
        environment: Environment<"files">,
    ): Promise<BuildLayer | undefined> {
        try {
            const resources = await installed.distribution.previousResources();
            if (resources === undefined) {
                return undefined;
            }
            const layer = join(resources, DISTRIBUTION_LAYER);
            if (!(await environment.files.exists(layer))) {
                return undefined;
            }
            const opened = new Once<Toolchain>();
            const toolchain = () => opened.get(() => installed.distribution.toolchain(resources));

            return await BuildLayer.open(layer, environment, toolchain);
        } catch (error) {
            // log and continue without a lower layer if the previous release cannot be opened
            Computer.capture(environment.telemetry, "build.lower_layer.failed", error);

            return undefined;
        }
    }

    /** Copy up builds retained by spaces from the previous layer without failing startup. */
    static async #copyUpLower(
        builds: LocalBuildStore,
        telemetry: Environment["telemetry"],
    ): Promise<void> {
        try {
            await builds.copyUpLower();
        } catch (error) {
            // log failures such as full disk while the lower layer continues serving
            Computer.capture(telemetry, "build.copy_up.failed", error);
        }
    }

    /** Read the machine's configuration from its release channel and environment. */
    static configure(host: Environment<"process" | "host">): Pick<
        ComputerOptions,
        | "directory"
        | "universe"
        | "port"
        | "endpoint"
        | "databases"
        | "roles"
        | "relay"
        | "isPublicOnly"
        | "mail"
        | "publishers"
        | "entitlements"
        | "domain"
    > & {
        /** The directory of the distribution the computer ships: its manifest and its layer. */
        readonly resources: string;
    } {
        // take the universe the environment names, else the universe's
        const environment = host.process.variables;
        const home = MachineHome.current(host);
        const { universe } = home;
        if (!URL.canParse(universe)) {
            throw MachineError.of(
                "CONFIGURATION_BROKEN",
                `DESTACK_UNIVERSE_ORIGIN is not a URL: '${universe}'`,
            );
        }

        // require a nonzero port
        const configured = environment["DESTACK_PORT"];
        const port = configured === undefined ? MACHINE_PORT : Number(configured);
        if (!/^\d+$/u.test(configured ?? String(MACHINE_PORT)) || port < 1 || port > 65535) {
            throw MachineError.of(
                "CONFIGURATION_BROKEN",
                `DESTACK_PORT is not a port: '${configured}'`,
            );
        }

        // read optional public endpoint and database URL for self-hosted servers
        const endpoint = environment["DESTACK_ENDPOINT"];
        if (endpoint !== undefined && !URL.canParse(endpoint)) {
            throw MachineError.of(
                "CONFIGURATION_BROKEN",
                `DESTACK_ENDPOINT is not a URL: '${endpoint}'`,
            );
        }
        const databaseUrl = environment["DESTACK_DATABASE_URL"];
        if (databaseUrl !== undefined && !URL.canParse(databaseUrl)) {
            throw MachineError.of(
                "CONFIGURATION_BROKEN",
                `DESTACK_DATABASE_URL is not a URL: '${databaseUrl}'`,
            );
        }
        const databases: ComputerOptions["databases"] =
            databaseUrl === undefined ? "files" : new URL(databaseUrl);

        // parse optional comma-separated roles, refusing unknown or empty values
        const roles = Computer.#parseRoles(environment["DESTACK_ROLES"]);

        // open a tunnel to the relay at a URL, else to the account region's unless a public endpoint is set
        const url = environment["DESTACK_RELAY"];
        if (url !== undefined && !URL.canParse(url)) {
            throw MachineError.of("CONFIGURATION_BROKEN", `DESTACK_RELAY is not a URL: '${url}'`);
        }
        const relay: ComputerOptions["relay"] =
            url !== undefined
                ? { kind: "url", url }
                : endpoint === undefined
                  ? { kind: "region" }
                  : undefined;

        // ship the distribution the environment names, else the one in a release's resources
        const { executable, runtime } = host.process;
        const standalone = runtime.isStandalone ? Install.resources(executable) : undefined;
        const resources = environment["DESTACK_DISTRIBUTION"] ?? standalone;
        if (resources === undefined) {
            throw MachineError.of(
                "CONFIGURATION_BROKEN",
                "DESTACK_DISTRIBUTION is not set outside a release",
            );
        }

        return {
            directory: home.directory,
            universe,
            port,
            databases,
            isPublicOnly: false,
            mail: mailConnector(
                "print",
                new PrintTransport((text) => host.process.stdout.write(text)),
            ),
            publishers: [],
            entitlements: "ignore",
            domain: LOOPBACK_DOMAIN,
            ...(endpoint === undefined ? {} : { endpoint }),
            ...(roles === undefined ? {} : { roles }),
            ...(relay === undefined ? {} : { relay }),
            resources,
        };
    }

    /** Parse comma-separated machine roles from the environment, refusing empty or unknown ones. */
    static #parseRoles(configured: string | undefined): readonly MachineRole[] | undefined {
        if (configured === undefined) {
            return undefined;
        }

        // split and require at least one role
        const entries = configured
            .split(",")
            .map((entry) => entry.trim())
            .filter((entry) => entry.length > 0);
        if (entries.length === 0) {
            throw MachineError.of(
                "CONFIGURATION_BROKEN",
                `DESTACK_ROLES is empty: '${configured}'`,
            );
        }

        // validate each role and deduplicate
        const parsed = entries.map((entry) => {
            const role = MachineRole.safeParse(entry);
            if (!role.success) {
                throw MachineError.of(
                    "CONFIGURATION_BROKEN",
                    `DESTACK_ROLES has an invalid role: '${entry}'`,
                );
            }

            return role.data;
        });

        return [...new Set(parsed)];
    }

    /** Choose where the machine stores its keys: the keychain, else files. */
    static keychainStore(
        directory: string,
        universe: string,
        environment: Pick<ComputerOptions["environment"], "host" | "process">,
    ): KeychainStore {
        // store the keys of a universe on this computer in files, as its machine changes every build
        const isLocal = HostAddress.isLoopbackName(new URL(universe).hostname);

        // store the keys in files on a Linux computer without a session bus, such as a server
        const isHeadless =
            environment.host.os === "linux" &&
            environment.process.variables["DBUS_SESSION_BUS_ADDRESS"] === undefined;

        return isLocal || isHeadless
            ? { kind: "file", directory: join(directory, KEYCHAIN_DIRECTORY) }
            : { kind: "system" };
    }

    /** Start a computer that stores and delivers the telemetry of its process until the cleanup. */
    static async launch(
        base: ComputerOptions["environment"],
        cleanup: AsyncDisposableStack,
        compose: (
            environment: ComputerOptions["environment"],
        ) => Promise<Omit<ComputerOptions, "environment">>,
    ): Promise<Computer> {
        // record the telemetry of the process from its start
        let running: Computer | undefined;
        const telemetry = await Computer.#startTelemetry(base, () => running);
        cleanup.defer(() => telemetry.shutdown());

        // start it, stopping before its telemetry
        const environment = Environment.instrument(base, telemetry);
        const started = await Computer.start({ ...(await compose(environment)), environment });
        running = started;
        cleanup.use(started);

        // deliver the stored telemetry until the machine stops
        const stopping = new AbortController();
        const delivering = started.deliver(stopping.signal);
        cleanup.defer(() => delivering);
        cleanup.defer(() => {
            running = undefined;
            stopping.abort();
        });
        cleanup.defer(() => telemetry.flush());

        return started;
    }

    /** Serve this computer until shutdown, with its device's local objects. */
    static async run(
        bundle: Pick<
            ComputerOptions,
            "localObjects" | "configure" | "command" | "bucket" | "keyring"
        >,
        base: ComputerOptions["environment"],
        configuration: ReturnType<typeof Computer.configure> & {
            /** Interface to listen on, `127.0.0.1` by default. */
            readonly hostname?: string;
            /** Optional loopback plain HTTP port for probes, local clients and workload egress. */
            readonly probePort?: number;
            /** Optional cgroups v2 resource ceiling for Linux sandboxes. */
            readonly sandboxLimits?: SandboxLimits;
            /** Optional TLS certificate, key and client CA for HTTPS/mTLS termination. */
            readonly tls?: ServerTls;
            /** Optional managed regional machine identity, enrollment and signing key. */
            readonly machine?: {
                /** The machine's identifier declared by the universe. */
                readonly id: Identifier<"machine">;
                /** The machine's enrollment record. */
                readonly enrollment: MachineEnrollment;
                /** The machine's private signing key saved into the keychain before start. */
                readonly key: string;
            };
            /** Optional hook called once the listener is ready, returning a stop callback. */
            readonly onReady?: (computer: Computer) => (() => void) | void;
            /** The signal that stops the machine, beside the system's. */
            readonly signal?: AbortSignal;
        } = Computer.configure(base),
    ): Promise<void> {
        // take the directory exclusively, so clients find no machine until this one publishes
        const { port } = configuration;
        const { files } = base;
        const machineProcess = new MachineProcess(configuration.directory, base);
        await using cleanup = new AsyncDisposableStack();
        await machineProcess.claim(cleanup);
        const directory = await files.realPath(configuration.directory);

        // stop on the machine's own shutdown or the configuration's signal
        const stopping = new AbortController();
        const signals = configuration.signal === undefined ? [] : [configuration.signal];
        const signal = AbortSignal.any([stopping.signal, ...signals]);

        // start it on the plain HTTP loopback port for internal callers
        const originPort = configuration.probePort ?? port;
        const started = await Computer.launch(base, cleanup, async (environment) => {
            // choose the keys' store, and log it
            const store = Computer.keychainStore(directory, configuration.universe, environment);
            TelemetryScope.of(MACHINE_PACKAGE, environment.telemetry).log.info(
                "destack.keychain.chosen",
                { "destack.keychain.store": store.kind },
            );
            const keychain = (service: string) =>
                new BunKeychain(service, environment.files, store);
            if (configuration.machine !== undefined) {
                const { id, key } = configuration.machine;
                await keychain(MACHINE_KEYS).save(id, key);
            }

            // compose the machine with this channel's distribution and its toolchain
            const { isStandalone } = environment.process.runtime;
            const installed = MachineHome.current(environment).distribution(environment);
            const opened = new Once<Toolchain>();
            const toolchain = () => opened.get(() => installed.distribution.toolchain());
            const { resources } = configuration;
            const manifest = await BunDistribution.read(resources, environment.files);

            return {
                isolation: "sandbox",
                isPublicOnly: configuration.isPublicOnly,
                ...(configuration.sandboxLimits === undefined
                    ? {}
                    : { sandboxLimits: configuration.sandboxLimits }),
                mail: configuration.mail,
                publishers: configuration.publishers,
                entitlements: configuration.entitlements,
                domain: configuration.domain,
                directory,
                universe: configuration.universe,
                port: originPort,
                ...(configuration.machine === undefined
                    ? {}
                    : {
                          machineId: configuration.machine.id,
                          enrollment: configuration.machine.enrollment,
                      }),
                ...(configuration.endpoint === undefined
                    ? {}
                    : { endpoint: configuration.endpoint }),
                ...(configuration.databases === undefined
                    ? {}
                    : { databases: configuration.databases }),
                ...(configuration.roles === undefined ? {} : { roles: configuration.roles }),
                ...(configuration.relay === undefined ? {} : { relay: configuration.relay }),
                ...bundle,
                manifest,
                layer: await Computer.#layer(
                    resources,
                    manifest,
                    toolchain,
                    environment,
                    isStandalone ? installed : undefined,
                ),
                trees: Computer.ownedTrees(directory),
                keychain,
                process: {
                    version: MACHINE_PACKAGE.version,
                    pid: environment.process.id,
                    startedAt: environment.clock.now(),
                },
                ...(isStandalone && configuration.machine === undefined
                    ? { distribution: installed }
                    : {}),
                toolchain,
                shutdown: () => stopping.abort(),
            };
        });
        const { scope, environment } = started.machine;

        // publish the endpoint once the listener opens
        await serveProcess({
            endpoints: [
                {
                    hostname: configuration.hostname ?? "127.0.0.1",
                    port,
                    fetch: (request) => started.fetch(request),
                    sockets: started.sockets,
                    ...(configuration.tls === undefined ? {} : { tls: configuration.tls }),
                },
                ...(configuration.probePort === undefined
                    ? []
                    : [
                          {
                              hostname: "127.0.0.1",
                              port: configuration.probePort,
                              // refuse telemetry without a workload's token
                              fetch: (request: Request) =>
                                  new URL(request.url).pathname.startsWith(
                                      `${OriginPath.telemetry}/`,
                                  )
                                      ? new Response(null, { status: 404 })
                                      : started.fetch(request),
                              sockets: started.sockets,
                              isDirect: true,
                          },
                      ]),
            ],
            environment,
            signal,
            shutdown: () => stopping.abort(),
            close: async () => {
                // note the stop while the machine's telemetry still runs, then close everything
                scope.log.info("destack.machine.stopped");
                await cleanup.disposeAsync();
            },
            ready: async ([address, loopback]) => {
                // require the plain HTTP loopback listener's address
                const local = loopback ?? address;
                if (local === undefined) {
                    throw MachineError.of(
                        "LISTENER_BROKEN",
                        "the machine does not listen on any address",
                    );
                }

                // publish it to local clients
                const listening = Number(local.port);
                await machineProcess.publish(cleanup, {
                    format: ENDPOINT_FORMAT.tag,
                    port: listening,
                    token: started.authenticator.token,
                    machine: started.machine.id,
                    device: started.device.id,
                });
                const stopReady = configuration.onReady?.(started);
                if (stopReady !== undefined) {
                    cleanup.defer(stopReady);
                }
                scope.log.info("destack.machine.started", {
                    "process.pid": base.process.id,
                    "server.port": Number(address?.port ?? listening),
                });
            },
        });
    }

    /** Serve one of a workload instance's packages through the gateway. */
    static #serving(instance: WorkloadInstance, handle: Package): Pick<Server, "fetch"> {
        return { fetch: (request, caller) => instance.fetch(handle, request, caller) };
    }

    /** Route a request on this machine's listener. */
    async fetch(request: Request): Promise<Response> {
        // find the machine's own service a loopback request asks for
        const url = new URL(request.url);
        const isLoopback = url.hostname === "127.0.0.1";
        const isMounted = isLoopback && PackageMount.parse(url.pathname) !== undefined;
        const isOwn = isMounted && !(await this.machine.isSpaceRequest(request));
        const own = isOwn
            ? await this.#own(request).then(
                  (found) => ({ found }),
                  (error: unknown) => ({ error }),
              )
            : undefined;

        // serve loopback CLI requests to the computer's owner
        if (isLoopback && request.method === "POST" && url.pathname === "/__cli") {
            if (request.headers.get("authorization") !== `Bearer ${this.authenticator.token}`) {
                return new Response(null, { status: 401 });
            }
            if (this.#command === undefined) {
                return new Response(null, { status: 404 });
            }

            return await this.#command.fetch(request, this.device);
        }
        // serve local development browser and scenario endpoints to the computer's owner
        else if (isLoopback && url.pathname.startsWith("/__dev/")) {
            return await this.#serveDev(request, url);
        }
        // forward the telemetry of a process on this computer into the owner's home, as the machine's own
        else if (isLoopback && url.pathname.startsWith(`${OriginPath.telemetry}/`)) {
            return this.machine.observe(request);
        }
        // refuse a service of a partition this machine does not serve yet
        else if (own !== undefined && "error" in own) {
            return CallError.response(own.error, this.machine.environment.telemetry);
        }
        // serve one of the machine's own services
        else if (own?.found !== undefined) {
            return own.found.server.fetch(own.found.request);
        }
        // serve a name at any host but the machine's own: loopback, its endpoint and its loopback origins
        else if (!Computer.#isOwnHost(url.hostname, this.machine.endpoint)) {
            return this.machine.serveHost(request);
        }

        // serve a peer at the machine's endpoint, else hand the request to the spaces
        const isEndpoint = url.hostname === new URL(this.machine.endpoint).hostname;

        return isEndpoint ? await this.#servePeer(request) : await this.machine.serve(request);
    }

    /** Report whether a host is the computer's own: loopback, its endpoint, or its origins. */
    static #isOwnHost(hostname: string, endpoint: string): boolean {
        // take loopback, the endpoint, and the space and S3 origins below the loopback domain
        const isLoopback = hostname === LOOPBACK_DOMAIN || HostAddress.isLoopback(hostname);
        const isEndpoint = hostname === new URL(endpoint).hostname;
        const isSpace = SpaceOrigin.read(hostname, LOOPBACK_DOMAIN) !== undefined;
        const isBucket = S3Origin.parse(hostname, LOOPBACK_DOMAIN) !== undefined;

        return isLoopback || isEndpoint || isSpace || isBucket;
    }

    /** Serve authenticated loopback development endpoints for browser and scenario reuse. */
    async #serveDev(request: Request, url: URL): Promise<Response> {
        // require the owner's loopback bearer token
        if (request.headers.get("authorization") !== `Bearer ${this.authenticator.token}`) {
            return new Response(null, { status: 401 });
        }

        // dispatch the local development action
        try {
            if (request.method === "POST" && url.pathname === "/__dev/browser") {
                return Response.json({ endpoint: await this.browser.endpoint() });
            } else if (request.method === "GET" && url.pathname === "/__dev/scenarios") {
                return Response.json({ entries: this.scenarios.list() });
            } else if (request.method === "POST" && url.pathname === "/__dev/scenarios/open") {
                const input = schema
                    .object({
                        directory: schema.string(),
                        scenarios: schema.array(schema.string()).exactOptional(),
                    })
                    .parse(await request.json());

                return Response.json(
                    await this.scenarios.open({
                        directory: input.directory,
                        ...(input.scenarios === undefined ? {} : { scenarios: input.scenarios }),
                    }),
                );
            } else if (request.method === "POST" && url.pathname === "/__dev/scenarios/stop") {
                const input = schema
                    .object({ directory: schema.string().exactOptional() })
                    .parse(await request.json());

                return Response.json({ stopped: await this.scenarios.stop(input.directory) });
            }

            return new Response(null, { status: 404 });
        } catch (error) {
            return CallError.response(error, this.machine.environment.telemetry);
        }
    }

    /** Route a request the relay forwards through this machine's tunnel. */
    async relay(request: Request): Promise<Response> {
        // refuse as unavailable while the machine enrolls, as the relay already routes to it
        if (!(await this.machine.isEnrolled())) {
            const unavailable = MachineError.of(
                "MACHINE_UNAVAILABLE",
                "machine is unavailable: it is enrolling",
            );

            return CallError.response(unavailable, this.machine.environment.telemetry);
        }

        // serve a name the relay routes here, else the machine's peers at its origin or its name
        const url = new URL(request.url);
        const { domains } = await this.machine.universe();
        const isOrigin = MachineOrigin.parse(url.hostname, domains.machine) !== undefined;
        const isName = MachineAddress.parse(url.hostname, domains.machine) !== undefined;
        if (!isOrigin && !isName) {
            return this.machine.serveHost(request);
        }

        return await this.#servePeer(request);
    }

    /** Serve a peer: the machine's own services, else its spaces. */
    async #servePeer(request: Request): Promise<Response> {
        // find the machine partition's own service below the request's mount
        const own = await this.#own(request).then(
            (found) => ({ found }),
            (error: unknown) => ({ error }),
        );
        if ("error" in own) {
            return CallError.response(own.error, this.machine.environment.telemetry);
        }
        // serve the machine's own service
        else if (own.found?.isMachine === true) {
            return own.found.server.fetch(own.found.request);
        }
        // refuse another partition's service at the machine's name
        else if (own.found !== undefined) {
            return new Response(null, { status: 404 });
        }

        return this.machine.serve(request);
    }

    /** Find the machine's own service below whose mount a request falls, in its partition. */
    async #own(request: Request): Promise<
        | {
              readonly server: Pick<Server, "fetch">;
              readonly request: Request;
              readonly isMachine: boolean;
          }
        | undefined
    > {
        // find the mount and the partition below it, leaving the request whole for a service it misses
        const mounted = PackageMount.parse(new URL(request.url).pathname);
        if (mounted === undefined) {
            return undefined;
        }
        const partition = await SpaceRequest.partition(request, mounted.path);
        const server = this.#services(partition, mounted.packageId);
        if (server === undefined) {
            return undefined;
        }

        // take the request below the mount for the service
        const routed = present(PackageMount.of(request), "the request below its mount");
        const isMachine = MACHINE_IDENTIFIER.safeParse(partition).success;

        return { server, request: routed.request, isMachine };
    }

    /** Capture a failure the computer reports. */
    static capture(telemetry: Environment["telemetry"], event: string, error: unknown): void {
        TelemetryScope.of(MACHINE_PACKAGE, telemetry).captureException(error, {
            isEscaped: true,
            tags: { event },
        });
    }

    /** Deliver the device's stored telemetry to the owner's home until aborted. */
    async deliver(stopping: AbortSignal): Promise<void> {
        // send each export as the machine
        const target = {
            endpoint: `${OWN_TELEMETRY_ORIGIN}${OriginPath.telemetry}`,
            fetch: (request: Request) => this.machine.observe(request),
            environment: this.machine.environment,
        };

        // deliver without a trace
        const local = await this.device.local();
        const { telemetry } = this.machine.environment;
        await telemetry
            .untraced(() =>
                local.$deliver(
                    (signal, body, abort) => OtlpExporter.send(target, signal, body, abort),
                    stopping,
                ),
            )
            .catch((error: unknown) => {
                // report a delivery that ends before the machine stops
                if (!stopping.aborted) {
                    reportError(error);
                }
            });
    }

    /** Start a machine process's telemetry: its own log, and its device's store once enrolled. */
    static async #startTelemetry(
        environment: Environment<"process">,
        current: () => Computer | undefined,
    ): ReturnType<typeof startTelemetry> {
        // write every record to the log of the machine
        const write = (line: string) => environment.process.stderr.writeSync(line);
        const options = LineExporter.options(environment.process.variables);
        const local = new LineExporter(write, options);
        const own = TelemetryScope.of(
            MACHINE_PACKAGE,
            local.telemetry(environment.clock, environment.telemetry.context),
        );
        const exporter = new OtlpExporter(
            async (signal, body) => {
                // store each export for the owner's home
                const running = current();
                if (running !== undefined && (await running.machine.isEnrolled())) {
                    const store = await running.device.local();
                    await store.$export(signal, body);
                }
            },
            (error) => own.captureException(error, { isEscaped: true }),
            environment.clock,
        );

        // start it and observe the process's CPU time, memory and event loop
        const telemetry = await startTelemetry(
            exporter.options(MACHINE_PACKAGE, {
                local,
                ratio: OtlpExporter.ratio(environment.process.variables),
                meters: (resource) => new OtlpMetricExporter(exporter).provider(resource),
            }),
            environment,
        );
        observeProcess(telemetry, MACHINE_PACKAGE, environment);

        return telemetry;
    }

    /** Stop serving and close what the machine opened, last opened first. */
    [Symbol.asyncDispose](): Promise<void> {
        // stop in its span, timing the shutdown
        return this.machine.scope.span("destack.computer.stop", {}, () =>
            this.#stack.disposeAsync(),
        );
    }
}

/** One of the computer's partitions: its running workload and its side of the sockets. */
interface ComputerPartition {
    /** The partition's running workload. */
    readonly instance: WorkloadInstance;
    /** The partition's side of the sockets the machine's host keeps for it. */
    readonly sockets: Sockets;
}
