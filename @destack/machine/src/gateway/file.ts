import { BuildBundle } from "@destack/build/bundle";
import { type Environment, Pipe } from "@destack/environment";
import { OriginPath } from "@destack/package";
import { FileResponse, MediaType, PackageFile } from "@destack/package/file";
import { type Digest, present } from "@destack/schema";
import { Memo } from "./memo.ts";

/** The media types a file is sent gzip-compressed in: text, scripts, JSON, SVG and WebAssembly. */
const COMPRESSIBLE =
    /^(?:text\/|application\/(?:json|javascript|wasm|manifest\+json)|image\/svg\+xml)/u;

/** An `accept-encoding` header listing gzip with a weight above zero (RFC 9110 12.5.3). */
const ACCEPTS_GZIP = /(?:^|,)\s*gzip\s*(?:;\s*q\s*=\s*(?!0(?:\.0*)?\s*(?:,|$))[\d.]+\s*)?(?:,|$)/u;

/** A bundle file's described metadata and lazy loader. */
export interface BundleFile {
    /** The file's digest, media type and length. */
    readonly file: PackageFile;
    /** Read the file's bytes from its bundle. */
    readonly load: () => Promise<Uint8Array<ArrayBuffer>>;
}

/** Describes the files of bundles, and answers them under their ETag, compressed. */
export class BundleFiles {
    /** The digests and compression of the realm. */
    readonly #environment: Pick<Environment, "crypto" | "compression">;
    /** The described files by image or bundle and path, absent where it lacks one. */
    readonly #files = new Memo<BundleFile | undefined>();
    /** The described chunks by bundle and path, values that the requests of an isolate share. */
    readonly #chunks = new Map<string, PackageFile>();

    /** Describe and answer files in a realm. */
    constructor(environment: Pick<Environment, "crypto" | "compression">) {
        this.#environment = environment;
    }

    /** Describe a file of an image's or a bundle's stack once, absent when the stack lacks it. */
    describe(
        digest: Digest,
        path: string,
        stack: () => Promise<readonly BuildBundle[]>,
    ): Promise<BundleFile | undefined> {
        return this.#files.read(`${digest} ${path}`, async () => {
            // locate the file across the stack
            const bundle = (await stack()).find((each) => each.has(path));
            if (bundle === undefined) {
                return undefined;
            }

            // describe the file once
            const load = async () => present(bundle.file(path), `file '${path}'`);
            const { crypto } = this.#environment;
            const file = await PackageFile.describe(path, MediaType.of(path), await load(), crypto);

            return { file, load };
        });
    }

    /** Answer a read of a bundle's own chunk or asset to any origin, absent for any other. */
    async chunk(request: Request, open: () => Promise<BuildBundle>): Promise<Response | undefined> {
        // take reads of chunks, without published assets, and host modules that follow the platform
        const path = BundleFiles.path(request);
        if (path === undefined || BuildBundle.isHostModule(path)) {
            return undefined;
        }

        // find the bundle's own file
        const bundle = await open();
        if (!bundle.has(path)) {
            return undefined;
        }

        // describe the file, once for the requests after this one
        const load = async () => present(bundle.file(path), `file '${path}'`);
        const key = `${bundle.digest} ${path}`;
        const { crypto } = this.#environment;
        const file =
            this.#chunks.get(key) ??
            (await PackageFile.describe(path, MediaType.of(path), await load(), crypto));
        this.#chunks.set(key, file);

        return await this.answer(request, file, load, {
            "cache-control": FileResponse.cacheControl("immutable", "public"),
            "access-control-allow-origin": "*",
        });
    }

    /** Read the bundle path a request reads a chunk at, absent for any other request. */
    static path(request: Request): string | undefined {
        // read the path below the chunks
        const { pathname } = new URL(request.url);
        const isRead = request.method === "GET" || request.method === "HEAD";
        const path = pathname.slice(`${OriginPath.chunk}/`.length);
        const isChunk = pathname.startsWith(`${OriginPath.chunk}/`);

        return isRead && isChunk && !path.startsWith(BuildBundle.published("")) ? path : undefined;
    }

    /** Answer a file under its ETag, compressing compressible responses with gzip. */
    async answer(
        request: Request,
        file: PackageFile,
        load: () => Promise<Uint8Array<ArrayBuffer>>,
        headers: Readonly<Record<string, string>>,
        rewritten?: {
            readonly rewrite: (text: string) => Promise<string>;
            readonly version?: string;
            readonly status?: number;
        },
    ): Promise<Response> {
        // compute ETag and check conditional GET
        const status = rewritten?.status ?? 200;
        const version = rewritten?.version;
        const isCompressed =
            COMPRESSIBLE.test(file.mediaType) &&
            ACCEPTS_GZIP.test(request.headers.get("accept-encoding") ?? "");
        const tag = [file.digest, ...(version === undefined ? [] : [version])].join(".");
        const etag = isCompressed ? `"${tag}-gzip"` : `"${tag}"`;
        const described = {
            ...headers,
            "content-type": file.mediaType,
            "x-content-type-options": "nosniff",
            vary: "accept-encoding",
            ...(isCompressed ? { "content-encoding": "gzip" } : {}),
            etag,
        };
        if (status === 200 && FileResponse.isKnown(request, etag)) {
            return new Response(null, { status: 304, headers: described });
        }

        // answer headers alone for HEAD
        if (request.method === "HEAD") {
            return new Response(null, { status, headers: described });
        }

        // load and optionally rewrite body
        const body =
            rewritten === undefined
                ? await load()
                : new TextEncoder().encode(
                      await rewritten.rewrite(new TextDecoder().decode(await load())),
                  );

        // stream gzip-compressed response when accepted
        if (isCompressed) {
            const { compression } = this.#environment;
            const compressed = Pipe.through(
                new Blob([body]).stream(),
                compression.compress("gzip"),
            );
            const options: ResponseInit & { readonly encodeBody: "manual" } = {
                status,
                headers: described,
                encodeBody: "manual",
            };

            return new Response(compressed, options);
        }
        // return the bytes a request reads
        else if (status === 200) {
            const bytes = new Blob([body]);

            return FileResponse.of(
                request,
                new Headers(described),
                bytes.size,
                ({ offset, length }) => bytes.slice(offset, offset + length),
            );
        }
        // return the whole page of another status
        else {
            return new Response(body, {
                status,
                headers: { ...described, "content-length": String(body.byteLength) },
            });
        }
    }
}
