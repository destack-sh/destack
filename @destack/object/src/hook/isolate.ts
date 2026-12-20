import type { FamilyFailure } from "@destack/error";
import { BuildManifest } from "@destack/package/manifest";
import { ObjectError } from "../error/error.ts";
import { AccessContext, Caller, principal, Decision } from "@destack/access";
import { BranchEntry } from "../branch/entry.ts";
import { DatabaseError, type DatabaseReason, type Row, Table, TABLE } from "@destack/db";
import type { EventKeyFields } from "@destack/event";
import { type JsonValue, schema, Uuid } from "@destack/schema";

import type { ServerContext } from "../workload/workload.ts";
import { type ObjectReference, Subject } from "@destack/sync";
import type { graph } from "@destack/package";
import type { MethodCall, MethodHooks } from "../method/call.ts";
import { METHOD_PHASES, type MethodPhase } from "../method/method.ts";
import type { ObjectType } from "../object/object.ts";
import type { EventView } from "../query/event.ts";
import {
    CallRecord,
    CreationRecord,
    type EventRequest,
    HandlerAnswer,
    type HandlerRequest,
    HookResult,
    type SessionRequest,
} from "./record.ts";

/** A mutation's call whose hook runs in the isolate, with the behaviour a handle phase wraps. */
interface Session {
    /** The call. */
    readonly context: MethodCall;
    /** Run the behaviour the hook wraps, absent outside a handle phase. */
    readonly next?: (context?: MethodCall) => Promise<unknown>;
    /** The race a request of the session lost, returned with the hook's failure. */
    lost?: FamilyFailure<DatabaseReason>;
}

/** The phases an isolate runs: all but confirm and cancel, which run where the settlement is. */
const ISOLATED_PHASES: readonly MethodPhase[] = METHOD_PHASES.filter(
    (phase) => phase !== "confirm" && phase !== "cancel",
);

/** An installation's object hooks, run in its isolate and answered in their sessions. */
export class Isolate {
    /** The server context of the installation the isolate runs as. */
    readonly server: ServerContext;
    /** The declarations of the installation's followed build, its object types among them. */
    readonly declarations: readonly Pick<
        graph.Declaration,
        "symbol" | "kind" | "kindPackageId" | "description"
    >[];
    /** Send a request to run a hook to the isolate. */
    readonly #send: (request: HandlerRequest) => Promise<HandlerAnswer>;
    /** The types the installation serves, whose rows its hooks read, by their tables' SQL names. */
    readonly #types = new Map<string, ObjectType>();
    /** The calls of the hooks running now, by their sessions' tokens. */
    readonly #sessions = new Map<string, Session>();

    /** Run an installation's hooks in its isolate. */
    constructor(options: {
        /** The server context of the installation the isolate runs as. */
        readonly server: ServerContext;
        /** The declarations of the installation's followed build. */
        readonly declarations: readonly Pick<
            graph.Declaration,
            "symbol" | "kind" | "kindPackageId" | "description"
        >[];
        /** Send a request to run a hook to the isolate. */
        readonly send: (request: HandlerRequest) => Promise<HandlerAnswer>;
    }) {
        this.server = options.server;
        this.declarations = options.declarations;
        this.#send = (request) => options.send(request);
    }

    /** The installation's principal, the subject of calls run as the installation. */
    get subject(): Subject {
        const { scope, installation } = this.server;

        return principal.installation.reference(scope, installation);
    }

