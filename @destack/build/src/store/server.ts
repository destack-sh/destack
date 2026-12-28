import { Tarball } from "@destack/package/archive";
import { Digest, schema } from "@destack/schema";
import { type PackageFile, PackagePath } from "@destack/package/file";
import { MANIFEST_FORMAT, MANIFEST_PATH } from "@destack/package/manifest";
import { CallError } from "@destack/object";
import type { BuildStore } from "./store.ts";
import type { BuildOrigin } from "./origin.ts";
import { BuildPull, BuildObject } from "./object.ts";
import { BuildError } from "../error/index.ts";

/** The path prefix of a build or image. */
const SUBJECT_PREFIX = /^(?:manifest|image)\//u;

/** The header with a push's manifest format. */
export const FORMAT_HEADER = "destack-format";

/** How a store endpoint authorizes pulls, and pushes where it takes them, as OCI actions. */
export interface PackageAccess {
    /** Authorize pulling a build, refusing a request the host does not grant it. */
    readonly pull: (request: Request, digest: Digest) => Promise<void>;
    /** Authorize a push below a handle and name its origin, absent for a read-only endpoint. */
    readonly push?: (request: Request, scope: string | undefined) => Promise<BuildOrigin>;
}

/** Decide whether a request's If-None-Match lists an entity tag, weakly compared. */
export function isUnchanged(request: Request, etag: string): boolean {
    return (
        request.headers
            .get("if-none-match")
            ?.split(",")
            .some((value) => {
                const candidate = value.trim().replace(/^W\//u, "");

                return candidate === "*" || candidate === etag;
            }) ?? false
    );
}

/** The HTTP server of a build store below a mount: manifests, images, files and uploads. */
export class BuildStoreServer {
    /** The store the server reads and writes. */
    readonly #store: BuildStore;
    /** The URL the server answers below. */
    readonly #mount: URL;
    /** How the host authorizes each pull and push. */
    readonly #access: PackageAccess;

    /** Serve a store below a mount, as the host allows each request. */
    constructor(store: BuildStore, mount: URL, access: PackageAccess) {
        this.#store = store;
        this.#mount = mount;
        this.#access = access;
    }

    /** Answer a request, a declared failure as its call error. */
    async fetch(request: Request): Promise<Response> {
        try {
            return await this.#read(request);
        } catch (error) {
            // answer the failures that know their call error with its body, rethrowing internal ones
            const failure = CallError.of(error);
            if (failure === undefined || failure.code === "INTERNAL_SERVER_ERROR") {
                throw error;
            }

            return Response.json(failure.toJSON(), {
                status: failure.status,
                headers: { "cache-control": "no-store" },
            });
        }
    }

    /** Receive an upload: tell which blobs the store has, or write a tarball of objects. */
    async #write(request: Request, path: string): Promise<Response> {
        // refuse pushes at a read-only endpoint, as a read-only OCI registry
        if (this.#access.push === undefined) {
            return new Response(null, { status: 405, headers: { allow: "GET, HEAD" } });
        }
        const target = UploadTarget.parse(path);
        const origin = await this.#access.push(request, target?.scope);

        // tell which of the asked objects the store has complete, so an upload resends incomplete ones
        if (target?.kind === "has" && request.method === "POST") {
            BuildStoreServer.#requireFormat(request);
            const asked = schema.array(BuildObject.reference).parse(await request.json());

            return Response.json(await this.#store.complete(asked));
        }
        // write a tarball of objects, files first
        else if (target?.kind === "write" && request.method === "POST" && request.body !== null) {
            await this.#store.write(Tarball.read(request.body), origin);

            return new Response(null, { status: 201 });
        }

        return new Response(null, { status: 404 });
    }

    /** Refuse a push without a manifest format the store reads. */
    static #requireFormat(request: Request): void {
        // refuse a missing format, or one outside the range the store reads
        const read = MANIFEST_FORMAT.field().safeParse(request.headers.get(FORMAT_HEADER));
        if (!read.success) {
            const message = read.error.issues.map((issue) => issue.message).join("; ");
            throw BuildError.of("MANIFEST_FORMAT_UNSUPPORTED", message);
        }
    }

    /** Authorize the containing build before resolving paths or cache conditions. */
    async #read(request: Request): Promise<Response> {
        // read the path below the mount
        const prefix = this.#mount.pathname.replace(/\/$/u, "") + "/";
        const pathname = new URL(request.url).pathname;
        if (!pathname.startsWith(prefix)) {
            return new Response(null, { status: 404 });
        }
        const path = pathname.slice(prefix.length);

        // read objects of an image or build, receive uploads, and accept reads only otherwise
        const [kind, root, verb] = path.split("/");
        const reading = Digest.safeParse(root);
        if (
            request.method === "POST" &&
            (kind === "image" || kind === "manifest") &&
            verb === "read" &&
            reading.success
        ) {
            await this.#access.pull(request, reading.data);

            return await this.#objects({ kind, digest: reading.data }, request);
        } else if (request.method === "POST") {
            return this.#write(request, path);
        } else if (request.method !== "GET" && request.method !== "HEAD") {
            return new Response(null, { status: 405, headers: { allow: "GET, HEAD, POST" } });
        }
        // split off the build's digest
        const addressed = path.replace(SUBJECT_PREFIX, "");
        const separator = addressed.indexOf("/");
        const parsed = Digest.safeParse(addressed.slice(0, separator));
        if (separator < 0 || !parsed.success) {
            return new Response(null, { status: 404 });
        }
        const digest = parsed.data;

        // authorize the build
        await this.#access.pull(request, digest);

        // list the build's attachments or describe one, as OCI's referrers API lists a subject's artifacts
        const selected = addressed.slice(separator + 1);
        if (selected === "attachments/") {
            const listed = await this.#store.attachments(digest);

            return Response.json(listed, { headers: { "cache-control": "private, no-cache" } });
        } else if (selected.startsWith("attachments/")) {
            return this.#attachment(digest, selected.slice("attachments/".length));
        }

        // resolve the selected path among the build's manifest and the files it lists
        const file = await this.#select(digest, selected);
        if (file instanceof Response) {
            return file;
        }

        return this.#serve(request, file);
    }

    /** Find the manifest or a listed file by its path, answering malformed or unknown paths. */
    async #select(digest: Digest, selected: string): Promise<PackageFile | Response> {
        // describe the manifest or the image itself
        if (selected === MANIFEST_PATH || selected === "image.json") {
            return await this.#store.head(digest);
        }
        // find nothing outside the files
        else if (!selected.startsWith("files/")) {
            return new Response(null, { status: 404 });
        }

        // refuse a malformed path
        const name = decodePath(selected.slice("files/".length));
        if (name === undefined || !PackagePath.safeParse(name).success) {
            return new Response(null, { status: 400 });
        }

        // find the path among the files the build distributes
        const distributed = await (await this.#store.contents(digest)).references();

        return (
            distributed.find((entry) => entry.path === name) ?? new Response(null, { status: 404 })
        );
    }

    /** Describe a build's attachment by its encoded path. */
    async #attachment(digest: Digest, encoded: string): Promise<Response> {
        const path = decodePath(encoded);
        const described =
            path === undefined ? undefined : await this.#store.attachment(digest, path);

        return described === undefined
            ? new Response(null, { status: 404 })
            : Response.json(described, { headers: { "cache-control": "private, no-cache" } });
    }

    /** Serve a manifest or a file under HTTP cache conditions and byte ranges. */
    async #serve(request: Request, file: PackageFile): Promise<Response> {
        // evaluate HTTP conditions only after access has been granted
        const etag = `"${file.digest}"`;
        const headers = new Headers({
            "content-type": file.mediaType,
            "content-length": String(file.size),
            "cache-control": "private, no-cache",
            vary: "Authorization, Cookie",
            etag,
            "accept-ranges": "bytes",
            "x-content-type-options": "nosniff",
        });
        if (isUnchanged(request, etag)) {
            headers.delete("content-length");

            return new Response(null, { status: 304, headers });
        }

        // read a satisfiable byte range of a GET, unless its validator refers to another version
        const range = readRange(request, etag, file.size);
        if (range === "unsatisfiable") {
            headers.set("content-range", `bytes */${file.size}`);
            headers.set("content-length", "0");

            return new Response(null, { status: 416, headers });
        }

        // answer a head without a body
        if (request.method === "HEAD") {
            return new Response(null, { headers });
        }

        // open the selected bytes, which a disconnecting client cancels
        const selection = range
            ? { offset: range.start, length: range.end - range.start + 1 }
            : undefined;
        const body = this.#store.open(file, selection);

        // describe the range the body covers
        if (range) {
            headers.set("content-range", `bytes ${range.start}-${range.end}/${file.size}`);
            headers.set("content-length", String(range.end - range.start + 1));
        }

        return new Response(body, { status: range ? 206 : 200, headers });
    }

    /** Stream objects or a closure of an image or build as a tarball, refusing any outside it. */
    async #objects(root: BuildPull["has"][number], request: Request): Promise<Response> {
        // read a closure, refusing it before the first entry
        const body: unknown = await request.json();
        if (!Array.isArray(body)) {
            const asked = BuildPull.parse(body);
            const iterator = this.#store.closure(root, asked)[Symbol.asyncIterator]();
            const first = await iterator.next();
            const entries = (async function* () {
                if (first.done !== true) {
                    yield first.value;
                    yield* { [Symbol.asyncIterator]: () => iterator };
                }
            })();

            return new Response(Tarball.stream(entries), {
                headers: { "content-type": "application/x-tar", "cache-control": "no-store" },
            });
        }

        // read the asked objects of the root
        const asked = schema.array(BuildObject.reference).parse(body);
        const listed = await BuildObject.of(this.#store, [root]);
        const attached = await this.#store.attachments(root.digest);
        const owned = new Set([...listed, ...attached].map((object) => object.digest));
        const outside = asked.find((object) => !owned.has(object.digest));
        if (outside !== undefined) {
            throw BuildError.of(
                "BLOB_NOT_FOUND",
                `${outside.kind} '${outside.digest}' of ${root.kind} '${root.digest}' not found`,
            );
        }

        // refuse a missing file before the stream starts
        const files = asked.filter((object) => object.kind === "file");
        const stored = await this.#store.has(files.map((file) => file.digest));
        const missing = files.find((_file, index) => stored[index] !== true);
        if (missing !== undefined) {
            throw BuildError.of("BLOB_NOT_FOUND", `package file '${missing.digest}' not found`);
        }

        // stream them as a tarball
        return new Response(Tarball.stream(this.#store.read(asked)), {
            headers: { "content-type": "application/x-tar", "cache-control": "no-store" },
        });
    }
}

