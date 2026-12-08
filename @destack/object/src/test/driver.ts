import type { Scenario, SetStep } from "@destack/scenario";
import type { Clock } from "@destack/environment";
import type { SimulatedTelemetry, Simulation } from "@destack/environment/simulation";
import { Identifier, type JsonObject, type JsonValue, present, schema } from "@destack/schema";
import { isDeepStrictEqual } from "node:util";
import type { Driver } from "@destack/test/scenario";
import { principal } from "@destack/access";
import { Scope } from "@destack/sync";
import { ObjectConnection } from "../client/index.ts";
import type { ObjectPackage } from "../server/index.ts";
import { ObjectType } from "../object/index.ts";
import { CallStep, objectInteraction, type ObjectObservation } from "../scenario/interaction.ts";
import { TestObjectStore } from "./store.ts";

/** What an object world keeps across an image: its scope, people and bound outputs. */
const record = schema.object({
    /** The served scope's identifier, absent when the packages declare no scope. */
    scope: schema.string().nullable(),
    /** Each person's user identifier, by name. */
    people: schema.record(schema.string(), schema.string()),
    /** The outputs each call bound, by name, in call order. */
    bound: schema.record(schema.string(), schema.array(schema.json())),
});
/** What an object world keeps across an image. */
export const ObjectWorldRecord = Object.assign(record, {
    /** Read the record the world's image kept, an empty one in a fresh world. */
    read(simulation: Simulation): ObjectWorldRecord {
        return record.parse(
            simulation.restored("object") ?? { scope: null, people: {}, bound: {} },
        );
    },

    /** Keep a driver's record in the world's images, as it reads at each image. */
    mount(simulation: Simulation, read: () => ObjectWorldRecord): void {
        simulation.mount("object", async () => read());
    },
});
/** What an object world keeps across an image. */
export type ObjectWorldRecord = schema.Infer<typeof record>;

/** A driver that plays object scenarios: people calling the packages a store serves, as given. */
export class ObjectDriver implements Driver<CallStep, ObjectObservation> {
    /** The interaction the driver plays. */
    static readonly interaction = objectInteraction;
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
    readonly #simulation: Simulation;
    /** The store serving the given packages. */
    readonly #store: TestObjectStore;
    /** The served packages. */
    readonly #packages: readonly ObjectPackage[];
    /** Each person's user identifier, by name, created on their first call. */
    readonly #people = new Map<string, Identifier<"user">>();
    /** The outputs each call bound, by name, in call order. */
    readonly #bound = new Map<string, JsonValue[]>();
    /** The remote calling each type as each person, by type and person. */
    readonly #remotes = new Map<string, ObjectConnection>();

    /** Take a started world and the store serving the given packages. */
    constructor(
        simulation: Simulation,
        store: TestObjectStore,
        packages: readonly ObjectPackage[],
    ) {
        this.#simulation = simulation;
        this.#store = store;
        this.#packages = packages;
    }

    /** The world's clock. */
    get clock(): Clock {
        return this.#simulation.clock;
    }

    /** The telemetry the world records. */
    get telemetry(): SimulatedTelemetry {
        return this.#simulation.telemetry;
    }

