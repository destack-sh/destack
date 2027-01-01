import type { ProviderRequest } from "../declare/collection.ts";

/** The bytes of a line of base64: 76 characters (RFC 2045 6.8). */
const LINE_BYTES = 57;

/** The bytes to encode at once, in whole lines: about 64 kB. */
const BLOCK_BYTES = 1024 * LINE_BYTES;

/** Read the bytes of a file by key, undefined for an unknown one. */
export type FileReader = (key: string) => AsyncIterable<Uint8Array> | undefined;

/** The body of a request with the bytes of files. */
export const RequestBody = {
    /** Insert the files of a body in lines of base64. */
    async of(body: Exclude<ProviderRequest["body"], undefined>, read: FileReader): Promise<Blob> {
        const pieces: string[] = [];
        for (const piece of typeof body === "string" ? [body] : body) {
            // copy a text
            if (typeof piece === "string") {
                pieces.push(piece);
            }
            // encode a file of the change
            else {
                const bytes = read(piece.file);
                if (bytes === undefined) {
                    throw new TypeError(`request is invalid: has unknown file '${piece.file}'`);
                }
                pieces.push(...(await Array.fromAsync(lines(bytes))));
            }
        }

        return new Blob(pieces);
    },
};

/** Encode bytes in lines of base64, without a break at the end. */
async function* lines(bytes: AsyncIterable<Uint8Array>): AsyncIterable<string> {
    // encode each block of whole lines
    let left = new Uint8Array();
    let start = "";
    for await (const chunk of bytes) {
        // join the bytes with what is left
        const joined = new Uint8Array(left.byteLength + chunk.byteLength);
        joined.set(left);
        joined.set(chunk, left.byteLength);

        // leave the last line, which can be short
        const length = Math.floor(Math.max(0, joined.byteLength - 1) / LINE_BYTES) * LINE_BYTES;
        for (let at = 0; at < length; at += BLOCK_BYTES) {
            yield `${start}${broken(joined.subarray(at, Math.min(length, at + BLOCK_BYTES)))}`;
            start = "\r\n";
        }
        left = joined.slice(length);
    }

    // encode the last line
    if (left.byteLength > 0) {
        yield `${start}${left.toBase64()}`;
    }
}

/** Encode whole lines with breaks between. */
function broken(bytes: Uint8Array): string {
    const encoded: string[] = [];
    for (let at = 0; at < bytes.byteLength; at += LINE_BYTES) {
        encoded.push(bytes.subarray(at, at + LINE_BYTES).toBase64());
    }

    return encoded.join("\r\n");
}
