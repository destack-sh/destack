/** The label of a character set that the platform decodes. */
type CharsetLabel = NonNullable<ConstructorParameters<typeof TextDecoder>[0]>;

/** The character set that writes Japanese in the bytes of ASCII, which are valid UTF-8 too. */
const ESCAPED = "iso-2022-jp";

/** The character set of a stranger's text. */
export class Charset {
    /** The label, undefined for a missing or unknown one. */
    readonly label: CharsetLabel | undefined;

    /** Read the label of a text, which can be missing or wrong. */
    constructor(label: string | undefined) {
        const lowercase = label?.toLowerCase();
        this.label = lowercase !== undefined && isKnown(lowercase) ? lowercase : undefined;
    }

    /** Decode a text, else as UTF-8 or as Latin text, which any bytes are. */
    decode(bytes: Uint8Array): string {
        const { label = "utf-8" } = this;

        return (
            decode(bytes, label) ??
            decode(bytes, "utf-8") ??
            new TextDecoder("windows-1252").decode(bytes)
        );
    }

    /** Decode a text that a provider may have converted to UTF-8 without a new label. */
    decodeConverted(bytes: Uint8Array): string {
        const converted = this.label === ESCAPED ? undefined : decode(bytes, "utf-8");

        return converted ?? this.decode(bytes);
    }
}

/** Decode a text in one character set, undefined for bytes of another. */
function decode(bytes: Uint8Array, label: CharsetLabel): string | undefined {
    try {
        return new TextDecoder(label, { fatal: true }).decode(bytes);
    } catch (error) {
        if (!(error instanceof TypeError)) {
            throw error;
        }

        return undefined;
    }
}

/** Report whether the platform decodes a character set. */
function isKnown(label: string): label is CharsetLabel {
    try {
        Reflect.construct(TextDecoder, [label]);

        return true;
    } catch (error) {
        if (!(error instanceof RangeError)) {
            throw error;
        }

        return false;
    }
}
