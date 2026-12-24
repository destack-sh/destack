import { Caller, principal } from "@destack/access";
import { PartitionId } from "@destack/access/token";
import type { Credential } from "@destack/account/client";
import * as accountObject from "@destack/account/object";
import {
    type ApplyResult,
    ObjectConnectionState,
    type ObjectDescription,
    type ObjectRemote,
    type Push,
    type PushResult,
    type Signer,
    type StoreDescription,
    type ObjectTypeRequest,
} from "@destack/object";
import type { SearchRequest, SearchResult } from "@destack/object/client";
import { TaskGroup } from "@destack/environment";
import { Observable } from "@destack/object/client";
import objectPackage from "@destack/object/package";
import type { graph, Kind, PackageId } from "@destack/package";
import type { Digest, JsonValue } from "@destack/schema";
import { Subject } from "@destack/sync";
import type * as sync from "@destack/sync";
import type { SpacePartition, SpacePartitionStart } from "./partition.ts";

/** A scope's remote at its home, following as the space or an installation, calling as signers. */
export class PartitionRemote implements ObjectRemote, Disposable {
    /** The space following and calling the scope. */
    readonly #space: SpacePartition;
    /** The start whose connections the remote opens. */
    readonly #start: SpacePartitionStart;
    /** The followed and called scope. */
    readonly #scope: string;
    /** The scope's home and partition, located once. */
    #located: Promise<{ readonly home: string; readonly partition: string }> | undefined;
    /** The connections to the home, by package and signer. */
    readonly #connected = new Map<string, ObjectRemote & Disposable>();
    /** Whether the connection following the scope answers, as the latest follower's state. */
    readonly connection = new Observable<ObjectConnectionState>(ObjectConnectionState.connecting);
    /** The follows of the latest follower's state. */
    readonly #tasks = new TaskGroup();
    /** The follower whose state the remote takes, and how to stop following it. */
    #following: { readonly remote: ObjectRemote; readonly stop: AbortController } | undefined;

