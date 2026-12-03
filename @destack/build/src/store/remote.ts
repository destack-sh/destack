import { Tarball, TarballEntry } from "@destack/package/archive";
import { Digest, type DigestCrypto, found, nth, present, schema } from "@destack/schema";
import { CallError } from "@destack/object";
import type { Environment } from "@destack/environment";
import { PackageFile } from "@destack/package/file";
import { BuildImage, BuildListCache, BuildReader } from "@destack/package/manifest";
import { BuildError } from "../error/index.ts";
import {
    BuildAttachment,
    BuildObject,
    type BuildStore,
    FileParts,
    MAX_WRITE_BYTES,
    PACK_BYTES,
} from "./store.ts";

/** A build store another host serves over HTTP: has, read and write below a scope. */
export class RemoteBuildStore {
    /** The URL the store is reached at below its scope, ending in a slash. */
    readonly url: string;
    /** Send a request to the server. */
    readonly #fetch: (request: Request) => Promise<Response>;

    /** Call a build store at a URL through a fetch. */
    constructor(url: string, fetch: (request: Request) => Promise<Response>) {
        this.url = url.endsWith("/") ? url : `${url}/`;
        this.#fetch = fetch;
    }

    /** Open the root build of an image a registry's builds serve below a URL, file by file. */
    static async open(
        builds: string,
        fetch: (request: Request) => Promise<Response>,
        image: Digest,
        crypto: Environment["crypto"],
    ): Promise<BuildReader> {
        // read the image, then open its root build where the builds serve it
        const base = builds.replace(/\/$/u, "");
        const imageAt = new RemoteBuildStore(
            `${base}/${BuildObject.path({ kind: "image", digest: image })}/`,
            fetch,
        );
        const read = await imageAt.#image(image, crypto);
        const location = { manifest: read.root, url: `${base}/${read.root}/` };

        return await BuildReader.open(
            location,
            (input, request) => fetch(new Request(input.href, request)),
            crypto,
            new BuildListCache(),
        );
    }

