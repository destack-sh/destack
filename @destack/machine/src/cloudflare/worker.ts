import { Health } from "@destack/object/server";
import { OtlpExporter } from "@destack/telemetry/otlp";
import { ANY_PARTITION, Bearer } from "@destack/access/token";
import { CloudflareMachine, type CloudflareMachineKeys, type MachineBindings } from "./machine.ts";
import { CLOUD_RUNTIMES } from "@destack/package/runtime";
import { DistributionManifest, WorkloadPath } from "@destack/package";
import { WorkerdDistribution } from "@destack/package/workerd";
import type { SpaceAddress } from "@destack/account/address";
import { Directory } from "@destack/account/client";
import * as accountObject from "@destack/account/object";
import { AlarmClock, type Alarm } from "@destack/db/database";
import {
    type DurableObjectStorage,
    DurableObjectDatabaseHost,
    Jurisdiction,
    CloudflarePath,
} from "@destack/db/cloudflare";
import { copyRequest, Forwarded, Once, Telemetry, WebSocketUpgrade } from "@destack/environment";
import { WorkerdEnvironment } from "@destack/environment/workerd";
import { ClaimLookup, claimTable, InstallationMount, Egress, CallError } from "@destack/object";
import {
    ALARM_MILLISECONDS,
    DurableObjectHibernation,
    type DurableObjectWorkloadInstance,
    type Upgrade,
} from "@destack/object/cloudflare";
import {
    type EphemeralHost,
    HibernationHost,
    SOCKET_HEADER,
    SocketRefusal,
    type WorkloadInstance,
} from "@destack/object/workload";
import { RelayHost } from "@destack/relay/server";
import { type Identifier, present, schema } from "@destack/schema";
import { Route } from "@destack/installation/object";
import {
    type HibernatingSocket,
    FacetHost,
    type InstallationFacet,
    PartitionName,
    type PartitionState,
    WorkerdRuntime,
} from "./runtime/index.ts";
import { Machine } from "../machine/index.ts";
import machinePackage from "../package.ts";
import {
    SpaceLookup,
    SpacePartition,
    SPACE_HEADER,
    SPACE_RETRY_MILLISECONDS,
    SpaceRequest,
} from "../space/index.ts";
import { Attribution } from "./attribution.ts";
import { PartitionTelemetry } from "./telemetry.ts";
import { BundleFiles, TraceCount } from "../gateway/index.ts";
import { DurableObjectSpaceStorage } from "./storage.ts";
import { MachineError } from "../error/index.ts";

export { DurableObjectDatabase } from "@destack/db/cloudflare/durable";
export { GraphIndexObject } from "./graph.ts";

/** The key of the space an object serves, which it resumes after an eviction. */
const SPACE_KEY = "space";

/** The party of the object's alarm that runs the machine's directory without a pause. */
const DIRECTORY_PARTY = "directory";

/** The party of the object's alarm that runs the space's controllers. */
const SPACE_PARTY = "space";

/** The egress a space's instances call out through, below the space's object. */
const EGRESS = `https://space${Egress.path}`;

/** The storage of a space's object: its databases, the space it serves, and its alarm. */
export type PartitionStorage = DurableObjectStorage &
    Alarm & {
        /** Read a stored value. */
        readonly get: (key: string) => Promise<unknown>;
        /** Store a value. */
        readonly put: (key: string, value: unknown) => Promise<void>;
    };

/** The state a partition's object runs over. */
type PartitionObjectState = PartitionState & {
    /** The object's identifier, the same for each name, with the name it was addressed by. */
    readonly id: { readonly toString: () => string; readonly name?: string };
    /** The object's storage. */
    readonly storage: PartitionStorage;
    /** Stay up until a promise settles, past the answer that started it. */
    readonly waitUntil: (settled: Promise<unknown>) => void;
    /** Run a closure before the object takes any event. */
    readonly blockConcurrencyWhile: <Value>(closure: () => Promise<Value>) => Promise<Value>;
};

/** The tag of the space store's WebSockets, beside the installations' tags their facets keep. */
const STORE_SOCKET_TAG = "store";

/** The tag of a relay tunnel's WebSockets, in its own object. */
const TUNNEL_SOCKET_TAG = "tunnel";

/** The host relay instances call each other at, which stays inside the machine's objects. */
const TUNNELS_HOST = "tunnels";

