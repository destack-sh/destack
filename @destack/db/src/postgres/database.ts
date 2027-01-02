import { createHash } from "node:crypto";
import { Backoff, type Clock, Outage, OUTAGE_RETRY, RetryPolicy } from "@destack/environment";
import type { DatabaseEnvironment } from "../database/connection.ts";
import { Uuid } from "@destack/schema";
import {
    DatabaseConnectionState,
    DatabaseConnection,
    requireDistinct,
} from "../database/connection.ts";
import type { Channel, ChannelListener, Delivery } from "../channel/channel.ts";
import { CHANNEL_PREFIX } from "../log/schema.ts";
import { DatabaseDriver } from "../database/driver.ts";
import { PostgresSession } from "../database/session.ts";
import type { PoolListener, PostgresPool } from "./pool.ts";
import type * as declaration from "../declare/database.ts";
import type { Table } from "../table/table.ts";
import { Relations } from "../query/relation.ts";
import type { Model } from "../query/model.ts";

/** The encoder measuring characters' UTF-8 widths. */
const UTF8 = new TextEncoder();

/** The bytes of one notification's text, below PostgreSQL's 8000 with room for its party header. */
const PAYLOAD_BYTES = 7_800;

/** How long a message's fragments wait for the rest before dropping: a minute, past a burst. */
const FRAGMENT_MILLISECONDS = 60_000;

/** The prefix of a party's payload, one fragment of its message, which no JSON text starts with. */
const FRAGMENT = "#";

/** Who writes a PostgreSQL database: pools announcing commits via LISTEN and NOTIFY, or one. */
export type PostgresWriteMode = "shared" | "sole";

/** How a PostgreSQL connection writes: alone or beside other writers, and in which environment. */
export interface PostgresConnectOptions {
    /** Whether the connection is the database's sole writer, shared by default. */
    readonly writers?: PostgresWriteMode;
    /** The database's schema, in which each statement runs. */
    readonly schema: string;
    /** The clock, randomness, crypto and telemetry the connection runs on. */
    readonly environment: DatabaseEnvironment;
}

/** A PostgreSQL database: a schema, on a pool of its own or one shared across schemas. */
export class PostgresDatabase<
    Models extends Readonly<Record<string, Model>> = Readonly<Record<string, Model>>,
> extends DatabaseConnection<Models> {
    /** The pool the database runs on. */
    readonly pool: PostgresPool;

    /** Who closes the database's pool: the database for a pool of its own, or its caller. */
    readonly #poolCloser: "database" | "caller";

    /** Bind tables to a pool, listening to other writers' commits unless it is the sole writer. */
    constructor(
        pool: PostgresPool,
        tables: declaration.DatabaseSchema<Models> | readonly Table[],
        options: PostgresConnectOptions & { readonly poolCloser: "database" | "caller" },
    ) {
        // read how the connection writes, and declare the distinct tables
        const { writers = "shared", schema, environment } = options;
        const declared = "tables" in tables ? tables.tables : [...new Set(tables)];
        requireDistinct(declared, "postgresql");

        // key each channel by the database's schema, as the log's notifications do
        const hash = createHash("md5").update(schema).digest("hex");
        super(
            new DatabaseDriver(
                new PostgresSession({ pool }, schema, environment),
                new DatabaseConnectionState({
                    locality: "networked",
                    role: "writer",
                    openChannel:
                        writers === "sole"
                            ? undefined
                            : (name) =>
                                  postgresChannel(
                                      pool,
                                      `${CHANNEL_PREFIX}${name}_${hash}`,
                                      environment,
                                  ),
                    announcer: "database",
                    environment,
                    tables: declared,
                    dialect: "postgresql",
                    replicated: "tables" in tables ? tables.replicated : new Set(),
                    name: schema,
                    schema,
                }),
            ),
            declared,
            "tables" in tables ? tables.relations : new Relations<Models>(),
        );
        this.pool = pool;
        this.#poolCloser = options.poolCloser;
    }

    /** Close the pool when its owner's scope ends. */
    [Symbol.asyncDispose](): Promise<void> {
        return this.close();
    }

    /** Stop listening after pending queries, closing a pool of its own. */
    async close(): Promise<void> {
        await this.state.close(async () => {
            // end a pool of its own, which the server answers
            if (this.#poolCloser === "database") {
                await this.state.environment.scheduler.waitUntil(this.pool.end());
            }
        });
    }
}

