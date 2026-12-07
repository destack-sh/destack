import { TelemetryScope } from "@destack/telemetry";
import { RetryPolicy } from "@destack/environment";
import {
    PING_MESSAGE,
    PONG_MESSAGE,
    Renewal,
    Session,
    type Stream,
    TunnelProtocol,
    WebSocketFrame,
} from "../session/index.ts";
import { type ClientSocket, type Environment, WebSocketMessage } from "@destack/environment";
import { type Identifier, schema } from "@destack/schema";
import { PackageId } from "@destack/package";
import { TunnelError } from "../error/index.ts";

/** The lifetime a machine asks for its tunnel token: ten minutes, the longest an issuer grants. */
export const TUNNEL_TOKEN_LIFETIME_MILLISECONDS = 10 * 60_000;

/** The path below a relay's origin machines open and renew their tunnels at. */
export const TUNNEL_PATH = "/tunnel";

/** The relay's metadata of its tunnel, at the well-known path RFC 9728 3.1 inserts before it. */
export const TUNNEL_METADATA_PATH = `/.well-known/oauth-protected-resource${TUNNEL_PATH}`;

/** How often a machine probes its tunnel: 15 s, under Cloudflare's 100 s idle WebSocket timeout. */
const HEARTBEAT_MILLISECONDS = 15_000;

/** The share of a token's lifetime a machine waits before renewing it: 80%, as kubelet does. */
const RENEWAL_SHARE = 0.8;

/** The status a machine answers a forwarded request with when its handler gives no answer. */
const BAD_GATEWAY = 502;

/** The status of a stream carrying an opened WebSocket, as RFC 8441 answers it. */
const SWITCHED = 200;

/** The WebSocket close code refusing a message's data type, from RFC 6455 section 7.4.1. */
const UNSUPPORTED_DATA = 1003;

/** The WebSocket close code of a finished connection, from RFC 6455 section 7.4.1. */
const NORMAL_CLOSURE = 1000;

/** How a machine waits before dialing again: 0.5 s doubling to 30 s, with AWS's full jitter. */
const RETRY = RetryPolicy.of({ initialInterval: 500, maximumInterval: 30_000, jitter: "full" });

/** Whether a machine's tunnel is open, or dialing its relay until it opens again. */
export const TUNNEL_STATUSES = ["open", "dialing"] as const;

/** Whether a machine's tunnel is open or dialing. */
export type TunnelStatus = (typeof TUNNEL_STATUSES)[number];

/** A relay's metadata of its tunnel (RFC 9728 2): the resource the machine's tokens are for. */
export const TunnelMetadata = schema.object({
    /** The relay's package as an OAuth resource, the `aud` of the tokens it accepts. */
    resource: schema.string().min(1),
});
/** A relay's metadata of its tunnel. */
export type TunnelMetadata = schema.Infer<typeof TunnelMetadata>;

/** How a machine runs its tunnel. */
export interface TunnelClientOptions {
    /** Read the relay's tunnel URL before each dial. */
    readonly url: () => Promise<string>;
    /** The machine dialing, whose identifier seeds the backoff's jitter. */
    readonly machineId: Identifier<"machine">;
    /** Read the machine's current access token for the package the relay names as its resource. */
    readonly token: (audience: PackageId) => Promise<string>;
    /** Answer a request the relay forwards. */
    readonly fetch: (request: Request) => Promise<Response>;
    /** Open in the machine a WebSocket whose upgrade the relay forwards. */
    readonly websocket: (upgrade: Request) => ClientSocket;
    /** Learn the machine's name, its tunnel's lapse and the relay's URL at each renewal. */
    readonly renewed: (renewal: Renewal, url: string) => void;
    /** Learn that the tunnel opened, or ended and dials again, until the client closes. */
    readonly changed: (status: TunnelStatus) => void;
    /** How often to probe the tunnel's liveness, in milliseconds. */
    readonly heartbeat?: number;
    /** How to wait between attempts, below the policy's interval. */
    readonly retry?: Partial<RetryPolicy>;
    /** The clock the tunnel waits its heartbeats and retries on, and the network it dials. */
    readonly environment: Environment;
}

/** A machine's tunnel to its relay, dialed again with backoff whenever it ends until closed. */
export class TunnelClient {
    /** How the tunnel runs. */
    readonly #options: TunnelClientOptions;
    /** The instruments capturing the failed dials, renewals and forwarded requests. */
    readonly #instruments: TelemetryScope;
    /** How to wait between attempts. */
    readonly #retry: RetryPolicy;
    /** How often to probe the tunnel's liveness, in milliseconds. */
    readonly #heartbeat: number;
    /** Stops the dialing loop. */
    readonly #stopping = new AbortController();
    /** The session over the open tunnel, absent while dialing. */
    #session: Session | undefined;
    /** The callers waiting for the tunnel to open, absent while none wait. */
    #waiting: PromiseWithResolvers<void> | undefined;
    /** The dialing loop. */
    #running: Promise<void> | undefined;

