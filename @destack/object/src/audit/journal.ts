import { Failure } from "@destack/error";
import { asc, eq, isNull, sql, lte, type Table } from "@destack/db";
import type { DatabaseConnection, TransactionOptions } from "@destack/db/database";
import { type EventKind, EventTime } from "@destack/event";
import type { EventStore } from "@destack/event/store";
import { canonicalize, Digest, Duration } from "@destack/schema";
import { CallError } from "../error/call.ts";
import type { CallKey } from "./key.ts";
import { REQUEST_LIFETIME_MILLISECONDS, RequestId, type Outcome, Subject } from "@destack/sync";

import { ObjectError } from "../error/index.ts";
import { call } from "./call.ts";
import { AuditCaller } from "./actor.ts";
import { CallEvent, type JournalEntry, MAX_EXECUTION_BYTES } from "./execution.ts";
import { Replay } from "./replay.ts";
import { journal } from "../stack/db.ts";
import type { Clock, Environment } from "@destack/environment";
import type {} from "@destack/package/import-meta";
import { TelemetryScope } from "@destack/telemetry";

/** How long calls stay by default: as long as a request identifier stays retryable. */
const LIFETIME: Duration = { milliseconds: REQUEST_LIFETIME_MILLISECONDS };

/** The options of a journal. */
export interface JournalOptions {
    /** The event log with the audited calls as call events, over the journal's database. */
    readonly events: EventStore;
    /** How long calls stay for retries: a request identifier's retry lifetime. */
    readonly lifetime?: Duration;
    /** The environment of the journal's server: its clock and randomness. */
    readonly environment: Environment;
}

/** How the journal records a call: audited or not, its caller and its place in its request. */
export interface CallRecording {
    /** Whether the call is audited, recorded as a call event once it ends. */
    readonly isAudited: boolean;
    /** The caller of the request the call belongs to. */
    readonly caller?: string;
    /** The call's place in its request, the first when absent. */
    readonly position?: number;
}

/** A call the journal writes, with how it records it. */
export interface JournalRecord<Entry extends JournalEntry = JournalEntry> {
    /** The call, running or ended. */
    readonly entry: Entry;
    /** How the journal records it. */
    readonly recording: CallRecording;
}

/** The caller and scope of a request. */
export interface RequestIdentity {
    /** The authenticated principal. */
    readonly caller: string;
    /** The account, space or other scope. */
    readonly scope: string;
    /** The request identifier. */
    readonly requestId: string;
}

/** The columns a call's finish writes over its started row. */
const FINISHED = {
    request: sql`excluded.${sql.identifier("request")}`,
    call: sql`excluded.${sql.identifier("call")}`,
    finishedAt: sql`excluded.${sql.identifier("finished_at")}`,
};

/** The journal rows of calls still running, which a finish may write over. */
const UNFINISHED = isNull(journal.finishedAt);

/** The most UTF-8 bytes one UTF-16 code unit encodes to, as surrogate pairs take four for two. */
const UTF8_UNIT_BYTES = 3;

/** The encoder measuring a recorded call's bytes. */
const ENCODER = new TextEncoder();

/** The recent calls of one database, replayed to retries, audited ones recorded as call events. */
export class Journal {
    /** The journal table. */
    readonly table = journal;
    /** The journal's database. */
    readonly database: DatabaseConnection;
    /** Read the key sensitive inputs are fingerprinted under, only when a request has them. */
    readonly #key: CallKey;
    /** The event log with the audited calls. */
    readonly events: EventStore;
    /** How long calls stay, in milliseconds. */
    readonly lifetime: number;
    /** The environment retry periods and lifetimes run on, and call identifiers draw from. */
    readonly environment: Environment;
    /** When the journal last removed its expired calls, absent before its first write. */
    #prunedAt: number | undefined;
    /** The journal's spans, in its environment. */
    readonly #instruments: TelemetryScope;