/** Connect every party of a PostgreSQL notification channel with JSON messages. */
export function postgresChannel(
    pool: PostgresPool,
    name: string,
    environment: DatabaseEnvironment,
): Channel<unknown> {
    // identify this party to its listeners
    const { random, scheduler } = environment;
    const party = Uuid.v4(random);
    const closing = new AbortController();

    // track the sends and listens in flight, which closing waits for
    const pending = new Set<Promise<void>>();
    const track = (work: Promise<unknown>) => {
        const settled = work.then(() => undefined, reportError);
        pending.add(settled);
        settled.then(() => pending.delete(settled)).catch(reportError);
    };

    // send each payload on a reserved connection, again after a failure until the outage lasts
    const send = async (payload: string, delivery: Delivery) => {
        const notified = await repeat(
            () =>
                scheduler.waitUntil(
                    pool.run(environment, (sql) => sql`SELECT pg_notify(${name}, ${payload})`),
                ),
            { pool, environment, seed: party, signal: closing.signal, isEndless: false },
        );

        // stop waiting for a message nobody could send
        if (notified === undefined) {
            delivery.forget();
        }
    };

    return {
        notify: (message) => {
            // keep the world busy until every party of the pool receives the message, its sender included
            const id = Uuid.v4(random);
            const delivery = deliverToEveryParty(pool, name, id);
            track(scheduler.waitUntil(delivery.delivered));
            for (const payload of payloads(party, id, message)) {
                track(send(payload, delivery));
            }
        },
        listen: (listener) => {
            // listen until stopped or closed
            const stopping = new AbortController();
            const signal = AbortSignal.any([stopping.signal, closing.signal]);
            track(listenToChannel(pool, name, party, listener, environment, signal));

            return () => stopping.abort();
        },
        delivery: (token) => deliverToEveryParty(pool, name, token),
        close: async () => {
            closing.abort();
            await Promise.all(pending);
        },
    };
}

/** Run work again after each failure, absent once stopped or given up. */
async function repeat<Value>(
    work: () => Promise<Value>,
    options: {
        /** The pool, whose end stops the work. */
        readonly pool: PostgresPool;
        /** The clock the waits run on, and the network whose return ends them. */
        readonly environment: Pick<DatabaseEnvironment, "clock" | "network">;
        /** What spreads the waits from other parties'. */
        readonly seed: string;
        /** Stops the work. */
        readonly signal: AbortSignal;
        /** Whether to go on through a lasting outage. */
        readonly isEndless: boolean;
    },
): Promise<Value | undefined> {
    // count the failures in a row, spreading the waits from other parties'
    const { pool, environment, seed, signal, isEndless } = options;
    const { clock, network } = environment;
    const outage = new Outage(clock);
    const backoff = new Backoff(OUTAGE_RETRY, clock, network, (failures) =>
        RetryPolicy.draw(`${seed}:${failures}`),
    );

    // try until the work succeeds, or the signal or the pool ends
    while (!signal.aborted && !pool.isEnded) {
        try {
            return await work();
        } catch (error) {
            // report an outage once it lasts, and give up unless endless
            if (outage.fail()) {
                reportError(error);
                if (!isEndless) {
                    return undefined;
                }
            }

            // wait before the next attempt, or until stopped
            backoff.fail();
            await backoff.wait(signal).catch((stopped: unknown) => {
                if (!signal.aborted) {
                    throw stopped;
                }
            });
        }
    }

    return undefined;
}

/** Wait until a commit's token reaches every party listening on a channel through a pool. */
function deliverToEveryParty(pool: PostgresPool, name: string, token: string): Delivery {
    // expect the token at each listener now
    const waits = pool.listeners(name).map(({ tokens }) => {
        const { promise, resolve } = Promise.withResolvers<void>();
        tokens.set(token, resolve);

        return { tokens, promise, resolve };
    });

    return {
        delivered: Promise.all(waits.map(({ promise }) => promise)).then(() => undefined),
        forget: () => {
            // settle and drop every expectation of a token no commit sends
            for (const { tokens, resolve } of waits) {
                tokens.delete(token);
                resolve();
            }
        },
    };
}

/** Split a party's message into numbered payloads, one for a small message. */
function payloads(party: string, id: string, message: unknown): string[] {
    const chunks = fragments(JSON.stringify(message), PAYLOAD_BYTES);

    return chunks.map(
        (chunk, index) => `${FRAGMENT}${party}:${id}:${index}:${chunks.length}:${chunk}`,
    );
}