    /** Tell which objects the store has complete, one flag per object. */
    async complete(objects: readonly Pick<BuildObject, "kind" | "digest">[]): Promise<boolean[]> {
        // ask nothing of none
        if (objects.length === 0) {
            return [];
        }
        const asked = objects.map(({ kind, digest }) => ({ kind, digest }));
        const response = await this.#send(
            new Request(`${this.url}has`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify(asked),
            }),
        );

        return schema.array(schema.boolean()).parse(await response.json());
    }

    /** Read objects of the image or build the URL is below as tarball entries, in order. */
    async *read(
        objects: readonly Pick<BuildObject, "kind" | "digest">[],
    ): AsyncIterable<TarballEntry> {
        // read nothing of none
        if (objects.length === 0) {
            return;
        }
        const response = await this.#send(
            new Request(`${this.url}read`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify(objects.map(({ kind, digest }) => ({ kind, digest }))),
            }),
        );
        yield* Tarball.read(present(response.body, "the body of a read"));
    }

    /** Read an image the URL is below by its digest, refusing bytes that do not match it. */
    async #image(digest: Digest, crypto: DigestCrypto): Promise<BuildImage> {
        // read the image's one entry
        let bytes: Uint8Array<ArrayBuffer> | undefined;
        for await (const entry of this.read([{ kind: "image", digest }])) {
            bytes = await TarballEntry.bytes(entry);
        }
        const read = present(bytes, `image '${digest}'`);

        // require its digest
        if ((await Digest.of(read, crypto)) !== digest) {
            throw BuildError.of(
                "MANIFEST_INVALID",
                `image '${digest}' is invalid: its bytes do not match its digest`,
            );
        }
        const text = new TextDecoder("utf-8", { fatal: true }).decode(read);

        return BuildImage.parse(JSON.parse(text));
    }

    /** List the files the build the URL is below attached, as OCI's referrers API lists them. */
    async attachments(): Promise<PackageFile[]> {
        const response = await this.#send(new Request(`${this.url}attachments/`));

        return schema.array(PackageFile).parse(await response.json());
    }

    /** Write objects, files first, as one tarball. */
    async write(entries: AsyncIterable<TarballEntry>, signal?: AbortSignal): Promise<void> {
        const response = await this.#send(
            new Request(`${this.url}write`, {
                method: "POST",
                headers: { "content-type": "application/x-tar" },
                body: Tarball.stream(entries),
                signal: signal ?? null,
            }),
        );
        await response.body?.cancel();
    }

    /** Push images' objects and their builds' attached files, writing what the server lacks. */
    async push(
        store: Pick<
            BuildStore,
            "head" | "image" | "references" | "read" | "attachments" | "environment"
        >,
        images: readonly Digest[],
        signal?: AbortSignal,
    ): Promise<void> {
        // list every image's objects, files first, and the files each build attached
        const roots = images.map((digest) => ({ kind: "image", digest }) as const);
        const objects = await BuildObject.of(store, roots);
        const manifests = objects.filter((object) => object.kind === "manifest");
        const attachments = new Map(
            await Promise.all(
                manifests.map(
                    async ({ digest }) => [digest, await store.attachments(digest)] as const,
                ),
            ),
        );
        const attached = [...attachments.values()].flat().map((file) => ({
            kind: "file" as const,
            digest: file.digest,
            size: file.size,
        }));

        // write what the server lacks, each build's attachments in the write that records the build
        await this.#upload(store, [...attached, ...objects], attachments, signal);
    }

    /** Split objects into uploads within the write limit as tarballs, with their attachments. */
    static batches(
        objects: readonly BuildObject[],
        attachments: ReadonlyMap<Digest, readonly PackageFile[]>,
    ): BuildObject[][] {
        // count each object's length in the tarball, with the records of a manifest's attachments
        const length = (object: BuildObject) => {
            const carried =
                object.kind === "manifest" ? (attachments.get(object.digest) ?? []) : [];
            const records = carried.map((file) => {
                const record = BuildAttachment.bytes({ subject: object.digest, file });

                return TarballEntry.length(record.byteLength);
            });

            return records.reduce((sum, each) => sum + each, TarballEntry.length(object.size));
        };

        // start a batch once the next object would pass the limit
        const batches: BuildObject[][] = [[]];
        let size = 0;
        for (const object of objects) {
            const bytes = length(object);
            if (size > 0 && size + bytes > MAX_WRITE_BYTES) {
                batches.push([]);
                size = 0;
            }
            nth(batches, batches.length - 1).push(object);
            size += bytes;
        }

        return batches.filter((each) => each.length > 0);
    }

    /** Write the objects the server lacks from a store, in uploads of at most the write limit. */
    async #upload(
        store: Pick<BuildStore, "read" | "environment">,
        objects: readonly BuildObject[],
        attachments: ReadonlyMap<Digest, readonly PackageFile[]>,
        signal: AbortSignal | undefined,
    ): Promise<void> {
        // ask which objects the server has, sending each build with attachments, which a layer may hold alone
        const stored = await this.complete(objects);
        const lacking = objects.filter(
            (object, index) =>
                stored[index] !== true ||
                (object.kind === "manifest" && found(attachments, object.digest).length > 0),
        );

        // send each file past a pack in parts first, so every build's files arrive before it
        for (const file of lacking.filter((object) => RemoteBuildStore.#isParted(object))) {
            signal?.throwIfAborted();
            await this.#sendParts(store, file, signal);
        }

        // write the others in order, in uploads of at most the write limit
        const whole = lacking.filter((object) => !RemoteBuildStore.#isParted(object));
        for (const batch of RemoteBuildStore.batches(whole, attachments)) {
            // send each build's attachments after the objects that record it
            signal?.throwIfAborted();
            const carried = batch.flatMap((object) =>
                object.kind === "manifest"
                    ? found(attachments, object.digest).map((file) => ({
                          subject: object.digest,
                          file,
                      }))
                    : [],
            );
            const entries = concatenated(
                store.read(batch),
                BuildObject.attachments(carried, store.environment.crypto),
            );
            await this.write(entries, signal);
        }
    }

    /** Report whether an object is a file sent in parts: one past a pack. */
    static #isParted(object: BuildObject): boolean {
        return object.kind === "file" && object.size > PACK_BYTES;
    }

    /** Send a file in parts of a pack, then the record joining them. */
    async #sendParts(
        store: Pick<BuildStore, "read" | "environment">,
        file: BuildObject,
        signal: AbortSignal | undefined,
    ): Promise<void> {
        // read the file's bytes once, cutting them into parts
        const { crypto } = store.environment;
        const parts: Digest[] = [];
        let pending: TarballEntry[] = [];
        let size = 0;
        for await (const entry of store.read([file])) {
            for await (const bytes of partsOf(entry.body, PACK_BYTES)) {
                // send the parts gathered so far before one that would pass the write limit
                const length = TarballEntry.length(bytes.byteLength);
                if (size > 0 && size + length > MAX_WRITE_BYTES) {
                    await this.write(entriesOf(pending), signal);
                    pending = [];
                    size = 0;
                }

                // gather the part under its digest
                const digest = await Digest.of(bytes, crypto);
                parts.push(digest);
                pending.push(TarballEntry.of(BuildObject.path({ kind: "file", digest }), bytes));
                size += length;
            }
        }

        // send the last parts with the record joining them
        const record = FileParts.bytes({ size: file.size, parts });
        pending.push(
            TarballEntry.of(BuildObject.path({ kind: "parts", digest: file.digest }), record),
        );
        await this.write(entriesOf(pending), signal);
    }

    /** Send a request, refusing a failed one with the server's call error, else its answer. */
    async #send(request: Request): Promise<Response> {
        const response = await this.#fetch(request);
        if (!response.ok) {
            throw await RemoteBuildStore.#failure(request, response);
        }

        return response;
    }

    /** Read a failed answer as the server's call error, else as an unreachable server. */
    static async #failure(request: Request, response: Response): Promise<Error> {
        // take the server's call error as itself, as a consent the caller can answer
        const answer = await response.text();
        const called = CallError.fromJson(jsonOf(answer));
        if (called !== undefined) {
            return called;
        }

        return BuildError.of(
            "STORE_UNREACHABLE",
            `could not call '${new URL(request.url).pathname}': HTTP ${response.status} '${answer}'`,
        );
    }
}

