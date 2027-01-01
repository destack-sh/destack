import { ObjectStoreDescription } from "./description.ts";
import { type JsonObject, present } from "@destack/schema";
import { broadcastChannel } from "@destack/db/channel";
import { type Environment, waitAborted } from "@destack/environment";
import type { BrowserTabEnvironment, DeviceElection } from "./election.ts";
import type {} from "@destack/environment/browser";
import type { PackageId } from "@destack/package";
import { ObjectTypeReference, RequestId, type Subject } from "@destack/sync";
import { type MutationContext, Submission } from "./submission.ts";
import type { SearchOptions, SearchResult } from "./search.ts";
import { ObjectCollection, type ObjectClient, ObjectSource } from "./collection.ts";
import { ObjectReplica } from "./replica.ts";
import { Subscription } from "./query.ts";
import { TextDocument } from "./text.ts";
import type { Action } from "../declare/action.ts";
import type { ActionArguments } from "../declare/call.ts";
import type { ActionContext } from "../declare/template.ts";
import type { ActionInputs } from "../declare/variable.ts";
import { ObjectType, type PermissionOf } from "../object/object.ts";
import { ObjectError } from "../error/error.ts";
import { ObjectChannel } from "../replica/channel.ts";
import type { ObjectSync } from "../replica/remote.ts";
import { Observable } from "./observable.ts";
import type { OtlpSignal } from "@destack/telemetry/otlp";
import { ObjectDescription, ObjectTypePool } from "../object/description.ts";
import { RelationGraph } from "../query/query.ts";

export { ObjectChannel };

/** One scope's objects held elsewhere, such as at the device a tab reaches, over a channel. */
export class ChannelReplica<
    Objects extends Readonly<Record<string, ObjectType>> = Readonly<Record<string, ObjectType>>,
