/** The content type of NDJSON, one JSON value per line, as ndjson.org registers it. */
export const NDJSON_TYPE = "application/x-ndjson";

/** Decode NDJSON bytes into JSON values, one per line, as TextDecoderStream decodes text. */
export class NdjsonDecoderStream extends TransformStream<Uint8Array, unknown> {
    /** Decode lines as their chunks arrive, keeping a character split across chunks. */
    constructor() {
        // keep the unfinished line between chunks
        const decoder = new TextDecoder();
        let pending = "";

        super({
            transform(chunk, controller) {
                // parse each complete line, keeping the rest for the next chunk
                const lines = `${pending}${decoder.decode(chunk, { stream: true })}`.split("\n");
                pending = lines.pop() ?? "";
                for (const line of lines.filter((each) => each.length > 0)) {
                    controller.enqueue(JSON.parse(line));
                }
            },
            flush(controller) {
                // parse a last line without its newline
                const last = `${pending}${decoder.decode()}`;
                if (last.length > 0) {
                    controller.enqueue(JSON.parse(last));
                }
            },
        });
    }
}

/** Encode JSON values into NDJSON bytes, one per line, as TextEncoderStream encodes text. */
export class NdjsonEncoderStream extends TransformStream<unknown, Uint8Array> {
    /** Encode each value as its own line. */
    constructor() {
        const encoder = new TextEncoder();

        super({
            transform(value, controller) {
                controller.enqueue(encoder.encode(`${JSON.stringify(value)}\n`));
            },
        });
    }
}
