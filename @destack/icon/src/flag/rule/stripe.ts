import { Sketch } from "./sketch.ts";

/** The flags of stripes and plain fields, by code. */
export const STRIPES: Readonly<Record<string, Sketch>> = {
    /** United Arab Emirates. */
    ae: new Sketch().rows(["green", "white", "black"]).rectangle(1.5, 4.5, 5.5, 15, "red"),

    /** Armenia. */
    am: new Sketch().rows(["red", "blue", "orange"]),

    /** Austria. */
    at: new Sketch().rows(["red", "white", "red"]),

    /** Belgium. */
    be: new Sketch().columns(["black", "yellow", "red"]),

    /** Bulgaria. */
    bg: new Sketch().rows(["white", "green", "red"]),

    /** Benin. */
    bj: new Sketch().rows(["yellow", "red"]).rectangle(1.5, 4.5, 8, 15, "green"),

    /** Botswana. */
    bw: new Sketch().rows(["sky", "white", "black", "white", "sky"], [9, 1.2, 4, 1.2, 9]),

    /** Belarus. */
    by: new Sketch()
        .rows(["red", "green"], [2, 1])
        .rectangle(1.5, 4.5, 3, 15, "white")
        .stroke(
            "M1.5 6.4L3 4.9L4.5 6.4L3 7.9ZM1.5 10.1L3 8.6L4.5 10.1L3 11.6ZM1.5 13.9L3 12.4L4.5 13.9L3 15.4ZM1.5 17.6L3 16.1L4.5 17.6L3 19.1Z",
            "red",
            0.7,
        )
        .rectangle(4.5, 4.5, 18, 10, "red")
        .rectangle(4.5, 14.5, 18, 5, "green"),

    /** Côte d’Ivoire. */
    ci: new Sketch().columns(["orange", "white", "green"]),

    /** Colombia. */
    co: new Sketch().rows(["yellow", "navy", "red"], [2, 1, 1]),

    /** Costa Rica. */
    cr: new Sketch().rows(["navy", "white", "red", "white", "navy"], [1, 1, 2, 1, 1]),

    /** Germany. */
    de: new Sketch().rows(["black", "red", "yellow"]),

    /** Estonia. */
    ee: new Sketch().rows(["azure", "black", "white"]),

    /** France. */
    fr: new Sketch().columns(["navy", "white", "red"]),

    /** Gabon. */
    ga: new Sketch().rows(["green", "yellow", "azure"]),

    /** Gambia. */
    gm: new Sketch().rows(["red", "white", "navy", "white", "green"], [6, 1, 4, 1, 6]),

    /** Guinea. */
    gn: new Sketch().columns(["red", "yellow", "green"]),

    /** Hungary. */
    hu: new Sketch().rows(["red", "white", "green"]),

    /** Indonesia. */
    id: new Sketch().rows(["red", "white"]),

    /** Ireland. */
    ie: new Sketch().columns(["green", "white", "orange"]),

    /** Italy. */
    it: new Sketch().columns(["green", "white", "red"]),

    /** Kuwait. */
    kw: new Sketch()
        .rows(["green", "white", "red"])
        .fill("M1.5 4.5L6.75 9.5V14.5L1.5 19.5Z", "black"),

    /** Lithuania. */
    lt: new Sketch().rows(["yellow", "green", "red"]),

    /** Luxembourg. */
    lu: new Sketch().rows(["red", "white", "cyan"]),

    /** Latvia. */
    lv: new Sketch().rows(["crimson", "white", "crimson"], [2, 1, 2]),

    /** Monaco. */
    mc: new Sketch().rows(["red", "white"]),

    /** Madagascar. */
    mg: new Sketch().rows(["red", "green"]).rectangle(1.5, 4.5, 7, 15, "white"),

    /** Mali. */
    ml: new Sketch().columns(["green", "yellow", "red"]),

    /** Mauritius. */
    mu: new Sketch().rows(["red", "navy", "yellow", "green"]),

    /** Nigeria. */
    ng: new Sketch().columns(["green", "white", "green"]),

    /** Netherlands. */
    nl: new Sketch().rows(["crimson", "white", "blue"]),

    /** Peru. */
    pe: new Sketch().columns(["red", "white", "red"]),

    /** Poland. */
    pl: new Sketch().rows(["white", "red"]),

    /** Qatar. */
    qa: new Sketch()
        .field("maroon")
        .fill(
            "M1.5 4.5H6.75L9 5.33L6.75 6.17L9 7L6.75 7.83L9 8.67L6.75 9.5L9 10.33L6.75 11.17L9 12L6.75 12.83L9 13.67L6.75 14.5L9 15.33L6.75 16.17L9 17L6.75 17.83L9 18.67L6.75 19.5H1.5Z",
            "white",
        ),

    /** Romania. */
    ro: new Sketch().columns(["blue", "yellow", "red"]),

    /** Russia. */
    ru: new Sketch().rows(["white", "blue", "red"]),

    /** Sierra Leone. */
    sl: new Sketch().rows(["green", "white", "azure"]),

    /** Chad. */
    td: new Sketch().columns(["navy", "yellow", "red"]),

    /** Thailand. */
    th: new Sketch().rows(["crimson", "white", "navy", "white", "crimson"], [1, 1, 2, 1, 1]),

    /** Ukraine. */
    ua: new Sketch().rows(["blue", "yellow"]),

    /** Yemen. */
    ye: new Sketch().rows(["red", "white", "black"]),
};
