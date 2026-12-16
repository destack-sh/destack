import { ObjectStoreDescription } from "./description.ts";
import { type JsonObject, present, schema } from "@destack/schema";
import { broadcastChannel } from "@destack/db/channel";
import { type Environment, waitAborted } from "@destack/environment";
import type {} from "@destack/environment/browser";
import { type ObjectReference, ObjectTypeReference, RequestId, type Subject } from "@destack/sync";
import { ObjectError } from "../error/index.ts";
import { type MutationContext, Submission } from "./submission.ts";
import type { SearchOptions, SearchResult } from "./search.ts";
import type { Backlinks, Disclosure } from "./disclosure.ts";
import { ObjectCollection, type ObjectClient, ObjectSource } from "./collection.ts";
import { ObjectReplica } from "./replica.ts";
import type { Subscription } from "./query.ts";
import { TextDocument } from "./text.ts";
import { QueryCache } from "./cache.ts";
import type { Action } from "../declare/action.ts";
import type { ActionArguments } from "../declare/call.ts";
import type { ActionContext } from "../declare/template.ts";
import type { ActionInputs } from "../declare/variable.ts";
import type { ObjectType, PermissionOf } from "../object/object.ts";
import { ObjectChannel } from "../replica/channel.ts";
import type { ObjectSync } from "../replica/remote.ts";
import { Observable } from "./observable.ts";
import type { OtlpSignal } from "@destack/telemetry/otlp";
import { ObjectDescription, ObjectTypePool } from "../object/description.ts";
import { RelationGraph } from "../query/query.ts";

export { ObjectChannel };

/** What the device worker tells the tab that started it: it serves, or it failed to open. */
const WorkerAnswer = schema.discriminatedUnion("kind", [
    schema.object({ kind: schema.literal("serving") }),
    schema.object({ kind: schema.literal("failed"), message: schema.string() }),
]);

/** The browser effects a tab takes: the origin's locks, broadcast channels and storage. */
export type BrowserTabEnvironment = Environment<"locks" | "broadcast" | "storage">;

/** Start the device worker, returning how to stop it. */
export type BrowserTabWorker = () => Promise<() => Promise<void>>;

/** One scope's objects held elsewhere, such as at the device a tab reaches, over a channel. */
export class ChannelReplica<
    Objects extends Readonly<Record<string, ObjectType>> = Readonly<Record<string, ObjectType>>,
