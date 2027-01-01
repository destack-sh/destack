import * as style from "@destack/style";

/** The colours of a terminal session, set per terminal, Claude Code's by default. */
export const ink = style.defineVars({
    /** The window's background. */
    ground: "#1f1e1d",
    /** The text. */
    text: "#e8e6dc",
    /** Secondary text and results. */
    muted: "#aeaca2",
    /** Frames. */
    border: "#4a4945",
    /** The terminal's own colour: its work line, choices and bars. */
    accent: "#d97757",
    /** A finished step. */
    done: "#7fc493",
    /** Your message's ground. */
    ask: "#2c2b29",
});

/** The colours Codex ships with. */
export const codex = style.defineConsts({
    /** The window's background. */
    ground: "#0d0d0f",
    /** The text. */
    text: "#e6e6e6",
    /** Secondary text and results. */
    muted: "#8b8b93",
    /** Frames. */
    border: "#34343a",
    /** Its own colour: its work line, choices and bars. */
    accent: "#7dcfff",
    /** A finished step. */
    done: "#9ece6a",
    /** Your message's ground. */
    ask: "#1b1b20",
});

/** The colours Grok Build ships with, its GrokNight theme. */
export const grokBuild = style.defineConsts({
    /** The window's background. */
    ground: "#141414",
    /** The text. */
    text: "#e1e1e1",
    /** Secondary text and results. */
    muted: "#787878",
    /** Frames. */
    border: "#505058",
    /** Its own colour: its work line, choices and bars. */
    accent: "#bb9af7",
    /** A finished step. */
    done: "#9ece6a",
    /** Your message's ground. */
    ask: "#242424",
});

/** The colours opencode ships with. */
export const opencode = style.defineConsts({
    /** The window's background. */
    ground: "#0a0a0a",
    /** The text. */
    text: "#eeeeee",
    /** Secondary text and results. */
    muted: "#808080",
    /** Frames. */
    border: "#282828",
    /** Its own colour: its work line, choices and bars. */
    accent: "#fab283",
    /** A finished step. */
    done: "#7fd88f",
    /** Your message's ground. */
    ask: "#141414",
});