/** The space in a partition's object, with its storage and its instances' runtime. */
interface PartitionSpace {
    /** The space's partition. */
    readonly partition: SpacePartition;
    /** The space's storage in the object. */
    readonly storage: DurableObjectSpaceStorage;
    /** The runtime running the space's instances in the object's facets. */
    readonly runtime: WorkerdRuntime;
}

/** A relay instance a relay object runs: the root, or a tunnel with its sockets. */
interface RelayObject {
    /** The host the instance started from. */
    readonly host: RelayHost;
    /** The instance. */
    readonly instance: WorkloadInstance;
    /** The host of a tunnel's sockets, which the object hibernates. */
    readonly sockets: HibernationHost;
}

/** A partition's object: the directory, a relay instance, a space and facets, or a partition. */
export class PartitionObject {
    /** The object's state. */
    readonly #state: PartitionObjectState;
    /** The object's storage. */
    readonly #storage: PartitionStorage;
    /** The Worker's bindings. */
    readonly #bindings: MachineBindings;
    /** The object's environment, storing its spans in the space it serves. */
    readonly #environment: WorkerdEnvironment;
    /** The object's one alarm, shared by the directory, the space and each installation's facet. */
    readonly #alarms: AlarmClock;
    /** The managed machine the object runs as, once read. */
    readonly #cloud = new Once<CloudflareMachine>();
    /** The machine's keys, once unsealed. */
    readonly #keys = new Once<CloudflareMachineKeys>();
    /** The machine's directory replica, in the machine partition's object alone. */
    readonly #directory: Promise<DurableObjectWorkloadInstance> | undefined;
    /** The space in the object, once its partition started. */
    #space: Promise<PartitionSpace | undefined>;
    /** The facets of the installations the object hosts. */
    readonly #facets: FacetHost;
    /** The space store's WebSockets, kept for its machine's host across hibernation. */
    readonly #storeHibernation: DurableObjectHibernation;
    /** The relay partition of a relay object. */
    readonly #relayPartition: { readonly partition?: string } | undefined;
    /** The started relay instance. */
    #relay: Promise<RelayObject | undefined>;
    /** A relay tunnel's WebSockets, kept for its sockets' host across hibernation. */
    readonly #tunnelHibernation: DurableObjectHibernation;