    /** Journal a database's calls, fingerprinting sensitive inputs under the deployment's key. */
    constructor(database: DatabaseConnection, key: CallKey, options: JournalOptions) {
        // store the database, the key, the event log and the lifetime
        this.database = database;
        this.#key = key;
        this.events = options.events;
        this.lifetime = Duration.milliseconds(options.lifetime ?? LIFETIME);
        this.environment = options.environment;
        this.#instruments = TelemetryScope.of(
            import.meta.destack.package,
            options.environment.telemetry,
        );
    }

    /** The clock retry periods and lifetimes run on, its environment's. */
    get clock(): Clock {
        return this.environment.clock;
    }

    /** Fingerprint a redacted input and the sensitive values it left out, those under the key. */
    async fingerprint(redacted: unknown, sensitive: readonly unknown[]): Promise<string> {
        // digest the sensitive values under the deployment's key, absent for none
        const keyed =
            sensitive.length === 0
                ? undefined
                : new Uint8Array(
                      await this.environment.crypto.sign(
                          "HMAC",
                          await this.#key(this.environment.crypto),
                          new TextEncoder().encode(canonicalize(sensitive)),
                      ),
                  ).toHex();

        return Digest.json(
            keyed === undefined ? redacted : { redacted, keyed },
            this.environment.crypto,
        );
    }

    /** Write calls or their outcomes, the ended audited ones as call events, in one round trip. */
    write(records: readonly JournalRecord[], transaction?: DatabaseConnection): Promise<void> {
        return this.#write(records, transaction);
    }

    /** Write calls or their outcomes in their span. */
    async #write(
        records: readonly JournalRecord[],
        transaction?: DatabaseConnection,
    ): Promise<void> {
        // bound what each call event records
        for (const { entry } of records) {
            // measure the text, encoding it only when its UTF-8 bytes, at most three per unit, may pass the bound
            const recorded = JSON.stringify(Journal.recorded(entry));
            const isLarge =
                recorded.length * UTF8_UNIT_BYTES > MAX_EXECUTION_BYTES &&
                ENCODER.encode(recorded).byteLength > MAX_EXECUTION_BYTES;
            if (isLarge) {
                throw ObjectError.of(
                    "CALL_INVALID",
                    `call is invalid: must take at most ${MAX_EXECUTION_BYTES} bytes`,
                );
            }
        }

        // write in the caller's transaction, or in a separate one of the journal
        if (records.length === 0) {
            return;
        } else if (transaction === undefined) {
            await this.database.transaction((opened) => this.#insert(records, opened));
        } else {
            await this.#insert(records, transaction);
        }
    }

    /** Insert calls or their outcomes, appending the ended audited ones to the call events. */
    async #insert(
        records: readonly JournalRecord[],
        transaction: DatabaseConnection,
    ): Promise<void> {
        // key each call for replay when a retry should see its outcome again
        const rows = records.map(({ entry, recording }) => {
            const { execution } = entry;
            const { startedAt } = execution;

            return {
                id: execution.id,
                scope: execution.context.scope,
                method: entry.method,
                caller: recording.caller ?? null,
                request: Journal.#replayKey(execution, recording.caller),
                position: recording.position ?? 0,
                call: entry,
                startedAt,
                finishedAt: execution.finishedAt ?? null,
                expiresAt: startedAt + this.lifetime,
            };
        });
        const ended = records.flatMap(({ entry, recording }) => {
            const recorded = Journal.recorded(entry);

            return recording.isAudited && Journal.#isEnded(recorded)
                ? [Journal.event(recorded)]
                : [];
        });

        // remove the expired calls once a lifetime, as a replay refuses an expired request anyway
        const at = this.clock.now();
        const isPruning = this.#prunedAt === undefined || at >= this.#prunedAt + this.lifetime;
        if (isPruning) {
            this.#prunedAt = at;
        }

        // insert or finish the calls, and append the ended audited ones, in one round trip
        const [, written, refusal] = await Promise.all([
            isPruning ? transaction.delete(journal).where(lte(journal.expiresAt, at)) : undefined,
            transaction
                .insert(journal)
                .values(rows)
                .onConflictDoUpdate({
                    target: journal.id,
                    set: FINISHED,
                    setWhere: UNFINISHED,
                })
                .returning({ id: journal.id }),
            ended.length === 0
                ? undefined
                : this.events.append(Journal.kind, ended, transaction).then(
                      () => undefined,
                      (error: unknown) => {
                          // raise the events' refusal of other contents for the journal to name first
                          if (error instanceof Error && CallError.of(error) !== undefined) {
                              return error;
                          }
                          throw error;
                      },
                  ),
        ]);

        // accept a repeat of a finished call, refusing other contents, then the events' refusal
        const inserted = new Set(written.map((row) => row.id));
        for (const { entry } of records) {
            if (!inserted.has(entry.execution.id)) {
                await Journal.#requireRepeat(transaction, entry);
            }
        }
        if (refusal !== undefined) {
            throw refusal;
        }
    }

    /** The tables the journal writes: its calls and their call events. */
    static get tables(): readonly Table[] {
        return [journal, Journal.kind.table];
    }

    /** The call events type's kind, which the journal appends to. */
    static get kind(): EventKind {
        return call.eventKind();
    }

    /** Replicate a call without its input and a success's value, as its call event records it. */
    static recorded<Entry extends JournalEntry>(entry: Entry): Entry {
        const outcome = entry.execution.outcome;

        return {
            ...entry,
            input: {},
            execution: {
                ...entry.execution,
                ...(outcome?.kind === "success" ? { outcome: { kind: "success" } } : {}),
            },
        };
    }

    /** Report whether a call ended: it has its outcome and its end time. */
    static #isEnded(entry: JournalEntry): entry is CallEvent {
        return entry.execution.outcome !== undefined && entry.execution.finishedAt !== undefined;
    }

    /** Write the actor of a call as the query keys its event stores. */
    static #actor(actor: Subject) {
        return {
            actorPackageId: actor.packageId,
            actorType: actor.type,
            actorScope: actor.scope,
            actorId: actor.id,
        };
    }

    /** Write an ended call as an event of its scope. */
    static event(ended: CallEvent) {
        const { execution } = ended;
        const { target } = execution;

        return {
            scope: execution.context.scope,
            id: execution.id,
            time: EventTime.of(execution.startedAt),
            keys: {
                ...Journal.#actor(AuditCaller.actor(execution.context.caller).subject),
                method: ended.method,
                packageId: execution.context.package.id,
                category: execution.category,
                outcome: execution.outcome.kind,
                target: target.id,
                targetType: target.type,
            },
            data: ended,
        };
    }

    /** Key a call for replay when a retry of its request should see its final outcome again. */
    static #replayKey(
        execution: JournalEntry["execution"],
        caller: string | undefined,
    ): string | null {
        const { requestId } = execution;
        if (
            requestId === undefined ||
            execution.digest === undefined ||
            caller === undefined ||
            !Replay.isFinal(execution.outcome)
        ) {
            return null;
        }

        return Journal.#request({ caller, scope: execution.context.scope, requestId });
    }

    /** Require a call already recorded as finished to repeat it exactly. */
    static async #requireRepeat(database: DatabaseConnection, entry: JournalEntry): Promise<void> {
        const [existing] = await database
            .select({ call: journal.call })
            .from(journal)
            .where(eq(journal.id, entry.execution.id));
        if (existing === undefined || canonicalize(existing.call) !== canonicalize(entry)) {
            throw ObjectError.of(
                "CALL_BLOCKED",
                `cannot record call '${entry.execution.id}': has conflicting contents`,
            );
        }
    }

    /** Execute a request once in one transaction, replaying the calls a previous run recorded. */
    async execute<Authorized>(
        request: RequestIdentity,
        fingerprint: string,
        steps: {
            /** Authorize the request, returning what running it needs. */
            readonly authorize: (transaction: DatabaseConnection) => Promise<Authorized>;
            /** Run the authorized request, recording its calls, and return their results. */
            readonly run: (
                transaction: DatabaseConnection,
                authorized: Authorized,
            ) => Promise<unknown[]>;
        },
        options: TransactionOptions = {},
    ): Promise<unknown[]> {
        // reject a key expired or in the future on the journal's clock
        RequestId.expiry(request.requestId, this.clock.now());

        try {
            return await this.database.transaction(async (transaction) => {
                // authorize before replaying a recorded request
                const authorized = await steps.authorize(transaction);

                return (
                    (await this.replay(request, fingerprint, transaction)) ??
                    steps.run(transaction, authorized)
                );
            }, options);
        } catch (error) {
            // answer the outcome a concurrent replica committed, which made this replica fail
            const committed = await this.replay(request, fingerprint);
            if (committed !== undefined) {
                return committed;
            }
            throw error;
        }
    }

    /** Answer a request a previous replica recorded, with its results or its failure. */
    async replay(
        request: RequestIdentity,
        fingerprint: string,
        database: DatabaseConnection = this.database,
    ): Promise<unknown[] | undefined> {
        return this.#instruments.span("destack.journal.replay", {}, async () => {
            const recorded = await this.#recorded(database, request);

            return recorded.length === 0 ? undefined : Journal.#replay(recorded, fingerprint);
        });
    }

    /** Read the outcome of a request's last call, absent before it ran. */
    async outcome(
        request: RequestIdentity,
        database: DatabaseConnection = this.database,
    ): Promise<Outcome | undefined> {
        const recorded = await this.#recorded(database, request);

        return recorded.at(-1)?.execution.outcome;
    }

    /** Read a request's recorded calls in order. */
    async #recorded(
        database: DatabaseConnection,
        request: RequestIdentity,
    ): Promise<JournalEntry[]> {
        const rows = await database
            .select({ call: journal.call })
            .from(journal)
            .where(eq(journal.request, Journal.#request(request)))
            .orderBy(asc(journal.position));

        return rows.map((row) => row.call);
    }

    /** Key a request by its caller, scope and identifier's key. */
    static #request(request: RequestIdentity): string {
        return canonicalize([request.caller, request.scope, RequestId.key(request.requestId)]);
    }

    /** Replay a request's recorded calls: their results, or the failure that ended them. */
    static #replay(calls: readonly JournalEntry[], fingerprint: string): unknown[] {
        // refuse other input
        if (calls.some((entry) => entry.execution.digest !== fingerprint)) {
            throw ObjectError.of(
                "REQUEST_BLOCKED",
                "cannot record the request: its identifier has already been used",
            );
        }

        // throw a recorded failure, else return the results
        const values: unknown[] = [];
        for (const entry of calls) {
            const outcome = entry.execution.outcome;
            if (outcome === undefined) {
                throw new TypeError(`replayed call '${entry.execution.id}' has no outcome`);
            } else if (outcome.kind !== "success") {
                throw Failure.error(outcome.error);
            }
            values.push(outcome.value);
        }

        return values;
    }
}