    /** Start a store serving the package a scenario renders, restoring its people and bindings. */
    static async start(
        scenario: Scenario<unknown, CallStep, ObjectObservation, unknown, ObjectPackage>,
        simulation: Simulation,
    ): Promise<ObjectDriver> {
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
        const driver = new ObjectDriver(simulation, store, packages);

        // take the people and bindings the image kept, and keep them in the world's images
        for (const [name, user] of Object.entries(restored.people)) {
            driver.#people.set(name, schema.identifier("user").parse(user));
        }
        for (const [name, outputs] of Object.entries(restored.bound)) {
            driver.#bound.set(name, outputs);
        }
        ObjectWorldRecord.mount(simulation, () => ({
            scope: store.scope,
            people: Object.fromEntries(driver.#people),
            bound: Object.fromEntries(driver.#bound),
        }));

        return driver;
    }

    /** Call a method as a person, binding the output it returns, until the work it woke settles. */
    async act(step: SetStep | CallStep): Promise<void> {
        // refuse the set step, as an object world has no properties
        if ("set" in step) {
            throw new TypeError("an object world takes no properties");
        }
        // refuse a prediction, as an object world has no clients
        else if (step.until === "predicted") {
            throw new TypeError(`an object world has no client to predict '${step.call}'`);
        }
        // call the method as the person, binding its output, then settle the work it woke
        else {
            const output = await this.#call(step.call, step.as, step.input);
            if (step.bind !== undefined) {
                this.#bound.set(step.bind, [...(this.#bound.get(step.bind) ?? []), output]);
            }
            await this.#store.store.idle();
        }
    }

    /** Read one observation of the store: a total, rows, or a query method's answer. */
    async observe(observation: ObjectObservation): Promise<JsonValue> {
        return ObjectDriver.read(
            observation,
            this.#store,
            (type) => this.#type(type),
            (call, as, input) => this.#call(call, as, input),
        );
    }

    /** Read an observation of a store: a total, its rows, or a query method's answer. */
    static async read(
        observation: ObjectObservation,
        store: TestObjectStore,
        typeOf: (name: string) => ObjectType,
        call: (method: string, as: string, input: JsonObject) => Promise<JsonValue>,
    ): Promise<JsonValue> {
        // answer a query method as the person
        if ("answer" in observation) {
            return call(observation.answer, observation.as, observation.input);
        }

        // total the type's rows, or read those with the values asked for
        const type = "total" in observation ? observation.total : observation.rows;
        const rows: readonly unknown[] = await store.database.select().from(typeOf(type).table);
        if ("total" in observation) {
            return rows.length;
        }
        const { fields, where = {} } = observation;
        const kept = rows.filter((row) =>
            Object.entries(where).every(([field, value]) =>
                isDeepStrictEqual(fieldAt(row, field), value),
            ),
        );

        return kept.map((row) => fields.map((field) => fieldAt(row, field)));
    }

    /** Call a method as a person, or as the store without one, answering its output. */
    async #call(call: string, as: string | undefined, given: JsonObject): Promise<JsonValue> {
        // call through the caller's remote on the resolved input
        const { type, method } = CallStep.target(call);
        const remote = this.#remote(type, as);
        const input = CallStep.input(given, this.#bound, (person) =>
            principal.user.reference(Scope.universe.id, this.#person(person)),
        );

        // call the type's method, binding its object's reference too
        const object = this.#type(type);

        return CallStep.output(object, await remote.run(object, method, input));
    }

    /** Read the fingerprint of everything the world did so far. */
    fingerprint(): number {
        return this.#simulation.fingerprint;
    }

    /** Close the store serving the packages. */
    async [Symbol.asyncDispose](): Promise<void> {
        await this.#store[Symbol.asyncDispose]();
    }

    /** Serve a scope of the type the packages' objects live in, new unless given. */
    static scope(
        packages: readonly ObjectPackage[],
        simulation: Simulation,
        identifier: string | null = null,
    ) {
        // find the first scope type the served types declare
        const scopeType = packages
            .flatMap((served) => Object.values(served.objects))
            .flatMap((type) => (ObjectType.is(type) ? [type.scope].flat() : []))
            .find((scope): scope is ObjectType => ObjectType.is(scope));

        return scopeType === undefined
            ? {}
            : {
                  scope: scopeType.reference(
                      Scope.universe.id,
                      identifier ??
                          Identifier.create(scopeType.name, simulation.environment("store")),
                  ),
              };
    }

    /** Read a person's user identifier, creating it on their first call. */
    #person(name: string): Identifier<"user"> {
        // reuse the person's identifier, else create one
        const known = this.#people.get(name);
        if (known !== undefined) {
            return known;
        }
        const created = Identifier.create("user", this.#store.environment);
        this.#people.set(name, created);

        return created;
    }

    /** Find a served type by name. */
    #type(name: string): ObjectType {
        const types = this.#packages.flatMap((served) => Object.values(served.objects));

        return present(
            types.find((type): type is ObjectType => ObjectType.is(type) && type.name === name),
            `a served object type ${name}`,
        );
    }

    /** Read the remote calling a type as a person or the store, one per type and caller. */
    #remote(name: string, person: string | undefined): ObjectConnection {
        // reuse the remote, else reach the package serving the type as the caller
        const key = `${name} ${person ?? ""}`;
        const known = this.#remotes.get(key);
        if (known !== undefined) {
            return known;
        }
        const type = this.#type(name);
        const served = present(
            this.#packages.find((each) => Object.values(each.objects).includes(type)),
            `the package serving ${name}`,
        );
        const caller = person === undefined ? this.#store.store.principal : this.#person(person);
        const remote = this.#store.as(caller).connect(served);
        this.#remotes.set(key, remote);

        return remote;
    }
}

/** Read a row's field along a dotted path into its JSON values, as JSON. */
function fieldAt(row: unknown, path: string): JsonValue {
    const value = path
        .split(".")
        .reduce<unknown>(
            (current, key) =>
                typeof current === "object" && current !== null
                    ? Reflect.get(current, key)
                    : undefined,
            row,
        );

    return schema.json().parse(value ?? null);
}