    /** Resume the space the object had before any event. */
    constructor(state: PartitionObjectState, bindings: MachineBindings) {
        // set the state, the storage, the bindings and the alarm clock
        this.#state = state;
        this.#storage = state.storage;
        this.#bindings = bindings;
        this.#environment = PartitionTelemetry.environment(
            {
                space: async () => (await this.#space)?.partition,
                waitUntil: (settled) => state.waitUntil(settled),
            },
            WorkerdEnvironment.system,
        );
        this.#alarms = new AlarmClock(state.storage, state.storage);
        this.#facets = new FacetHost(state, bindings, this.#environment, this.#alarms);
        this.#storeHibernation = new DurableObjectHibernation(state, STORE_SOCKET_TAG);
        this.#tunnelHibernation = new DurableObjectHibernation(state, TUNNEL_SOCKET_TAG);

        // read the relay partition
        this.#relayPartition = CloudflareMachine.relayPartition(state.id.name);
        this.#relay = Promise.resolve(undefined);

        // follow the directory in the machine partition's object
        const objects = Jurisdiction.narrow(bindings.PARTITION, bindings.DESTACK_JURISDICTION);
        const machine = objects.idFromName(bindings.DESTACK_MACHINE_ID);
        this.#directory =
            state.id.toString() === String(machine)
                ? state.blockConcurrencyWhile(async () => {
                      // ring at once, as only an alarm runs the object between requests
                      const { clock } = this.#environment;
                      await this.#alarms.alarm(DIRECTORY_PARTY).setAlarm(clock.now());

                      // start it as the machine
                      const [cloud, keys] = await Promise.all([this.#machine(), this.#unseal()]);

                      return cloud.startDirectory(state.storage, keys, (space) =>
                          this.#startSpace(space),
                      );
                  })
                : undefined;

        // read the space the object had before under the input gate, then resume it as a request starts it
        const stored = state.blockConcurrencyWhile(() => state.storage.get(SPACE_KEY));
        this.#space = stored.then((value) =>
            value === undefined ? undefined : this.#start(schema.string().parse(value)),
        );
    }

    /** Serve a request in its span, a thrown failure as a refusal. */
    fetch(request: Request): Promise<Response> {
        const { handler, telemetry } = this.#environment;

        return handler.answer(request, undefined, (traced) =>
            this.#serve(traced).catch((error: unknown) => CallError.response(error, telemetry)),
        );
    }

    /** Serve a request by the partition the object runs. */
    async #serve(request: Request): Promise<Response> {
        // answer the reads of the machine's directory replica
        if (this.#directory !== undefined) {
            return (await this.#directory).fetch(request);
        }
        // answer a relay instance's calls and names
        else if (this.#relayPartition !== undefined) {
            try {
                return await this.#relayed(await this.#openRelay(), request);
            } catch (error) {
                return CallError.response(error, this.#environment.telemetry);
            }
        }

        // add the work the tail traced to the space's traffic
        const url = new URL(request.url);
        if (url.pathname === CloudflarePath.traces) {
            return this.#count(request);
        }

        // start the space of the header once, forgetting a failed start so the next request tries again
        const spaceId = request.headers.get(SPACE_HEADER);
        const starting = this.#space.then(async (known) => {
            if (known !== undefined || spaceId === null) {
                return known;
            }

            // refuse a space placed elsewhere before storing anything, as anyone may ask for any space
            const { id, directory } = await this.#machine();
            const asked = schema.identifier("space").parse(spaceId);
            if (!(await accountObject.Placement.isOn(directory.snapshot, asked, id))) {
                throw MachineError.of(
                    "SPACE_UNAVAILABLE",
                    `'${asked}' is unavailable: not placed on '${id}'`,
                    { retryAfter: SPACE_RETRY_MILLISECONDS },
                );
            }
            await this.#storage.put(SPACE_KEY, spaceId);

            return this.#start(spaceId);
        });
        this.#space = starting.catch(() => undefined);
        try {
            // hand a workload's call to its own facet, and serve a partition's facet in an object serving no space
            const space = await starting;
            if (url.pathname === CloudflarePath.start) {
                await space?.partition.start();

                return new Response(null, { status: 204 });
            }
            const routed = this.#facets.route(request);
            if (routed !== undefined) {
                return await routed;
            } else if (space === undefined) {
                return await this.#partition().fetch(request);
            }
            Attribution.publish({ scope: space.partition.id });

            // serve while the machine's account enables it, as its directory copy says, else refuse with why
            const { machine } = space.partition;
            await machine.updateHealth();
            const refused = machine.health.refusal();
            if (refused !== undefined) {
                throw refused;
            }

            // read every module of an instance's build and its dependencies, their imports resolved
            if (url.pathname === WorkloadPath.build) {
                const archive = await space.runtime.modules(Bearer.require(request.headers));

                return new Response(archive, { headers: { "content-type": "application/x-tar" } });
            }
            // serve a page of a database replica an installation's facet copies
            else if (url.pathname.startsWith(`${CloudflarePath.content}/`)) {
                return await space.storage.content(request);
            }
            // serve the space, keeping the socket of an upgrade its store accepts
            else {
                const answer = await space.partition.fetch(request);
                const isAccepted =
                    WebSocketUpgrade.of(request) !== undefined && answer.headers.has(SOCKET_HEADER);

                return isAccepted
                    ? this.#storeHibernation.accept(
                          present(space.partition.machine.hibernation, "the machine's sockets"),
                          answer,
                      )
                    : answer;
            }
        } catch (error) {
            return CallError.response(error, this.#environment.telemetry);
        }
    }

    /** Hand an accepted WebSocket's message to the space's store, else to its installation. */
    async webSocketMessage(
        socket: HibernatingSocket,
        message: ArrayBuffer | string,
    ): Promise<void> {
        // hand a tunnel's message to its sockets' host
        if (this.#tunnelHibernation.has(socket)) {
            const { sockets } = await this.#openRelay();
            this.#tunnelHibernation.message(sockets, socket, message);
        }
        // hand the store's message to its machine's host, which delivers each in order
        else if (this.#storeHibernation.has(socket)) {
            this.#storeHibernation.message(await this.#storeHost(), socket, message);
        }
        // hand an installation's to its facet
        else {
            await this.#facets.socket(socket).webSocketMessage(socket, message);
        }
    }

