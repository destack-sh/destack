import type { DurableObjectNamespace, DurableObjectStorage } from "@destack/db/cloudflare";
import { WorkerdEnvironment } from "@destack/environment/workerd";
import { type AssetBinding, BuildLayer } from "@destack/package/manifest";
import { Digest, schema } from "@destack/schema";

/** The derives each object has open at once, several objects on each file. */
const PARALLEL = 20;

/** What a request asks an object: to derive from the files of a round. */
const Round = schema.object({
    /** The digests of the round's files. */
    files: schema.array(Digest),
});

// module state, shared by the isolate's objects as the machine's Worker shares its layer
/** The layer whose values the objects share. */
let releases: BuildLayer | undefined;

/** The Worker's bindings. */
interface LayerBindings {
    /** The objects reading the layer. */
    readonly READER: DurableObjectNamespace;
    /** The layer's files. */
    readonly RELEASES: AssetBinding;
}

/** Take the text of a file. */
const decode = async (bytes: Uint8Array): Promise<string> => new TextDecoder().decode(bytes);

/** An object deriving values from the shared layer, using its own storage after each. */
export class LayerReader {
    /** The object's own storage. */
    readonly #storage: DurableObjectStorage;
    /** The Worker's bindings. */
    readonly #bindings: LayerBindings;

    /** Take the object's storage and the bindings. */
    constructor(state: { readonly storage: DurableObjectStorage }, bindings: LayerBindings) {
        this.#storage = state.storage;
        this.#bindings = bindings;
    }

    /** Derive a value from each file, answering the failures of the object's own storage. */
    async fetch(request: Request): Promise<Response> {
        // open the object's own layer over the shared values
        const { files } = Round.parse(await request.json());
        const opened =
            releases ??
            (await BuildLayer.assets(this.#bindings.RELEASES, WorkerdEnvironment.system));
        releases ??= opened;
        const layer = releases.fork();

        // query the object's own storage after each derived value
        const failures = new Set<string>();
        await Promise.all(
            Array.from({ length: PARALLEL }, async (_, start) => {
                for (let index = start; index < files.length; index += PARALLEL) {
                    await layer.derive(Digest.parse(files[index]), "text", decode);

                    // use the object's storage
                    try {
                        this.#storage.sql.exec("SELECT 1").toArray();
                    } catch (error) {
                        failures.add(String(error).split(".")[0] ?? "");
                    }
                }
            }),
        );

        return Response.json([...failures]);
    }
}

/** Send each round to every object at once. */
export default {
    /** Answer the distinct failures of a round. */
    async fetch(request: Request, bindings: LayerBindings): Promise<Response> {
        // send the round to each object
        const body = await request.text();
        const answers = await Promise.all(
            ["a", "b", "c", "d", "e"].map(async (name) => {
                const reader = bindings.READER.get(bindings.READER.idFromName(name));
                const answer = await reader.fetch(
                    new Request("https://reader/", { method: "POST", body }),
                );

                return schema.array(schema.string()).parse(await answer.json());
            }),
        );

        return Response.json([...new Set(answers.flat())]);
    },
};
