import { Sketch } from "./sketch.ts";

/** The flags of stars, crescents, suns and discs, by code. */
export const STARS: Readonly<Record<string, Sketch>> = {
    /** Argentina. */
    ar: new Sketch()
        .rows(["sky", "white", "sky"])
        .star(12, 12, 2.4, "yellow", { points: 16, inner: 0.6 }),

    /** Azerbaijan. */
    az: new Sketch()
        .rows(["cyan", "red", "green"])
        .crescent(11.2, 12, 2.1, "white", { inner: 0.84, shift: 0.3 })
        .star(13.9, 12, 1.25, "white", { points: 8, inner: 0.55 }),

    /** Bangladesh. */
    bd: new Sketch().field("green").disc(11, 12, 4.6, "red"),

    /** Burkina Faso. */
    bf: new Sketch().rows(["red", "green"]).star(12, 12.1, 2.9, "yellow"),

    /** Bahrain. */
    bh: new Sketch()
        .field("white")
        .fill(
            "M22.5 4.5H7L10.5 6L7 7.5L10.5 9L7 10.5L10.5 12L7 13.5L10.5 15L7 16.5L10.5 18L7 19.5H22.5Z",
            "red",
        ),

    /** Brazil. */
    br: new Sketch()
        .field("green")
        .fill("M12 6L20.75 12L12 18L3.25 12Z", "yellow")
        .disc(12, 12, 3.5, "navy")
        .stroke("M8.7 11.1A7 7 0 0 1 15.2 13.4", "white", 0.8),

    /** Central African Republic. */
    cf: new Sketch()
        .rows(["navy", "white", "green", "yellow"])
        .rectangle(10.1, 4.5, 3.8, 15, "red")
        .star(5.4, 6.5, 1.6, "yellow"),

    /** Cameroon. */
    cm: new Sketch().columns(["green", "red", "yellow"]).star(12, 12.1, 2.7, "yellow"),

    /** China mainland. */
    cn: new Sketch()
        .field("red")
        .star(6.1, 9.3, 2.9, "yellow")
        .star(10.4, 6.8, 1.1, "yellow", { turn: 20 })
        .star(12.3, 8.6, 1.1, "yellow", { turn: 45 })
        .star(12.3, 11.1, 1.1, "yellow")
        .star(10.4, 12.9, 1.1, "yellow", { turn: 20 }),

    /** Cape Verde. */
    cv: new Sketch()
        .rows(["blue", "white", "red", "white", "blue"], [6, 1.2, 1.2, 1.2, 3])
        .starCircle(9, 12.9, 3.8, 10, 0.95, "yellow"),

    /** Algeria. */
    dz: new Sketch()
        .columns(["green", "white"])
        .crescent(11.7, 12, 3.7, "red", { shift: 0.26 })
        .star(13.3, 12, 1.8, "red", { turn: -90 }),

    /** Ethiopia. */
    et: new Sketch()
        .rows(["green", "yellow", "red"])
        .disc(12, 12, 4.4, "blue")
        .pentagram(12, 12.1, 3.2, "yellow", 0.42)
        .stroke(
            "M13 10.72L14 9.35M13.62 12.63L15.23 13.15M12 13.8L12 15.5M10.38 12.63L8.77 13.15M11 10.72L10 9.35",
            "yellow",
            0.36,
        ),

    /** European Union. */
    eu: new Sketch().field("blue").starCircle(12, 12, 5.2, 12, 1.25, "yellow", 0.48),

    /** Micronesia. */
    fm: new Sketch().field("sky").stars(
        [
            [12, 7.6, 1.5],
            [12, 16.6, 1.5],
            [6.8, 12.1, 1.5],
            [17.2, 12.1, 1.5],
        ],
        "white",
    ),

    /** Grenada. */
    gd: new Sketch()
        .field("red")
        .rectangle(3.8, 6.8, 16.4, 10.4, "green")
        .fill("M3.8 6.8H20.2L3.8 17.2H20.2Z", "yellow")
        .disc(12, 12, 1.9, "red")
        .star(12, 12.1, 1.6, "yellow")
        .stars(
            [
                [6.8, 5.7, 0.85],
                [12, 5.7, 0.85],
                [17.2, 5.7, 0.85],
                [6.8, 18.4, 0.85],
                [12, 18.4, 0.85],
                [17.2, 18.4, 0.85],
            ],
            "yellow",
        )
        .curve(
            [
                [4.6, 10.6, 1],
                [5.8, 11.4],
                [6.2, 12.6],
                [5.6, 13.4, 1],
                [4.5, 12.6],
            ],
            "yellow",
        )
        .curve(
            [
                [5.2, 11.6, 1],
                [5.9, 12],
                [6, 12.7],
                [5.6, 13.2, 1],
            ],
            "red",
        ),

    /** Ghana. */
    gh: new Sketch().rows(["red", "yellow", "green"]).star(12, 12.2, 2.7, "black"),

    /** Guinea-Bissau. */
    gw: new Sketch()
        .rows(["yellow", "green"])
        .rectangle(1.5, 4.5, 7, 15, "red")
        .star(5, 12.1, 2.3, "black"),

    /** Honduras. */
    hn: new Sketch().rows(["cyan", "white", "cyan"]).stars(
        [
            [12, 12, 1],
            [8.8, 10.6, 1],
            [15.2, 10.6, 1],
            [8.8, 13.5, 1],
            [15.2, 13.5, 1],
        ],
        "cyan",
    ),

    /** Japan. */
    jp: new Sketch().field("white").disc(12, 12, 4.5, "crimson"),

    /** Kyrgyzstan. */
    kg: new Sketch()
        .field("red")
        .star(12, 12, 4.6, "yellow", { points: 20, inner: 0.7 })
        .disc(12, 12, 2.7, "red")
        .disc(12, 12, 2.2, "yellow")
        .stroke(
            "M10.2 11.3C11.6 10.9 12.9 11.7 13.6 13.3M13.8 11.3C12.4 10.9 11.1 11.7 10.4 13.3M10.3 12.4C11.4 12 12.6 12.6 13 14M13.7 12.4C12.6 12 11.4 12.6 11 14",
            "red",
            0.35,
        ),

    /** North Korea. */
    kp: new Sketch()
        .rows(["blue", "white", "red", "white", "blue"], [6, 1.3, 12, 1.3, 6])
        .disc(8.3, 12, 3, "white")
        .star(8.3, 12.1, 2.8, "red"),

    /** Laos. */
    la: new Sketch().rows(["red", "navy", "red"], [1, 2, 1]).disc(12, 12, 2.9, "white"),

    /** Saint Lucia. */
    lc: new Sketch()
        .field("sky")
        .fill("M12 6.1L17.2 17.9H6.8Z", "white")
        .fill("M12 8L16.3 17.9H7.7Z", "black")
        .fill("M12 12.6L17.2 17.9H6.8Z", "yellow"),

    /** Lesotho. */
    ls: new Sketch()
        .rows(["navy", "white", "green"], [3, 4, 3])
        .fill("M12 8.9L12.7 10.3L14.8 14.1C13 15 11 15 9.2 14.1L11.3 10.3Z", "black")
        .ring(12, 9.3, 0.6, "black", 0.45),

    /** Libya. */
    ly: new Sketch()
        .rows(["red", "black", "green"], [1, 2, 1])
        .crescent(11.2, 12, 2.3, "white", { inner: 0.84, shift: 0.3 })
        .star(13.6, 12, 1.25, "white", { turn: -90 }),

    /** Morocco. */
    ma: new Sketch().field("red").pentagram(12, 12.35, 3.9, "green", 0.62),

    /** North Macedonia. */
    mk: new Sketch()
        .field("red")
        .fill(
            "M12 12L10.4 4.5L13.6 4.5ZM12 12L10.4 19.5L13.6 19.5ZM12 12L1.5 10.2L1.5 13.8ZM12 12L22.5 10.2L22.5 13.8ZM12 12L1.5 4.5H5ZM12 12L22.5 4.5H19ZM12 12L1.5 19.5H5ZM12 12L22.5 19.5H19Z",
            "yellow",
        )
        .disc(12, 12, 2.9, "red")
        .disc(12, 12, 2.3, "yellow"),

    /** Myanmar (Burma). */
    mm: new Sketch().rows(["yellow", "green", "red"]).star(12, 12.5, 4.7, "white"),

    /** Mauritania. */
    mr: new Sketch()
        .field("green")
        .rectangle(1.5, 4.5, 21, 2.6, "red")
        .rectangle(1.5, 16.9, 21, 2.6, "red")
        .fill("M6.7 9.2A5.35 5.35 0 0 0 17.3 9.2A5.7 5.7 0 0 1 6.7 9.2Z", "yellow")
        .star(12, 10.1, 1.6, "yellow"),

    /** Maldives. */
    mv: new Sketch()
        .field("red")
        .rectangle(5.25, 8.25, 13.5, 7.5, "green")
        .crescent(12.2, 12, 2.6, "white", { inner: 0.93, shift: 0.36 }),

    /** Malawi. */
    mw: new Sketch()
        .rows(["black", "red", "green"])
        .fill("M9.2 9A2.8 2.8 0 0 1 14.8 9Z", "red")
        .stroke(
            "M8.92 8.68L7.82 8.56M9.05 8.04L8.01 7.7M9.32 7.45L8.36 6.9M9.7 6.93L8.88 6.19M10.18 6.49L9.53 5.6M10.74 6.17L10.29 5.16M11.36 5.97L11.13 4.89M12 5.9L12 4.8M12.64 5.97L12.87 4.89M13.26 6.17L13.71 5.16M13.82 6.49L14.47 5.6M14.3 6.93L15.12 6.19M14.68 7.45L15.64 6.9M14.95 8.04L15.99 7.7M15.08 8.68L16.18 8.56",
            "red",
            0.42,
        ),

    /** Niger. */
    ne: new Sketch().rows(["orange", "white", "green"]).disc(12, 12, 1.9, "orange"),

    /** Nauru. */
    nr: new Sketch()
        .field("navy")
        .rectangle(1.5, 11.2, 21, 1.6, "yellow")
        .star(7, 15.9, 2.4, "white", { points: 12, inner: 0.55 }),

    /** Panama. */
    pa: new Sketch()
        .field("white")
        .rectangle(12, 4.5, 10.5, 7.5, "red")
        .rectangle(1.5, 12, 10.5, 7.5, "navy")
        .star(6.75, 8.5, 2.3, "navy")
        .star(17.25, 16, 2.3, "red"),

    /** Pakistan. */
    pk: new Sketch()
        .field("green")
        .rectangle(1.5, 4.5, 5.25, 15, "white")
        .group(
            "rotate(-42 14.6 12)",
            new Sketch().crescent(14.2, 12, 3.9, "white", { inner: 0.9, shift: 0.3 }),
        )
        .star(16.4, 10, 1.6, "white", { turn: 35 }),

    /** Palau. */
    pw: new Sketch().field("azure").disc(11, 12, 4.4, "yellow"),

    /** Rwanda. */
    rw: new Sketch()
        .rows(["cyan", "yellow", "green"], [2, 1, 1])
        .star(18, 8.4, 2.6, "yellow", { points: 16, inner: 0.6 }),

    /** Singapore. */
    sg: new Sketch()
        .rows(["red", "white"])
        .crescent(5.6, 8.3, 2.7, "white", { inner: 0.9, shift: 0.36 })
        .stars(
            [
                [8.6, 6.4, 0.75],
                [7.1, 7.6, 0.75],
                [10.1, 7.6, 0.75],
                [7.7, 9.5, 0.75],
                [9.5, 9.5, 0.75],
            ],
            "white",
        ),

    /** Senegal. */
    sn: new Sketch().columns(["green", "yellow", "red"]).star(12, 12.1, 2.4, "green"),

    /** Somalia. */
    so: new Sketch().field("azure").star(12, 12.3, 3.6, "white"),

    /** Suriname. */
    sr: new Sketch()
        .rows(["green", "white", "crimson", "white", "green"], [2, 1, 4, 1, 2])
        .star(12, 12.2, 2.8, "yellow"),

    /** Syria. */
    sy: new Sketch().rows(["green", "white", "black"]).stars(
        [
            [7, 12.2, 1.9],
            [12, 12.2, 1.9],
            [17, 12.2, 1.9],
        ],
        "red",
    ),

    /** Tunisia. */
    tn: new Sketch()
        .field("red")
        .disc(12, 12, 4.3, "white")
        .crescent(12, 12, 3.1, "red", { shift: 0.3 })
        .star(13.1, 12, 1.7, "red", { turn: -90 }),

    /** Türkiye. */
    tr: new Sketch()
        .field("red")
        .crescent(9.2, 12, 4.1, "white")
        .star(14.4, 12, 2, "white", { turn: -90 }),

    /** Uzbekistan. */
    uz: new Sketch()
        .rows(["azure", "red", "white", "red", "green"], [6, 0.8, 6, 0.8, 6])
        .crescent(4.6, 6.9, 1.6, "white", { inner: 0.86, shift: 0.34 })
        .stars(
            [
                [11.6, 5.7, 0.45],
                [9.9, 5.7, 0.45],
                [8.2, 5.7, 0.45],
                [11.6, 6.9, 0.45],
                [9.9, 6.9, 0.45],
                [8.2, 6.9, 0.45],
                [6.5, 6.9, 0.45],
                [11.6, 8.1, 0.45],
                [9.9, 8.1, 0.45],
                [8.2, 8.1, 0.45],
                [6.5, 8.1, 0.45],
            ],
            "white",
        ),

    /** Saint Vincent & Grenadines. */
    vc: new Sketch()
        .columns(["navy", "yellow", "green"], [1, 2, 1])
        .fill(
            "M9.6 7.6L11.4 10.5L9.6 13.4L7.8 10.5ZM14.4 7.6L16.2 10.5L14.4 13.4L12.6 10.5ZM12 11.6L13.8 14.5L12 17.4L10.2 14.5Z",
            "green",
        ),

    /** Venezuela. */
    ve: new Sketch().rows(["yellow", "navy", "red"]).stars(
        [
            [7.6774, 13.2267, 0.75],
            [8.4762, 11.8432, 0.75],
            [9.7, 10.8163, 0.75],
            [11.2012, 10.2699, 0.75],
            [12.7988, 10.2699, 0.75],
            [14.3, 10.8163, 0.75],
            [15.5238, 11.8432, 0.75],
            [16.3226, 13.2267, 0.75],
        ],
        "white",
    ),

    /** Vietnam. */
    vn: new Sketch().field("red").star(12, 12.4, 4.4, "yellow"),
};