    /** Hand an accepted WebSocket's close to the space's store, else to its installation. */
    async webSocketClose(socket: HibernatingSocket, code: number, reason: string): Promise<void> {
        // hand a tunnel's close to its sockets' host
        if (this.#tunnelHibernation.has(socket)) {
            const { sockets } = await this.#openRelay();
            this.#tunnelHibernation.close(sockets, socket, code, reason);
        }
        // hand the store's close to its machine's host
        else if (this.#storeHibernation.has(socket)) {
            this.#storeHibernation.close(await this.#storeHost(), socket, code, reason);
        }
        // hand an installation's to its facet
        else {
            await this.#facets.socket(socket).webSocketClose(socket, code, reason);
        }
    }

    /** Answer a relay instance's call as the machine, else hand a name to the root's names. */
    async #relayed(running: RelayObject, request: Request): Promise<Response> {
        // hand a name the Worker relays to the root's names
        const { host, instance, sockets } = running;
        if (new URL(request.url).host !== TUNNELS_HOST) {
            return host.names(instance, request);
        }

        // call the instance, keeping the socket of an upgrade a tunnel accepts in this object
        const answer = await host.call(instance, request);
        const isAccepted =
            WebSocketUpgrade.of(request) !== undefined && answer.headers.has(SOCKET_HEADER);

