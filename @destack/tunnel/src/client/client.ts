import { TelemetryScope } from "@destack/telemetry";
import { Failure } from "@destack/error";
import {
    Backoff,
    Deadline,
    LASTING_FAILURE_MILLISECONDS,
    RetryPolicy,
    SocketProbe,
    TaskGroup,
} from "@destack/environment";
import {
    GoAwayCode,
    PING_MESSAGE,
    PONG_MESSAGE,
    Renewal,
    Session,
    type Stream,
    TunnelProtocol,
    WebSocketFrame,
} from "../session/index.ts";
import {
    type ClientSocket,
    type Environment,
    REFUSAL_PROTOCOL,
    WebSocketClosure,
    WebSocketMessage,
} from "@destack/environment";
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
export const TunnelMetadata = schema
    .object({
        /** The relay's package as an OAuth resource, the `aud` of the tokens it accepts. */
        resource: schema.string().min(1),
    })
    .strip();
/** A relay's metadata of its tunnel. */
export type TunnelMetadata = schema.Infer<typeof TunnelMetadata>;

/** How a machine runs its tunnel. */
export interface TunnelClientOptions {
    /** Read the relay's tunnel URL before each dial, ending in `/tunnel`. */
    readonly url: () => Promise<string>;
    /** The machine, which also seeds the jitter of the backoff. */
    readonly machineId: Identifier<"machine">;
    /** Read the machine's access token for the relay's package. */
    readonly token: (audience: PackageId) => Promise<string>;
    /** Serve a request the relay forwards (a thrown error becomes a 502). */
    readonly fetch: (request: Request) => Promise<Response>;
    /** Open a socket in the machine for an upgrade the relay forwards. */
    readonly websocket: (upgrade: Request) => ClientSocket;
    /** Receive each `Renewal` and the relay's URL. */
    readonly renewed: (renewal: Renewal, url: string) => void;
    /** Receive each `TunnelStatus` until `TunnelClient.close`. */
    readonly changed: (status: TunnelStatus) => void;
    /** The interval of the liveness probe in milliseconds, 15 seconds by default. */
    readonly heartbeat?: number;
    /** The backoff between dials, 0.5 to 30 seconds by default. */
    readonly retry?: Partial<RetryPolicy>;
    /** The clock, network and telemetry of the tunnel. */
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
    /** The dial loop. */
    readonly #tasks = new TaskGroup();
    /** The session over the open tunnel, absent while dialing. */
    #session: Session | undefined;
    /** The callers waiting for the tunnel to open, absent while none wait. */
    #waiting: PromiseWithResolvers<void> | undefined;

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

    /** Dial a relay, and dial again after each drop until `TunnelClient.close`. */
    static open(options: TunnelClientOptions): TunnelClient {
        const client = new TunnelClient(options);
        client.#tasks.run((signal) => client.#run(signal));

        return client;
    }

    /** Wait until the tunnel is open, and reject when the client closes first. */
    opened(): Promise<void> {
        // answer at once while open or closed
        if (this.#session !== undefined) {
            return Promise.resolve();
        } else if (this.#tasks.signal.aborted) {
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
        const closing = this.#tasks.close();
        this.#waiting?.reject(
            TunnelError.of("CLIENT_UNAVAILABLE", "tunnel client is unavailable: closed"),
        );
        this.#waiting = undefined;

        // wait for the loop to end
        await closing;
    }