/** Read text as JSON, absent for text of another format. */
function jsonOf(text: string): unknown {
    try {
        return JSON.parse(text);
    } catch (error) {
        if (error instanceof SyntaxError) {
            return undefined;
        }
        throw error;
    }
}

/** Yield one stream's entries, then another's. */
async function* concatenated(
    first: AsyncIterable<TarballEntry>,
    second: AsyncIterable<TarballEntry>,
): AsyncIterable<TarballEntry> {
    yield* first;
    yield* second;
}

/** Cut a body into parts of one size and a last shorter one. */
async function* partsOf(
    body: AsyncIterable<Uint8Array>,
    bytes: number,
): AsyncIterable<Uint8Array<ArrayBuffer>> {
    // fill a part, passing it on once full
    let part = new Uint8Array(bytes);
    let filled = 0;
    for await (const chunk of body) {
        let offset = 0;
        while (offset < chunk.byteLength) {
            // copy what fits, then pass on a full part
            const taken = Math.min(bytes - filled, chunk.byteLength - offset);
            part.set(chunk.subarray(offset, offset + taken), filled);
            filled += taken;
            offset += taken;
            if (filled === bytes) {
                yield part;
                part = new Uint8Array(bytes);
                filled = 0;
            }
        }
    }

    // pass on the last part
    if (filled > 0) {
        yield part.slice(0, filled);
    }
}

/** Read entries as an upload's stream of them. */
async function* entriesOf(entries: readonly TarballEntry[]): AsyncIterable<TarballEntry> {
    yield* entries;
}