        return isAccepted ? this.#tunnelHibernation.accept(sockets, answer) : answer;
    }

    /** Start the relay once. */
    #openRelay(): Promise<RelayObject> {
        // reuse a started relay
        const { partition } = present(this.#relayPartition, "the relay partition of the object");
        const starting = this.#relay.then((relay) => relay ?? this.#startRelay(partition));
        this.#relay = starting.catch(() => undefined);

        return starting;
    }

    /** Start the relay's root or a tunnel over the object's storage, its sockets kept here. */
    async #startRelay(partition: string | undefined): Promise<RelayObject> {
        // keep the instance's memory in the object's storage, which outlives hibernation
        const [cloud, keys] = await Promise.all([this.#machine(), this.#unseal()]);
        const host = await cloud.relay(keys);
        const storage = new DurableObjectDatabaseHost(this.#storage, cloud.environment);
        const memory: EphemeralHost = { open: async (tables) => storage.connect(tables) };

        // hibernate a tunnel's sockets under its partition, delivering their events to the instance
        const sockets: HibernationHost = new HibernationHost(async (instanceId, path, request) => {
            const { instance } = await this.#openRelay();
            await sockets
                .instance(instanceId)
                .receive(new Request(`http://relay${path}`, request), instance.sockets);

            return new Response(null, { status: 204 });
        }, cloud.environment.telemetry);
        const instance = await host.start(partition, {
            memory,
            ...(partition === undefined ? {} : { hibernation: sockets.instance(partition) }),
        });

        return { host, instance, sockets };
    }

    /** Read the host of the space's machine, which keeps the store's sockets. */
    async #storeHost(): Promise<HibernationHost> {
        const space = present(await this.#space, "the space whose store accepted the socket");

        return present(space.partition.machine.hibernation, "the machine's sockets");
    }

    /** Wake the directory, the space or each facet whose alarm is due, for at most ten minutes. */
    async alarm(): Promise<void> {
        await this.#alarms.fire(this.#environment.clock.now(), async (parties) => {
            for (const party of parties) {
                await this.#wake(party);
            }
        });
    }

    /** Wake one party of the object's alarm: the directory, the space or a facet. */
    async #wake(party: string): Promise<void> {
        // run the directory's controllers for a whole alarm window, then ring again at once
        const { clock } = this.#environment;
        if (party === DIRECTORY_PARTY) {
            const directory = await present(this.#directory, "the machine's directory");
            const deadline = clock.now() + ALARM_MILLISECONDS;
            await Promise.all([directory.alarm(deadline), clock.sleep(ALARM_MILLISECONDS)]);
            await this.#alarms.alarm(DIRECTORY_PARTY).setAlarm(clock.now());
        }
        // run the space's controllers while the machine's account enables it
        else if (party === SPACE_PARTY) {
            const space = present(await this.#space, "the object's space");
            Attribution.publish({ scope: space.partition.id });
            const { machine } = space.partition;
            await space.partition.start();
            await machine.updateHealth();
            if (machine.health.status === "up") {
                await space.partition.instance.alarm(clock.now() + ALARM_MILLISECONDS);
            }
        }
        // run an installation's workload
        else {
            await this.#facets.facet(party).alarm();
        }
    }

    /** Read the facet of the installation a partition's object serves, named by the object. */
    #partition(): InstallationFacet {
        const { installation } = PartitionName.read(
            present(this.#state.id.name, "the object's name"),
        );

        return this.#facets.facet(present(installation, "the partition's installation"));
    }

    /** Read the managed machine the object runs as, deriving it again after a failed derivation. */
    #machine(): Promise<CloudflareMachine> {
        return this.#cloud.get(() => CloudflareMachine.read(this.#bindings, this.#environment));
    }

    /** Read the machine's keys, unsealing them again after a failure. */
    #unseal(): Promise<CloudflareMachineKeys> {
        return this.#keys.get(async () => (await this.#machine()).unseal());
    }

    /** Add the work a space's traces measured, as the machine's tail posts it, to its traffic. */
    async #count(request: Request): Promise<Response> {
        // refuse an object without a space
        const space = await this.#space;
        if (space === undefined) {
            return CallError.response(
                MachineError.of(
                    "SPACE_UNAVAILABLE",
                    "space is unavailable: no space runs here yet",
                ),
                this.#environment.telemetry,
            );
        }

        // count the posted work
        const { partition } = space;
        for (const counted of schema.array(TraceCount).parse(await request.json())) {
            partition.machine.traffic.countTrace(partition.id, counted);
        }

        return new Response(null, { status: 204 });
    }

    /** Start a placed space in its object, refusing a start the object fails. */
    async #startSpace(space: Identifier<"space">): Promise<void> {
        // ask the space's object at the start path, as the machine's own host
        const bindings = this.#bindings;
        const object = CloudflareMachine.object(bindings, PartitionName.of({ space }));
        const request = new Request(`${bindings.DESTACK_ORIGIN}${CloudflarePath.start}`, {
            method: "POST",
            headers: { [SPACE_HEADER]: space },
        });
        const response = await object.fetch(request);

        // refuse a failed start with what the object answered
        if (!response.ok) {
            throw MachineError.of(
                "SPACE_UNAVAILABLE",
                `'${space}' is unavailable: its start answered ${response.status}: '${await response.text()}'`,
            );
        }
    }

    /** Start the space on the managed machine over the object's storage. */
    async #start(spaceId: string): Promise<PartitionSpace> {
        // open the space's storage in the object as the managed machine
        const space = schema.identifier("space").parse(spaceId);
        const bindings = this.#bindings;
        const [cloud, { keyring, identity }] = await Promise.all([this.#machine(), this.#unseal()]);
        const host = await DurableObjectSpaceStorage.open({
            space,
            environment: cloud.environment,
            storage: this.#storage,
            bucket: bindings.BUCKET,
            bucketName: bindings.DESTACK_BUCKET,
            domain: bindings.DESTACK_SPACE_DOMAIN,
            artifacts: bindings.ARTIFACTS,
            facet: (installation) => this.#facets.facet(installation),
            graphs: bindings.GRAPH,
            jurisdiction: bindings.DESTACK_JURISDICTION,
            keyring,
            send: (request) => cloud.environment.network.fetch(request),
            mail: cloud.mail(),
        });

        // run the space's instances in the object's facets, rooted in the space's identity
        let root: SpacePartition | undefined;
        const requirePartition = (): SpacePartition => {
            // refuse a space still starting, asking the caller to retry
            if (root === undefined) {
                throw MachineError.of("SPACE_UNAVAILABLE", `'${space}' is unavailable: starting`, {
                    retryAfter: SPACE_RETRY_MILLISECONDS,
                });
            }

            return root;
        };
        const { directory, verifier } = cloud;
        const runtime = new WorkerdRuntime({
            instances: Jurisdiction.narrow(bindings.PARTITION, bindings.DESTACK_JURISDICTION),
            facet: (installation) => this.#facets.facet(installation),
            loader: bindings.LOADER,
            space,
            egress: EGRESS,
            // batch each installation's telemetry at OpenTelemetry's default
            workloadTelemetry: { delay: OtlpExporter.DEFAULT_DELAY },
            url: async (scope, installation) => {
                const { url } = await directory.locate(scope, cloud.environment.clock.now());

                return InstallationMount.url(url, scope, installation);
            },
            identity: async () => requirePartition().identity(),
            universe: async () => (await requirePartition().machine.universe()).origin,
            random: cloud.environment.random,
            crypto: cloud.environment.crypto,
            host: () => requirePartition(),
            telemetry: cloud.environment.telemetry,
        });

        // serve the space on the one machine, enrolled by the universe's declaration of it
        const machine = new Machine({
            id: cloud.id,
            environment: cloud.environment,
            identity,
            keyring,
            database: cloud.replica,
            describe: async () => ({ osVersion: null, update: null, host: null }),
            enrollment: (view) => cloud.enrollment(view ?? cloud.replica.snapshot()),
            storage: host,
            builds: await host.builds(await cloud.releases()),
            types: cloud.types(),
            targets: CLOUD_RUNTIMES,
            publishers: schema
                .array(schema.string())
                .parse(JSON.parse(bindings.DESTACK_PUBLISHERS)),
            roles: ["host"],
            isEnforcingEntitlements: true,
            // TODO #Incomplete: serve accounts' own hostnames once Cloudflare for SaaS provisions their certificates, after launch
            isServingHostnames: false,
            domain: bindings.DESTACK_SPACE_DOMAIN,
            runtimes: [runtime],
            // keep the space store's sockets at the machine's host, installations' facets keeping their own
            instances: (instanceId) => {
                throw MachineError.of(
                    "SOCKET_HANDLER_NOT_FOUND",
                    `socket handler of '${instanceId}' not found: an installation's facet keeps its sockets`,
                );
            },
            alarm: this.#alarms.alarm(SPACE_PARTY),
            waitUntil: (settled) => this.#state.waitUntil(settled),
            // import in process only the exports the deploy compiled in
            import: (image, subpath) => WorkerdDistribution.import(cloud.manifest, image, subpath),
            distribution: DistributionManifest.distribution(cloud.manifest, "workerd"),
            endpoint: bindings.DESTACK_ORIGIN,
            destack: machinePackage.version,
            authenticate: async (request, audience, partition, resource) => {
                // verify the universe's or a space's token for the package or RFC 8707 resource
                const verified = await accountObject.Identity.authenticate(
                    directory.snapshot,
                    request,
                    verifier,
                    {
                        audience,
                        ...(partition === undefined ? {} : { partition: ANY_PARTITION }),
                        now: cloud.environment.clock.now(),
                        ...(resource === undefined ? {} : { resource }),
                    },
                );
                if (verified === undefined) {
                    return undefined;
                }

                // require a call into the space bound to it, or to the account the space is the home of
                if (partition === space) {
                    requirePartition().requirePartition(verified);
                }
                // refuse a token bound to another partition
                else if (partition !== undefined) {
                    throw MachineError.of(
                        "PARTITION_TOKEN_DENIED",
                        "universe token is forbidden: bound to another partition",
                    );
                }

                return verified;
            },
            authorizeSpace: async ({ access }) => {
                // refuse machine procedures, which only a computer's owner calls, and pass every other call
                if (access.authentication === "machine") {
                    throw MachineError.of(
                        "OWNER_DENIED",
                        "machine procedure is forbidden: owner calls unsupported on managed machines",
                    );
                }
            },
        });
        // read the machine's health from its directory copy
        await machine.updateHealth();

        // open its one space, refused while the machine is down
        const partition = await machine.open(space);
        root = partition;

        // forget a space that fails to start, so the next request tries again
        partition.start().catch(() => {
            this.#space = this.#space.then((current) =>
                current?.partition === partition ? undefined : current,
            );
        });

        return { partition, storage: host, runtime };
    }
}