/** Listen to a channel's notifications until stopped, again after each close. */
async function listenToChannel(
    pool: PostgresPool,
    name: string,
    party: string,
    listener: ChannelListener<unknown>,
    environment: DatabaseEnvironment,
    signal: AbortSignal,
): Promise<void> {
    // settle the wait for a token received
    const tokens = new Map<string, () => void>();
    const settle = (token: string) => {
        tokens.get(token)?.();
        tokens.delete(token);
    };
    const settleAll = () => {
        for (const token of tokens.keys()) {
            settle(token);
        }
    };

    // deliver a message, then settle the wait for the commit's token
    const deliver = (message: unknown) => {
        listener.receive(message);
        const token: unknown =
            typeof message === "object" && message !== null
                ? Reflect.get(message, "token")
                : undefined;
        if (typeof token === "string") {
            settle(token);
        }
    };

    // end each round at the stop
    const stopped = Promise.withResolvers<void>();
    signal.addEventListener("abort", () => stopped.resolve(), { once: true });
    const isOpen = () => !signal.aborted && !pool.isEnded;

    // join again after each close
    while (isOpen()) {
        // join until the server listens
        const join = async () => {
            // listen until the connection closes
            const closed = Promise.withResolvers<void>();
            const pooled: PoolListener = {
                receive: reassembler(name, party, deliver, settle, environment.clock),
                pause: () => {
                    settleAll();
                    listener.pause?.();
                    closed.resolve();
                },
                tokens,
            };
            await environment.scheduler.waitUntil(pool.listen(name, pooled));

            return { pooled, closed: closed.promise };
        };
        const listening = { pool, environment, seed: party, signal, isEndless: true };
        const round = await repeat(join, listening);

        // resume the listener, then wait for the close or the stop
        if (round !== undefined) {
            settleAll();
            if (isOpen()) {
                listener.resume?.();
                await Promise.race([round.closed, stopped.promise]);
            }

            // leave the channel, settling the waits that came meanwhile
            settleAll();
            await environment.scheduler.waitUntil(pool.unlisten(name, round.pooled));
        }
    }
}

/** Deliver the database's messages and reassemble the parties', settling a party's own echo. */
function reassembler(
    name: string,
    party: string,
    receive: (message: unknown) => void,
    settle: (id: string) => void,
    clock: Clock,
): (payload: string) => void {
    const pending = new Map<string, { chunks: string[]; received: number; at: number }>();

    return (payload) => {
        // deliver a message the database sends whole, such as a commit's
        if (!payload.startsWith(FRAGMENT)) {
            const message: unknown = JSON.parse(payload);
            receive(message);

            return;
        }

        // drop the messages whose fragments stopped arriving
        const { sender, id, position, total, chunk } = parseFragment(name, payload);
        const now = clock.now();
        for (const [key, entry] of pending) {
            if (now - entry.at > FRAGMENT_MILLISECONDS) {
                pending.delete(key);
            }
        }

        // store the fragment, and deliver its message once every fragment arrived
        const entry = pending.get(id) ?? {
            chunks: Array.from<string>({ length: total }),
            received: 0,
            at: now,
        };
        pending.set(id, entry);
        entry.received += entry.chunks[position] === undefined ? 1 : 0;
        entry.chunks[position] = chunk;
        if (entry.received === entry.chunks.length) {
            // deliver another party's message, then settle the waits for it, this party's echo alone
            pending.delete(id);
            if (sender !== party) {
                const message: unknown = JSON.parse(entry.chunks.join(""));
                receive(message);
            }
            settle(id);
        }
    };
}

/** Read a fragment's sending party, message id, position, count and text. */
function parseFragment(
    name: string,
    payload: string,
): {
    readonly sender: string;
    readonly id: string;
    readonly position: number;
    readonly total: number;
    readonly chunk: string;
} {
    // read the header's party, id, position and count
    const header = payload.slice(FRAGMENT.length);
    const [sender, id, index, count] = header.split(":", 4);
    const position = Number(index);
    const total = Number(count);
    if (
        sender === undefined ||
        id === undefined ||
        index === undefined ||
        count === undefined ||
        !Number.isSafeInteger(position) ||
        !Number.isSafeInteger(total) ||
        position < 0 ||
        position >= total
    ) {
        throw new TypeError(`malformed notification fragment on '${name}'`);
    }
    const chunk = header.slice(sender.length + id.length + index.length + count.length + 4);

    return { sender, id, position, total, chunk };
}

/** Split text into chunks of at most some UTF-8 bytes each, never inside a character. */
function fragments(text: string, bytes: number): string[] {
    // fill each chunk up to the limit, measuring each character's UTF-8 width by its code point
    const chunks: string[] = [];
    let chunk = "";
    let size = 0;
    for (const character of text) {
        // start a new chunk once the character would not fit
        const width = UTF8.encode(character).length;
        if (size + width > bytes) {
            chunks.push(chunk);
            chunk = "";
            size = 0;
        }
        chunk += character;
        size += width;
    }
    chunks.push(chunk);

    return chunks;
}
