import type { Environment } from "@destack/environment";
import type { BrowserCapability } from "@destack/environment/browser";
import { Failure } from "@destack/error";
import { schema } from "@destack/schema";
import { ObjectTypeReference, type Subject } from "@destack/sync";
import { ObjectDescription } from "../object/description.ts";
import type { ObjectRemote } from "../replica/remote.ts";
import { type ObjectTypeRequest, StoreDescription } from "../replica/replica.ts";
import { DeviceCache } from "./cache.ts";

/** The address below which a device stores the descriptions, which no server answers. */
const ORIGIN = "https://destack.internal";

/** The latest descriptions of stores and types that a device read for a person. */
export class DeviceDescriptions {
    /** The node toward the stores. */
    readonly #remote: Pick<ObjectRemote, "connection" | "describe" | "types">;
    /** The person the stores answer. */
    readonly #caller: Subject;
    /** The files of the descriptions. */
    readonly #cache: DeviceCache;
    /** The last failed read in an outage. */
    #outage: PromiseRejectedResult | undefined;
    /** The text of each description stored since the device opened, by address. */
    readonly #stored = new Map<string, string>();

    /** Read the descriptions a node answers a person. */
    constructor(
        remote: Pick<ObjectRemote, "connection" | "describe" | "types">,
        caller: Subject,
        environment: Pick<Environment<BrowserCapability>, "clock" | "network" | "storage">,
    ) {
        this.#remote = remote;
        this.#caller = caller;
        this.#cache = new DeviceCache(environment);
    }

    /** Describe a store, as last described in an outage. */
    async describe(scope: string, signal?: AbortSignal): Promise<StoreDescription> {
        // store what the store answers
        const answered = await this.#ask(() => this.#remote.describe(scope, signal));
        if (answered.status === "fulfilled") {
            await this.#store(this.#address("stores", scope), answered.value);

            return answered.value;
        }

        // read the stored description in an outage
        const isOutage = Failure.isOutage(Failure.of(answered.reason));
        const stored = isOutage ? await this.#read(this.#address("stores", scope)) : undefined;
        if (stored === undefined) {
            throw answered.reason;
        }

        return StoreDescription.parse(stored);
    }

    /** Describe the types of a store, as last described in an outage. */
    async types(
        scope: string,
        request: ObjectTypeRequest = {},
        signal?: AbortSignal,
    ): Promise<ObjectDescription[]> {
        // store each type the store answers, and the keys of every type
        const answered = await this.#ask(() => this.#remote.types(scope, request, signal));
        if (answered.status === "fulfilled") {
            const types = answered.value.map(
                (each) => [ObjectDescription.key(each), each] as const,
            );
            await Promise.all(
                types.map(([key, each]) => this.#store(this.#address("types", scope, key), each)),
            );
            if (request.types === undefined && request.known === undefined) {
                const keys = types.map(([key]) => key);
                await this.#store(this.#address("keys", scope), keys);
            }

            return answered.value;
        }

        // read every stored type in an outage, as one may refer to another
        const stored = new Map<string, ObjectDescription>();
        if (Failure.isOutage(Failure.of(answered.reason))) {
            for (const file of await this.#cache.list(this.#address("types", scope).href)) {
                const description = ObjectDescription.parse(await file.json());
                stored.set(ObjectDescription.key(description), description);
            }
        }

        // refuse to leave out a requested type
        const keys = await this.#read(this.#address("keys", scope));
        const requested =
            request.types?.map((each) => ObjectTypeReference.key(each)) ??
            (keys === undefined ? undefined : schema.array(schema.string()).parse(keys));
        const known = new Set(request.known);
        if (requested?.every((key) => known.has(key) || stored.has(key)) !== true) {
            throw answered.reason;
        }

        return [...stored].filter(([key]) => !known.has(key)).map(([, each]) => each);
    }

    /** Read from the server, failing at once in an outage until the connection is back. */
    async #ask<Value>(read: () => Promise<Value>): Promise<PromiseSettledResult<Value>> {
        // leave a server that gave the last read no answer
        if (this.#outage !== undefined && this.#remote.connection.value.status !== "online") {
            return this.#outage;
        }

        // read, noting an outage
        const [answered] = await Promise.allSettled([read()]);
        const isOutage =
            answered.status === "rejected" && Failure.isOutage(Failure.of(answered.reason));
        this.#outage = isOutage ? answered : undefined;

        return answered;
    }

    /** Read a stored value. */
    async #read(address: URL): Promise<unknown> {
        return (await this.#cache.match(address))?.json();
    }

    /** Store a value unless the stored text is the same. */
    async #store(
        address: URL,
        value: StoreDescription | ObjectDescription | readonly string[],
    ): Promise<void> {
        // skip the same text
        const text = JSON.stringify(value);
        if (this.#stored.get(address.href) === text) {
            return;
        }

        // write the text with the size
        const body = new Blob([text], { type: "application/json" });
        const headers = { "content-type": body.type, "content-length": String(body.size) };
        try {
            await this.#cache.put(address, new Response(body, { headers }));
            this.#stored.set(address.href, text);
        } catch (error) {
            // report a full disk, as the server answered
            globalThis.reportError(error);
        }
    }

    /** Write the address of a description of the person. */
    #address(...path: readonly string[]): URL {
        return new URL(
            `/${[this.#caller.id, ...path].map((each) => encodeURIComponent(each)).join("/")}/`,
            ORIGIN,
        );
    }
}