> implements ObjectReplica<Objects> {
    /** The scope whose objects the tab reads and writes. */
    readonly $scope: string;
    /** The calling principal. */
    readonly $caller: Subject;
    /** The object types the tab reads and writes, followed as declarations add more. */
    readonly $objects: Observable<readonly ObjectType[]>;
    /** The environment the tab runs in. */
    readonly $environment: Environment;
    /** Where the tab's collections read live at the device and call, predictions included. */
    readonly $source: ObjectSource;

    /** The person's undo and redo at the device. */
    readonly $undoStack: ObjectReplica["$undoStack"];
    /** Settles once the device has the caller's access rows, or refuses with why not. */
    readonly $ready: Promise<void>;
    /** The device the tab reads and writes through, as a party sharing the page's one channel. */
    readonly #remote: ObjectChannel;
    /** The tab's live queries, shared by their readers and kept live a while after the last. */
    readonly #queries: QueryCache;
    /** The page's election of the device. */
    readonly #election: DeviceElection;
    /** The tab that joined the channel, which leaves it, absent for that tab itself. */
    readonly #base: ChannelReplica | undefined;
    /** Resolve a home's refusal of a write, answering whether to submit it again. */
    readonly #consent: ((refused: unknown) => Promise<boolean>) | undefined;
    /** The types the page's tabs declared, shared with the base tab. */
    readonly #pool: ObjectTypePool;
    /** Settles once the declarations so far are done. */
    #declaring: Promise<void> = Promise.resolve();

    /** The device's sync: its connection, the changes it pushes and the queries it pulls. */
    get $sync(): Observable<ObjectSync> {
        return this.#remote.sync;
    }

    /** Read and write one scope through the device on a channel. */
    private constructor(
        remote: ObjectChannel,
        options: {
            readonly objects: Objects;
            readonly scope: string;
            readonly caller: Subject;
            readonly election: DeviceElection;
            readonly consent?: ((refused: unknown) => Promise<boolean>) | undefined;
            readonly environment: Environment;
        },
        base?: ChannelReplica,
    ) {
        // read and write the scope's object types at the device
        this.#remote = remote;
        this.#election = options.election;
        this.#consent = options.consent;
        this.#base = base;
        this.$scope = options.scope;
        this.$caller = options.caller;
        this.$objects = new Observable<readonly ObjectType[]>(
            RelationGraph.withText(Object.values(options.objects)),
        );
        this.#pool =
            base === undefined ? ObjectTypePool.of(Object.values(options.objects)) : base.#pool;
        this.$environment = options.environment;
        this.#queries = new QueryCache(options.environment.clock, {});
        const reads = remote.reads(options.scope);
        this.$source = {
            ...reads,
            // share each query among the tab's readers, let go at once, as the device keeps it for its time to live
            rows: (object, query, scope) =>
                this.#queries.subscribe(QueryCache.key("rows", object, query, scope), () =>
                    reads.rows(object, query, scope),
                ),
            results: (object, query, scope) =>
                this.#queries.subscribe(QueryCache.key("results", object, query, scope), () =>
                    reads.results(object, query, scope),
                ),
            call: (object, name, input) => this.$call(object, name, input),
            ask: (object, name, input) => this.$ask(object, name, input),
            upload: ObjectSource.refuseUpload("a tab's replica"),
        };
        this.$undoStack = remote.undoStack(options.scope);

        // fail the tab's sends once the election fails
        options.election.failed.catch((error: unknown) => remote.fail(error));

        // be ready once the device has the scope's access rows
        this.$ready = remote.ready(options.scope);
        this.$ready.catch(() => {});

        // give each object type its collection by key
        const collections = ObjectCollection.each(this.$source, options.objects, () =>
            this.$context(),
        );
        ObjectCollection.define(this, collections);
    }

    /** Open a tab's replica of one scope over the person's device on the origin's channel. */
    static open<const Objects extends Readonly<Record<string, ObjectType>>>(options: {
        /** The device's name, shared by every tab that opens the same device. */
        readonly name: string;
        /** The object types the tab reads and writes, by key. */
        readonly objects: Objects;
        /** The scope whose objects the tab reads and writes. */
        readonly scope: string;
        /** The calling principal. */
        readonly caller: Subject;
        /** The page's election of the device, which starts its worker once the page leads. */
        readonly election: DeviceElection;
        /** Resolve a home's refusal of a write, answering whether to submit it again. */
        readonly consent?: (refused: unknown) => Promise<boolean>;
        /** The environment the tab runs in, with the browser's channels. */
        readonly environment: Environment & BrowserTabEnvironment;
    }): ChannelReplica<Objects> & ObjectClient<Objects> {
        // join the device's channel as one party
        const { environment } = options;
        const channel = broadcastChannel(`destack:${options.name}`, environment);
        const remote = new ObjectChannel(channel, RequestId.create(environment), environment);

        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- the constructor defines each key's collection
        return new ChannelReplica(remote, options) as ChannelReplica<Objects> &
            ObjectClient<Objects>;
    }

    /** Search the objects of some types live at the device, holding the hits' types in the tab. */
    $search(text: string, options: SearchOptions): Subscription<SearchResult> {
        return this.#remote.search(
            this.$scope,
            (described, references) => this.#hold(described, references),
            text,
            options,
        );
    }

    /** Disclose objects at their home through the device, holding their types in the tab. */
    $disclose(references: readonly ObjectReference[]): Promise<readonly Disclosure[]> {
        return this.#remote.disclose(
            this.$scope,
            (described, held) => this.#hold(described, held),
            references,
        );
    }

    /** Follow an object's backlinks at its home through the device, holding their types here. */
    $backlinks(target: ObjectReference): Subscription<Backlinks> {
        return this.#remote.backlinks(
            this.$scope,
            (described, held) => this.#hold(described, held),
            target,
        );
    }

    /** Read and call one of the tab's object types, refusing one it does not hold. */
    $collection<Object extends ObjectType>(
        object: Object,
    ): ObjectCollection<Object, Objects[keyof Objects]> {
        // require a type the tab holds
        if (!this.$objects.value.some((type) => type.same(object))) {
            throw new TypeError(`object '${object.name}' unknown to the tab`);
        }

        return ObjectCollection.of(this.$source, object, () => this.$context());
    }

    /** Call an object type's mutating method by name as one mutation, predicted at the device. */
    $call(object: ObjectType, name: string, input: JsonObject): Submission<unknown> {
        return this.#submit((mutation) =>
            this.#remote.mutate(this.$scope, object, name, input, mutation),
        );
    }

    /** Call an object type's method that reads by name at its home, through the device. */
    $ask(object: ObjectType, name: string, input: JsonObject): Promise<unknown> {
        return this.#remote.ask(this.$scope, object, name, input);
    }

    /** Predict several calls together at the device and queue them as one mutation. */
    $mutation<Value>(run: (mutation: MutationContext) => Promise<Value>): Submission<Value> {
        return this.#submit((mutation) => this.#remote.mutation(this.$scope, run, mutation));
    }

    /** Remove a refused change at the device once its person dismisses it. */
    async $dismiss(id: string): Promise<void> {
        await this.#remote.dismiss(this.$scope, id);
    }

    /** Store an OTLP/JSON export at the device until it delivers it. */
    async $export(signal: OtlpSignal, body: Uint8Array): Promise<void> {
        await this.#remote.export(signal, body);
    }

    /** Open the device's sockets anew at their next calls, as the person's session is now. */
    $reconnect(): Promise<void> {
        return this.#remote.reconnect();
    }

    /** Submit a write, and once more as a new mutation after a consent where the tab asks. */
    #submit<Value>(submit: (mutation: string) => Submission<Value>): Submission<Value> {
        // submit the write once without consents
        const consent = this.#consent;
        const first = RequestId.create(this.$environment);
        if (consent === undefined) {
            return submit(first);
        }

        // dismiss the refused write once the person consents, as its new mutation replaces it
        return Submission.retry(
            submit(first),
            () => submit(RequestId.create(this.$environment)),
            async (error) => {
                const isConsented = await consent(error);
                if (isConsented) {
                    await this.$dismiss(first);
                }

                return isConsented;
            },
        );
    }

    /** Run an action's call on resolved inputs, predicted at the device. */
    $perform<Inputs extends ActionInputs>(
        action: Action<Inputs>,
        values: ActionArguments<Inputs>,
    ): Submission<readonly unknown[]> {
        return ObjectReplica.perform(this, action, values, (run) => this.$mutation(run));
    }

    /** Read what actions read here: who the tab is for, its scope and the time. */
    $context(): ActionContext {
        return ObjectReplica.context(this);
    }

    /** Follow one text field of an object as an editor edits it. */
    $text(object: ObjectType, id: string, field: string): TextDocument {
        return new TextDocument(this, object, id, field);
    }

    /** Read a scope's chain at the device. */
    $chain(scope: string): Promise<readonly string[]> {
        return this.#remote.chain(this.$scope, scope);
    }

    /** Check at the device whether the caller has a permission on an object. */
    $check<Object extends ObjectType>(
        object: Object,
        id: string,
        permission: PermissionOf<Object>,
    ): Promise<boolean> {
        return this.#remote.check(this.$scope, object, id, permission);
    }

    /** Describe what the machine serves. */
    async $describe(): Promise<ObjectStoreDescription> {
        return await ObjectStoreDescription.read(this.#remote, this.$objects.value);
    }

    /** Hold more object types in the tab's scope, as the device's home describes them. */
    $declare(types: readonly ObjectTypeReference[]): Promise<void> {
        // declare after the declarations before, so each type is added once
        const declaring = this.#declaring.then(async () => await this.#declare(types));
        this.#declaring = declaring.catch(() => undefined);

        return declaring;
    }

    /** Hold the given types the tab lacks. */
    async #declare(types: readonly ObjectTypeReference[]): Promise<void> {
        // take the types the tab lacks
        const held = new Set(
            this.$objects.value.map((object) => ObjectTypeReference.key(object.typeReference)),
        );
        const lacking = types.filter((reference) => !held.has(ObjectTypeReference.key(reference)));
        if (lacking.length === 0) {
            return;
        }

        // hold them at the device, then in the tab as it describes them
        this.#hold(await this.#remote.declare(this.$scope, lacking), lacking);
    }

    /** Hold the referenced types the tab lacks as described, answering every type it holds. */
    #hold(
        described: readonly ObjectDescription[],
        references: readonly ObjectTypeReference[],
    ): readonly ObjectType[] {
        // take the types the tab lacks
        const held = new Set(
            this.$objects.value.map((object) => ObjectTypeReference.key(object.typeReference)),
        );
        const lacking = [
            ...new Map(
                references.map((each) => [ObjectTypeReference.key(each), each] as const),
            ).values(),
        ].filter((each) => !held.has(ObjectTypeReference.key(each)));
        if (lacking.length === 0) {
            return this.$objects.value;
        }

        // declare the descriptions the pool lacks, then read the lacking types
        const pool = this.#pool;
        pool.declare(described.filter((each) => !pool.objects.has(ObjectDescription.key(each))));
        const declared = lacking.map((reference) => {
            const key = ObjectTypeReference.key(reference);

            return present(pool.objects.get(key), `the type ${key}`);
        });

        // tell the tab's readers, with the text types beside types with text
        this.$objects.set(RelationGraph.withText([...this.$objects.value, ...declared]));

        return this.$objects.value;
    }

    /** Open another scope's tab over this one's party on the device's channel. */
    $at<const Selected extends Readonly<Record<string, ObjectType>>>(
        scope: string,
        objects: Selected,
    ): ChannelReplica<Selected> & ObjectClient<Selected> {
        // open the scope's tab over the same device and election
        const { $caller: caller, $environment: environment } = this;
        const election = this.#election;
        const consent = this.#consent;
        const tab = new ChannelReplica(
            this.#remote.at(),
            { objects, scope, caller, election, consent, environment },
            this.#base ?? this,
        );

        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- the constructor defines each key's collection
        return tab as ChannelReplica<Selected> & ObjectClient<Selected>;
    }

    /** Abandon the tab's sends, and leave the device's channel as the tab that joined it. */
    async $close(): Promise<void> {
        await this.#queries.close();
        await this.#remote.close();
    }

    /** Start a module's device worker at once, asking it for the device once the page can. */
    static worker(
        module: URL,
        name: string,
        request: Promise<JsonObject>,
        environment: Environment<"storage" | "workers">,
    ): BrowserTabWorker {
        return async () => {
            // ask to persist the storage beside the start, as a browser may wait for the person's answer
            void environment.storage
                .persist()
                .catch((error: unknown) => globalThis.reportError(error));

            // start the device worker loading its modules, then ask for the device once the page knows its request
            const worker = environment.workers.start(
                (Worker) => new Worker(module, { type: "module", name: `destack:${name}` }),
            );
            worker.postMessage(await request);

            // wait until the worker serves the device, refusing one that cannot open its database or fails to load
            const message = await new Promise<unknown>((resolve, reject) => {
                worker.addEventListener("message", (event) => resolve(event.data));
                worker.addEventListener("error", (event) =>
                    reject(new Error(`the device worker failed: ${event.message}`)),
                );
            });
            const answer = WorkerAnswer.parse(message);
            if (answer.kind === "failed") {
                worker.terminate();
                throw ObjectError.of(
                    "DATABASE_UNAVAILABLE",
                    `database '${name}' is unavailable: this browser cannot open it: ${answer.message}`,
                );
            }

            return async () => worker.terminate();
        };
    }
}

