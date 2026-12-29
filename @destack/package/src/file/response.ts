/** The query parameter of an address that names the version of its file. */
export const VERSION_PARAMETER = "v";

/**
 * How a file is stored by those who read it.
 *
 * An `immutable` one never changes at its address and is never requested again (RFC 8246).
 * A `revalidate` one is requested each time, and read as stored while its server fails (RFC 5861).
 */
export type FileCaching = "immutable" | "revalidate";

/** The directives of each caching, for a year, the longest RFC 9111 advises. */
const DIRECTIVES: Readonly<Record<FileCaching, string>> = {
    immutable: "max-age=31536000, immutable",
    revalidate: "max-age=0, stale-if-error=31536000",
};

/** A range of bytes a request reads, as RFC 9110 writes one. */
const RANGE = /^bytes=(\d*)-(\d*)$/u;

/** The bytes of a file from an offset on. */
export interface FileRange {
    /** The offset of the first byte. */
    readonly offset: number;
    /** How many there are. */
    readonly length: number;
}

/** A file as HTTP sends it, the same from a server and from a device. */
export const FileResponse = {
    /** Write the `cache-control` of a file, which `private` leaves to its reader's own browser. */
    cacheControl(caching: FileCaching, audience?: "public" | "private"): string {
        return [...(audience === undefined ? [] : [audience]), DIRECTIVES[caching]].join(", ");
    },

    /** Read how a response is stored, undefined for one nobody stores. */
    caching(headers: Headers): FileCaching | undefined {
        const directives = headers.get("cache-control") ?? "";

        return (["immutable", "revalidate"] as const).find((each) =>
            directives.endsWith(DIRECTIVES[each]),
        );
    },

    /** Report whether a request's sender has the version of an entity tag. */
    isKnown(request: Request, etag: string): boolean {
        const known = request.headers.get("if-none-match")?.split(",") ?? [];

        return known.some((tag) => tag.trim().replace(/^W\//u, "") === etag);
    },

    /** Answer the bytes a request reads, or that its sender has them. */
    of(
        request: Request,
        described: Headers,
        size: number,
        read: (range: FileRange) => Blob | ReadableStream<Uint8Array>,
    ): Response {
        // answer a sender who has this version
        const headers = new Headers(described);
        const etag = headers.get("etag");
        if (etag !== null && FileResponse.isKnown(request, etag)) {
            return new Response(null, { status: 304, headers });
        }

        // refuse a range past the end
        headers.set("accept-ranges", "bytes");
        const range = rangeOf(request.headers.get("range"), size);
        if (range === "outside") {
            headers.set("content-range", `bytes */${String(size)}`);

            return new Response(null, { status: 416, headers });
        }

        // answer the range, else the whole
        const { offset, length } = range ?? { offset: 0, length: size };
        headers.set("content-length", String(length));
        if (range !== undefined) {
            const last = String(offset + length - 1);
            headers.set("content-range", `bytes ${String(offset)}-${last}/${String(size)}`);
        }
        const body = request.method === "HEAD" ? null : read({ offset, length });

        return new Response(body, { status: range === undefined ? 200 : 206, headers });
    },
};

/** Read the range of a header, undefined for none or several. */
function rangeOf(header: string | null, size: number): FileRange | "outside" | undefined {
    // read its first and last bytes, or how many at the end
    const match = RANGE.exec(header ?? "");
    const [, first = "", last = ""] = match ?? [];
    if (match === null || (first === "" && last === "")) {
        return undefined;
    }
    const offset = first === "" ? Math.max(0, size - Number(last)) : Number(first);
    const end = first === "" || last === "" ? size : Math.min(size, Number(last) + 1);

    return offset < end ? { offset, length: end - offset } : "outside";
}
