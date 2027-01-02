import { type JsonObject, JsonValue, present, schema } from "@destack/schema";
import {
    ANSWER,
    BatchAnswer,
    Busy,
    type CollectionCall,
    type CollectionExport,
    type CreateInput,
    type DeleteInput,
    Expired,
    Listing,
    type ListInput,
    Missing,
    ProviderRequest,
    type ProviderResponse,
    type ReadInput,
    Download,
    type RecordWrite,
    type RestoreInput,
    Unsupported,
    type UnwatchInput,
    type UpdateInput,
    Watch,
    type WatchInput,
    WatchRefusal,
    type Step,
    Write,
} from "../declare/collection.ts";

/** An answer of a test: the status and the body as JSON, empty without one. */
export type TestAnswer = readonly [status: number, body?: JsonValue];

/** A provider that answers the requests of a handler. */
export class TestProvider {
    /** The requests so far. */
    readonly requests: ProviderRequest[] = [];
    /** The default export of the handler module. */
    readonly #handle: CollectionExport;
    /** The address of the calendar or list. */
    readonly #address: string;
    /** Answer a request. */
    readonly #answer: (request: ProviderRequest) => ProviderResponse;

    /** Answer the requests of a handler in order, or each by a function. */
    constructor(
        handle: CollectionExport,
        address: string,
        answers: readonly TestAnswer[] | ((request: ProviderRequest) => ProviderResponse),
    ) {
        // store the handler and the answers
        this.#handle = handle;
        this.#address = address;
        const left = typeof answers === "function" ? [] : [...answers];
        this.#answer =
            typeof answers === "function"
                ? answers
                : ({ url }) => {
                      const [status, body] = present(left.shift(), `an answer to '${url}'`);

                      return {
                          status,
                          headers: {},
                          body: body === undefined ? "" : JSON.stringify(body),
                      };
                  };
    }

    /** List a page. */
    async list(input: Omit<ListInput, "address">): Promise<Listing | Busy | Expired> {
        return schema.union([Listing, Busy, Expired]).parse(await this.#call("list", { ...input }));
    }

    /** Find a file of a record. */
    async read(input: Omit<ReadInput, "address">): Promise<Download | Missing | Busy> {
        const answer = await this.#call("read", { ...input });

        return schema.union([Download, Missing, Busy]).parse(answer);
    }

    /** Create a record. */
    async create(input: Omit<CreateInput, "address">): Promise<Write | Step | Busy> {
        return await this.#write({ method: "create", input });
    }

    /** Update a record. */
    async update(input: Omit<UpdateInput, "address">): Promise<Write | Busy> {
        return schema.union([Write, Busy]).parse(await this.#write({ method: "update", input }));
    }

    /** Delete a record. */
    async delete(input: Omit<DeleteInput, "address">): Promise<Write | Busy> {
        return schema.union([Write, Busy]).parse(await this.#write({ method: "delete", input }));
    }

    /** Restore a record. */
    async restore(input: Omit<RestoreInput, "address">): Promise<Write | Busy> {
        return schema.union([Write, Busy]).parse(await this.#write({ method: "restore", input }));
    }

    /** Watch the address. */
    async watch(
        input: Omit<WatchInput, "address">,
    ): Promise<Watch | Unsupported | WatchRefusal | Busy> {
        return schema
            .union([Watch, Unsupported, WatchRefusal, Busy])
            .parse(await this.#call("watch", { ...input }));
    }

    /** End a watch. */
    async unwatch(state: UnwatchInput["state"]): Promise<void> {
        await this.#call("unwatch", { state });
    }

    /** Send one change, throwing the error of the handler. */
    async #write(change: RecordWrite): Promise<Write | Step | Busy> {
        // take the answer to the change
        let taken: BatchAnswer | undefined;
        await this.#call("write", { changes: [JsonValue.of(change)] }, (answer) => {
            taken = answer;
        });
        const { answer, message } = present(taken, "the answer to the change");
        if (answer === null) {
            throw new Error(message);
        }

        return answer;
    }

    /** Call the handler as the server does. */
    async #call(
        method: CollectionCall["method"],
        input: JsonObject,
        take: (answer: BatchAnswer) => void = () => undefined,
    ): Promise<JsonValue> {
        const given = { method, input: { address: this.#address, ...input } };

        return await this.#handle(given, async (name, sent) => {
            // take an answer
            if (name === ANSWER) {
                take(BatchAnswer.parse(sent));

                return await Promise.resolve(null);
            }

            // answer a request
            const request = ProviderRequest.parse(sent);
            this.requests.push(request);

            return JsonValue.of(this.#answer(request));
        });
    }
}