/** An upload's target: telling which blobs the store has, or writing objects, below a scope. */
type UploadTarget = {
    /** What the upload does. */
    readonly kind: "has" | "write";
    /** The scope the upload is sent below, such as its account's handle, absent for none. */
    readonly scope: string | undefined;
};

/** The targets of uploads. */
const UploadTarget = {
    /** Read an upload's target, optionally below a scope as an OCI blob is below its repository. */
    parse(path: string): UploadTarget | undefined {
        // read the verb, below at most one scope segment
        const segments = path.split("/");
        const [last = ""] = segments.toReversed();
        const scope = segments.length === 2 ? segments[0] : undefined;

        return segments.length <= 2 && (last === "has" || last === "write")
            ? { kind: last, scope }
            : undefined;
    },
};

/** Decode a percent-encoded path, absent when malformed. */
function decodePath(encoded: string): string | undefined {
    try {
        return decodeURIComponent(encoded);
    } catch (error) {
        if (!(error instanceof URIError)) {
            throw error;
        }

        return undefined;
    }
}

/** Read a GET's byte range of a file, absent for the whole file or another version. */
function readRange(
    request: Request,
    etag: string,
    size: number,
): { start: number; end: number } | "unsatisfiable" | undefined {
    // read a range of a GET whose validator names this version
    const requested = request.headers.get("range");
    const isCurrent = !request.headers.has("if-range") || request.headers.get("if-range") === etag;
    if (request.method !== "GET" || requested === null || !isCurrent) {
        return undefined;
    }

    // read the first and last bytes, a suffix length without a first byte
    const [, from, to] = /^bytes=(\d*)-(\d*)$/u.exec(requested) ?? [];
    if (from === undefined || to === undefined || (from === "" && to === "")) {
        return undefined;
    }
    const start = from === "" ? Math.max(0, size - Number(to)) : Number(from);
    const end = from !== "" && to !== "" ? Math.min(size - 1, Number(to)) : size - 1;

    // refuse a range outside the file
    const isSatisfiable =
        Number.isSafeInteger(start) && Number.isSafeInteger(end) && start <= end && start < size;

    return isSatisfiable ? { start, end } : "unsatisfiable";
}