    /** Open a scope's remote at its home for a space's start. */
    constructor(space: SpacePartition, start: SpacePartitionStart, scope: string) {
        // follow the scope for the start
        this.#space = space;
        this.#start = start;
        this.#scope = scope;

        // stop following as the start retires
        start.connections.defer(() => this.#following?.stop.abort());
    }

    /** Follow a subscription as its subject: an installation, else the space. */
    async *stream(subscription: sync.Subscription, signal: AbortSignal): AsyncIterable<sync.Page> {
        yield* (await this.#follower(subscription)).stream(subscription, signal);
    }

    /** Ask the home to decide a subscription again, as its subject. */
    async request(subscription: sync.Subscription): Promise<void> {
        await (await this.#follower(subscription)).request(subscription);
    }

    /** Push mutations to the home as their signer. */
    async push(home: string, push: Push, signal?: AbortSignal): Promise<PushResult> {
        const calls = push.mutations.flatMap((mutation) => mutation.calls);

        return (await this.#signer(calls, push.signer)).push(home, push, signal);
    }

    /** Apply pages at their target's home as their signer, else the space. */
    async apply(
        subscription: sync.Subscription,
        pages: readonly sync.Page[],
        signer?: Signer,
    ): Promise<ApplyResult> {
        return (await this.#signer([], signer)).apply(subscription, pages);
    }

    /** Make a reading call at the home as its signer. */
    async call(scope: string, call: sync.Call, signer?: Signer): Promise<JsonValue> {
        return (await this.#signer([call], signer)).call(scope, call);
    }

    /** Search the scope at its home as the space. */
    async search(request: SearchRequest, signal?: AbortSignal): Promise<SearchResult> {
        return (await this.#signer([], undefined)).search(request, signal);
    }

    /** Send an event to an object's readers at the home as its signer. */
    async broadcast(
        scope: string,
        object: Omit<sync.ObjectReference, "scope">,
        event: JsonValue,
        signer?: Signer,
    ): Promise<void> {
        await (await this.#signer([], signer)).broadcast(scope, object, event);
    }

    /** Open each signer's sockets to the home anew. */
    async reconnect(): Promise<void> {
        for (const connected of this.#connected.values()) {
            await connected.reconnect();
        }
    }

    /** Describe the home's store as the space. */
    async describe(scope: string, signal?: AbortSignal): Promise<StoreDescription> {
        return (await this.#signer([], undefined)).describe(scope, signal);
    }

    /** Read the caller the home verified for the space. */
    async caller(scope: string, signal?: AbortSignal): Promise<Caller> {
        return (await this.#signer([], undefined)).caller(scope, signal);
    }

    /** Read a build's declarations of a kind at the home as the space. */
    async declarations(
        scope: string,
        build: Digest,
        kind: Kind["identity"],
        signal?: AbortSignal,
    ): Promise<graph.Declaration[]> {
        return (await this.#signer([], undefined)).declarations(scope, build, kind, signal);
    }

    /** Describe object types the home serves as the space, every one when given none. */
    async types(
        scope: string,
        request?: ObjectTypeRequest,
        signal?: AbortSignal,
    ): Promise<ObjectDescription[]> {
        return (await this.#signer([], undefined)).types(scope, request, signal);
    }

    /** Locate the scope: a space at itself, an account's scope at its account's home partition. */
    #locate(): Promise<{ readonly home: string; readonly partition: string }> {
        this.#located ??= (async () => {
            // locate a space at itself
            if (accountObject.space.identifies(this.#scope)) {
                return { home: this.#scope, partition: this.#scope };
            }

            // locate another scope at its account's home
            const { id } = await accountObject.Account.of(
                this.#space.database.snapshot(),
                this.#scope,
            );

            return { home: accountObject.Account.home(id), partition: id };
        })();
        this.#located.catch(() => (this.#located = undefined));

        return this.#located;
    }

    /** Stop following and close the connections to the home. */
    [Symbol.dispose](): void {
        // stop the follows, reporting a failure
        this.#tasks.close().catch(reportError);

        // close the connections
        for (const connection of this.#connected.values()) {
            connection[Symbol.dispose]();
        }
        this.#connected.clear();
    }

    /** Connect as the subscription's subject. */
    async #follower(subscription: sync.Subscription): Promise<ObjectRemote> {
        // connect as the subject, else as the space
        const subject = subscription.subject ?? this.#space.principal;
        const credential = await this.#space.follower(subject);
        const remote = await this.#connect(Subject.key(subject), credential);

        // take the state of the latest follower
        if (this.#following?.remote !== remote) {
            this.#following?.stop.abort();
            const stop = this.#tasks.run((signal) =>
                this.connection.follow(remote.connection, signal),
            );
            this.#following = { remote, stop };
        }

        return remote;
    }

    /** Connect as a signer: the space or an installation by its keys, else a person by a grant. */
    async #signer(calls: readonly sync.Call[], signer: Signer | undefined): Promise<ObjectRemote> {
        // sign as the space or an installation by its own keys
        const space = this.#space;
        const subject = signer?.subject ?? space.principal;
        const actors = signer?.actors ?? [];
        const grants = signer?.grants ?? [];
        const permissions = signer?.permissions ?? [];
        const isSpace = Subject.same(subject, space.principal);
        const packageId = PartitionRemote.#packageOf(calls);
        if (grants.length === 0 && (isSpace || principal.installation.is(subject))) {
            const credential = isSpace
                ? space.identityOf(subject).granted
                : space.identityOf(subject);

            return this.#connect(Subject.key(subject), credential, packageId);
        }

        // act on behalf of a person or a delegate under the grant the calls need
        const { key, credential } = await space.represent(
            { subject, actors, grants, permissions },
            calls,
        );

        return this.#connect(key, credential, packageId);
    }

    /** Reuse the connection of a package and signer to the home, else open one. */
    async #connect(
        signed: string,
        credential: Credential,
        packageId: PackageId = objectPackage.id,
    ): Promise<ObjectRemote> {
        // reuse the connection of the package and signer
        const key = `${packageId} ${signed}`;
        const known = this.#connected.get(key);
        if (known !== undefined) {
            return known;
        }

        // open one at the home, bound to the partition
        const { home, partition } = await this.#locate();
        const bound = PartitionId.parse(partition);
        const { machine } = this.#space;
        const connection = this.#start.connections.use(
            machine.directory.publisher(
                home,
                (request) => credential.authorize(request, packageId, { partition: bound }),
                machine.environment,
                packageId,
            ),
        );
        this.#connected.set(key, connection);

        return connection;
    }

    /** Read the one package whose mount takes some calls, the object package for none. */
    static #packageOf(calls: readonly sync.Call[]): PackageId {
        // take the one package of the calls
        const packages = new Set(calls.map((call) => call.type.packageId));
        if (packages.size > 1) {
            throw new TypeError(
                `calls of packages '${[...packages].join("', '")}' are invalid: a push takes one mount`,
            );
        }

        return packages.values().next().value ?? objectPackage.id;
    }
}
