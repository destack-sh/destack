import type { Simulation } from "@destack/environment/simulation";
import type { ClientSocket, Environment } from "@destack/environment";
import type { Example } from "@destack/package/declare";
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
import type { Client, ProcedureRouter } from "../procedure/index.ts";
import { ObjectCollection } from "../client/collection.ts";
import type { Package } from "../declare/package.ts";
import type { ObjectType } from "../object/object.ts";
import { MethodContext } from "../method/context.ts";
import type { Server } from "../server/http.ts";
import type { TestSigner } from "./store.ts";
import {
    CONNECTION_PATH,
    type ConnectionOptions,
    ObjectConnection,
} from "../replica/connection.ts";

/** The origin test clients address the servers at, which no request leaves the process for. */
export const TEST_ORIGIN = "https://objects.test";

/** The URL test connections open at, below the test origin. */
export const TEST_CONNECTION_URL = `wss://objects.test${CONNECTION_PATH}`;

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
    /** Open a socket to a package's server, its upgrade signed as a caller. */
    readonly open: (
        handle: Package,
        signer: TestSigner,
        url: string,
        protocols: readonly string[],
    ) => ClientSocket;
}

/** A caller of a served scope, calling through typed clients and making examples' calls. */
export class TestCaller {
    /** The caller. */
    readonly subject: Subject;
    /** The scope it calls. */
    readonly #scope: TestScope;
    /** Whether the caller authenticated with a second factor just before each call. */
    readonly #isSteppedUp: boolean;

    /** Call a served scope as a subject or a principal's identifier, stepped up when asked. */
    constructor(scope: TestScope, caller: string | Subject, isSteppedUp = false) {
        this.#scope = scope;
        this.subject =
            typeof caller === "string" ? TestCaller.#subject(caller, scope.scope) : caller;
        this.#isSteppedUp = isSteppedUp;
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
        return new TestCaller(this.#scope, this.subject, true);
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
    ): Client<Definition> {
        return createClient(handle, this.endpoint(implementer), this.#scope.environment);
    }

    /** Address a served package through a fetch that signs each request. */
    endpoint(handle: Package): ClientOptions & {
        readonly fetch: (request: Request) => Promise<Response>;
    } {
        return {
            url: TEST_ORIGIN,
            fetch: async (request: Request) => {
                const signer = {
                    subject: this.subject,
                    audience: handle.id,
                    isSteppedUp: this.#isSteppedUp,
                };

                // wait on the world to sign and answer through the package's current server, moving its time as the call needs
                const answer = async () =>
                    this.#scope.server(handle).fetch(await this.#scope.sign(request, signer));

                return this.#scope.simulation.wait(answer());
            },
        };
    }

    /** Open sockets to a package's server, each upgrade signed as the caller for an audience. */
    websocket(
        handle: Package,
        audience: Package = handle,
    ): (url: string, protocols: readonly string[]) => ClientSocket {
        return (url, protocols) => this.#scope.open(handle, this.#signer(audience), url, protocols);
    }

    /** Sign a connection's upgrade and each call as the caller for an audience, fresh each time. */
    authorize(audience: Package): (request: Request) => Promise<Request> {
        return (request) => this.#scope.sign(request, this.#signer(audience));
    }

    /** Describe the caller signing for a package. */
    #signer(handle: Package): TestSigner {
        return { subject: this.subject, audience: handle.id, isSteppedUp: this.#isSteppedUp };
    }

    /** Connect to the store through a package's server, for it or a protocol it implements. */
    connect(
        handle: Package,
        options: Omit<ConnectionOptions, "url" | "authorize" | "websocket" | "environment"> = {
            scope: this.#scope.scope,
        },
        audience: Package = handle,
    ): ObjectConnection {
        return ObjectConnection.open({
            ...options,
            url: TEST_CONNECTION_URL,
            authorize: this.authorize(audience),
            websocket: this.websocket(handle, audience),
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
        const [result] = MethodContext.results([type], [called], [answered]);

        return result;
    }

    /** Make an example's calls in the served space, each through the caller's client. */
    async given(example: Pick<Example, "objects">): Promise<void> {
        for (const [scope, calls] of Object.entries(example.objects)) {
            // refuse calls in a scope the store does not serve
            if (scope !== "space") {
                throw new TypeError(
                    `the test store serves its space alone, not the example's '${scope}'`,
                );
            }

            // call each method in the served scope through the package's client
            for (const { object, method, input } of calls) {
                const served = this.#scope.named(object.name);
                if (served === undefined) {
                    throw new TypeError(`the test store serves no object type ${object.name}`);
                }
                const { type } = served;
                await this.call(type.call(method, { ...type.in(this.#scope.scope), ...input }));
            }
        }
    }
}
