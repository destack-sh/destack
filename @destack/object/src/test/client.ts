import { TaskGroup } from "@destack/environment";
import type { Scenario, SetStep } from "@destack/scenario";
import type { Simulation } from "@destack/environment/simulation";
import type { DatabaseConnection } from "@destack/db/database";
import { connectWasmSqlite, WasmClient } from "@destack/db/wasm";
import { TestDatabase } from "@destack/db/test";
import { Identifier, type JsonValue, present, schema, Uuid } from "@destack/schema";
import type { Driver } from "@destack/test/scenario";
import { principal } from "@destack/access";
import { Scope } from "@destack/sync";
import { DeviceReplica } from "../device/index.ts";
import type { ObjectPackage } from "../server/index.ts";
import { ObjectType } from "../object/index.ts";
import {
    CallStep,
    type ClientStep,
    clientInteraction,
    type ObjectObservation,
} from "../scenario/interaction.ts";
import { ObjectDriver, ObjectWorldRecord } from "./driver.ts";
import { TestObjectStore } from "./store.ts";

/** One person's client: its replica's database, the client and its running loops. */
interface PersonClient {
    /** The client. */
    readonly client: DeviceReplica;
    /** The live queries it reads, by type: settled once replicated, then read from the replica. */
    readonly queries: Map<
        string,
        { readonly ready: Promise<void>; readonly read: () => Promise<unknown> }
    >;
}

/** A driver that plays client scenarios: each person calls and reads through their own client. */
export class ClientDriver implements Driver<ClientStep, ObjectObservation> {
    /** The interaction the driver plays. */
    static readonly interaction = clientInteraction;
    /** The settings its worlds run with: the test database's. */
    static readonly configuration = {};
    /** Reach a scenario's start by restoring its `from`'s world image. */
    static readonly from = "image";
    /** Leave examples to a rendering driver. */
    static readonly isRendering = false;
    /** Play one scenario at a time. */
    static readonly isConcurrent = false;
    /** Leave host processes off its worlds' network. */
    static readonly isBridged = false;
    /** The observations it saves to files, by file name: on request, and all as a step fails. */
    static readonly files = {};

    /** The world. */
    readonly simulation: Simulation;
    /** The store serving the given packages, each person's client's home. */
    readonly #store: TestObjectStore;
    /** The served types, by name. */
    readonly #types: ReadonlyMap<string, ObjectType>;
    /** The served packages. */
    readonly #packages: readonly ObjectPackage[];
    /** Where each client stores its replica database: in memory, or on disk via WASM SQLite. */
    readonly #storage: "memory" | "wasm";
    /** Each person's user identifier, by name, created on their first step. */
    readonly #users = new Map<string, Identifier<"user">>();
    /** Each person's client, by name, opened on their first step. */
    readonly #people = new Map<string, Promise<PersonClient>>();
    /** The identifiers each call bound, by name, in call order. */
    readonly #bound = new Map<string, JsonValue[]>();
    /** What disposal closes: the clients, their loops and their databases. */
    readonly #disposables = new AsyncDisposableStack();