    /** Create a tunnel as the options describe. */
    private constructor(options: TunnelClientOptions) {
        // store the options, the client's instruments and its retry policy
        this.#options = options;
        this.#instruments = TelemetryScope.of(
            import.meta.destack.package,
            options.environment.telemetry,
        );
        this.#retry = RetryPolicy.of({ ...RETRY, ...options.retry });
        this.#heartbeat = options.heartbeat ?? HEARTBEAT_MILLISECONDS;
    }

    /** Dial a relay, dialing again after each end until closed. */
    static open(options: TunnelClientOptions): TunnelClient {
        const client = new TunnelClient(options);
        client.#running = client.#run();

        return client;
    }

    /** Wait until the tunnel is open and refuse when the client closes first. */
    opened(): Promise<void> {
        // answer at once while open or closed
        if (this.#session !== undefined) {
            return Promise.resolve();
        } else if (this.#stopping.signal.aborted) {
            return Promise.reject(
                TunnelError.of("CLIENT_UNAVAILABLE", "tunnel client is unavailable: closed"),
            );
        }

        // wait for the next open
        this.#waiting ??= Promise.withResolvers<void>();

        return this.#waiting.promise;
    }

    /** End the tunnel and stop dialing. */
    async close(): Promise<void> {
        // stop dialing, and refuse the callers still waiting
        this.#stopping.abort();
        this.#waiting?.reject(
            TunnelError.of("CLIENT_UNAVAILABLE", "tunnel client is unavailable: closed"),
        );
        this.#waiting = undefined;

        // wait for the loop to end
        await this.#running;
    }

    /** Dial until closed, waiting a jittered delay after each ended tunnel. */
    async #run(): Promise<void> {
        let failures = 0;
        while (!this.#stopping.signal.aborted) {
            // dial, counting failures from the first again after a tunnel that opened
            const ended = await this.#dial();
            if (ended.isOpened) {
                failures = 1;
            } else if (!this.#stopping.signal.aborted) {
                failures += 1;
                this.#instruments.captureMessage(
                    `tunnel to ${ended.url ?? "its relay"} did not open: ${ended.reason}`,
                    { level: "warn" },
                );
            }

            // wait out the backoff, jittered by the machine and the failure count
            const drawn = RetryPolicy.draw(`${this.#options.machineId} ${failures}`);
            const isWaited = await RetryPolicy.pause(
                this.#retry,
                failures,
                this.#options.environment.clock,
                this.#stopping.signal,
                () => drawn,
            );
            if (!isWaited) {
                return;
            }
        }
    }

    /** Dial the relay once and resolve how the dial ended. */
    async #dial(): Promise<DialEnd> {
        // read the relay's URL, which the backoff reads again after a failure
        let url: string;
        try {
            url = await this.#options.url();
        } catch (error) {
            return {
                url: undefined,
                isOpened: false,
                reason: `reading its URL failed: ${String(error)}`,
            };
        }

        // connect with the machine's token for the resource the relay names
        let socket: ClientSocket;
        let audience: PackageId;
        try {
            audience = await this.#audience(url);
            socket = await this.#connect(url, audience);
        } catch (error) {
            // end a dial that failed to connect, which the backoff retries
            return { url, isOpened: false, reason: `dialing failed: ${String(error)}` };
        }

        // follow the socket and the client's close until the dial ends
        const dial: Dial = {
            url,
            socket,
            audience,
            following: new AbortController(),
            ended: Promise.withResolvers<DialEnd>(),
            session: undefined,
            renewal: undefined,
            isAlive: true,
        };
        this.#follow(dial);

        return dial.ended.promise;
    }

    /** Read the package the relay names as its tunnel's resource in its metadata (RFC 9728). */
    async #audience(tunnel: string): Promise<PackageId> {
        // fetch the metadata beside the tunnel
        const url = new URL(TUNNEL_METADATA_PATH, tunnel);
        const response = await this.#options.environment.network.fetch(new Request(url.href));
        if (!response.ok) {
            throw TunnelError.of(
                "METADATA_UNREACHABLE",
                `could not read tunnel metadata from '${url.href}': HTTP ${response.status}`,
            );
        }

        // read the package of its resource
        const metadata = TunnelMetadata.parse(await response.json());

        return PackageId.ofResource(metadata.resource);
    }

    /** Open a socket to the relay that offers the machine's token as a subprotocol. */
    async #connect(tunnel: string, audience: PackageId): Promise<ClientSocket> {
        // address the relay's tunnel over WebSocket
        const url = new URL(tunnel);
        url.protocol = url.protocol === "https:" ? "wss:" : "ws:";

        // offer the machine's token
        const token = await this.#options.token(audience);

        return this.#options.environment.network.websocket(url.href, TunnelProtocol.offer(token));
    }

    /** Listen to the client's close and the socket's events for one dial. */
    #follow(dial: Dial): void {
        // drop the socket when the client closes
        const drop = () => this.#drop(dial, "the client closed");
        this.#stopping.signal.addEventListener("abort", drop, {
            once: true,
            signal: dial.following.signal,
        });
        if (this.#stopping.signal.aborted) {
            drop();
        }

        // run the session over the socket's events
        const socket = dial.socket;
        socket.addEventListener("open", () => this.#start(dial));
        socket.addEventListener("message", (event) => this.#receive(dial, event));
        socket.addEventListener("close", (event) => this.#end(dial, event));
    }

    /** Start a session over an opened socket. */
    #start(dial: Dial): void {
        // run the session over the socket
        const socket = dial.socket;
        const session = new Session(
            { send: (message) => socket.send(message), close: () => socket.close() },
            "client",
            { accept: (stream) => void this.#answer(stream) },
        );
        dial.session = session;

        // probe liveness each heartbeat
        void this.#beat(dial);

        // open the tunnel once the relay answers its first ping, unless the dial ended meanwhile
        session.ping().then(
            () => {
                if (!dial.following.signal.aborted) {
                    this.#release(dial, session);
                }
            },
            () => {},
        );
    }

    /** Open the tunnel over a session the relay answered, and renew its token near each lapse. */
    #release(dial: Dial, session: Session): void {
        // release the callers
        this.#session = session;
        this.#waiting?.resolve();
        this.#waiting = undefined;
        this.#options.changed("open");

        // learn the machine's name and its token's lifetime
        void this.#schedule(dial, session, 0);
    }

    /** Pass a binary frame to the session, and take a liveness answer. */
    #receive(dial: Dial, event: MessageEvent): void {
        // read a binary frame
        if (event.data instanceof ArrayBuffer) {
            dial.session?.receive(new Uint8Array(event.data));
        }
        // take the answer to a liveness probe
        else if (event.data === PONG_MESSAGE) {
            dial.isAlive = true;
        }
        // warn of the refusal a relay states as text, and close
        else {
            this.#instruments.captureMessage(
                `relay refused the tunnel to ${dial.url}: '${String(event.data)}'`,
                { level: "warn" },
            );
            dial.socket.close(UNSUPPORTED_DATA, "the relay sends binary frames only");
        }
    }

    /** Close the socket and end the dial for a reason. */
    #drop(dial: Dial, reason: string): void {
        dial.socket.close(NORMAL_CLOSURE, reason);
        this.#end(dial, { code: NORMAL_CLOSURE, reason });
    }

    /** End the dial once with its close, resolving how it ended. */
    #end(dial: Dial, closed: Pick<CloseEvent, "code" | "reason">): void {
        if (dial.following.signal.aborted) {
            return;
        }

        // forget the session, noting whether the tunnel opened
        const session = dial.session;
        const isOpened = this.#session === session && session !== undefined;
        this.#session = undefined;

        // stop following the client's close, probing and renewing
        dial.following.abort();
        dial.renewal?.abort();

        // end the session's streams, and tell an opened tunnel dialing again unless the client closed
        session?.terminate();
        dial.ended.resolve({
            url: dial.url,
            isOpened,
            reason: `closed with ${String(closed.code)} '${closed.reason}'`,
        });
        if (isOpened && !this.#stopping.signal.aborted) {
            this.#options.changed("dialing");
        }
    }

    /** Probe the tunnel's liveness each heartbeat until the dial ends. */
    async #beat(dial: Dial): Promise<void> {
        const { signal } = dial.following;
        while (await this.#sleep(this.#heartbeat, signal)) {
            // drop a socket whose last probe the relay did not answer
            if (!dial.isAlive) {
                this.#drop(dial, "the relay did not answer a probe");

                return;
            }

            // probe again for the relay to answer without waking
            dial.isAlive = false;
            dial.socket.send(PING_MESSAGE);
        }
    }

    /** Renew the tunnel's token after a delay, replacing a scheduled renewal. */
    async #schedule(dial: Dial, session: Session, delay: number): Promise<void> {
        // replace the scheduled renewal, ending with the dial
        dial.renewal?.abort();
        const renewal = new AbortController();
        dial.renewal = renewal;
        const signal = AbortSignal.any([renewal.signal, dial.following.signal]);
        if (!(await this.#sleep(delay, signal))) {
            return;
        }

        // renew again near the renewed token's lapse, or after a heartbeat once it fails
        try {
            const renewed = await this.#renew(dial, session);
            const lifetime = renewed.lapsesAt - this.#options.environment.clock.now();
            void this.#schedule(dial, session, lifetime * RENEWAL_SHARE);
        } catch (error) {
            if (!session.isClosed) {
                this.#instruments.captureException(error);
                void this.#schedule(dial, session, this.#heartbeat);
            }
        }
    }

    /** Wait some milliseconds of the clock, answering false once the signal aborts. */
    async #sleep(milliseconds: number, signal: AbortSignal): Promise<boolean> {
        return this.#options.environment.clock.sleep(milliseconds, signal).then(
            () => true,
            () => false,
        );
    }

    /** Renew the tunnel's token through a stream to the relay, learning the machine's name. */
    async #renew(dial: Dial, session: Session): Promise<Renewal> {
        // renew with the current token
        const token = await this.#options.token(dial.audience);
        const response = await session.fetch(
            new Request(dial.url, {
                method: "PUT",
                headers: { authorization: `Bearer ${token}` },
            }),
        );
        if (!response.ok) {
            throw TunnelError.of(
                "RENEWAL_UNREACHABLE",
                `could not renew the tunnel: HTTP ${response.status} '${await response.text()}'`,
            );
        }

        // learn the name the relay routes to the machine and the tunnel's lapse
        const renewal = Renewal.parse(await response.json());
        this.#options.renewed(renewal, dial.url);

        return renewal;
    }

    /** Answer a request the relay forwards, carrying a WebSocket upgrade's socket on the stream. */
    async #answer(stream: Stream): Promise<void> {
        // read the relay's request, carrying an upgrade's socket on the stream
        const request = stream.request();
        if (stream.head.protocol === "websocket") {
            await this.#socket(stream, request);

            return;
        }
        let response: Response;
        try {
            // answer a forwarded request
            response = await this.#options.fetch(request);
        } catch (error) {
            this.#instruments.captureException(error);
            response = new Response(null, { status: BAD_GATEWAY });
        }

        // send it, and stop the rest of a body the handler left unread unless the relay dropped the stream
        await stream.respond(response);
        if (request.body !== null && !request.bodyUsed && !request.signal.aborted) {
            await request.body.cancel();
        }
    }

    /** Open a WebSocket the relay forwards, its messages on the stream as RFC 8441 has it. */
    async #socket(stream: Stream, upgrade: Request): Promise<void> {
        // open the socket in the machine, framing its messages and its close for the relay in order
        const socket = this.#options.websocket(upgrade);
        const frames = new TransformStream<Uint8Array, Uint8Array>();
        const writer = frames.writable.getWriter();
        const send = (frame: WebSocketFrame) => {
            // close the socket once the relay dropped the stream
            writer.write(frame.encode()).catch(() => socket.close());
        };
        socket.addEventListener("message", (event) => {
            send(WebSocketFrame.message(WebSocketMessage.of(event.data)));
        });
        socket.addEventListener("close", (event) => {
            send(WebSocketFrame.close(event.code, event.reason));
            writer.close().catch(() => undefined);
        });

        // refuse a socket that closes before it opens
        const isOpen = await new Promise<boolean>((resolve) => {
            socket.addEventListener("open", () => resolve(true), { once: true });
            socket.addEventListener("close", () => resolve(false), { once: true });
        });
        if (!isOpen) {
            await stream.respond(new Response(null, { status: BAD_GATEWAY }));

            return;
        }

        // answer with its subprotocol and its frames, and hand it the relay's frames
        const headers = socket.protocol === "" ? {} : { "sec-websocket-protocol": socket.protocol };
        await Promise.all([
            stream.respond(new Response(frames.readable, { status: SWITCHED, headers })),
            WebSocketFrame.deliver(stream.readable, {
                send: async (message) => socket.send(message),
                close: (code, reason) => socket.close(code, reason),
            }),
        ]);
    }
}

/** One dial's socket and the session over it. */
interface Dial {
    /** The relay's tunnel URL the dial read. */
    readonly url: string;
    /** The socket to the relay. */
    readonly socket: ClientSocket;
    /** The package the relay names as its resource, the audience of the machine's tokens. */
    readonly audience: PackageId;
    /** Stops following the client's close once the dial ends. */
    readonly following: AbortController;
    /** Resolves how the dial ended once it ends. */
    readonly ended: PromiseWithResolvers<DialEnd>;
    /** The session over the socket, absent until the socket opens. */
    session: Session | undefined;
    /** Stops the scheduled token renewal, absent until the tunnel opens. */
    renewal: AbortController | undefined;
    /** Whether the relay answered the last liveness probe. */
    isAlive: boolean;
}

/** How a dial ended: whether its tunnel opened, and why it ended. */
interface DialEnd {
    /** The relay's tunnel URL, absent when reading it failed. */
    readonly url: string | undefined;
    /** Whether the tunnel opened before the dial ended. */
    readonly isOpened: boolean;
    /** Why the dial ended: its failure, or the socket's close code and reason. */
    readonly reason: string;
}
