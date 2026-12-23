import type { UniverseDefinition } from "@destack/universe";
import { testSimulation } from "@destack/test/world";
import { Failure } from "@destack/error";
import { type ClientSocket, type Environment, MemoryWebSocket, Pipe } from "@destack/environment";
import { MachineOrigin } from "@destack/account/address";
import { endpoint, type Endpoint, type RegionCode, Region } from "@destack/account/object";
import { PackageMount } from "@destack/object";
import accountPackage from "@destack/account/package";
import type { TestPerson } from "@destack/account/test";
import { Simulation, type SimulatedClock } from "@destack/environment/simulation";
import { ObjectCollection } from "@destack/object/client";
import { Identifier } from "@destack/schema";
import { TelemetryScope } from "@destack/telemetry";
import { TestTelemetry } from "@destack/telemetry/test";
import { TEST_UNIVERSE, type TestMachine, TestUniverse } from "@destack/universe/test";
import relayPackage from "../package.ts";
import {
    type Renewal,
    TUNNEL_TOKEN_LIFETIME_MILLISECONDS,
    TunnelClient,
    type TunnelClientOptions,
} from "@destack/tunnel";
import { TestRelay } from "./relay.ts";

/** The regions of the universe, each with its managed machine. */
const REGIONS: UniverseDefinition["regions"] = [
    { code: "eu", name: "Europe", relay: "https://relay-eu.machine.test", countries: ["DE"] },
    {
        code: "us",
        name: "United States",
        relay: "https://relay-us.machine.test",
        countries: ["US"],
    },
];

/** The handle of the account the computer belongs to. */
const HANDLE = "example";

/** The name of the space the computer serves. */
const SPACE = "work";

/** The origin the computer publishes as it enrolls, where nothing listens. */
const COMPUTER_ORIGIN = "https://computer.test/";

/** Timings short enough for scenarios to watch renewals and reconnects. */
const QUICK = {
    heartbeat: 100,
    retry: { initialInterval: 20, maximumInterval: 40 },
} as const;

/** What a relay answers a request: its body, or its refusal's code, reason and message. */
export type RelayAnswer = string | readonly [string, string, string];

/** A person's computer serving a space of their account through relays, in a simulated universe. */
export class TestTunnelMachine implements AsyncDisposable {
    /** The simulation the universe, the relays and the computer run in. */
    readonly simulation: Simulation;
    /** The universe whose names the relays route. */
    readonly universe: TestUniverse;
    /** The owner of the computer's account. */
    readonly owner: TestPerson;
    /** The computer, enrolled as a personal machine of the account. */
    readonly machine: TestMachine;
    /** The account the computer belongs to. */
    readonly accountId: Identifier<"account">;
    /** The space the computer serves. */
    readonly spaceId: Identifier<"space">;
    /** The requests the computer answered, as method and URL. */
    readonly received: string[] = [];
    /** The headers of each request the computer answered, in order. */
    readonly heads: (readonly [string, string])[][] = [];
    /** The signals of the requests the managed machines answered, in order. */
    readonly signals: AbortSignal[] = [];
    /** The names the relays told the computer they route to it, in order. */
    readonly names: string[] = [];
    /** The telemetry recording the exceptions the relays, tunnels and computer captured. */
    readonly telemetry: TestTelemetry;
    /** The managed machine of each region opened so far. */
    readonly #hosts = new Map<RegionCode, TestMachine>();
    /** The relays, tunnels and listeners started, stopped in reverse on disposal. */
    readonly #started = new AsyncDisposableStack();
    /** The relays started so far. */
    #relays = 0;

    /** The world the computer runs in, as its node. */
    get environment(): Environment {
        return this.simulation.environment("computer");
    }

    /** Wrap an enrolled computer and the space it serves. */
    private constructor(fields: {
        readonly simulation: Simulation;
        readonly universe: TestUniverse;
        readonly owner: TestPerson;
        readonly machine: TestMachine;
        readonly accountId: Identifier<"account">;
        readonly spaceId: Identifier<"space">;
    }) {
        // take the simulation, the universe and the owner
        this.simulation = fields.simulation;
        this.telemetry = TestTelemetry.of(fields.simulation.telemetry);
        this.universe = fields.universe;
        this.owner = fields.owner;

        // take the computer, its account and its space
        this.machine = fields.machine;
        this.accountId = fields.accountId;
        this.spaceId = fields.spaceId;
    }

    /** Enroll a computer of the example account in a region, Europe by default. */
    static async open(code: RegionCode = "eu"): Promise<TestTunnelMachine> {
        // run the universe in a simulation, driving its opening
        const simulation = testSimulation();

        return await TestTunnelMachine.#open(simulation, code);
    }

    /** Open the universe on a simulation, granting relay tokens, and enroll the computer. */
    static async #open(simulation: Simulation, code: RegionCode): Promise<TestTunnelMachine> {
        // open the universe, closed again should the enrollment fail
        await using opening = new AsyncDisposableStack();
        const universe = await TestUniverse.open({
            regions: REGIONS,
            simulation,
        });
        opening.use(universe);

