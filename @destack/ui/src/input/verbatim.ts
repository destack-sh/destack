/** The attributes of a field for exact text, such as a search or a code. */
export const verbatim = {
    /** No spell checking, a string because Solid drops false. */
    spellcheck: "false",
    /** No autocorrection. */
    autocorrect: "off",
    /** No automatic capitals. */
    autocapitalize: "none",
} as const;
/** The attributes of a field for exact text. */
export type Verbatim = typeof verbatim;
