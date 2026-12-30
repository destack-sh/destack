import { Failure } from "@destack/error";
import type { LogReplay } from "@destack/db";
import type { DatabaseConnection } from "@destack/db/database";
import { type EventKind, EventTime } from "@destack/event";
import type { EventStore } from "@destack/event/store";
import { canonicalize, Digest, schema } from "@destack/schema";
import { StoredStep } from "../method/step.ts";
import type { CallKey } from "./key.ts";
import { RequestId, Outcome, Subject } from "@destack/sync";

import { ObjectError } from "../error/index.ts";
import { call } from "./call.ts";
import { AuditCaller } from "./actor.ts";
import { JournalEntry, MAX_EXECUTION_BYTES } from "./execution.ts";
import { Replay } from "./replay.ts";
import type { Clock, Environment } from "@destack/environment";
import { TelemetryScope } from "@destack/telemetry";

/** The options of a journal. */
export interface JournalOptions {
    /** The event log with the audited calls as call events, over the journal's database. */
    readonly events: EventStore;
    /** The environment of the journal's server: its clock and randomness. */
    readonly environment: Environment;
}

/** How the journal records a call: audited or not, its caller and its place in its request. */
export interface CallRecording {
    /** Whether the call is audited. */
    readonly isAudited: boolean;
    /** The caller of the request the call belongs to. */
    readonly caller?: string;
    /** The call's place in its request, the first when absent. */
    readonly position?: number;
    /** The step of the call, then those of the calls it ran where undo takes it back. */
    readonly steps?: readonly StoredStep[];
    /** Whether the result or a step has a secret, none when absent. */
    readonly isSecret?: boolean;
}

/** A call the journal writes, with how it records it. */
export interface JournalRecord<Entry extends JournalEntry = JournalEntry> {
    /** The call, running or ended. */
    readonly entry: Entry;
    /** How the journal records it. */
    readonly recording: CallRecording;
    /** The running call an ended one finishes. */
    readonly running?: JournalEntry;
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

/** The most UTF-8 bytes one UTF-16 code unit encodes to, as surrogate pairs take four for two. */
const UTF8_UNIT_BYTES = 3;

/** The encoder measuring a recorded call's bytes. */
const ENCODER = new TextEncoder();

/** One replayed call result stored on a transaction's begin entry. */
const ReplayEntry = schema.object({
    /** The fingerprinted input digest checked on retries. */
    digest: schema.string(),
    /** The call's final outcome. */
    outcome: Outcome,
});
/** One replayed call result stored on a transaction's begin entry. */
type ReplayEntry = schema.Infer<typeof ReplayEntry>;

/** The recent requests and audited calls of one database. */
export class Journal {
    /** The journal's database. */
    readonly database: DatabaseConnection;
    /** Read the key sensitive inputs are fingerprinted under, only when a request has them. */
    readonly #key: CallKey;
    /** The event log with the audited calls. */
    readonly events: EventStore;
    /** The environment retry periods and lifetimes run on, and call identifiers draw from. */
    readonly environment: Environment;
    /** The journal's spans, in its environment. */
    readonly #instruments: TelemetryScope;

    /** Journal a database's calls, fingerprinting sensitive inputs under the deployment's key. */
    constructor(database: DatabaseConnection, key: CallKey, options: JournalOptions) {
        // store the database, the key and the event log
        this.database = database;
        this.#key = key;
        this.events = options.events;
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

    /** Write calls or their outcomes in one round trip. */
    write(records: readonly JournalRecord[], transaction?: DatabaseConnection): Promise<void> {
        return this.#write(records, transaction);
    }

    /** Write calls or their outcomes in their span. */
    async #write(
        records: readonly JournalRecord[],
        transaction?: DatabaseConnection,
    ): Promise<void> {
        // bound what each call event records, reusing the redacted entry for insertion
        const entries = records.map((record) => {
            // measure the text, encoding it only when its UTF-8 bytes, at most three per unit, may pass the bound
            const item = Journal.recorded(record.entry);
            const text = JSON.stringify(item);
            const isLarge =
                text.length * UTF8_UNIT_BYTES > MAX_EXECUTION_BYTES &&
                ENCODER.encode(text).byteLength > MAX_EXECUTION_BYTES;
            if (isLarge) {
                throw ObjectError.of(
                    "CALL_INVALID",
                    `call is invalid: must take at most ${MAX_EXECUTION_BYTES} bytes`,
                );
            }

            return { ...record, item };
        });

        // write in the caller's transaction, or in a separate one of the journal
        if (entries.length === 0) {
            return;
        } else if (transaction === undefined) {
            await this.database.transaction((opened) => this.#insert(entries, opened));
        } else {
            await this.#insert(entries, transaction);
        }
    }

    /** Record a request's results and audited calls. */
    async #insert(
        records: readonly (JournalRecord & { readonly item: JournalEntry })[],
        transaction: DatabaseConnection,
    ): Promise<void> {
        // record the results of the request a retry replays
        const replay = Journal.#replayOf(records);
        if (replay !== undefined) {
            transaction.log.record(replay);
        }

        // append the audited calls and finish the running ones
        const audited = records.filter(({ recording }) => recording.isAudited);
        const appended = audited.flatMap(({ item, running }) =>
            running === undefined ? [Journal.event(item)] : [],
        );
        const updated = audited.flatMap(({ item, running }) =>
            running === undefined
                ? []
                : [
                      {
                          before: Journal.event(Journal.recorded(running)),
                          after: Journal.event(item),
                      },
                  ],
        );
        if (appended.length > 0) {
            await this.events.append(Journal.kind, appended, transaction);
        }
        if (updated.length > 0) {
            await this.events.update(Journal.kind, updated, transaction);
        }
    }