    /** Serve a type as the installation, its methods' listed phases run in the isolate. */
    implement(type: ObjectType, hooks: Readonly<Record<string, readonly string[]>>): ObjectType {
        // let the hooks read the rows of every type the installation serves, and pass a type without hooks
        this.#types.set(type.table[TABLE].sqlName, type);
        const entries = Object.entries(hooks);
        if (entries.length === 0) {
            return type;
        }

        // run each listed phase in the isolate
        const methods = Object.fromEntries(
            entries.map(([name, phases]) => [name, this.#handler(type, name, phases)]),
        );

        return type.implement({ methods });
    }

    /** Answer a request a hook sends in its mutation's session. */
    answer(request: SessionRequest): Promise<HandlerAnswer> {
        return HandlerAnswer.of(async () => {
            // require the hook's open session
            const session = this.#sessions.get(request.mutation);
            if (session === undefined) {
                throw ObjectError.of("HOOK_SESSION_NOT_FOUND", "hook session not found");
            }

            // pass a lost race, which the mutation runs again once the hook fails with it
            try {
                return await this.#answer(session, request.request);
            } catch (error) {
                if (DatabaseError.is(error, "UPDATE_CONFLICT")) {
                    session.lost = error;
                }
                throw error;
            }
        });
    }

    /** Answer a hook's request in its session. */
    async #answer(session: Session, asked: SessionRequest["request"]): Promise<JsonValue> {
        // run a call as the hook's caller or as the installation, allowing the package's own methods
        const { context } = session;
        if (asked.kind === "call") {
            const caller =
                asked.as === "caller"
                    ? context.caller
                    : AccessContext.of(Caller.of(this.subject), context.now);
            const result = await context.runIsolated(
                caller,
                asked.call,
                asked.mutates,
                BuildManifest.package(this.server.build.manifest).id,
            );

            return schema.json().parse(result ?? null);
        }
        // read the first row or the rows of a type the installation serves, as the package
        else if (asked.kind === "findFirst" || asked.kind === "findMany") {
            const type = this.#type(asked.table);
            const reader = asked.columns === "all" ? context.reveal(type) : context.read(type);
            const query = {
                ...(asked.where === undefined ? {} : { where: asked.where }),
                ...(asked.orderBy === undefined ? {} : { orderBy: asked.orderBy }),
                ...(asked.limit === undefined ? {} : { limit: asked.limit }),
            };
            const encode = (record: Row) => Table.json(type.table, record);
            if (asked.kind === "findFirst") {
                const row = await reader.findFirst(query);

                return row === undefined ? null : encode(row);
            }

            return (await reader.findMany(query)).map(encode);
        }
        // read events of a type the installation serves
        else if (asked.kind === "events") {
            return Isolate.#events(context.events(this.#type(asked.table).eventKind()), asked.read);
        }
        // list the subjects with a permission on an object
        else if (asked.kind === "lookup") {
            const { permission, object, type, page } = asked.lookup;
            const subjects = await context.lookup(permission, object, { type, page });

            return subjects.map((subject) => Subject.parse(subject));
        }
        // list the principals in a subject set
        else if (asked.kind === "expand") {
            const { set, page } = asked.expand;
            const principals = await context.expand(set, page);

            return principals.map((subject) => Subject.parse(subject));
        }
        // rehearse calls over rows
        else if (asked.kind === "rehearse") {
            return schema.json().parse(await context.rehearse(asked.over, asked.calls));
        }
        // decide a permission of the hook's caller
        else if (asked.kind === "check") {
            return Decision.parse(await context.check(asked.permission, asked.object));
        }
        // require a permission of the hook's caller
        else if (asked.kind === "require") {
            await context.require(asked.permission, asked.object);

            return null;
        }
        // update the hook's target as the store does
        else if (asked.kind === "update" && context.isTargeted()) {
            const { table } = context.object;

            return Table.json(table, await context.update(Table.parse(table, asked.changes)));
        }
        // remove the hook's target
        else if (asked.kind === "remove" && context.isTargeted()) {
            await context.remove();

            return null;
        }
        // refuse a change to a call without a target
        else if (asked.kind === "update" || asked.kind === "remove") {
            throw new TypeError(`'${context.object.name}.${context.name}' has no target`);
        }
        // take the transaction's next position
        else if (asked.kind === "position") {
            return context.takePosition();
        }
        // run the behaviour a handle phase wraps with the hook's input
        else if (session.next !== undefined) {
            return HookResult.encode(
                context,
                await session.next(context.with({ input: asked.input })),
            );
        }
        // refuse it outside a handle phase
        else {
            throw new TypeError(
                `'${context.object.name}.${context.name}' can only wrap a call in a handle phase`,
            );
        }
    }

    /** Answer a hook's read of events as JSON. */
    static async #events(
        view: EventView<EventKeyFields, JsonValue>,
        read: EventRequest,
    ): Promise<JsonValue> {
        // read a page, with its cursor where one follows
        if (read.verb === "query") {
            const { events, cursor } = await view.query(read.filter, read.page);

            return schema.json().parse({ events, ...(cursor === undefined ? {} : { cursor }) });
        }
        // read one event, null when absent
        else if (read.verb === "get") {
            const event = await view.get(read);

            return event === undefined ? null : schema.json().parse(event);
        }
        // read the events appended after a sequence
        else if (read.verb === "changes") {
            const { events, sequence } = await view.changes(read.filter, read.after, read.limit);

            return schema.json().parse({ events, sequence });
        }
        // read the events appended in a log range
        else if (read.verb === "range") {
            return schema.json().parse(await view.range(read.filter, read.after, read.through));
        }

        return schema.json().parse(await view.series(read.filter, read.series));
    }

