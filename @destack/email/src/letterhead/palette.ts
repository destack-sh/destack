/** The colors of an email in one appearance. */
export interface MailColors {
    /** The sky behind the card, from the zenith to the horizon. */
    readonly sky: readonly [string, string, string, string];
    /** The card. */
    readonly card: string;
    /** The text. */
    readonly text: string;
    /** The text that explains. */
    readonly muted: string;
    /** The lines. */
    readonly line: string;
    /** A button. */
    readonly solid: string;
    /** The text on a button. */
    readonly solidText: string;
}

/**
 * The colors of an email by day and by night.
 *
 * They are the background, foreground, mutedForeground, border and solid of `destackTheme`.
 * The sky is that of @destack/ui at noon and at night.
 * Gmail reads neither variables nor oklch(), so they are hexadecimal.
 */
export const MAIL_PALETTE: Readonly<Record<"light" | "dark", MailColors>> = {
    light: {
        sky: ["#5b8fc6", "#8db7dd", "#d3e3e8", "#f4e7c9"],
        card: "#fcfaf8",
        text: "#262321",
        muted: "#67635e",
        line: "#e6e4e2",
        solid: "#c75222",
        solidText: "#ffffff",
    },
    dark: {
        sky: ["#18172b", "#0d1f30", "#16304a", "#22405c"],
        card: "#181716",
        text: "#f2ece1",
        muted: "#bfbbb6",
        line: "#383734",
        solid: "#c75222",
        solidText: "#ffffff",
    },
};

/** The font stacks of an email, ending in fonts every system has. */
export const MAIL_FONTS = {
    /** The fonts of text. */
    sans: "'IBM Plex Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif",
    /** The fonts of titles. */
    serif: "Fraunces,Georgia,'Times New Roman',serif",
    /** The fonts of codes. */
    mono: "'IBM Plex Mono',ui-monospace,Menlo,Consolas,monospace",
} as const;
