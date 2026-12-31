import { type Environment, Pipe } from "@destack/environment";
import { FileResponse, type PackageFile } from "@destack/package/file";

/** The media types a file is sent gzip-compressed in: text, scripts, JSON, SVG and WebAssembly. */
const COMPRESSIBLE =
    /^(?:text\/|application\/(?:json|javascript|wasm|manifest\+json)|image\/svg\+xml)/u;

/** An `accept-encoding` header listing gzip with a weight above zero (RFC 9110 12.5.3). */
const ACCEPTS_GZIP = /(?:^|,)\s*gzip\s*(?:;\s*q\s*=\s*(?!0(?:\.0*)?\s*(?:,|$))[\d.]+\s*)?(?:,|$)/u;

/** A file that an origin serves, from a bundle or a build. */
export class OriginFile {
    /** The file's digest, media type and length. */
    readonly file: PackageFile;
    /** Read the file's bytes. */
    readonly load: () => Promise<Uint8Array<ArrayBuffer>>;

    /** Create a file from its description and its loader. */
    constructor(file: PackageFile, load: () => Promise<Uint8Array<ArrayBuffer>>) {
        this.file = file;
        this.load = load;
    }

    /** Answer the file under its ETag, compressing compressible responses with gzip. */
    async answer(
        request: Request,
        headers: Readonly<Record<string, string>>,
        { compression }: Pick<Environment, "compression">,
        rewritten?: {
            readonly rewrite: (text: string) => Promise<string>;
            readonly version?: string;
            readonly status?: number;
        },
    ): Promise<Response> {
        // compute ETag and check conditional GET
        const { file } = this;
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
                ? await this.load()
                : new TextEncoder().encode(
                      await rewritten.rewrite(new TextDecoder().decode(await this.load())),
                  );

        // stream gzip-compressed response when accepted
        if (isCompressed) {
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