    /** Find a type the installation serves by its table, refusing any other. */
    #type(name: string): ObjectType {
        const type = this.#types.get(name);
        if (type === undefined) {
            throw ObjectError.of(
                "TABLE_DENIED",
                `table '${name}' is forbidden: hooks can only read tables of their installation's types`,
            );
        }

        return type;
    }

    /** Build a method's handler running its listed phases in the isolate. */
    #handler(type: ObjectType, name: string, phases: readonly string[]): MethodHooks {
        // refuse a phase the isolate does not run
        const unknown = phases.find((phase) => !ISOLATED_PHASES.some((each) => each === phase));
        if (unknown !== undefined) {
            throw new TypeError(
                `'${type.name}.${name}' has phase '${unknown}', which an isolate cannot run`,
            );
        }

        // send each listed phase to the isolate
        const listed = new Set(phases);
        const run = (context: MethodCall, hook: HandlerRequest["hook"], next?: Session["next"]) =>
            this.#run({ context, ...(next === undefined ? {} : { next }) }, hook);

        return {
            ...(listed.has("authorize")
                ? {
                      authorize: async (context: MethodCall) => {
                          await run(context, { phase: "authorize" });
                      },
                  }
                : {}),
            ...(listed.has("relate")
                ? {
                      relate: async (context: MethodCall, object: ObjectReference) =>
                          CreationRecord.parse(await run(context, { phase: "relate", object })),
                  }
                : {}),
            ...(listed.has("expand")
                ? {
                      expand: async (context: MethodCall) =>
                          schema.array(BranchEntry).parse(await run(context, { phase: "expand" })),
                  }
                : {}),
            ...(listed.has("prepare")
                ? { prepare: (context: MethodCall) => run(context, { phase: "prepare" }) }
                : {}),
            ...(listed.has("handle")
                ? {
                      handle: async (context, next) =>
                          HookResult.decode(
                              context,
                              await run(context, { phase: "handle" }, async (changed) => {
                                  // refuse streaming methods in an isolate
                                  const answer = next(changed);
                                  if (!(answer instanceof Promise)) {
                                      throw new TypeError(
                                          `'${type.name}.${name}' cannot stream from an isolate`,
                                      );
                                  }

                                  return answer;
                              }),
                          ),
                  }
                : {}),
        };
    }

    /** Run one hook of a call in the isolate, its requests answered in a session while it runs. */
    async #run(session: Session, hook: HandlerRequest["hook"]): Promise<JsonValue> {
        // open the session while the hook runs
        const mutation = Uuid.v4(this.server.environment.random);
        this.#sessions.set(mutation, session);
        try {
            const call = CallRecord.of(session.context);
            const answer = await this.#send({ mutation, call, hook });

            // fail with the race a request lost, else with the hook's failure
            if ("error" in answer && session.lost !== undefined) {
                throw session.lost;
            }

            return HandlerAnswer.result(answer);
        } finally {
            this.#sessions.delete(mutation);
        }
    }
}