    /** Read the results a retry of the records' request replays. */
    static #replayOf(records: readonly JournalRecord[]): LogReplay | undefined {
        // key the calls a retry replays in request order
        const keyed = records
            .flatMap(({ entry, recording }) => {
                // include only calls whose final outcome a retry replays
                const { execution } = entry;
                const key = Journal.#replayKey(execution, recording.caller);
                if (
                    key === null ||
                    execution.digest === undefined ||
                    execution.outcome === undefined
                ) {
                    return [];
                }

                return [
                    {
                        key,
                        result: { digest: execution.digest, outcome: execution.outcome },
                        steps: recording.steps ?? [],
                        position: recording.position ?? 0,
                        isSecret: recording.isSecret === true,
                    },
                ];
            })
            .toSorted((left, right) => left.position - right.position);
        const [first] = keyed;
        if (first === undefined) {
            return undefined;
        }

        // require one request per transaction
        if (keyed.some(({ key }) => key.request !== first.key.request)) {
            throw new TypeError("cannot record calls of two requests in one transaction");
        }

        return {
            ...first.key,
            results: keyed.map(({ result }) => result),
            steps: keyed.map(({ steps }) => steps),
            isSecret: keyed.some(({ isSecret }) => isSecret),
        };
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

    /** Write the actor of a call as the query keys its event stores. */
    static #actor(actor: Subject) {
        return {
            actorPackageId: actor.packageId,
            actorType: actor.type,
            actorScope: actor.scope,
            actorId: actor.id,
        };
    }

    /** Write a call as an event of its scope. */
    static event(entry: JournalEntry) {
        const { execution } = entry;
        const { target } = execution;

        return {
            scope: execution.context.scope,
            id: execution.id,
            time: EventTime.of(execution.startedAt),
            keys: {
                ...Journal.#actor(AuditCaller.actor(execution.context.caller).subject),
                method: entry.method,
                packageId: execution.context.package.id,
                category: execution.category,
                outcome: execution.outcome?.kind ?? null,
                target: target.id,
                targetType: target.type,
            },
            data: entry,
        };
    }

    /** Key a call for replay when a retry of its request should see its final outcome again. */
    static #replayKey(
        execution: JournalEntry["execution"],
        caller: string | undefined,
    ): Pick<LogReplay, "caller" | "request"> | null {
        const { requestId } = execution;
        if (
            requestId === undefined ||
            execution.digest === undefined ||
            caller === undefined ||
            !Replay.isFinal(execution.outcome)
        ) {
            return null;
        }

        return { caller, request: Journal.#request({ scope: execution.context.scope, requestId }) };
    }

    /** Answer a request a previous replica recorded, comparing its input by a given fingerprint. */
    async replay(
        request: RequestIdentity,
        fingerprint?: string,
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

        return recorded.at(-1)?.outcome;
    }

    /** Read the steps of each of a request's calls in start order, absent before it ran. */
    async steps(
        request: RequestIdentity,
        database: DatabaseConnection = this.database,
    ): Promise<readonly (readonly StoredStep[])[] | undefined> {
        const recorded = await database.log.request(request.caller, Journal.#request(request));

        return recorded === undefined
            ? undefined
            : schema.array(schema.array(StoredStep.schema)).parse(recorded.steps);
    }

    /** Read a request's recorded call results in order. */
    async #recorded(
        database: DatabaseConnection,
        request: RequestIdentity,
    ): Promise<ReplayEntry[]> {
        const recorded = await database.log.request(request.caller, Journal.#request(request));

        return schema.array(ReplayEntry).parse(recorded?.results ?? []);
    }

    /** Parse the request identifier from a recorded request key, absent when malformed. */
    static requestKey(request: string): string | undefined {
        // parse the canonical [scope, requestId] pair recorded on begin entries
        const parsed = schema
            .tuple([schema.string(), schema.string()])
            .safeParse(JSON.parse(request));

        return parsed.success ? parsed.data[1] : undefined;
    }

    /** Key a request among its caller's by its scope and identifier's key. */
    static request(scope: string, requestId: string): string {
        return canonicalize([scope, RequestId.key(requestId)]);
    }

    /** Key a request among its caller's by its scope and identifier's key. */
    static #request(request: Pick<RequestIdentity, "scope" | "requestId">): string {
        return Journal.request(request.scope, request.requestId);
    }

    /** Replay a request's recorded calls: their results, or the failure that ended them. */
    static #replay(calls: readonly ReplayEntry[], fingerprint: string | undefined): unknown[] {
        // refuse other input
        if (fingerprint !== undefined && calls.some((entry) => entry.digest !== fingerprint)) {
            throw ObjectError.of(
                "REQUEST_BLOCKED",
                "cannot record the request: its identifier has already been used",
            );
        }

        // throw a recorded failure, else return the results
        const values: unknown[] = [];
        for (const { outcome } of calls) {
            if (outcome.kind !== "success") {
                throw Failure.error(outcome.error);
            }
            values.push(outcome.value);
        }

        return values;
    }
}