/** The machine Worker's handler in an isolate, handing each request to the object of its space. */
export class MachineWorker {
    /** The managed machine the isolate resolves origins' spaces as, absent before the first. */
    #cloud: CloudflareMachine | undefined;

    /** Serve a request in the object of its space, stating a refused upgrade on a socket. */
    async fetch(given: Request, bindings: MachineBindings): Promise<Response> {
        // serve the request within its span, answering a thrown failure as a refusal with its trace
        const { handler, telemetry } = WorkerdEnvironment.system;
        const response = await handler.answer(given, WorkerdEnvironment.peer(given), (traced) =>
            this.#serve(traced, bindings).catch((error: unknown) =>
                CallError.response(error, telemetry),
            ),
        );
        const refused = await SocketRefusal.of(WebSocketUpgrade.of(given), response);
        if (refused === undefined) {
            return response;
        }

        // open a socket in the isolate to state the refusal, which a browser cannot read from the response
        const pair = new WebSocketPair();
        pair[1].accept();
        const end = pair[1];
        await refused.send({
            send: async (message) => end.send(message),
            close: (code, reason) => end.close(code, reason),
        });
        const upgrade: Upgrade = { status: 101, webSocket: pair[0], headers: refused.headers };

        return new Response(null, upgrade);
    }

    /** Serve a request in the object of its space in the region's jurisdiction. */
    async #serve(given: Request, bindings: MachineBindings): Promise<Response> {
        // hand the universe its issuer and package mounts at its origin, which it serves behind the machines
        if (CloudflareMachine.universe(bindings).serves(given.url) !== undefined) {
            return bindings.UNIVERSE.fetch(MachineWorker.#forward(given));
        }

        // answer the machine's probes at its own host
        const isOwn = new URL(given.url).host === new URL(bindings.DESTACK_ORIGIN).host;
        if (isOwn && Health.isProbe(given)) {
            const machine = await this.#machine(bindings);
            const state = await machine.health(machine.replica.snapshot());

            return present(Health.probe(given, state), "the probe's answer");
        }

        // answer a chunk of the platform here, leaving the space's one object to its data
        const isChunk = BundleFiles.path(given) !== undefined;
        const chunk = isChunk ? await (await this.#machine(bindings)).chunk(given) : undefined;
        if (chunk !== undefined) {
            return chunk;
        }

        // mark the request with its trace and its client
        const request = MachineWorker.#forward(given);

        // look up the machine's own spaces, by a request to its own host or a name
        const lookup = async () => {
            const { replica, id, environment } = await this.#machine(bindings);

            return SpaceLookup.of(new Directory(replica.snapshot()), id, environment.clock);
        };
        const origins = {
            domain: bindings.DESTACK_SPACE_DOMAIN,
            find: async (address: SpaceAddress) => (await lookup()).find(address),
            isLocal: async (space: Identifier<"space">) => (await lookup()).isLocal(space),
            locate: async (space: Identifier<"space">) => (await lookup()).locate(space),
        };

        // find the space of a name, refusing one not placed yet
        const routed = isOwn
            ? await SpaceRequest.of(request, origins)
            : await SpaceRequest.host(request, {
                  ...origins,
                  route: async (host, path, isLocal) => {
                      // match the route's hostname claims in the directory replica
                      const { replica } = await this.#machine(bindings);
                      const claims = ClaimLookup.of(replica.snapshot().read(claimTable));

                      return Route.locate(claims, host, path, isLocal);
                  },
              });
        if (routed instanceof Response) {
            return routed;
        }

        // relay a request for no space here to the region's relay, a name of a machine or of a space elsewhere
        if (routed === undefined) {
            return (await this.#machine(bindings)).relayObject(undefined).fetch(request);
        }
        // refuse the path the tail posts traced work at
        else if (new URL(routed.request.url).pathname === CloudflarePath.traces) {
            return new Response(null, { status: 404 });
        }

        // move a request at a former name, or for a space placed elsewhere
        if (routed.moved !== undefined) {
            return SpaceRequest.move(routed.moved);
        }

        // attribute the invocation to the space, and forward the request to its partition's object
        Attribution.publish({ scope: routed.space });
        const name = PartitionName.of({ space: routed.space });

        return CloudflareMachine.object(bindings, name).fetch(routed.request);
    }

    /** Mark a request with its trace, and a public one with its client from Cloudflare. */
    static #forward(given: Request): Request {
        // set both in one copy
        const headers = new Headers(given.headers);
        Telemetry.inject(headers, WorkerdEnvironment.system.telemetry);
        const client = WorkerdEnvironment.peer(given);
        if (client !== undefined) {
            headers.set("forwarded", Forwarded.format([{ for: client }]));
        }

        return copyRequest(given, { headers });
    }

    /** Read the isolate's managed machine, which requests share once one has read it. */
    async #machine(bindings: MachineBindings): Promise<CloudflareMachine> {
        // read it in this request, as a promise of another one stays pending once that request ends
        const read =
            this.#cloud ?? (await CloudflareMachine.read(bindings, WorkerdEnvironment.system));
        this.#cloud ??= read;

        return this.#cloud;
    }
}

/** The machine Worker's handler, one per isolate. */
export default new MachineWorker();
