/** JSON values streamed one per line, as NDJSON. */
export const JsonLines = {
    /** The content type of JSON lines. */
    type: "application/x-ndjson",

    /** Read the JSON values of a stream as each complete line arrives. */
    async *read(stream: AsyncIterable<Uint8Array>): AsyncGenerator {
        // decode the chunks as they arrive, keeping a character split across them
        const decoder = new TextDecoder();
        let pending = "";
        for await (const chunk of stream) {
            // parse each complete line, keeping the rest for the next chunk
            const lines = `${pending}${decoder.decode(chunk, { stream: true })}`.split("\n");
            pending = lines.pop() ?? "";
            for (const line of lines.filter((each) => each.length > 0)) {
                const value: unknown = JSON.parse(line);
                yield value;
            }
        }

        // parse a last line without its newline
        const last = `${pending}${decoder.decode()}`;
        if (last.length > 0) {
            const value: unknown = JSON.parse(last);
            yield value;
        }
    },
};
