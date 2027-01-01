import {
    TUNNEL_METADATA_PATH,
    TUNNEL_PATH,
    type TunnelMetadata,
    TunnelProtocol,
} from "@destack/tunnel";
import {
    type UniverseOrigin,
    SpaceOrigin,
    MachineAddress,
    MachineOrigin,
    S3Origin,
    SpaceAddress,
} from "@destack/account/address";
import { Directory } from "@destack/account/client";
import {
    endpoint,
    Endpoint,
    key,
    machine,
    Placement,
    type RegionCode,
    space,
} from "@destack/account/object";
import type { Projection, Snapshot } from "@destack/db/database";
import type { Watermark } from "@destack/sync";
import { type Clock, type Environment, Forwarded, WebSocketUpgrade } from "@destack/environment";
import { Failure } from "@destack/error";
import { type Identifier, schema } from "@destack/schema";
import { type Fetch, PackageMount, CallError } from "@destack/object";
import { TelemetryScope } from "@destack/telemetry";
import { CLIENT_HEAD_HEADER, ClientHead, PARTITION_HEADER } from "@destack/object/workload";
import { RelayError } from "../error/index.ts";
import { PackageId } from "@destack/package";
import relayPackage from "../package.ts";
import {
    RECONNECT_RETRY_MILLISECONDS,
    HANDSHAKE_HEADER,
    type Handshake,
    STANDING_ERRORS,
    Tunnel,
    type TunnelCloseReason,
    type TunnelStanding,
    TUNNELS_PATH,
    type TunnelCall,
} from "./tunnel.ts";
import { TunnelToken } from "./token.ts";

/** The headers of a WebSocket upgrade (RFC 6455 4.1), so a tunnel's host keeps the socket. */
const UPGRADE_HEADERS = { upgrade: "websocket", connection: "Upgrade" } as const;

/** What a relay routes by, and where. */
export interface RelayOptions {
    /** The relay's own origin, where machines open their tunnels. */
    readonly origin: string;
    /** The universe, whose issuer signs machines' tokens and whose domains names resolve under. */
    readonly universe: UniverseOrigin;
    /** The relay installation itself, which calls each machine's tunnel in its partition. */
    readonly itself: { readonly url: string; readonly fetch: Fetch };
    /** The replica of the universe's directory, identities and regions. */
    readonly view: Snapshot;
    /** Call managed machines at their published endpoints. */
    readonly fetch: Fetch;
    /** Answer a request for a name the relay refuses: a call, or a person's page load. */
    readonly refuse: (request: Request, error: unknown) => Response;
    /** The clock tokens and endpoints lapse on, and the WebCrypto verifying the tokens. */
    readonly environment: Pick<Environment, "clock" | "crypto" | "network" | "telemetry">;
    /** Wait until the replicas synced and reached some watermarks. */
    readonly synced: (watermarks: readonly Watermark[]) => Promise<void>;
    /** Read whether the replicas hold every shape, so the directory lists every machine. */
    readonly isSynced: () => Promise<boolean>;
    /** The region whose accounts' machines tunnel to the relay. */
    readonly region: RegionCode;
}

/** Where the relay forwards a name's requests: a machine's tunnel, or a published endpoint. */
export type Destination =
    | { readonly kind: "tunnel"; readonly machineId: Identifier<"machine"> }
    | { readonly kind: "endpoint"; readonly url: string };

/** The edge of Destack's names. */
export class Relay {
    /** The universe names resolve in. */
    readonly universe: UniverseOrigin;

    /** The replica of the directory and the identities: placements, machines and keys. */
    readonly #view: Snapshot;
    /** Wait until the replicas synced and reached some watermarks. */
    readonly #synced: (watermarks: readonly Watermark[]) => Promise<void>;
    /** Read whether the replicas hold every shape, so the directory lists every machine. */
    readonly #isSynced: () => Promise<boolean>;

    /** The directory over the replica, which resolves names, handles and placements. */
    readonly #directory: Directory;

    /** The relay installation itself, which calls each machine's tunnel in its partition. */
    readonly #itself: RelayOptions["itself"];

    /** The clock tokens and endpoints lapse on. */
    readonly #clock: Clock;