    /** Dial until closed, waiting a jittered delay after each ended tunnel. */
    async #run(signal: AbortSignal): Promise<void> {
        // back off by the machine, ending a wait once the network comes back
        const { clock, network } = this.#options.environment;
        const backoff = new Backoff(this.#retry, clock, network, (failures) =>
            RetryPolicy.draw(`${this.#options.machineId} ${failures}`),
        );
        while (!signal.aborted) {
            // dial, counting failures from the first again after a tunnel that opened
            if (await this.#dial()) {
                backoff.reset();
            }
            backoff.fail();

            // wait out the backoff, jittered by the machine and the failure count
            await backoff.wait(signal);
        }
        signal.throwIfAborted();
    }

    /** Dial the relay once and resolve whether the tunnel opened after it ends. */
    async #dial(): Promise<boolean> {
        // read the relay's URL, ending a dial without an answer past the time an outage lasts
        const { clock } = this.#options.environment;
        const deadline = Deadline.after(LASTING_FAILURE_MILLISECONDS, clock, this.#tasks.signal);
        const late = "the relay did not answer the dial";
        let url: string;
        try {
            url = await deadline.race(this.#options.url(), late);
        } catch (error) {
            this.#warn(`reading the relay's URL failed: ${String(error)}`);

            return false;
        }

        // connect with the machine's token for the resource the relay names
        let socket: ClientSocket;
        let audience: PackageId;
        try {
            audience = await deadline.race(this.#audience(url), late);
            socket = await deadline.race(this.#connect(url, audience), late);
        } catch (error) {
            // end a dial that failed to connect
            this.#warn(`dialing ${url} failed: ${String(error)}`);

            return false;
        }

        // follow the socket and the client's close until the dial ends
        const dial: Dial = {
            url,
            socket,
            audience,
            tasks: new TaskGroup(),
            ended: Promise.withResolvers<boolean>(),
            session: undefined,
            renewal: undefined,
            probe: undefined,
        };
        this.#follow(dial);

        // drop a socket that does not open in time
        const drop = () => {
            if (dial.session === undefined) {
                this.#drop(dial, late);
            }
        };
        deadline.signal.addEventListener("abort", drop, { once: true, signal: dial.tasks.signal });

        return dial.ended.promise;
    }

    /** Read the package the relay names as its tunnel's resource in its metadata (RFC 9728). */
    async #audience(tunnel: string): Promise<PackageId> {
        // fetch the metadata beside the tunnel
        const url = new URL(TUNNEL_METADATA_PATH, tunnel);
        const response = await this.#options.environment.network.fetch(new Request(url.href));
        if (!response.ok) {
            throw TunnelError.peer(
                "SERVER",
                response.status,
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
        // go away, then drop the socket when the client closes
        const drop = () => {
            dial.session?.close(GoAwayCode.normal);
            this.#drop(dial, "the client closed");
        };
        this.#tasks.signal.addEventListener("abort", drop, {
            once: true,
            signal: dial.tasks.signal,
        });
        if (this.#tasks.signal.aborted) {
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
        // leave a refused socket, which states its refusal and closes
        const socket = dial.socket;
        if (socket.protocol === REFUSAL_PROTOCOL) {
            return;
        }

        // run the session over the socket
        const session = new Session(
            {
                send: (message) => socket.send(message),
                close: () => socket.close(NORMAL_CLOSURE, "the session ended"),
            },
            "client",
            { accept: (stream) => void this.#answer(stream) },
        );
        dial.session = session;

        // probe liveness each heartbeat
        const { clock } = this.#options.environment;
        dial.tasks.run((signal) => {
            const probe = new SocketProbe({
                clock,
                heartbeat: this.#heartbeat,
                ping: () => socket.send(PING_MESSAGE),
                lose: () => this.#drop(dial, "the relay did not answer a probe"),
                closing: signal,
            });
            dial.probe = probe;

            return probe.run();
        });

        // open the tunnel once the relay answers its first ping, unless the dial ended meanwhile
        session.ping().then(
            () => {
                if (!dial.tasks.signal.aborted) {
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
        dial.tasks.run((signal) => this.#schedule(dial, session, 0, signal));
    }

    /** Pass a binary frame to the session, and take a liveness answer. */
    #receive(dial: Dial, event: MessageEvent): void {
        // count any frame as the relay's answer
        dial.probe?.hear();

        // warn of the refusal a refused socket states as a call error's body
        if (dial.socket.protocol === REFUSAL_PROTOCOL) {
            this.#instruments.log.warn("destack.tunnel.refused", {
                "destack.tunnel.url": dial.url,
                "destack.tunnel.detail": String(event.data),
            });
        }
        // read a binary frame
        else if (event.data instanceof ArrayBuffer) {
            dial.session?.receive(new Uint8Array(event.data));
        }
        // refuse text but a probe's answer
        else if (event.data !== PONG_MESSAGE) {
            dial.socket.close(UNSUPPORTED_DATA, "the relay sends binary frames only");
        }
    }

    /** Close the socket and end the dial for a reason. */
    #drop(dial: Dial, reason: string): void {
        dial.socket.close(NORMAL_CLOSURE, reason);
        this.#end(dial, { code: NORMAL_CLOSURE, reason });
    }

    /** End the dial once with its close. */
    #end(dial: Dial, closed: Pick<CloseEvent, "code" | "reason">): void {
        if (dial.tasks.signal.aborted) {
            return;
        }

        // forget the session, noting whether the tunnel opened
        const session = dial.session;
        const isOpened = this.#session === session && session !== undefined;
        this.#session = undefined;

        // stop the dial's tasks and renewal
        dial.tasks.close().catch((error: unknown) => this.#instruments.captureException(error));
        dial.renewal?.abort();

        // end the session's streams
        session?.terminate("lost");
        dial.ended.resolve(isOpened);

        // report an opened tunnel as dialing again
        if (isOpened && !this.#tasks.signal.aborted) {
            this.#options.changed("dialing");
        }
        // warn of an early close without a refusal
        else if (!isOpened && dial.socket.protocol !== REFUSAL_PROTOCOL) {
            this.#warn(`${dial.url} closed with ${String(closed.code)} '${closed.reason}'`);
        }
    }

    /** Warn that the tunnel did not open, unless the client closed. */
    #warn(reason: string): void {
        if (!this.#tasks.signal.aborted) {
            this.#instruments.log.warn("destack.tunnel.failed", {
                "destack.tunnel.reason": reason,
            });
        }
    }

    /** Renew the tunnel's token after a delay, replacing a scheduled renewal. */
    async #schedule(
        dial: Dial,
        session: Session,
        delay: number,
        signal: AbortSignal,
    ): Promise<void> {
        // replace the scheduled renewal
        dial.renewal?.abort();
        const renewal = new AbortController();
        dial.renewal = renewal;

        // wait the delay
        try {
            await this.#options.environment.clock.sleep(
                delay,
                AbortSignal.any([renewal.signal, signal]),
            );
        } catch (error) {
            if (error === renewal.signal.reason) {
                return;
            }
            throw error;
        }

        // renew again near the renewed token's lapse, or after a heartbeat once it fails
        try {
            const renewed = await this.#renew(dial, session);
            const lifetime = renewed.lapsesAt - this.#options.environment.clock.now();
            dial.tasks.run((next) => this.#schedule(dial, session, lifetime * RENEWAL_SHARE, next));
        } catch (error) {
            if (!session.isClosed) {
                this.#instruments.captureException(error);
                dial.tasks.run((next) => this.#schedule(dial, session, this.#heartbeat, next));
            }
        }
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
            throw TunnelError.peer(
                "SERVER",
                response.status,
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
            // capture the handler's failure, except a dropped request's reset or abort
            const isDropped = request.signal.aborted;
            if (!isDropped || (error !== request.signal.reason && !Failure.isAbort(error))) {
                this.#instruments.captureException(error);
            }

            // answer nothing on a dropped request, else answer the failure as a bad gateway
            if (isDropped) {
                return;
            }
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
            // refuse a message the relay does not take, telling the client why
            const frame = WebSocketFrame.message(WebSocketMessage.of(event.data));
            if (frame.isTooBig) {
                const reason = `message of ${frame.payload.length} bytes is too long`;
                send(WebSocketFrame.close(WebSocketClosure.messageTooBig, reason));
                socket.close(WebSocketClosure.normal, reason);
            } else {
                send(frame);
            }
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
                // close the local end normally with the relay's reason
                close: (_code, reason) => socket.close(WebSocketClosure.normal, reason),
            }),
        ]);
    }
}

/** One dial's socket and the session over it. */
interface Dial {
    /** The relay's tunnel URL. */
    readonly url: string;
    /** The socket to the relay. */
    readonly socket: ClientSocket;
    /** The package the relay names as its resource, the audience of the machine's tokens. */
    readonly audience: PackageId;
    /** The dial's probes and renewals. */
    readonly tasks: TaskGroup;
    /** Resolves whether the tunnel opened once the dial ends. */
    readonly ended: PromiseWithResolvers<boolean>;
    /** The session over the socket, absent until the socket opens. */
    session: Session | undefined;
    /** Stops the scheduled token renewal, absent until the tunnel opens. */
    renewal: AbortController | undefined;
    /** The probe of the relay's answers, absent until the socket opens. */
    probe: SocketProbe | undefined;
}
