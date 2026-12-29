import { ObjectStorePath } from "../declare/store.ts";
import type { Simulation } from "@destack/environment/simulation";
import type { Environment } from "@destack/environment";
import { principal, universe } from "@destack/access";
import { schema } from "@destack/schema";
import { type Call, type ObjectTypeReference, RequestId, Scope, type Subject } from "@destack/sync";
import type { ObjectClient } from "../client/collection.ts";
import {
    type ObjectsOf,
    type ClientOptions,
    type ClientTarget,
    createClient,
} from "../client/package.ts";
import type { ProcedureClient, ProcedureRouter } from "../procedure/index.ts";
import { ObjectCollection } from "../client/collection.ts";
import type { Package } from "../declare/package.ts";
import type { ObjectType } from "../object/object.ts";
import { MethodCall } from "../method/call.ts";
import type { Server } from "../server/http.ts";
import type { SocketHost } from "../workload/socket.ts";
import type { TestSigner } from "./store.ts";
import type { Signer } from "../replica/remote.ts";
import { type ObjectConnectionOptions, ObjectConnection } from "../replica/connection.ts";

/** The origin test clients address the servers at, which no request leaves the process for. */
export const TEST_ORIGIN = "https://objects.test";

/** The URL test connections open at, below the test origin. */
export const TEST_CONNECTION_URL = `wss://objects.test${ObjectStorePath.connect}`;

/** A scope test callers call: its packages' servers and their object types. */
export interface TestScope {
    /** The served scope. */
    readonly scope: string;
    /** The world the calls run in. */
    readonly environment: Environment;
    /** The simulation of that world, which a caller waits on for each answer. */
    readonly simulation: Simulation;
    /** Read the server of a served package, refusing another. */
    readonly server: (handle: Package) => Pick<Server, "fetch">;
    /** Read a served object type with its package, absent for a type served nowhere. */
    readonly type: (
        reference: ObjectTypeReference,
    ) => { readonly type: ObjectType; readonly handle: Package } | undefined;
    /** Read the one served object type of a name with its package, absent if served nowhere. */
    readonly named: (
        name: string,
    ) => { readonly type: ObjectType; readonly handle: Package } | undefined;
    /** Sign a request as a caller of a package. */
    readonly sign: (request: Request, signer: TestSigner) => Promise<Request>;
    /** Read the host with the sockets its servers accept, another one after a restart. */
    readonly host: () => SocketHost;
}

/** A caller of a served scope, calling through typed clients and making examples' calls. */
export class TestCaller {
    /** The caller. */
    readonly subject: Subject;
    /** The scope it calls. */
    readonly #scope: TestScope;
    /** The actors the subject's grants delegate to, the last one sending each call. */
    readonly actors: readonly Subject[];
    /** Whether the caller authenticated with a second factor just before each call. */
    readonly #isSteppedUp: boolean;

    /** Call a served scope as a subject through its actors, stepped up when asked. */
    constructor(
        scope: TestScope,
        caller: string | Subject,
        isSteppedUp = false,
        actors: readonly Subject[] = [],
    ) {
        // call the scope as the subject
        this.#scope = scope;
        this.subject =
            typeof caller === "string" ? TestCaller.#subject(caller, scope.scope) : caller;
        this.#isSteppedUp = isSteppedUp;
        this.actors = actors;
    }

    /** Read the principal an identifier names, an installation in the called scope. */
    static #subject(id: string, scope: string): Subject {
        // take the universe
        if (id === Scope.universe.id) {
            return universe.reference(Scope.universe.id, Scope.universe.id);
        }

        // take the principal type whose identifiers it is, an installation in the called scope
        const kind = [
            principal.machine,
            principal.space,
            principal.installation,
            principal.user,
        ].find((policy) => schema.identifier(policy.name).safeParse(id).success);
        if (kind !== undefined) {
            return kind.reference(kind === principal.installation ? scope : Scope.universe.id, id);
        }