/** A page's election to lead its device, running its worker while the page leads. */
export class DeviceElection {
    /** Rejects once the worker fails to start, which fails the page's tabs. */
    readonly failed: Promise<never>;
    /** Aborts the election, stopping a started worker. */
    readonly #stopping: AbortController;
    /** Settles once the page no longer leads or waits to. */
    readonly #leading: Promise<void>;

    /** Stand with a stopping controller, the settled election and its failure. */
    private constructor(stopping: AbortController, leading: Promise<void>, failed: Promise<never>) {
        this.#stopping = stopping;
        this.#leading = leading;
        this.failed = failed;
    }

    /** Stand to lead a device, starting its worker once the page leads. */
    static start(
        name: string,
        worker: BrowserTabWorker,
        environment: Environment<"locks">,
    ): DeviceElection {
        // run the worker while holding the device's lock, failing the election on its failure unless closing
        const stopping = new AbortController();
        const { signal } = stopping;
        const failed = Promise.withResolvers<never>();
        failed.promise.catch(() => undefined);
        const lead = async () => {
            if (!signal.aborted) {
                const stop = await worker();
                try {
                    await waitAborted(signal);
                } finally {
                    await stop();
                }
            }
        };
        const leading = environment.locks
            .request(`destack:${name}:device`, { signal }, lead)
            .catch((error: unknown) => {
                if (!signal.aborted) {
                    failed.reject(error);
                }
            });

        return new DeviceElection(stopping, leading, failed.promise);
    }

    /** Leave the election, stopping a started worker. */
    async close(): Promise<void> {
        this.#stopping.abort();
        await this.#leading;
    }
}