    /** The universe's tunnel tokens, which machines open their tunnels with. */
    readonly #tokens: TunnelToken;

    /** The relay's own origin. */
    readonly #origin: URL;

    /** Call managed machines. */
    readonly #fetch: Fetch;

    /** Answer a request for a name the relay refuses. */
    readonly #refuse: RelayOptions["refuse"];

    /** The telemetry the relay's refused requests are captured on. */
    readonly #telemetry: Environment["telemetry"];

    /** The relay's log of refused handshakes. */
    readonly #instruments: TelemetryScope;

    /** Route as the options describe. */
    constructor(options: RelayOptions) {
        // resolve handles and names through the replicas
        this.#view = options.view;
        this.#synced = options.synced;
        this.#isSynced = options.isSynced;
        this.#directory = new Directory(options.view);
        this.#clock = options.environment.clock;
        this.#telemetry = options.environment.telemetry;
        this.#instruments = TelemetryScope.of(import.meta.destack.package, this.#telemetry);

        // set the token verifier and the calls to tunnels and managed machines
        this.#tokens = new TunnelToken(
            options.universe.issuer,
            options.region,
            this.#view,
            options.synced,
            options.environment,
        );
        this.universe = options.universe;
        this.#itself = options.itself;
        this.#origin = new URL(options.origin);
        this.#fetch = options.fetch;
        this.#refuse = options.refuse;
    }

    /** The URL machines open their tunnels at. */
    get url(): string {
        return new URL(TUNNEL_PATH, this.#origin).href;
    }

    /** Return its tunnel's metadata, open a machine's tunnel, and relay every other request. */
    async fetch(request: Request): Promise<Response> {
        // answer the tunnel's metadata, naming the relay's package as the resource its tokens are for
        const url = new URL(request.url);
        const isOwn = url.host === this.#origin.host;
        if (isOwn && url.pathname === TUNNEL_METADATA_PATH) {
            const metadata: TunnelMetadata = { resource: PackageId.resource(relayPackage.id) };

            return Response.json(metadata);
        }
        // forward requests for names
        else if (!isOwn || url.pathname !== TUNNEL_PATH) {
            return this.#relay(request);
        }

        // accept the machine's handshake and open its tunnel, which outlives the upgrade's request
        try {
            const handshake = await this.handshake(request);

            return await this.call(handshake.machineId, "open", {
                headers: { ...UPGRADE_HEADERS, [HANDSHAKE_HEADER]: JSON.stringify(handshake) },
            });
        } catch (error) {
            // rethrow once the client or the server aborted the request
            if (request.signal.aborted) {
                throw error;
            }

            // log a refused handshake
            if (Failure.isDeclared(error)) {
                const failure = Failure.of(error);
                this.#instruments.log.warn("destack.tunnel.refused", {
                    ...Failure.attributes(failure),
                });
            }

            return CallError.response(error, this.#telemetry);
        }
    }

    /** Accept a machine's opening handshake with the token it offers as a WebSocket subprotocol. */
    async handshake(request: Request): Promise<Handshake> {
        // require a machine's token
        const upgrade = WebSocketUpgrade.of(request);
        const token = upgrade === undefined ? undefined : TunnelProtocol.token(upgrade);
        if (upgrade === undefined || token === undefined) {
            throw RelayError.of(
                "SUBPROTOCOL_UNAUTHENTICATED",
                "authentication required: missing token",
            );
        }

        // select the tunnel's format among the machine's offers
        const format = Relay.#format(upgrade);

        // verify the token
        const { machineId, lapsesAt, kid } = await this.#tokens.verify(token, this.#clock.now());

        // require the machine to stand with a standing key
        const standing = await this.standing(machineId);
        if ("reason" in standing) {
            const [reason, refused] = STANDING_ERRORS[standing.reason];
            throw RelayError.of(reason, `machine ${machineId} ${refused}`);
        }

        return { machineId, lapsesAt, kid, name: standing.name, format };
    }

    /** Select the tunnel's format among an upgrade's offered subprotocols. */
    static #format(upgrade: WebSocketUpgrade): string {
        try {
            return TunnelProtocol.select(upgrade);
        } catch (error) {
            throw RelayError.of(
                "TUNNEL_UNAVAILABLE",
                `tunnel is unavailable: ${Failure.of(error).message}`,
                { cause: error },
            );
        }
    }

    /** Report whether an endpoint leads to a tunnel at this relay. */
    isHere(published: Pick<Endpoint, "relay">): boolean {
        return published.relay === this.#origin.origin;
    }

    /** Read whether a machine stands with a standing key: its name, or why its tunnel ends. */
    async standing(machineId: Identifier<"machine">): Promise<TunnelStanding> {
        // wait for the synced replicas, then read the machine and its keys
        await this.#synced([]);
        const replicated = await this.#machine(machineId);
        if (replicated === undefined) {
            return { reason: "machine-unknown" };
        } else if (!(await this.#isKeyed(machineId, this.#clock.now()))) {
            return { reason: "key-revoked" };
        }

        return { name: replicated.name };
    }

    /** Close a machine's tunnel here once its replica no longer keeps it here. */
    async reconcile(machineId: Identifier<"machine">): Promise<void> {
        // read whether the machine stands, and where its endpoint leads
        const standing = await this.standing(machineId);
        const published = await this.#view
            .read(endpoint.table)
            .findFirst({ where: { parent: { id: machineId } } });

        // close the tunnel of a machine that no longer stands
        if ("reason" in standing) {
            await this.#close(machineId, { reason: standing.reason });
        }
        // close the tunnel here of a machine whose endpoint moved to another relay, or that unpublished it
        else if (published === undefined || !this.isHere(published)) {
            await this.#close(machineId, { reason: published === undefined ? "closed" : "moved" });
        }
    }

    /** Project the tunnels here from the replica, ending each one that no longer stands. */
    projection(): Projection {
        // key each tunnel by its machine, among the endpoints here
        const here = { relay: this.#origin.origin };

        return {
            name: "destack.tunnel.serve",
            key: "parentId",
            result: "process",
            all: [{ table: endpoint.table, column: "parentId", where: here }],
            reads: [
                // take a machine whose endpoint came here or left
                { table: endpoint.table, fields: ["relay"], where: here },
                // take a deleted machine tunnelled here
                { table: machine.table, fields: ["deletedAt"], on: { parentId: "id" } },
                // take the machine of a key that was revoked, suspended, restored or removed
                {
                    table: key.table,
                    fields: ["revokedAt", "suspendedAt"],
                    where: { parentType: machine.name },
                    on: { parentId: "parentId" },
                },
            ],
            project: (machineId) => this.reconcile(schema.identifier("machine").parse(machineId)),
        };
    }

    /** Close a machine's tunnel for a reason, failing with its refusal. */
    async #close(
        machineId: Identifier<"machine">,
        body: { readonly reason: TunnelCloseReason },
    ): Promise<void> {
        const response = await this.call(machineId, "close", {
            method: "POST",
            body: JSON.stringify(body),
        });
        if (!response.ok) {
            throw Failure.error(await Failure.read(response));
        }
    }

    /** Call a machine's tunnel in its partition through the relay installation itself. */
    call(
        machineId: Identifier<"machine">,
        call: TunnelCall,
        options: RequestInit,
    ): Promise<Response> {
        // address the machine's tunnel partition
        const headers = new Headers(options.headers);
        headers.set(PARTITION_HEADER, Tunnel.partition(machineId));
        const path = `${PackageMount.path(relayPackage.id)}${TUNNELS_PATH}`;
        const url = `${this.#itself.url}${path}/${machineId}/${call}`;

        return this.#itself.fetch(new Request(url, { ...options, headers }));
    }

    /** Relay a request for a name to its machine. */
    async #relay(request: Request): Promise<Response> {
        try {
            const restored = this.#restore(request);

            return await (restored === undefined
                ? this.#forward(request, false)
                : this.#forward(restored, true));
        } catch (error) {
            // rethrow once the client or the server aborted the request
            if (request.signal.aborted) {
                throw error;
            }

            return this.#refuse(request, error);
        }
    }

    /** Restore a request another relay forwarded to this relay's origin (RFC 7239). */
    #restore(request: Request): Request | undefined {
        // take a request at the relay's origin with a Forwarded header
        const url = new URL(request.url);
        if (url.host !== this.#origin.host || !request.headers.has("forwarded")) {
            return undefined;
        }

        // require the forwarded host and protocol
        const { for: client, host, proto } = Forwarded.first(request);
        if (host === undefined || proto === undefined) {
            throw RelayError.of(
                "HOST_REQUIRED",
                "a forwarded host and protocol is required: missing host or protocol",
            );
        }

        // ask for the name as the client did, keeping the client a front door wrote
        const restored = new Request(`${proto}://${host}${url.pathname}${url.search}`, request);
        restored.headers.delete("forwarded");

        return client === undefined ? restored : Forwarded.replace(restored, { for: client });
    }

    /** Forward a request for a name to the destination the directory's replica resolves. */
    async #forward(request: Request, isForwarded: boolean): Promise<Response> {
        // resolve the name's destination
        const name = new URL(request.url).hostname;
        const destination = await this.#resolve(name);

        // refuse a forwarded request for a machine tunnelled elsewhere, which its relay resolves again
        if (isForwarded && destination.kind !== "tunnel") {
            throw RelayError.of("TUNNEL_MOVED", `tunnel of '${name}' moved to another relay`);
        }

        return this.#send(destination, request);
    }

    /** Forward a request to a machine through its tunnel (RFC 7239). */
    async #send(destination: Destination, request: Request): Promise<Response> {
        // call a machine through its tunnel, handing on the client's head and its upgrade,
        //  ending with the request unless it opens a socket, which outlives it
        const isUpgrade = WebSocketUpgrade.of(request) !== undefined;
        if (destination.kind === "tunnel") {
            const headers = new Headers({
                ...(isUpgrade ? UPGRADE_HEADERS : {}),
                [CLIENT_HEAD_HEADER]: ClientHead.write(request),
            });

            return this.call(destination.machineId, "forward", {
                method: request.method,
                headers,
                body: request.body,
                ...(request.body === null ? {} : { duplex: "half" }),
                ...(isUpgrade ? {} : { signal: request.signal }),
            });
        }

        // send it to the endpoint's origin, leaving redirects to the client, and a socket it opens
        //  open past the request
        const url = new URL(request.url);
        const target = new URL(`${url.pathname}${url.search}`, destination.url);
        const forwarded = Forwarded.replace(
            new Request(
                target.href,
                new Request(request, {
                    redirect: "manual",
                    ...(isUpgrade ? { signal: null } : {}),
                }),
            ),
            {
                ...Forwarded.first(request),
                host: url.host,
                proto: url.protocol.slice(0, -1),
            },
        );

        // refuse an endpoint the network cannot reach as a bad gateway
        try {
            return await this.#fetch(forwarded);
        } catch (error) {
            throw RelayError.of("ENDPOINT_UNREACHABLE", `could not reach '${destination.url}'`, {
                cause: error,
            });
        }
    }

    /** Find where a name's requests go through the replicas of the directory and the machines. */
    async #resolve(name: string): Promise<Destination> {
        // read the name as a space's origin, a space's S3 origin, a machine's origin or its name
        const origin = SpaceOrigin.read(name, this.universe.domains.space);
        const s3 = S3Origin.parse(name, this.universe.domains.space);
        const machineId = MachineOrigin.parse(name, this.universe.domains.machine);
        const computer = MachineAddress.parse(name, this.universe.domains.machine);

        // route a space's name, and its branches', to its placement's machine
        if (origin !== undefined) {
            return this.#locateSpace(name, SpaceAddress.of(origin));
        }
        // route a space's S3 origin to its placement's machine
        else if (s3 !== undefined) {
            return this.#locatePlacement(name, s3);
        }
        // route a machine's origin to its tunnel
        else if (machineId !== undefined) {
            return this.#destination(machineId);
        }
        // route a machine's name to its tunnel
        else if (computer !== undefined) {
            return this.#locateMachine(name, computer.handle, computer.machine);
        }
        // resolve nothing else
        else {
            throw RelayError.of("NAME_NOT_FOUND", `name '${name}' not found`);
        }
    }

    /** Find the machine serving a space by its address through the directory's replica. */
    async #locateSpace(name: string, address: SpaceAddress): Promise<Destination> {
        // find the space through the replicated claims, then its placement
        const named = await this.#directory.find(space, address);
        if (named === undefined) {
            throw RelayError.of("NAME_NOT_FOUND", `name '${name}' not found`);
        }

        return this.#locatePlacement(name, named.id);
    }

    /** Find the machine a space is placed at through the directory's replica. */
    async #locatePlacement(name: string, spaceId: Identifier<"space">): Promise<Destination> {
        // route to the placement's machine
        const [placed] = await Placement.find(this.#view, [spaceId]);
        if (placed !== undefined) {
            return this.#destination(placed.machine);
        }

        // refuse a space without a placement, until a machine runs it when it has a name
        const origin = await this.#directory.origin(spaceId);
        if (origin === undefined) {
            throw RelayError.of("NAME_NOT_FOUND", `name '${name}' not found`);
        } else {
            throw RelayError.of(
                "SPACE_UNAVAILABLE",
                `space '${name}' is unavailable: no machine runs it yet`,
            );
        }
    }

    /** Find a standing machine of any region by its name within its account. */
    async #locateMachine(name: string, handle: string, machineName: string): Promise<Destination> {
        // find the account by its handle, and its live machine by name
        const accountId = await this.#directory.account(handle);
        const [named] =
            accountId === undefined
                ? []
                : await this.#view
                      .read(machine.table)
                      .findMany({ where: machine.address.match(accountId, machineName) });
        if (named === undefined) {
            throw RelayError.of("NAME_NOT_FOUND", `name '${name}' not found`);
        }

        return this.#destination(named.id);
    }

    /** Find where a machine's requests go. */
    async #destination(machineId: Identifier<"machine">): Promise<Destination> {
        // refuse a machine without an answering endpoint, with a wait while it may reconnect
        const published = await this.#view
            .read(endpoint.table)
            .findFirst({ where: { parent: { id: machineId } } });
        if (published === undefined || !Endpoint.isAnswering(published, this.#clock.now())) {
            const named = await this.#machine(machineId);
            const retry = { retryAfter: RECONNECT_RETRY_MILLISECONDS };

            // wait for a known machine to reconnect its tunnel
            if (named !== undefined) {
                throw RelayError.of(
                    "MACHINE_UNAVAILABLE",
                    `'${named.name}' is unavailable: disconnected`,
                    retry,
                );
            }
            // wait for the directory's first sync to learn the machine
            else if (!(await this.#isSynced())) {
                throw RelayError.of(
                    "MACHINE_UNAVAILABLE",
                    `machine '${machineId}' is unavailable: the directory is syncing`,
                    retry,
                );
            }
            // refuse a machine the synced directory lacks
            else {
                throw RelayError.of(
                    "MACHINE_UNAVAILABLE",
                    `machine '${machineId}' is unavailable: not in the directory`,
                );
            }
        }

        // route through its tunnel here, else to the relay with its tunnel or its own URL
        return this.isHere(published)
            ? { kind: "tunnel", machineId }
            : { kind: "endpoint", url: published.relay ?? published.url };
    }

    /** Read a live machine's origin, absent once deleted. */
    async #machine(
        machineId: Identifier<"machine">,
    ): Promise<{ readonly name: string } | undefined> {
        const replicated = await this.#view
            .read(machine.table)
            .findFirst({ where: { id: machineId, deletedAt: { isNull: true } } });

        return replicated === undefined
            ? undefined
            : { name: MachineOrigin.format(machineId, this.universe.domains.machine) };
    }

    /** Report whether a machine has a standing key, unrevoked, unsuspended and unexpired. */
    async #isKeyed(machineId: Identifier<"machine">, now: number): Promise<boolean> {
        const standing = await this.#view.read(key.table).findFirst({
            where: {
                parent: { type: machine.name, id: machineId },
                revokedAt: { isNull: true },
                suspendedAt: { isNull: true },
                expiresAt: { gt: now },
            },
        });

        return standing !== undefined;
    }
}
