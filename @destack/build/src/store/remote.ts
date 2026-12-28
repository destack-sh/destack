import { PackageName } from "@destack/package";
import { Tarball, TarballEntry } from "@destack/package/archive";
import { Digest, type DigestCrypto, found, present, schema } from "@destack/schema";
import { CallError } from "@destack/object";
import type { Environment } from "@destack/environment";
import { PackageFile } from "@destack/package/file";
import {
    BuildImage,
    BuildFileCache,
    BuildReader,
    MANIFEST_FORMAT,
    BuildManifest,
} from "@destack/package/manifest";
import { BuildBundle } from "../bundle/bundle.ts";
import { BuildError } from "../error/index.ts";
import { type BuildStore, FileParts, MAX_WRITE_BYTES, PACK_BYTES } from "./store.ts";
import { BuildAttachment, type BuildPull, BuildObject } from "./object.ts";
import { FORMAT_HEADER } from "./server.ts";

/** How many independent file uploads push concurrently before recording manifests and images. */
const UPLOAD_CONCURRENCY = 2;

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
            new BuildFileCache(),
        );
    }

    /** Tell which objects the store has complete, one flag per object. */
    async complete(objects: readonly Pick<BuildObject, "kind" | "digest">[]): Promise<boolean[]> {
        // ask nothing of none
        if (objects.length === 0) {
            return [];
        }

        // ask, offering the manifest format this code writes
        const asked = objects.map(({ kind, digest }) => ({ kind, digest }));
        const response = await this.#send(
            new Request(`${this.url}has`, {
                method: "POST",
                headers: {
                    "content-type": "application/json",
                    [FORMAT_HEADER]: MANIFEST_FORMAT.tag,
                },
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

    /** Read the closure of the image or build the URL is below as tarball entries. */
    async *closure(
        _root: Pick<BuildObject, "kind" | "digest">,
        request: BuildPull,
    ): AsyncIterable<TarballEntry> {
        const response = await this.#send(
            new Request(`${this.url}read`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ runtimes: request.runtimes, has: request.has }),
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

    /** List the files attached to the build below the URL, through OCI's referrers API. */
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

    /** Push images, with the attachments of the builds of their own accounts. */
    async push(
        store: Pick<
            BuildStore,
            "heads" | "image" | "get" | "references" | "read" | "attachments" | "environment"
        >,
        images: readonly Digest[],
        signal?: AbortSignal,
    ): Promise<void> {
        // list the objects and attachments
        const roots = images.map((digest) => ({ kind: "image", digest }) as const);
        const objects = await BuildObject.of(store, roots);
        const subjects = objects.filter((object) => BuildObject.isSubject(object));

        // read the accounts of the images
        const handleOf = async (build: Digest) => {
            const manifest = await store.get(build);

            return BuildManifest.isPackage(manifest)
                ? PackageName.split(manifest.package.name).handle
                : undefined;
        };
        const read = await Promise.all(images.map((digest) => store.image(digest)));
        const handles = new Set(await Promise.all(read.map(({ root }) => handleOf(root))));
        const attachments = new Map(
            await Promise.all(
                subjects.map(async ({ kind, digest }) => {
                    // keep non-bundle attachments and only this image's own single-image dynamic bundles
                    const listed = await store.attachments(digest);
                    if (kind !== "image") {
                        const isIncluded = listed.length > 0 && handles.has(await handleOf(digest));

                        return [digest, isIncluded ? listed : []] as const;
                    }
                    const own = await BuildBundle.ownDirectories(digest, store.environment.crypto);
                    const filtered = listed.filter(
                        (file) =>
                            !BuildBundle.isKeyedPath(file.path) ||
                            own.some((directory) => file.path.startsWith(directory)),
                    );

                    return [digest, filtered] as const;
                }),
            ),
        );
        // deduplicate attached files against each other and the build objects
        const seen = new Set(objects.map((object) => object.digest));
        const attached: BuildObject[] = [];
        for (const file of [...attachments.values()].flat()) {
            if (!seen.has(file.digest)) {
                seen.add(file.digest);
                attached.push({ kind: "file", digest: file.digest, size: file.size });
            }
        }

        // write what the server lacks, each build's attachments in the write that records the build
        await this.#upload(store, [...attached, ...objects], attachments, signal);
    }

    /** Split objects and their builds' attachments into uploads within the write limit. */
    static uploads(
        objects: readonly BuildObject[],
        attachments: ReadonlyMap<Digest, readonly PackageFile[]>,
    ): { readonly objects: BuildObject[]; readonly attachments: BuildAttachment[] }[] {
        // start an upload, keeping the last one that sends anything
        const uploads: ReturnType<typeof RemoteBuildStore.uploads> = [];
        let upload: (typeof uploads)[number] = { objects: [], attachments: [] };
        let size = 0;
        const start = () => {
            if (upload.objects.length > 0) {
                uploads.push(upload);
            }
            upload = { objects: [], attachments: [] };
            size = 0;
        };

        // fill the uploads in order
        for (const object of objects) {
            // start an upload once the next object would pass the limit
            const bytes = TarballEntry.length(object.size);
            if (size > 0 && size + bytes > MAX_WRITE_BYTES) {
                start();
            }
            upload.objects.push(object);
            size += bytes;

            // attach a build's files, sending the build again in each upload they continue in
            const carried = BuildObject.isSubject(object) ? found(attachments, object.digest) : [];
            for (const file of carried) {
                const attachment = { subject: object.digest, file };
                const record = TarballEntry.length(BuildAttachment.bytes(attachment).byteLength);
                if (size + record > MAX_WRITE_BYTES) {
                    start();
                    upload.objects.push(object);
                    size = bytes;
                }
                upload.attachments.push(attachment);
                size += record;
            }
        }
        start();

        return uploads;
    }

    /** Write the objects the server lacks from a store, in uploads of at most the write limit. */
    async #upload(
        store: Pick<BuildStore, "read" | "environment">,
        objects: readonly BuildObject[],
        attachments: ReadonlyMap<Digest, readonly PackageFile[]>,
        signal: AbortSignal | undefined,
    ): Promise<void> {
        // send what the server lacks
        const stored = await this.complete(objects);
        const lacking = objects.filter(
            (object, index) =>
                stored[index] !== true ||
                (BuildObject.isSubject(object) && found(attachments, object.digest).length > 0),
        );

        // send each file past a pack in parts first, concurrently, so every build's files arrive before it
        const parted = lacking.filter((object) => RemoteBuildStore.#isParted(object));
        for (let start = 0; start < parted.length; start += UPLOAD_CONCURRENCY) {
            signal?.throwIfAborted();
            await Promise.all(
                parted
                    .slice(start, start + UPLOAD_CONCURRENCY)
                    .map((file) => this.#sendParts(store, file, signal)),
            );
        }

        // keep a small push in one request, else upload files, manifests and images concurrently per phase
        const whole = lacking.filter((object) => !RemoteBuildStore.#isParted(object));
        const send = (upload: ReturnType<typeof RemoteBuildStore.uploads>[number]) => {
            signal?.throwIfAborted();
            const entries = concatenated(
                store.read(upload.objects),
                BuildObject.attachments(upload.attachments, store.environment.crypto),
            );

            return this.write(entries, signal);
        };
        const combined = RemoteBuildStore.uploads(whole, attachments);
        if (combined.length <= 1) {
            for (const upload of combined) {
                await send(upload);
            }
        }
        // split multi-upload pushes by kind so each phase uploads concurrently after its targets arrive
        else {
            const phases = [
                whole.filter((object) => object.kind === "file"),
                whole.filter((object) => object.kind === "manifest"),
                whole.filter((object) => object.kind !== "file" && object.kind !== "manifest"),
            ];
            for (const phase of phases) {
                const uploads = RemoteBuildStore.uploads(phase, attachments);
                for (let start = 0; start < uploads.length; start += UPLOAD_CONCURRENCY) {
                    await Promise.all(uploads.slice(start, start + UPLOAD_CONCURRENCY).map(send));
                }
            }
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

        return BuildError.peer(
            "STORE",
            response.status,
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
