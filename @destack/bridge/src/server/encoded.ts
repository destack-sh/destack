import { unavailable } from "./problem.ts";

/** The most characters before the property with the bytes. */
const HEAD_LENGTH = 65_536;

/** The characters to wait for: the padding, which JSON may write as escapes. */
const TAIL_LENGTH = 16;

/** The characters that base64 decodes together. */
const GROUP_LENGTH = 4;

/** The bytes of a file inside JSON, as some providers answer. */
export const EncodedFile = {
    /** Read a base64url property of a JSON object in pieces. */
    async *read(
        body: AsyncIterable<Uint8Array>,
        property: string,
    ): AsyncGenerator<Uint8Array<ArrayBuffer>, void> {
        // match the start of the property
        const start = new RegExp(`"${RegExp.escape(property)}"\\s*:\\s*"`, "u");
        const decoder = new TextDecoder();
        let text = "";
        let isInside = false;
        for await (const piece of body) {
            // find the start of the bytes
            text += decoder.decode(piece, { stream: true });
            if (!isInside) {
                const found = start.exec(text);
                if (found === null && text.length > HEAD_LENGTH) {
                    throw unavailable("Invalid");
                } else if (found === null) {
                    continue;
                }
                text = text.slice(found.index + found[0].length);
                isInside = true;
            }

            // decode the rest at the end
            const end = text.indexOf('"');
            if (end !== -1) {
                yield decode(text.slice(0, end).replaceAll(String.raw`\u003d`, "="));

                return;
            }

            // decode whole groups before the end
            const length = Math.max(0, text.length - TAIL_LENGTH);
            const whole = length - (length % GROUP_LENGTH);
            yield decode(text.slice(0, whole));
            text = text.slice(whole);
        }

        // refuse an answer without an end
        throw unavailable("Invalid");
    },
};

/** Decode some characters of base64url. */
function decode(text: string): Uint8Array<ArrayBuffer> {
    try {
        return Uint8Array.fromBase64(text, { alphabet: "base64url" });
    } catch (error) {
        throw unavailable("Invalid", error);
    }
}