> implements ObjectReplica<Objects> {
    /** The scope whose objects the tab reads and writes. */
    readonly $scope: string;
    /** The calling principal. */
    readonly $caller: Subject;
    /** The party the tab shows its person as, such as one panel of a page. */
    readonly $party: string;
    /** The object types the tab reads and writes, followed as declarations add more. */
    readonly $objects: Observable<readonly ObjectType[]>;
    /** The environment the tab runs in. */
    readonly $environment: Environment & BrowserTabEnvironment;
    /** Where the tab's collections read live at the device and call, predictions included. */
    readonly $source: ObjectSource;
    /** Aborts with the error once a later build leads the device. */
    readonly $end: AbortSignal;

    /** The person's undo and redo at the device. */
    readonly $undoStack: ObjectReplica["$undoStack"];
    /** Settles once the device has the caller's access rows, or refuses with why not. */
    readonly $ready: Promise<void>;
    /** The device the page's tabs read and write through, as one party of its channel. */
    readonly #remote: ObjectChannel;
    /** What the tab tells of each mutation it writes. */
    readonly #listeners = new Set<(mutation: string) => void>();
    /** The relations between the tab's object types. */
    #relations: RelationGraph;
    /** The page's election of the device. */
    readonly #election: DeviceElection;
    /** The installation acting for the person, absent for the page's own. */
    readonly #actor: Subject | undefined;
    /** The tab that joined the channel, which leaves it, absent for that tab itself. */
    readonly #base: ChannelReplica | undefined;
    /** The package of the tab's view. */
    readonly #package: PackageId;
    /** The types the page's tabs declared, shared with the base tab. */
    readonly #pool: ObjectTypePool;
    /** Aborts as the tab closes, which ends its reads. */
    readonly #closing = new AbortController();
    /** Settles once the page has its lock, which tells the device the page is there. */
    readonly #locked: Promise<void>;
    /** The tab's last declaration. */
    #declaration: Promise<void> = Promise.resolve();
    /** Lacking types queued for the tab's next declaration batch. */
    #pending:
        | {
              readonly types: Map<string, ObjectTypeReference>;
              readonly promise: Promise<void>;
          }
        | undefined;

    /** The device's sync: its connection and the changes it pushes. */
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
            readonly actor: Subject | undefined;
            readonly package: PackageId;
            readonly election: DeviceElection;
            readonly environment: Environment & BrowserTabEnvironment;
        },
        base?: ChannelReplica,
    ) {
        // read and write the scope's object types at the device
        this.#remote = remote;
        this.#election = options.election;
        this.#base = base;
        this.$scope = options.scope;
        this.$caller = options.caller;
        this.#actor = options.actor;
        this.#package = options.package;
        this.$party = RequestId.create(options.environment);
        this.$objects = new Observable<readonly ObjectType[]>(
            RelationGraph.withExtensions(Object.values(options.objects)),
        );
        this.#relations = new RelationGraph(this.$objects.value);

        // add the tab's types and their references to the page's pool
        const objects = Object.values(options.objects);
        this.#pool = base === undefined ? ObjectTypePool.of([]) : base.#pool;
        for (const type of [...objects, ...ObjectType.dependencies(objects)]) {
            if (!this.#pool.objects.has(ObjectTypeReference.key(type.typeReference))) {
                this.#pool.add(type);
            }
        }

        // read with the page's other tabs until the tab closes
        this.$environment = options.environment;
        this.$source = {
            ...remote.reads(options.scope, this.#closing.signal),
            call: (object, name, input) => this.$call(object, name, input),
            ask: (object, name, input) => this.$ask(object, name, input),
            upload: ObjectSource.refuseUpload("a tab's replica"),
        };
        this.$end = remote.end;
        this.$undoStack = {
            ...remote.undoStack(options.scope),
            listen: (listener) => {
                this.#listeners.add(listener);

                return () => void this.#listeners.delete(listener);
            },
        };

        // join the page's lock and its device
        this.#locked = base === undefined ? this.#join(options.election) : base.#locked;

        // be ready once the device has the scope's access rows and the tab's later types
        this.$ready = remote.ready(options.scope, this.$objects.value, options.package);
        this.$ready.catch(() => {});

        // declare the tab's types at the device, whose reads refuse one it then lacks
        remote
            .declare(
                options.scope,
                this.$objects.value.map((type) => type.typeReference),
                [...this.#pool.objects.keys()],
            )
            .catch(() => {});

        // give each object type its collection by key
        const collections = ObjectCollection.each(this.$source, options.objects, () =>
            this.$context(),
        );
        ObjectCollection.define(this, collections);
    }

    /** Take the page's lock on the device's channel, and end its sends once the election fails. */
    #join(election: DeviceElection): Promise<void> {
        // have the party's lock until the page leaves, or the browser releases it after a crash
        const locked = Promise.withResolvers<void>();
        locked.promise.catch(() => {});
        this.$environment.locks
            .request(ObjectChannel.lock(this.#remote.party), {}, async () => {
                locked.resolve();
                await waitAborted(this.#closing.signal);
            })
            .catch(locked.reject);

        // end the page's sends once the election fails
        election.failed.catch((error: unknown) => {
            // leave the followed values to a page of an earlier build
            if (ObjectError.is(error, "BUILD_CONFLICT")) {
                this.#remote.refuse(error);
            }
            // fail them all without a device
            else {
                this.#remote.fail(error);
            }
        });

        return locked.promise;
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
        /** The installation acting for the person, absent for the page's own. */
        readonly actor: Subject | undefined;
        /** The package of the tab's view, whose later types the device upgrades to. */
        readonly package: PackageId;
        /** The page's election of the device, which starts its worker once the page leads. */
        readonly election: DeviceElection;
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

    /** Search the objects of some types live at the device, declaring the hits' types first. */
    $search(text: string, options: SearchOptions): Subscription<SearchResult> {
        const searched = this.#remote.hits(this.$scope, text, options);

        return Subscription.prepare(searched, ({ hits }) => {
            const lacking = this.#lacking(hits.map(({ reference }) => reference));

            return lacking.length === 0 ? undefined : this.$declare(lacking);
        });
    }

    /** List the types of some references the tab lacks. */
    #lacking(references: readonly ObjectTypeReference[]): readonly ObjectTypeReference[] {
        const known = new Set(
            this.$objects.value.map((object) => ObjectTypeReference.key(object.typeReference)),
        );

        return references.filter((reference) => !known.has(ObjectTypeReference.key(reference)));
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
        // name the call's mutation
        const mutation = RequestId.create(this.$environment);
        const call = () =>
            this.#remote.mutate(this.$scope, object, name, input, this.#actor, mutation);

        // show an ephemeral row once the device can tell the page ends
        if (object.storage === "ephemeral") {
            const done = this.#locked.then(async () => await call());

            return new Submission(done, done);
        }

        // tell of a mutation the undo stack takes
        const submission = call();
        if (object.storage !== "local") {
            this.#notify(mutation);
        }

        return submission;
    }

    /** Call an object type's method that reads by name at its home, through the device. */
    $ask(object: ObjectType, name: string, input: JsonObject): Promise<unknown> {
        return this.#remote.ask(this.$scope, object, name, input, this.#actor);
    }

    /** Predict several calls together at the device, as one mutation its home runs once. */
    $mutation<Value>(
        run: (mutation: MutationContext) => Promise<Value>,
        id = RequestId.create(this.$environment),
    ): Submission<Value> {
        // queue it, then tell of it
        const submission = this.#remote.mutation(this.$scope, run, this.#actor, id);
        this.#notify(id);

        return submission;
    }

    /** Notify the tab's listeners of a mutation it queued. */
    #notify(mutation: string): void {
        for (const listener of this.#listeners) {
            listener(mutation);
        }
    }

    /** Remove a refused or a failing change at the device once its person dismisses it. */
    async $dismiss(id: string): Promise<void> {
        await this.#remote.dismiss(this.$scope, id);
    }

    /** Push a failing change again at once, or a refused one as a new change, from the device. */
    async $retry(id: string): Promise<void> {
        await this.#remote.retry(this.$scope, id);
    }

    /** Store an OTLP/JSON export at the device until it delivers it. */
    async $export(signal: OtlpSignal, body: Uint8Array): Promise<void> {
        await this.#remote.export(signal, body);
    }

    /** Open the device's sockets anew at their next calls, as the person's session is now. */
    $reconnect(): Promise<void> {
        return this.#remote.reconnect();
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

    /** Follow at the device whether the caller has a permission on an object, or on a new one. */
    $check<Object extends ObjectType>(
        object: Object,
        id: string | null,
        permission: PermissionOf<Object>,
    ): Subscription<boolean> {
        const target = { ...object.typeReference, scope: this.$scope, id };

        return Subscription.map(this.$source.permissions(object, target), ({ permissions }) =>
            permissions.includes(permission),
        );
    }

    /** Describe what the store serving a scope serves. */
    async $describe(scope: string): Promise<ObjectStoreDescription> {
        return await ObjectStoreDescription.read(this.#remote, scope, this.$objects.value);
    }

    /** The relations between the tab's object types. */
    get $relations(): RelationGraph {
        return this.#relations;
    }

    /** Find one of the replica's types by its reference, refusing one it lacks. */
    $type(reference: ObjectTypeReference): ObjectType {
        return present(
            this.$objects.value.find((each) => each.isTypeOf(reference)),
            `the type ${reference.type} of scope '${this.$scope}'`,
        );
    }

    /** Hold more object types in the tab's scope, as the device's home describes them. */
    async $declare(types: readonly ObjectTypeReference[]): Promise<void> {
        // return once prior declarations settle when the tab already holds every requested type
        const bare = types.map((type) => ObjectTypeReference.of(type));
        const lacking = this.#lacking(bare);
        if (lacking.length === 0 && this.#pending === undefined) {
            await this.#declaration;

            return;
        }

        // coalesce concurrent declarations on the tab into one batch per microtask
        if (this.#pending === undefined) {
            const queued = new Map<string, ObjectTypeReference>();
            const promise = this.#declaration.then(async () => {
                this.#pending = undefined;
                await this.#declare([...queued.values()]);
            });
            this.#declaration = promise.catch(() => undefined);
            this.#pending = { types: queued, promise };
        }
        for (const type of lacking) {
            this.#pending.types.set(ObjectTypeReference.key(type), type);
        }
        await this.#pending.promise;

        // refuse only when one of this caller's own types is missing after the batch completes
        const [unknown] = this.#lacking(bare);
        if (unknown !== undefined) {
            throw ObjectError.of(
                "TYPE_NOT_FOUND",
                `object type ${unknown.type} of '${unknown.packageId}' not found`,
            );
        }
    }

    /** Hold the given types the tab lacks. */
    async #declare(types: readonly ObjectTypeReference[]): Promise<void> {
        // take the types the tab lacks
        const lacking = this.#lacking(types);
        if (lacking.length === 0) {
            return;
        }

        // declare them at the device, then add them to the tab as it describes them
        const known = [...this.#pool.objects.keys()];
        const descriptions = await this.#remote.declare(this.$scope, lacking, known);
        this.#add(lacking, descriptions);
    }

    /** Add types and their descriptions. */
    #add(types: readonly ObjectTypeReference[], descriptions: readonly ObjectDescription[]): void {
        // declare the descriptions the pool lacks
        const pool = this.#pool;
        pool.declare(descriptions.filter((each) => !pool.objects.has(ObjectDescription.key(each))));

        // list the types the tab lacks
        const listed = [...types, ...descriptions.map((each) => ObjectDescription.reference(each))];
        const lacking = this.#lacking([
            ...new Map(listed.map((each) => [ObjectTypeReference.key(each), each])).values(),
        ]);
        if (lacking.length === 0) {
            return;
        }
        const declared = lacking.flatMap(
            (reference) => pool.objects.get(ObjectTypeReference.key(reference)) ?? [],
        );

        // add the types their rollups read, which another tab of the page may have declared
        const known = this.$objects.value;
        const added = new RelationGraph([...pool.objects.values()])
            .withRollups(declared)
            .filter((type) => declared.includes(type) || !known.some((each) => each.same(type)));

        // relate them with their extensions, then tell the tab's readers
        const objects = RelationGraph.withExtensions([...known, ...added]);
        this.#relations = new RelationGraph(objects);
        this.$objects.set(objects);
    }

    /** Open a scope's tab over this one's party, acting as this one by default. */
    $at<const Selected extends Readonly<Record<string, ObjectType>>>(
        scope: string,
        objects: Selected,
        actor = this.#actor,
        packageId = this.#package,
    ): ChannelReplica<Selected> & ObjectClient<Selected> {
        // open the scope's tab over the same device and election
        const { $caller: caller, $environment: environment } = this;
        const election = this.#election;
        const tab = new ChannelReplica(
            this.#remote,
            { objects, scope, caller, actor, package: packageId, election, environment },
            this.#base ?? this,
        );

        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- the constructor defines each key's collection
        return tab as ChannelReplica<Selected> & ObjectClient<Selected>;
    }

    /** End the tab's reads, and leave the device's channel as the tab that joined it. */
    async $close(): Promise<void> {
        // leave the channel before the page's lock, which tells the device the page ended
        if (this.#base === undefined) {
            await this.#remote.close();
        }
        this.#closing.abort();
    }
}