    /** Take a started world and the store serving the given packages. */
    private constructor(
        simulation: Simulation,
        store: TestObjectStore,
        packages: readonly ObjectPackage[],
        storage: "memory" | "wasm",
    ) {
        // keep the world, the store, the packages and the served types by name
        this.simulation = simulation;
        this.#store = store;
        this.#packages = packages;
        this.#storage = storage;
        this.#types = new Map(
            packages
                .flatMap((served) => Object.values(served.objects))
                .filter((type): type is ObjectType => ObjectType.is(type))
                .map((type) => [type.name, type]),
        );
    }

    /** Start a home serving the package a scenario renders, as the object driver does. */
    static async start(
        scenario: Scenario<
            unknown,
            ClientStep,
            ObjectObservation,
            { readonly storage?: "memory" | "wasm" },
            ObjectPackage
        >,
        simulation: Simulation,
    ): Promise<ClientDriver> {
        // serve the package over the world's imaged store, in the scope the image kept
        const restored = ObjectWorldRecord.read(simulation);
        const packages = [
            present(scenario.render?.({}), `the package scenario ${scenario.name} renders`),
        ];
        const store = await TestObjectStore.open({
            packages,
            simulation,
            mount: "store",
            ...ObjectDriver.scope(packages, simulation, restored.scope),
        });
        const driver = new ClientDriver(
            simulation,
            store,
            packages,
            scenario.globals?.storage ?? "memory",
        );

        // take the people and bindings the image kept, and keep them in the world's images
        for (const [name, user] of Object.entries(restored.people)) {
            driver.#users.set(name, schema.identifier("user").parse(user));
        }
        for (const [name, outputs] of Object.entries(restored.bound)) {
            driver.#bound.set(name, outputs);
        }
        ObjectWorldRecord.mount(simulation, () => ({
            scope: store.scope,
            people: Object.fromEntries(driver.#users),
            bound: Object.fromEntries(driver.#bound),
        }));

        return driver;
    }

    /** Take a person's step through their client: a call, or a query of its replica. */
    async act(step: SetStep | ClientStep): Promise<void> {
        // refuse the set step, as a client world has no properties
        if ("set" in step) {
            throw new TypeError("a client world takes no properties");
        }
        // refuse a store's own call, as each client is a person's
        else if (step.as === undefined) {
            throw new TypeError("a client world calls as a person, the step names none");
        }
        const person = await this.#person(step.as);

        // read a type's objects from the client's replica, following them once
        if ("query" in step) {
            const type = this.#type(step.query);
            const live =
                person.queries.get(type.name) ??
                person.client.$collection(type).findMany().subscribe();
            person.queries.set(type.name, live);
            await live.ready;
            await live.read();
        }
        // call a method through the client, waiting for its prediction or confirmation
        else {
            const { type, method } = CallStep.target(step.call);
            const input = CallStep.input(step.input, this.#bound, (name) =>
                principal.user.reference(Scope.universe.id, this.#user(name)),
            );
            const object = this.#type(type);
            const mutation = person.client.$call(object, method, input);
            const output = step.until === "predicted" ? await mutation.predicted : await mutation;

            // bind the output it returns
            if (step.bind !== undefined) {
                const bound = this.#bound.get(step.bind) ?? [];
                this.#bound.set(step.bind, [...bound, CallStep.output(object, output)]);
            }
        }
    }

    /** Read one observation of the home: a total, rows, or a query method's answer as a person. */
    async observe(observation: ObjectObservation): Promise<JsonValue> {
        return ObjectDriver.read(
            observation,
            this.#store,
            (name) => this.#type(name),
            async (call, as, given) => {
                // answer the call at the home as the person, over the package serving its type
                const { type, method } = CallStep.target(call);
                const served = present(
                    this.#packages.find((each) =>
                        Object.values(each.objects).includes(this.#type(type)),
                    ),
                    `the package serving ${type}`,
                );
                const input = CallStep.input(given, this.#bound, (name) =>
                    principal.user.reference(Scope.universe.id, this.#user(name)),
                );
                const remote = this.#store.as(this.#user(as)).connect(served);

                return schema.json().parse(await remote.run(this.#type(type), method, input));
            },
        );
    }

    /** Read the fingerprint of everything the world did so far. */
    fingerprint(): number {
        return this.simulation.fingerprint;
    }

    /** Close the clients, then the store serving the packages. */
    async [Symbol.asyncDispose](): Promise<void> {
        await this.#disposables.disposeAsync();
        await this.#store[Symbol.asyncDispose]();
    }

    /** Read a person's user identifier, creating it on first use. */
    #user(name: string): Identifier<"user"> {
        const user = this.#users.get(name) ?? Identifier.create("user", this.#store.environment);
        this.#users.set(name, user);

        return user;
    }

    /** Open a person's client on their first step, over its own database, pushing and following. */
    #person(name: string): Promise<PersonClient> {
        // reuse the person's client, else open it once
        const known = this.#people.get(name);
        if (known !== undefined) {
            return known;
        }
        const opened = this.#open(name);
        this.#people.set(name, opened);

        return opened;
    }

    /** Open a person's client over a database of its own, running its loops until disposal. */
    async #open(name: string): Promise<PersonClient> {
        // store the client's replica in a database of its own, in memory or on disk via WASM SQLite
        const { environment } = this.#store;
        const objects = ObjectType.keyed([...this.#types.values()]);
        const tables = DeviceReplica.tables(objects);
        let database: DatabaseConnection;
        // open a file-backed WASM SQLite database
        if (this.#storage === "wasm") {
            const filename = `wasm-${name}-${Uuid.v4(environment.random)}.db`;
            const wasm = await WasmClient.file(filename, environment);
            const opened = connectWasmSqlite(wasm, tables, {
                name: `wasm-${name}`,
                log: "session",
                environment,
            });
            database = opened;
            this.#disposables.defer(() => opened.close());
        }
        // open an in-memory SQLite database
        else {
            const storage = await TestDatabase.create(tables, { environment, dialect: "sqlite" });
            database = storage.database;
            this.#disposables.defer(() => storage.close());
        }

        // open the client toward the store as the person, the first package serving the scope
        const user = this.#user(name);
        const served = present(this.#packages[0], "a served package");
        await DeviceReplica.migrate(database, this.#store.scope, objects);
        const client = await DeviceReplica.open({
            database,
            objects,
            scope: this.#store.scope,
            caller: principal.user.reference(Scope.universe.id, user),
            remote: this.#store.as(user).connect(served),
            environment,
        });
        this.#disposables.defer(() => client.$close());

        // push and follow until disposal
        const tasks = new TaskGroup();
        tasks.run((signal) => client.$run(signal));
        this.#disposables.defer(async () => {
            await tasks.close();
        });

        return { client, queries: new Map() };
    }

    /** Find a served type by name. */
    #type(name: string): ObjectType {
        return present(this.#types.get(name), `a served object type ${name}`);
    }
}