        // refuse an identifier of no principal kind
        throw new TypeError(`'${id}' names no principal kind: pass its subject`);
    }

    /** Call as the same subject having just authenticated with a second factor (RFC 9470). */
    stepUp(): TestCaller {
        return new TestCaller(this.#scope, this.subject, true, this.actors);
    }

    /** Call a package's typed client at the package implementing it, its own by default. */
    client<Handle extends Package>(
        handle: Handle,
        implementer: Package = handle,
    ): ObjectClient<ObjectsOf<Handle>> {
        return ObjectCollection.http(handle, this.endpoint(implementer), this.#scope.environment);
    }

    /** Call a package's procedures as its HTTP API serves them. */
    procedures<Definition extends ProcedureRouter>(
        handle: Package & ClientTarget<Definition>,
        implementer: Package = handle,
    ): ProcedureClient<Definition> {
        return createClient(handle, this.endpoint(implementer), this.#scope.environment);
    }

    /** Address a served package through a fetch that signs each request. */
    endpoint(handle: Package): ClientOptions & {
        readonly fetch: (request: Request) => Promise<Response>;
    } {
        return {
            url: TEST_ORIGIN,
            fetch: async (request: Request) => {
                const signer = this.#signer(handle);

                // wait on the world to sign and answer through the package's current server, moving its time as the call needs
                const answer = async () =>
                    this.#scope.server(handle).fetch(await this.#scope.sign(request, signer));

                return this.#scope.simulation.wait(answer());
            },
        };
    }

    /** Reach a package's server, each request without a credential signed as the caller. */
    network(handle: Package, audience: Package = handle): ReturnType<SocketHost["network"]> {
        // sign a request without a credential
        const signer = this.#signer(audience);
        const fetch = async (request: Request) => {
            const hasCredential = request.headers.has("authorization");
            const sent = hasCredential ? request : await this.#scope.sign(request, signer);

            return this.#scope.simulation.wait(this.#scope.server(handle).fetch(sent));
        };

        // open each socket at the host of that moment
        return {
            fetch,
            websocket: (url, protocols) =>
                this.#scope.host().network(fetch).websocket(url, protocols),
        };
    }

    /** Sign a connection's upgrade and each call as the caller for an audience, fresh each time. */
    authorize(audience: Package): (request: Request) => Promise<Request> {
        return (request) => this.#scope.sign(request, this.#signer(audience));
    }

    /** Describe the caller signing for a package. */
    #signer(handle: Package): TestSigner {
        return {
            subject: this.subject,
            actors: this.actors,
            audience: handle.id,
            isSteppedUp: this.#isSteppedUp,
        };
    }

    /** Connect to the store through a package's server, for it or a protocol it implements. */
    connect(
        handle: Package,
        options: Omit<ObjectConnectionOptions, "url" | "authorize" | "network" | "environment"> = {
            scope: this.#scope.scope,
        },
        audience: Package = handle,
    ): ObjectConnection {
        // sign forwarded calls as their signer
        const signing = (signer: Signer) =>
            new TestCaller(this.#scope, signer.subject, false, signer.actors).authorize(audience);

        return ObjectConnection.open({
            signing,
            ...options,
            url: TEST_CONNECTION_URL,
            authorize: this.authorize(audience),
            network: this.network(handle, audience),
            environment: this.#scope.environment,
        });
    }

    /** Make a call through the client of its type's package, answering its parsed result. */
    async call<Result>(
        called: Call<Result>,
        options: { readonly writerId?: string } = {},
    ): Promise<Result> {
        // find the called procedure on the client of the type's package
        const found = this.#scope.type(called.type);
        if (found === undefined) {
            throw new TypeError(`the test store serves no object type ${called.type.type}`);
        }
        const { type, handle } = found;
        const procedures: unknown = Reflect.get(this.procedures(handle), type.key);
        const procedure: unknown = Reflect.get(Object(procedures), called.method);
        if (typeof procedure !== "function") {
            throw new TypeError(`${type.name} has no method '${called.method}'`);
        }

        // name a change's request, or its writer for an ephemeral type
        const named = !type.method(called.method).mutates
            ? {}
            : type.storage === "ephemeral"
              ? { writerId: options.writerId ?? `writer-${this.subject.id}` }
              : { requestId: RequestId.create(this.#scope.environment) };
        const answered: unknown = await Reflect.apply(procedure, undefined, [
            { ...called.input, ...named },
        ]);

        // read the answer as the method's result, parsed by its output schema
        const [result] = MethodCall.results([type], [called], [answered]);

        return result;
    }
}