        // create the example account in the region as its owner
        const owner = await universe.signIn("owner@example.test");
        const client = owner.client(accountPackage);
        const created = await client.account.create({
            scope: owner.id,
            handle: HANDLE,
            name: "Example",
            kind: "shared",
            region: Region.reference(code),
        });

        // enroll the computer, and place the work space on it
        const enrolled = await universe.enroll(owner, created.id, COMPUTER_ORIGIN);
        const space = await client.space.create({
            accountId: created.id,
            name: SPACE,
            title: SPACE,
            machine: enrolled.id,
        });
        const computer = new TestTunnelMachine({
            simulation,
            universe,
            owner,
            machine: enrolled,
            accountId: created.id,
            spaceId: space.id,
        });
        opening.move();

        return computer;
    }

    /** The clock the universe, the relays and the computer run on. */
    get clock(): SimulatedClock {
        return this.simulation.clock;
    }

    /** The name of the notes app of the computer's space. */
    get notes(): string {
        return `notes--${SPACE}--${HANDLE}.destack.space`;
    }

    /** Read the name of the computer itself. */
    async computer(): Promise<string> {
        const { name } = await this.accounts(this.machine).machine.get({
            scope: this.accountId,
            id: this.machine.id,
        });

        return `${name}--${HANDLE}.destack.computer`;
    }

    /** Run the simulation until a condition holds, within a relay token's lifetime of its time. */
    async until(condition: () => Promise<boolean> | boolean): Promise<void> {
        await this.simulation.until(condition, TUNNEL_TOKEN_LIFETIME_MILLISECONDS);
    }

    /** Open a region's managed machine once, which hosts its relays and serves its spaces. */
    async host(code: RegionCode): Promise<TestMachine> {
        const opened = this.#hosts.get(code) ?? (await this.universe.machine(code));
        this.#hosts.set(code, opened);

        return opened;
    }

    /** Start a region's relay on its managed machine, Europe by default. */
    async relay(
        options: {
            readonly region?: RegionCode;
            readonly hostname?: string;
            readonly names?: readonly string[];
        } = {},
    ): Promise<TestRelay> {
        // serve the relay as its region's managed machine hosts it, on a node of its own
        const { region: code = "eu", hostname = `${code}.relay.test`, ...rest } = options;
        const relay = await TestRelay.open({
            ...rest,
            hostname,
            universe: this.universe,
            host: await this.host(code),
            environment: this.simulation.environment(`relay-${this.#relays}`),
        });
        this.#relays += 1;
        this.#started.use(relay);

        // wait until its replicas reached the universe
        await this.until(() => relay.isCaughtUp());

        return relay;
    }

    /** Stop a relay before the scenario ends. */
    async stop(relay: TestRelay): Promise<void> {
        await relay[Symbol.asyncDispose]();
    }

    /** Wait until the relays' replicas reached the universe as of now. */
    async waitCaughtUp(...relays: readonly TestRelay[]): Promise<void> {
        await this.until(async () => {
            const caughtUp = await Promise.all(relays.map((relay) => relay.isCaughtUp()));

            return caughtUp.every(Boolean);
        });
    }

    /** Read the computer's endpoint as the universe stores it, absent before it publishes. */
    async endpoint(): Promise<Endpoint | undefined> {
        return this.universe.storage.database
            .snapshot()
            .read(endpoint.table)
            .findFirst({ where: { parent: { id: this.machine.id } } });
    }

    /** Read the computer's origin, by its identifier, which a rename leaves as it is. */
    origin(): string {
        return MachineOrigin.format(this.machine.id, TEST_UNIVERSE.domains.machine);
    }

    /** Open a forwarded upgrade's socket in the computer, greeting each message. */
    #greet(upgrade: Request): ClientSocket {
        // record the upgrade as the computer's other requests
        const url = new URL(upgrade.url);
        this.received.push(`WEBSOCKET ${url.host}${url.pathname}`);

        // answer each message with a greeting, and confirm a close, once open
        const socket: MemoryWebSocket = new MemoryWebSocket(
            upgrade.url,
            (message) => socket.received(`hello ${String(message)}`),
            (code, reason) => socket.closed(code, reason),
        );
        queueMicrotask(() => socket.opened(""));

        return socket;
    }

    /** Open a tunnel from the computer to a relay, which publishes its endpoint at each renewal. */
    async tunnel(
        relay: TestRelay,
        options: Partial<TunnelClientOptions> = {},
    ): Promise<TunnelClient> {
        // record each renewal's name, unless the scenario renews itself, and publish the tunnel
        const {
            renewed = (renewal: Renewal) => void this.names.push(renewal.name),
            websocket = (upgrade: Request) => this.#greet(upgrade),
            ...rest
        } = options;
        const first = Promise.withResolvers<void>();
        const renew = (renewal: Renewal, url: string) => {
            // publish the tunnel as the machine, as a machine does on each renewal
            const published = this.accounts(this.machine).machine.relay({
                accountId: this.accountId,
                id: this.machine.id,
                url: new URL(url).origin,
                lapsesAt: renewal.lapsesAt,
            });
            Promise.all([Promise.resolve(renewed(renewal, url)), published]).then(
                () => first.resolve(),
                (error: unknown) =>
                    TelemetryScope.of(
                        import.meta.destack.package,
                        this.environment.telemetry,
                    ).captureException(error),
            );
        };

        // dial with the computer's relay tokens, recording and greeting each request
        const client = TunnelClient.open({
            url: async () => relay.url,
            machineId: this.machine.id,
            token: (audience) => this.machine.token(audience, TUNNEL_TOKEN_LIFETIME_MILLISECONDS),
            fetch: async (request) => {
                // record the request, and greet it with its method, path and body
                const url = new URL(request.url);
                this.received.push(`${request.method} ${url.host}${url.pathname}`);
                this.heads.push([...request.headers]);
                const body = request.body === null ? "" : ` ${await request.text()}`;

                return new Response(`hello ${request.method} ${url.pathname}${body}`);
            },
            renewed: renew,
            websocket,
            changed: () => {},
            heartbeat: QUICK.heartbeat,
            retry: QUICK.retry,
            environment: this.simulation.environment("computer"),
            ...rest,
        });
        this.#started.defer(() => client.close());

        // return once the tunnel opened, the computer handled its first renewal, the relay follows it and published the tunnel
        await Promise.all([client.opened(), first.promise]);
        await this.until(async () => {
            const published = await this.endpoint();

            return (await relay.isCaughtUp()) && published?.relay === new URL(relay.url).origin;
        });

        return client;
    }

    /** Serve a region's managed machine at its declared origin, answering with a label. */
    managed(code: RegionCode, label: string): void {
        // listen at the origin, answering the label, the Forwarded header and the redirect mode
        const origin = new URL(this.universe.machineOrigin(code));
        const node = `cloud-${label}`;
        const { compression } = this.simulation.environment(node);
        const listener = this.simulation.network.server(node).http({
            hostname: origin.hostname,
            port: Number(origin.port || "443"),
            fetch: (request) => {
                // answer as text, else gzip-encoded
                this.signals.push(request.signal);
                const text = `${label} ${request.headers.get("forwarded")} ${request.redirect}`;
                if (new URL(request.url).pathname !== "/gzip") {
                    return new Response(text);
                }
                const encoded = Pipe.through(
                    new Blob([text]).stream(),
                    compression.compress("gzip"),
                );

                return new Response(encoded, { headers: { "content-encoding": "gzip" } });
            },
        });
        this.#started.defer(() => listener.stop(true));
    }

    /** Create a space of the account on the region's managed machine, as its owner. */
    async place(name: string): Promise<Identifier<"space">> {
        const created = await this.owner.client(accountPackage).space.create({
            accountId: this.accountId,
            name,
            title: name,
        });

        return created.id;
    }

    /** Request a path of a name through a relay, answering the body or the refusal. */
    async request(
        relay: TestRelay,
        name: string,
        path: string,
        request: RequestInit = {},
    ): Promise<RelayAnswer> {
        // ask the relay's listener for the name, driving the simulation until it answers
        const headers = new Headers(request.headers);
        headers.set("host", name);
        const asked = this.simulation.network
            .of("caller")
            .fetch(new Request(`${relay.origin}${path}`, { ...request, headers }));
        const response = await asked;

        // answer the body, or the refusal's code, reason and message
        if (response.ok) {
            return response.text();
        }
        const { code, reason, message } = await Failure.read(response);

        return [code, reason, message];
    }

    /** List the tunnel events the relays emitted, with their attributes, oldest first. */
    tunnels(): (readonly [string, Readonly<Record<string, unknown>>])[] {
        return this.telemetry
            .records()
            .flatMap((record) =>
                record.scope === relayPackage.name &&
                record.event?.startsWith("destack.tunnel.") === true
                    ? [[record.event, record.attributes] as const]
                    : [],
            );
    }

    /** Call the account package as a machine, the computer by default. */
    accounts(caller: TestMachine = this.machine) {
        return ObjectCollection.http(
            accountPackage,
            {
                url: PackageMount.url(caller.universe.origin, accountPackage.id),
                fetch: caller.fetch(accountPackage.id),
            },
            this.simulation.environment(caller.id),
        );
    }

    /** Refuse exceptions the scenario left untaken, then stop everything it started. */
    async [Symbol.asyncDispose](): Promise<void> {
        try {
            // refuse the exceptions before the closes add their own
            this.telemetry[Symbol.dispose]();
        } finally {
            // stop the tunnels, listeners and relays, then the universe
            await this.#started.disposeAsync();
            await this.universe[Symbol.asyncDispose]();
        }
    }
}
