import { Sketch } from "./sketch.ts";

/** The flags with a field in the upper hoist corner, by code. */
export const CANTONS: Readonly<Record<string, Sketch>> = {
    /** Anguilla. */
    ai: new Sketch().ensign(
        "navy",
        new Sketch().shield(
            "arms",
            "white",
            new Sketch()
                .fill("M-5 2.4H5V6H-5Z", "sky")
                .wheel(
                    0,
                    -1.2,
                    1,
                    3,
                    new Sketch().fill(
                        "M-1.9 -.9C-1.4 -2.8 1 -3.2 2.4 -1.6C1 -1.9 -.4 -1.7 -.9 -.4Z",
                        "orange",
                    ),
                ),
        ),
    ),

    /** Australia. */
    au: new Sketch()
        .field("navy")
        .canton()
        .star(6.75, 15.8, 2.2, "white", { points: 7, inner: 0.5 })
        .star(17.3, 16.9, 1.35, "white", { points: 7, inner: 0.5 })
        .star(14.5, 11.3, 1.35, "white", { points: 7, inner: 0.5 })
        .star(17.3, 7, 1.35, "white", { points: 7, inner: 0.5 })
        .star(20.1, 10.3, 1.35, "white", { points: 7, inner: 0.5 })
        .star(18.7, 13.2, 0.8, "white"),

    /** Bermuda. */
    bm: new Sketch().ensign(
        "red",
        new Sketch().shield(
            "arms",
            "white",
            new Sketch()
                .fill("M-5 2.6H5V6H-5Z", "green")
                .star(0, -2.8, 1.5, "red", { points: 14, inner: 0.82 })
                .curve(
                    [
                        [-1.6, -2],
                        [1.6, -2],
                        [2.4, 0],
                        [2.2, 2.4],
                        [-2.2, 2.4],
                        [-2.4, 0],
                    ],
                    "red",
                )
                .disc(-2.5, -0.9, 0.6, "red")
                .disc(2.5, -0.9, 0.6, "red")
                .disc(-1.9, 3.3, 0.75, "red")
                .disc(1.9, 3.3, 0.75, "red")
                .outlined(
                    "M-1.9 -1.2H1.9V1.4C1.9 2.8 1 3.4 0 3.9C-1 3.4 -1.9 2.8 -1.9 1.4Z",
                    "sky",
                    "yellow",
                    0.4,
                )
                .fill("M-1.2 1.2H1.3L.9 2.3H-.7Z", "brown")
                .stroke("M.1 1.2V-.6", "brown", 0.35),
        ),
    ),

    /** Cook Islands. */
    ck: new Sketch().field("navy").canton().starCircle(17.25, 12, 3.7, 15, 0.85, "white"),

    /** Chile. */
    cl: new Sketch()
        .rows(["white", "red"])
        .rectangle(1.5, 4.5, 7.5, 7.5, "blue")
        .star(5.25, 8.4, 2.4, "white"),

    /** Fiji. */
    fj: new Sketch()
        .field("sky")
        .canton()
        .place(
            17.25,
            12,
            0.76,
            new Sketch().shield(
                "arms",
                "white",
                new Sketch()
                    .fill("M-5 -5H5V-2H-5Z", "red")
                    .taper(
                        [
                            [-1.6, -3.4, 0.5],
                            [0, -3.4, 0.4],
                            [1.8, -3.4, 0.5],
                        ],
                        "yellow",
                    )
                    .disc(-2.1, -3.6, 0.72, "yellow")
                    .strokeRound(
                        "M-1.8 -3.2L-2.9 -2.7M-1.2 -3.2L-1.4 -2.5M1.7 -3.2L1.4 -2.5M2 -3.2L2.7 -2.6M1.9 -3.6C2.8 -3.8 2.6 -4.3 1.4 -4.2",
                        "yellow",
                        0.4,
                    )
                    .stroke("M0 -2V6M-5 1H5", "red", 1.1)
                    .strokeRound(
                        "M-2.9 .1V-.6C-2.9 -1.3 -3.4 -1.3 -3.6 -.9M-2.2 .1V-.8C-2.2 -1.5 -2.7 -1.6 -2.9 -1.4M-1.5 .1V-.6C-1.5 -1.3 -1 -1.3 -.9 -.9M-2.2 -.8C-2.2 -1.5 -1.7 -1.6 -1.5 -1.4",
                        "green",
                        0.4,
                    )
                    .place(2.3, -0.8, 0.25, new Sketch().palm("green", "brown"))
                    .curve(
                        [
                            [1.3, 3.2, 1],
                            [1.5, 2.3],
                            [2.5, 1.9],
                            [2.7, 2.6],
                            [2, 3.3],
                        ],
                        "green",
                    )
                    .strokeRound("M2.3 2L2.9 1.9", "yellow", 0.4)
                    .curve(
                        [
                            [-3.1, 2.3, 1],
                            [-2.6, 2],
                            [-2.2, 2.4],
                            [-1.3, 1.8, 1],
                            [-1.4, 2.7],
                            [-1.2, 3.5, 1],
                            [-2.2, 3.1],
                        ],
                        "silver",
                    ),
            ),
        ),

    /** Falkland Islands. */
    fk: new Sketch().ensign(
        "navy",
        new Sketch().shield(
            "arms",
            "white",
            new Sketch()
                .fill("M-5 -5H5V.3H-5Z", "azure")
                .wave(1.5, "azure", 0.75)
                .wave(3.3, "azure", 0.75)
                .curve(
                    [
                        [-3.1, 0.2, 1],
                        [-1.8, -0.6],
                        [0.3, -0.8],
                        [2.2, -0.6],
                        [3.2, 0.2, 1],
                        [0, 0.5],
                    ],
                    "green",
                )
                .stroke("M-1.1 -1.8V-.5M-.4 -1.8V-.5M1.2 -1.8V-.5M1.9 -1.8V-.5", "black", 0.26)
                .disc(-1.1, -2.7, 0.8, "white")
                .disc(-0.2, -3.2, 0.85, "white")
                .disc(0.9, -3.2, 0.85, "white")
                .disc(1.8, -2.7, 0.85, "white")
                .disc(1.2, -2.2, 0.8, "white")
                .disc(0.2, -2.1, 0.8, "white")
                .disc(-0.7, -2.2, 0.75, "white")
                .outlined(
                    "M-1.6 -2.95C-1.51 -2.82 -1.46 -2.45 -1.55 -2.25C-1.64 -2.05 -1.97 -1.88 -2.15 -1.75C-2.33 -1.62 -2.52 -1.45 -2.65 -1.45C-2.78 -1.45 -2.96 -1.58 -2.95 -1.75C-2.94 -1.92 -2.74 -2.24 -2.6 -2.45C-2.46 -2.66 -2.27 -2.92 -2.1 -3C-1.93 -3.08 -1.69 -3.07 -1.6 -2.95Z",
                    "white",
                    "black",
                    0.18,
                )
                .strokeRound("M-1.75 -3L-1.2 -2.75", "black", 0.34)
                .disc(-2.2, -2.35, 0.13, "black")
                .stroke("M0 .6V3.4", "brown", 0.3)
                .fill("M-1.3 1H1.3Q1.7 1.8 1.3 2.6H-1.3Q-.9 1.8 -1.3 1Z", "yellow")
                .fill("M-2.3 2.8Q-1.5 3.3 0 3.3Q1.5 3.3 2.3 2.8L1.6 4.2Q0 4.7 -1.6 4.2Z", "brown"),
        ),
    ),

    /** South Georgia and the South Sandwich Islands. */
    gs: new Sketch()
        .field("navy")
        .canton()
        .place(
            17.2,
            12.1,
            0.0225,
            new Sketch()
                .strokeRound("M108 362Q192 322 276 362", "yellow", 30)
                .strokeRound("M96 374L82 356M288 374L302 356", "red", 18)
                .taper(
                    [
                        [84, 330, 16],
                        [92, 280, 28],
                        [112, 230, 17],
                        [116, 186, 14],
                    ],
                    "silver",
                )
                .strokeRound("M90 328L138 332", "silver", 18)
                .taper(
                    [
                        [288, 334, 14],
                        [286, 270, 24],
                        [274, 216, 17],
                        [270, 186, 13],
                    ],
                    "black",
                )
                .taper(
                    [
                        [272, 322, 8],
                        [268, 270, 13],
                        [262, 220, 6],
                    ],
                    "white",
                )
                .strokeRound("M262 180L246 184", "orange", 7)
                .strokeRound("M282 176L296 170", "yellow", 6)
                .strokeRound(
                    "M168 162C146 178 132 150 112 152M216 162C238 178 252 150 272 152",
                    "white",
                    13,
                )
                .curve(
                    [
                        [170, 152],
                        [192, 142],
                        [214, 152],
                        [218, 200],
                        [166, 200],
                    ],
                    "silver",
                )
                .curve(
                    [
                        [160, 76],
                        [174, 84],
                        [214, 82],
                        [220, 98],
                        [216, 136, 1],
                        [206, 136, 1],
                        [202, 108],
                        [182, 108],
                        [180, 136, 1],
                        [170, 136, 1],
                        [168, 100],
                        [150, 84],
                    ],
                    "brown",
                )
                .strokeRound(
                    "M160 78C146 66 140 52 142 34M144 58L130 50M164 76C176 66 182 52 180 34M178 58L192 50",
                    "gold",
                    7,
                )
                .group(
                    "translate(192 256)scale(12.4)",
                    new Sketch().shield(
                        "arms",
                        "white",
                        new Sketch()
                            .stroke("M-6 -4L4 6M-6 -1L1 6M-4 -5L6 5M-1 -5L6 2", "blue", 0.9)
                            .fill("M-3.4 -5H3.4L0 5.4Z", "green")
                            .place(0.1, -1.2, 0.52, new Sketch().standingLion("yellow")),
                    ),
                ),
            [192, 215],
        ),

    /** Chagos Archipelago. */
    io: new Sketch()
        .field("white")
        .wave(5.6, "navy", 1.25, { from: 0.5, count: 8, length: 3 })
        .wave(8, "navy", 1.25, { from: 0.5, count: 8, length: 3 })
        .wave(10.4, "navy", 1.25, { from: 0.5, count: 8, length: 3 })
        .wave(12.8, "navy", 1.25, { from: 0.5, count: 8, length: 3 })
        .wave(15.2, "navy", 1.25, { from: 0.5, count: 8, length: 3 })
        .wave(17.6, "navy", 1.25, { from: 0.5, count: 8, length: 3 })
        .canton()
        .place(17.6, 11.6, 0.95, new Sketch().palm("green", "brown"))
        .place(17.8, 13.4, 0.36, new Sketch().crown("yellow")),

    /** Cayman Islands. */
    ky: new Sketch().ensign(
        "navy",
        new Sketch().shield(
            "arms",
            "white",
            new Sketch()
                .wave(-0.2, "azure", 1.1)
                .wave(2.2, "azure", 1.1)
                .fill("M-5 -5H5V-2H-5Z", "red")
                .taper(
                    [
                        [-1.6, -3.4, 0.5],
                        [0, -3.4, 0.4],
                        [1.8, -3.4, 0.5],
                    ],
                    "yellow",
                )
                .disc(-2.1, -3.6, 0.72, "yellow")
                .strokeRound(
                    "M-1.8 -3.2L-2.9 -2.7M-1.2 -3.2L-1.4 -2.5M1.7 -3.2L1.4 -2.5M2 -3.2L2.7 -2.6M1.9 -3.6C2.8 -3.8 2.6 -4.3 1.4 -4.2",
                    "yellow",
                    0.4,
                )
                .stars(
                    [
                        [-1.9, 0.6, 1.1],
                        [1.9, 0.6, 1.1],
                        [0, 3, 1.1],
                    ],
                    "green",
                ),
        ),
    ),

    /** Liberia. */
    lr: new Sketch()
        .rows(["red", "white", "red", "white", "red", "white", "red"])
        .rectangle(1.5, 4.5, 7, 6.4686, "navy")
        .star(5, 7.8, 2.3, "white"),

    /** Montserrat. */
    ms: new Sketch().ensign(
        "navy",
        new Sketch().shield(
            "arms",
            "sky",
            new Sketch()
                .fill("M-5 2.8H5V6H-5Z", "brown")
                .place(
                    0.4,
                    0.2,
                    1,
                    new Sketch()
                        .disc(0, -2.7, 0.8, "brown")
                        .fill("M-.9 -1.8H.9L1.7 3.6H-1.7Z", "green"),
                )
                .stroke("M-1.7 -3.8V3M-3 -2.4H-.4", "black", 0.8)
                .stroke("M1.9 -.6V2.6L.8 2.8", "yellow", 0.8),
        ),
    ),

    /** Malaysia. */
    my: new Sketch()
        .rows(["red", "white", "red", "white", "red", "white", "red", "white"])
        .rectangle(1.5, 4.5, 11, 7.5, "navy")
        .crescent(5, 8.25, 2.7, "yellow", { inner: 0.84, shift: 0.36 })
        .star(8.6, 8.25, 2, "yellow", { points: 14, inner: 0.55 }),

    /** Niue. */
    nu: new Sketch()
        .field("yellow")
        .canton()
        .disc(6.75, 8.25, 1.35, "blue")
        .stars(
            [
                [6.75, 8.25, 1.15],
                [6.75, 5.6, 0.7],
                [6.75, 11, 0.7],
                [3.6, 8.25, 0.7],
                [9.9, 8.25, 0.7],
            ],
            "yellow",
        ),

    /** New Zealand. */
    nz: new Sketch()
        .field("navy")
        .canton()
        .stars(
            [
                [17.25, 7.1, 1.7],
                [14.5, 11, 1.6],
                [19.9, 10.2, 1.4],
                [17.25, 16.4, 1.9],
            ],
            "white",
        )
        .stars(
            [
                [17.25, 7.1, 1.05],
                [14.5, 11, 1],
                [19.9, 10.2, 0.85],
                [17.25, 16.4, 1.2],
            ],
            "red",
        ),

    /** Pitcairn Islands. */
    pn: new Sketch().ensign(
        "navy",
        new Sketch().shield(
            "arms",
            "green",
            new Sketch()
                .stroke("M-5 5L0 -4L5 5", "yellow", 1)
                .fill("M0 -3L4.5 6H-4.5Z", "azure")
                .stroke("M0 -.4V3.6M-1.7 1.8C-1.7 4 1.7 4 1.7 1.8M-.9 .7H.9", "yellow", 0.7),
            "yellow",
        ),
    ),

    /** Saint Helena. */
    sh: new Sketch().ensign(
        "navy",
        new Sketch().shield(
            "arms",
            "azure",
            new Sketch()
                .fill("M-5 -5H5V-1.8H-5Z", "yellow")
                .curve(
                    [
                        [-2, -3.7, 1],
                        [-1.3, -4.2],
                        [-0.7, -3.7],
                        [0.7, -3.6],
                        [2, -2.9, 1],
                        [0.6, -2.7],
                        [-0.7, -3],
                    ],
                    "black",
                )
                .stroke("M-.1 -2.9V-2M.5 -2.9V-2", "black", 0.25)
                .place(
                    0,
                    0.9,
                    1,
                    new Sketch()
                        .fill("M-2.4 .6H2.4L1.6 2H-1.6Z", "brown")
                        .fill("M-.1 -2.4V.2H-2.2ZM.4 -2V.2H2.1Z", "white"),
                )
                .wave(3.8, "white", 0.8),
        ),
    ),

    /** Turks & Caicos Islands. */
    tc: new Sketch().ensign(
        "navy",
        new Sketch().shield(
            "arms",
            "yellow",
            new Sketch()
                .curve(
                    [
                        [-3.4, -3.4],
                        [-2, -4.2],
                        [-0.7, -3],
                        [-1.2, -1.4],
                        [-2.8, -0.2, 1],
                        [-3, -1.8],
                    ],
                    "red",
                )
                .strokeRound("M-3 -2.7L-1.4 -3.2M-2.8 -1.7L-1.4 -2.2", "yellow", 0.3)
                .place(
                    2,
                    -1.9,
                    0.92,
                    new Sketch()
                        .taper(
                            [
                                [0, -1.3, 0.35],
                                [0, -0.6, 0.55],
                                [0, 0.6, 0.38],
                                [0, 1.4, 0.26],
                            ],
                            "brown",
                        )
                        .strokeBoth(
                            "M.4 -.7H1.2M.4 -.2H1.2M.4 .3H1.1M.3 -1.1L.9 -1.5",
                            "brown",
                            0.22,
                        )
                        .strokeBoth("M1 -1.6V-2.3", "brown", 0.62)
                        .fill("M0 1.1L.8 2.1H-.8Z", "brown"),
                )
                .curve(
                    [
                        [0, 0.4],
                        [1.3, 1.2],
                        [1.6, 3.8],
                        [-1.6, 3.8],
                        [-1.3, 1.2],
                    ],
                    "green",
                )
                .strokeRound("M-.5 1.4V3.6M.5 1.4V3.6", "yellow", 0.25)
                .curve(
                    [
                        [0, -0.7],
                        [0.8, 0],
                        [0.7, 0.9],
                        [-0.7, 0.9],
                        [-0.8, 0],
                    ],
                    "red",
                ),
        ),
    ),

    /** French Southern Territories. */
    tf: new Sketch()
        .field("blue")
        .rectangle(1.5, 4.5, 10.4, 7.6, "white")
        .rectangle(1.5, 4.5, 3.4, 7.2, "blue")
        .rectangle(8.1, 4.5, 3.4, 7.2, "red")
        .place(
            17.6,
            14,
            0.46,
            new Sketch()
                .stroke("M-2.6 -4.7H2.6", "white", 1.4)
                .fill("M-.8 -4.6H.8V-2.9H2.2V-1.7H.8V1.6L0 4.6L-.8 1.6Z", "white")
                .fill(
                    "M-3.4 -2.4H-2L-.9 2.4H-2.2L-2.4 1.5H-3.3L-3.7 2.4H-5.1ZM3.4 -2.4H2.6L.9 2.4H2.2L2.5 1.5H3.4L3.7 2.4H5.1Z",
                    "white",
                )
                .fill("M-2.9 .5L-2.7 -.8L-2.4 .5ZM2.6 .5L3 -.8L3.2 .5Z", "blue"),
        )
        .stars(
            [
                [14.9, 12.2, 0.6],
                [20.3, 12.2, 0.6],
                [15.7, 16.3, 0.6],
                [19.5, 16.3, 0.6],
                [17.6, 17.7, 0.6],
            ],
            "white",
        ),

    /** Togo. */
    tg: new Sketch()
        .rows(["green", "yellow", "green", "yellow", "green"])
        .rectangle(1.5, 4.5, 9, 9, "red")
        .star(6, 9.2, 3, "white"),

    /** Tuvalu. */
    tv: new Sketch()
        .field("azure")
        .canton()
        .stars(
            [
                [20.9, 7, 1.2],
                [20.9, 11.5, 1.2],
                [18.6, 9.4, 1.2],
                [18.6, 13.2, 1.2],
                [16.3, 12, 1.2],
                [16.3, 15.6, 1.2],
                [13.9, 14.6, 1.2],
                [18.6, 17.2, 1.2],
                [13.9, 17.8, 1.2],
            ],
            "yellow",
        ),

    /** Taiwan. */
    tw: new Sketch()
        .field("red")
        .rectangle(1.5, 4.5, 10.5, 7.5, "navy")
        .star(6.75, 8.25, 2.9, "white", { points: 12, inner: 0.6 })
        .ring(6.75, 8.25, 1.75, "blue", 0.35),

    /** United States. */
    us: new Sketch()
        .rows(["crimson", "white", "crimson", "white", "crimson", "white", "crimson"])
        .rectangle(1.5, 4.5, 9.5, 8.6114, "navy")
        .stars(
            [
                [3.2, 6.2, 1.05],
                [6.25, 6.2, 1.05],
                [9.3, 6.2, 1.05],
                [4.7, 8.85, 1.05],
                [7.8, 8.85, 1.05],
                [3.2, 11.5, 1.05],
                [6.25, 11.5, 1.05],
                [9.3, 11.5, 1.05],
            ],
            "white",
        ),

    /** Uruguay. */
    uy: new Sketch()
        .rows(["white", "blue", "white", "blue", "white", "blue", "white", "blue", "white"])
        .rectangle(1.5, 4.5, 8.33, 8.2, "white")
        .star(5.67, 8.67, 3.1, "yellow", { points: 16, inner: 0.6 }),

    /** British Virgin Islands. */
    vg: new Sketch().ensign(
        "navy",
        new Sketch()
            .shield(
                "arms",
                "green",
                new Sketch()
                    .place(
                        0,
                        0.2,
                        1,
                        new Sketch()
                            .disc(0, -2.7, 0.8, "brown")
                            .fill("M-.9 -1.8H.9L1.7 3.6H-1.7Z", "white"),
                    )
                    .fill(
                        "M-3.4 -3h1.4l-.4 .9h-.6ZM-3.4 -1h1.4l-.4 .9h-.6ZM-3.4 1h1.4l-.4 .9h-.6ZM2 -3h1.4l-.4 .9h-.6ZM2 -1h1.4l-.4 .9h-.6ZM2 1h1.4l-.4 .9h-.6Z",
                        "yellow",
                    ),
            )
            .stroke("M-4.4 5.4C-2 7.4 2 7.4 4.4 5.4", "yellow", 1.3),
    ),

    /** Samoa. */
    ws: new Sketch()
        .field("red")
        .rectangle(1.5, 4.5, 10.5, 7.5, "navy")
        .stars(
            [
                [6.75, 5.9, 0.95],
                [4.4, 7.9, 0.95],
                [9, 7.5, 0.95],
                [6.75, 10.7, 1.15],
                [7.8, 9.1, 0.6],
            ],
            "white",
        ),
};
