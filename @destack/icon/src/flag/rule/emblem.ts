import { Sketch } from "./sketch.ts";

/** The flags with arms or another emblem, by code. */
export const EMBLEMS: Readonly<Record<string, Sketch>> = {
    /** Andorra. */
    ad: new Sketch()
        .columns(["blue", "yellow", "red"])
        .place(
            12,
            12,
            0.62,
            new Sketch().shield(
                "arms",
                "red",
                new Sketch()
                    .fill("M0 -5H5V.4H0Z", "yellow")
                    .fill("M-5 .4H0V6H-5Z", "yellow")
                    .stroke("M1.2 -5V.4M2.6 -5V.4M-1.2 .4V6M-2.6 .4V6", "red", 0.7)
                    .fill("M1 2.2H3.2V3H1Z", "yellow"),
                "brown",
            ),
        ),

    /** Afghanistan. */
    af: new Sketch()
        .columns(["black", "red", "green"])
        .place(
            12,
            12.2,
            0.92,
            new Sketch()
                .wreath(4, "white", 1.1, 0.8)
                .fill("M-1.9 -.6C-1.9 -2.6 1.9 -2.6 1.9 -.6V2.4H-1.9Z", "white")
                .fill("M-.8 2.5V.7C-.8 -.5 .8 -.5 .8 .7V2.5Z", "red")
                .stroke("M0 -1.8V-2.9M-2.6 2.6H2.6", "white", 0.5)
                .strokeBoth("M2.5 2.4V-1.4", "white", 0.35)
                .strokeBoth("M2.5 -1.2L1.9 -.6", "white", 0.5),
        ),

    /** Albania. */
    al: new Sketch().field("red").place(12, 12, 0.6, new Sketch().doubleEagle("black")),

    /** Angola. */
    ao: new Sketch()
        .rows(["red", "black"])
        .place(
            12,
            12,
            1,
            new Sketch()
                .stroke("M.6 -4A4 4 0 1 1 -2.4 3.2", "yellow", 1)
                .stroke("M.5 -4.4A4.4 4.4 0 1 1 -2.6 3.6", "yellow", 0.9, "1 1.1")
                .stroke("M-2.4 -.6C-1 1.4 .8 2.6 3.6 3.6", "yellow", 1),
        )
        .star(11, 10, 1.5, "yellow"),

    /** Barbados. */
    bb: new Sketch()
        .columns(["navy", "yellow", "navy"])
        .place(
            12,
            12,
            0.0165,
            new Sketch().mirrored(
                0,
                new Sketch().fill(
                    "M-1 96H0C18 142 36 180 60 207Q40 200 22 200V366Q50 367 72 373C78 318 90 264 103 222Q100 205 90 207C110 180 150 160 190 157C145 240 105 320 103 418Q60 408 22 408V524H-1Z",
                    "black",
                ),
            ),
            [0, 310],
        ),

    /** Bolivia. */
    bo: new Sketch().rows(["red", "yellow", "green"]).place(
        12,
        12,
        0.27,
        new Sketch()
            .strokeBoth("M2 5.6C4 2 6 -1 7.6 -5M3 6.4C5.4 3.4 7.4 1 9 -2.2", "red", 1.9)
            .strokeBoth("M2.6 7.4C5 6 7.2 4 8.8 1.4", "green", 1.1)
            .ellipse(0, 1.4, 4.4, 5.4, "sky", { color: "blue", width: 1.1 })
            .clip(
                "seal",
                "M-3.9 1.4A3.9 4.9 0 1 0 3.9 1.4A3.9 4.9 0 1 0 -3.9 1.4Z",
                new Sketch().curve(
                    [
                        [-6, 3],
                        [-2, 1.4],
                        [0, -0.8],
                        [2, 1.4],
                        [6, 3],
                        [6, 8],
                        [-6, 8],
                    ],
                    "green",
                ),
            )
            .curve(
                [
                    [-5.6, -9.2, 1],
                    [-3, -8.8],
                    [-0.9, -7, 1],
                    [-1.1, -8.2],
                    [-0.2, -8.7],
                    [0.7, -8.2],
                    [0.9, -7, 1],
                    [3, -8.8],
                    [5.6, -9.2, 1],
                    [4.4, -6.8],
                    [1.6, -5.4],
                    [0.9, -4, 1],
                    [-0.9, -4, 1],
                    [-1.6, -5.4],
                    [-4.4, -6.8],
                ],
                "black",
            ),
    ),

    /** Belize. */
    bz: new Sketch()
        .field("navy")
        .rectangle(1.5, 4.5, 21, 1.7, "red")
        .rectangle(1.5, 17.8, 21, 1.7, "red")
        .disc(12, 12, 4.7, "white")
        .place(12, 12, 0.92, new Sketch().ring(0, 0, 4.2, "green", 0.8, "1 .5"))
        .place(
            12,
            12.3,
            0.44,
            new Sketch()
                .shield(
                    "arms",
                    "sky",
                    new Sketch()
                        .fill("M-5 -5H0V.6H-5Z", "white")
                        .fill("M0 -5H5V.6H0Z", "yellow")
                        .fill("M-2.6 2.6H2.6L1.8 4H-1.8Z", "brown"),
                    null,
                )
                .stroke("M-5.4 4.6V-1M5.4 4.6V-1", "brown", 1.4)
                .fill("M-3 -5.2C-2 -7.4 2 -7.4 3 -5.2Z", "green"),
        ),

    /** Canada. */
    ca: new Sketch()
        .columns(["red", "white", "red"], [1, 2, 1])
        .place(
            12,
            12,
            0.5,
            new Sketch().fill(
                "M12 2.5 13.5 6.5 15.5 5.5 15 9.5 18.5 7.5 18 10 21 10.5 18.5 13.5 19.5 15 14.5 15 13 16.5 12 15 11 16.5 9.5 15 4.5 15 5.5 13.5 3 10.5 6 10 5.5 7.5 9 9.5 8.5 5.5 10.5 6.5Z",
                "red",
            ),
            [12, 11.5],
        )
        .stroke("M12 13V16.4", "red", 0.7),

    /** Cyprus. */
    cy: new Sketch()
        .field("white")
        .curve(
            [
                [6.7, 11.2, 1],
                [8.2, 10.6],
                [9.8, 10.2],
                [10.4, 8.9],
                [12.6, 9],
                [15, 8],
                [18.6, 6.3, 1],
                [16.6, 8.5],
                [15.6, 9.6],
                [16.2, 10.9, 1],
                [14.6, 11],
                [13, 12],
                [11.6, 12.7],
                [10.8, 13.7, 1],
                [9.9, 13],
                [8.4, 13.4],
                [7.2, 12.5],
            ],
            "gold",
        )
        .place(
            12,
            15.6,
            0.5,
            new Sketch()
                .strokeBoth("M.8 3.4C4 3 6.6 1.4 8.2 -1.6", "green", 0.45)
                .strokeBoth(
                    "M2.2 2.4L1.4 1.7M3.8 1.9L3.1 .9M5.3 1L4.8 -.1M6.7 -.2L6.4 -1.4M3.2 3.9L2.2 4M5 3.3L4.1 3.4M6.7 2.2L5.8 2.4M8 .7L7.2 1.1",
                    "green",
                    0.95,
                ),
        ),

    /** Ecuador. */
    ec: new Sketch().rows(["yellow", "blue", "red"], [2, 1, 1]).place(
        12,
        12.3,
        0.62,
        new Sketch()
            .stroke("M-3.6 -1C-4.4 1.4 -3 4 0 5C3 4 4.4 1.4 3.6 -1", "yellow", 1.4)
            .ellipse(0, 0.6, 2.6, 3.5, "sky", { color: "brown", width: 0.6 })
            .fill("M-2.4 1.6L.2 -1L2.4 1.6C2 3.6 -2 3.6 -2.4 1.6Z", "green")
            .place(
                0,
                1.9,
                0.95,
                new Sketch().curve(
                    [
                        [-6, -9.4, 1],
                        [-3, -8.8],
                        [-0.9, -7, 1],
                        [-1.1, -8.2],
                        [-0.2, -8.7],
                        [0.7, -8.2],
                        [0.9, -7, 1],
                        [3, -8.8],
                        [6, -9.4, 1],
                        [4.6, -6.8],
                        [1.6, -5.4],
                        [0.9, -4, 1],
                        [-0.9, -4, 1],
                        [-1.6, -5.4],
                        [-4.6, -6.8],
                    ],
                    "black",
                ),
            ),
    ),

    /** Egypt. */
    eg: new Sketch()
        .rows(["red", "white", "black"])
        .place(
            12,
            11.75,
            0.23,
            new Sketch()
                .eagle("gold", "white")
                .fill("M-2.1 -3.4H2.1V1C2.1 2.6 1 3.6 0 4.2C-1 3.6 -2.1 2.6 -2.1 1Z", "white")
                .strokeRound("M-4.6 9.6Q0 11 4.6 9.6", "gold", 1.2),
        ),

    /** Spain. */
    es: new Sketch().rows(["crimson", "yellow", "crimson"], [1, 2, 1]).place(
        7.8,
        12.75,
        0.42,
        new Sketch()
            .shield(
                "arms",
                "crimson",
                new Sketch()
                    .fill("M0 -5H5V.2H0Z", "white")
                    .fill("M-5 .2H0V6H-5Z", "yellow")
                    .stroke("M-3 .2V6M-1.4 .2V6", "crimson", 0.7)
                    .disc(2, -2.3, 1.2, "maroon")
                    .fill("M-3.2 -.8V-3.4H-2.4V-2.6H-1.8V-3.4H-1V-.8Z", "yellow"),
                null,
            )
            .place(0, -6.6, 0.62, new Sketch().crown("crimson"))
            .stroke("M-5.9 5V-3.4M5.9 5V-3.4", "white", 1.3)
            .stroke("M-7 5H-4.8M4.8 5H7M-7 -3.6H-4.8M4.8 -3.6H7", "crimson", 0.9),
    ),

    /** Guatemala. */
    gt: new Sketch().columns(["azure", "white", "azure"]).place(
        12,
        12,
        0.6,
        new Sketch()
            .wreath(4.5, "green", 1.5, 0.78)
            .stroke("M-2.6 2.8L2.6 -1.6M2.6 2.8L-2.6 -1.6", "brown", 0.7)
            .fill("M-2 -1.4H1.8V1.6H-2Z", "yellow")
            .taper(
                [
                    [-0.6, -3.4, 0.6],
                    [0.2, -2.4, 0.75],
                    [1.2, -1, 0.5],
                    [1.9, 1, 0.35],
                    [2.2, 3, 0.15],
                ],
                "green",
            )
            .disc(0.1, -2, 0.4, "red"),
    ),

    /** Croatia. */
    hr: new Sketch()
        .rows(["red", "white", "navy"])
        .place(
            12,
            12.2,
            0.78,
            new Sketch()
                .shield(
                    "arms",
                    "white",
                    new Sketch()
                        .rectangle(-4, -4.6, 1.6, 2, "red")
                        .rectangle(-0.8, -4.6, 1.6, 2, "red")
                        .rectangle(2.4, -4.6, 1.6, 2, "red")
                        .rectangle(-2.4, -2.6, 1.6, 2, "red")
                        .rectangle(0.8, -2.6, 1.6, 2, "red")
                        .rectangle(-4, -0.6, 1.6, 2, "red")
                        .rectangle(-0.8, -0.6, 1.6, 2, "red")
                        .rectangle(2.4, -0.6, 1.6, 2, "red")
                        .rectangle(-2.4, 1.4, 1.6, 2, "red")
                        .rectangle(0.8, 1.4, 1.6, 2, "red")
                        .rectangle(-4, 3.4, 1.6, 2, "red")
                        .rectangle(-0.8, 3.4, 1.6, 2, "red")
                        .rectangle(2.4, 3.4, 1.6, 2, "red"),
                    "red",
                )
                .fill(
                    "M-4.2 -5L-4.8 -7.2L-2.9 -6.4L-1.6 -8L0 -6.8L1.6 -8L2.9 -6.4L4.8 -7.2L4.2 -5Z",
                    "azure",
                ),
        ),

    /** Haiti. */
    ht: new Sketch()
        .rows(["blue", "red"])
        .rectangle(8.6, 8.8, 6.8, 6.4, "white")
        .place(
            12,
            12.2,
            0.56,
            new Sketch()
                .stroke("M-4.2 2L-1.6 -1.6M4.2 2L1.6 -1.6M-3 2.4L-1 -1.4M3 2.4L1 -1.4", "red", 0.9)
                .stroke("M-4.6 .8L-2 -2M4.6 .8L2 -2", "blue", 0.9)
                .place(0, 0, 0.72, new Sketch().palm("green", "brown"))
                .fill("M-5 4.6C-3 2.8 3 2.8 5 4.6Z", "green"),
        ),

    /** Israel. */
    il: new Sketch()
        .field("white")
        .rectangle(1.5, 6, 21, 2.1, "blue")
        .rectangle(1.5, 15.9, 21, 2.1, "blue")
        .stroke("M12 9.1L14.5 13.45H9.5ZM12 14.9L9.5 10.55H14.5Z", "blue", 0.7),

    /** India. */
    in: new Sketch()
        .rows(["orange", "white", "green"])
        .ring(12, 12, 1.9, "navy", 0.6)
        .rays(12, 12, 0, 1.9, 12, "navy", 0.25),

    /** Kenya. */
    ke: new Sketch()
        .rows(["black", "white", "crimson", "white", "green"], [6, 1, 6, 1, 6])
        .stroke("M9.3 16.6L14.7 7.4M14.7 16.6L9.3 7.4", "white", 0.6)
        .fill("M8.9 8.6L9 6.4L10.2 8ZM15.1 8.6L15 6.4L13.8 8Z", "white")
        .ellipse(12, 12, 2.4, 4.8, "red")
        .fill(
            "M10.1 9A2.4 4.8 0 0 0 10.1 15C10.9 13.4 10.9 10.6 10.1 9ZM13.9 9A2.4 4.8 0 0 1 13.9 15C13.1 13.4 13.1 10.6 13.9 9Z",
            "black",
        )
        .ellipse(12, 12, 0.6, 0.8, "white")
        .fill(
            "M12 7.6C12.5 8.8 12.5 9.8 12 10.8C11.5 9.8 11.5 8.8 12 7.6ZM12 16.4C12.5 15.2 12.5 14.2 12 13.2C11.5 14.2 11.5 15.2 12 16.4Z",
            "white",
        ),

    /** Cambodia. */
    kh: new Sketch()
        .rows(["blue", "red", "blue"], [1, 2, 1])
        .fill(
            "M7.6 15.2V14H8.4V12.6H8.8L9 11.2L9.4 10.2L9.8 11.2L10 12.6H11L11.2 10.6L12 8.6L12.8 10.6L13 12.6H14L14.2 11.2L14.6 10.2L15 11.2L15.2 12.6H15.6V14H16.4V15.2Z",
            "white",
        )
        .stroke("M8.8 13.9H15.2", "red", 0.35)
        .fill("M11.6 14.9V13.6H12.4V14.9Z", "red"),

    /** Kiribati. */
    ki: new Sketch()
        .field("red")
        .star(12, 11.8, 4, "yellow", { points: 18, inner: 0.62 })
        .rectangle(1.5, 12, 21, 7.5, "white")
        .wave(13.4, "navy", 1.35, { from: 0, count: 8, length: 3 })
        .wave(15.9, "navy", 1.35, { from: 0, count: 8, length: 3 })
        .wave(18.4, "navy", 1.35, { from: 0, count: 8, length: 3 })
        .fill(
            "M7.6 6.6C9 5.4 10.6 5.6 11.8 6.3C13.2 5 15 4.9 16.4 5.4C15.2 5.9 14 6.4 13 7.3L14 7.9L12.4 7.8C11.2 8.2 10.4 7.4 10.4 7C9.6 6.4 8.6 6.4 7.6 6.6Z",
            "yellow",
        ),

    /** South Korea. */
    kr: new Sketch()
        .field("white")
        .group(
            "rotate(33.7 12 12)",
            new Sketch()
                .fill("M8.25 12A3.75 3.75 0 0 0 15.75 12Z", "blue")
                .disc(13.875, 12, 1.875, "blue")
                .fill(
                    "M8.25 12A3.75 3.75 0 0 1 15.75 12A1.875 1.875 0 0 0 12 12A1.875 1.875 0 0 1 8.25 12Z",
                    "red",
                ),
        )
        .trigram(5.7, 7.8, -56.3, [true, true, true])
        .trigram(18.3, 7.8, 56.3, [false, true, false])
        .trigram(5.7, 16.2, 56.3, [true, false, true])
        .trigram(18.3, 16.2, -56.3, [false, false, false]),

    /** Kazakhstan. */
    kz: new Sketch()
        .field("cyan")
        .fill(
            "M3.8 5.4L4.5 6.3L3.8 7.2L3.1 6.3ZM3.8 7.3L4.5 8.2L3.8 9.1L3.1 8.2ZM3.8 9.2L4.5 10.1L3.8 11L3.1 10.1ZM3.8 11.1L4.5 12L3.8 12.9L3.1 12ZM3.8 13L4.5 13.9L3.8 14.8L3.1 13.9ZM3.8 14.9L4.5 15.8L3.8 16.7L3.1 15.8ZM3.8 16.8L4.5 17.7L3.8 18.6L3.1 17.7Z",
            "yellow",
        )
        .place(
            12.4,
            12,
            0.024,
            new Sketch()
                .disc(220, 170, 80, "yellow")
                .rays(220, 170, 98, 128, 24, "yellow", 13)
                .mirrored(
                    220,
                    new Sketch()
                        .taper(
                            [
                                [-166, 180, 3],
                                [-160, 222, 10],
                                [-132, 264, 15],
                                [-90, 298, 15],
                                [-44, 318, 11],
                                [0, 326, 8],
                            ],
                            "yellow",
                        )
                        .strokeRound(
                            "M-150 244L-186 226M-130 274L-172 268M-104 300L-146 308",
                            "yellow",
                            13,
                        ),
                )
                .curve(
                    [
                        [168, 362, 1],
                        [184, 346],
                        [206, 340],
                        [212, 318],
                        [230, 318],
                        [236, 342],
                        [272, 350],
                        [326, 348, 1],
                        [300, 368],
                        [250, 382],
                        [210, 380],
                        [196, 362],
                    ],
                    "yellow",
                ),
            [220, 215],
        ),

    /** Lebanon. */
    lb: new Sketch().rows(["red", "white", "red"], [1, 2, 1]).place(
        12,
        12.05,
        0.88,
        new Sketch().mirroredCurve(
            [
                [0, -4.2, 1],
                [1.3, -3.1],
                [0.7, -2.7, 1],
                [2.7, -1.9],
                [2.6, -1.4],
                [1.4, -1.2, 1],
                [3.9, -0.2],
                [3.8, 0.4],
                [1.8, 0.4, 1],
                [4.9, 1.5],
                [4.8, 2.2],
                [2.6, 2.2],
                [0.6, 2.3, 1],
                [0.9, 4, 1],
                [0, 3.8],
            ],
            "green",
        ),
    ),

    /** Liechtenstein. */
    li: new Sketch()
        .rows(["navy", "red"])
        .place(
            6.6,
            8.6,
            0.52,
            new Sketch()
                .fill(
                    "M-4 3.2V.4C-6 -2 -3.4 -3.6 -1.8 -2.2C-1.2 -4 1.2 -4 1.8 -2.2C3.4 -3.6 6 -2 4 .4V3.2Z",
                    "yellow",
                )
                .stroke("M0 -3V-5.4M-1 -4.5H1", "yellow", 0.9)
                .stroke("M-3.4 1.4H3.4", "brown", 0.7),
        ),

    /** Sri Lanka. */
    lk: new Sketch()
        .field("yellow")
        .rectangle(2.7, 5.9, 2.7, 12.2, "teal")
        .rectangle(5.4, 5.9, 2.7, 12.2, "orange")
        .rectangle(9.2, 5.9, 12.1, 12.2, "maroon")
        .place(
            15.25,
            12.1,
            0.0268,
            new Sketch()
                .curve(
                    [
                        [66, 142, 1],
                        [78, 112],
                        [108, 100],
                        [140, 103],
                        [170, 94],
                        [204, 98, 1],
                        [198, 150],
                        [214, 190],
                        [270, 188],
                        [322, 192],
                        [348, 228],
                        [338, 286],
                        [346, 352, 1],
                        [288, 352, 1],
                        [290, 322],
                        [276, 306, 1],
                        [270, 352, 1],
                        [226, 352, 1],
                        [246, 330],
                        [244, 296],
                        [222, 270],
                        [190, 264],
                        [166, 286],
                        [158, 318],
                        [160, 352, 1],
                        [92, 352, 1],
                        [98, 332],
                        [116, 322],
                        [112, 284],
                        [86, 266],
                        [76, 226],
                        [92, 194],
                        [108, 178],
                        [74, 172, 1],
                        [106, 156],
                    ],
                    "yellow",
                )
                .strokeRound("M94 236L66 252L40 240", "yellow", 22)
                .curve(
                    [
                        [54, 66, 1],
                        [54, 120],
                        [46, 166, 1],
                        [22, 166, 1],
                        [26, 110],
                    ],
                    "yellow",
                )
                .strokeRound("M8 172H56M32 172V272", "yellow", 12)
                .strokeRound(
                    "M324 202C354 192 350 162 324 160C282 156 224 170 218 128C214 92 272 92 300 110C320 124 336 130 352 122",
                    "yellow",
                    14,
                )
                .disc(112, 124, 6, "maroon")
                .strokeRound(
                    "M166 128C168 152 178 168 186 176M136 138C138 160 148 176 158 184",
                    "maroon",
                    5,
                ),
            [180, 215],
        )
        .group(
            "translate(10.2 6.9)rotate(45)",
            new Sketch().fill("M-.8 0C-.2 -.8 .8 -.6 .8 0C.8 .6 -.2 .8 -.8 0Z", "yellow"),
        )
        .group(
            "translate(20.3 6.9)rotate(135)",
            new Sketch().fill("M-.8 0C-.2 -.8 .8 -.6 .8 0C.8 .6 -.2 .8 -.8 0Z", "yellow"),
        )
        .group(
            "translate(10.2 17.1)rotate(-45)",
            new Sketch().fill("M-.8 0C-.2 -.8 .8 -.6 .8 0C.8 .6 -.2 .8 -.8 0Z", "yellow"),
        )
        .group(
            "translate(20.3 17.1)rotate(-135)",
            new Sketch().fill("M-.8 0C-.2 -.8 .8 -.6 .8 0C.8 .6 -.2 .8 -.8 0Z", "yellow"),
        ),

    /** Moldova. */
    md: new Sketch().columns(["blue", "yellow", "red"]).place(
        12,
        12,
        0.42,
        new Sketch()
            .eagle("brown", "yellow")
            .place(
                0,
                -0.3,
                0.72,
                new Sketch().shield(
                    "arms",
                    "blue",
                    new Sketch()
                        .fill("M-5 -5H5V-.6H-5Z", "red")
                        .strokeRound(
                            "M-2.2 -2.9C-2.4 -1 -1.4 -.2 0 -.2C1.4 -.2 2.4 -1 2.2 -2.9",
                            "yellow",
                            0.8,
                        )
                        .curve(
                            [
                                [-1.5, 0.2],
                                [0, -0.4],
                                [1.5, 0.2],
                                [1, 2.4],
                                [0, 3.6],
                                [-1, 2.4],
                            ],
                            "yellow",
                        ),
                    null,
                ),
            )
            .strokeRound("M-3.7 -9.9V-6.6M-4.7 -8.9H-2.7", "brown", 0.5)
            .strokeRound("M-2.4 5.4L-4.6 2.4M-3.1 4.4L-4.2 4.6M-3.8 3.4L-5 3.6", "green", 0.8)
            .strokeRound("M2.4 5.4L4.8 2.2", "red", 0.8),
    ),

    /** Montenegro. */
    me: new Sketch()
        .field("yellow")
        .rectangle(2.5, 5.5, 19, 13, "red")
        .place(
            12,
            12.7,
            0.5,
            new Sketch()
                .doubleEagle("yellow")
                .place(
                    0,
                    -0.6,
                    0.62,
                    new Sketch().shield(
                        "arms",
                        "blue",
                        new Sketch()
                            .fill("M-5 2H5V6H-5Z", "green")
                            .place(0.4, -0.8, 0.6, new Sketch().walkingLion("yellow", "blue")),
                        null,
                    ),
                ),
        )
        .place(12, 7, 0.24, new Sketch().crown("yellow")),

    /** Mongolia. */
    mn: new Sketch()
        .columns(["red", "azure", "red"])
        .fill(
            "M3 11.4H3.9V18H3ZM6.1 11.4H7V18H6.1ZM4.2 11.4H5.8L5 12.4ZM4.2 18H5.8L5 17ZM4.2 12.8H5.8V13.4H4.2ZM4.2 16H5.8V16.6H4.2ZM5 5.8C5.9 6.8 5.7 7.6 5 7.9C4.3 7.6 4.1 6.8 5 5.8Z",
            "yellow",
        )
        .disc(5, 14.7, 0.85, "yellow")
        .disc(5, 9, 0.75, "yellow")
        .stroke("M3.6 9A1.4 1.4 0 0 0 6.4 9", "yellow", 0.55),

    /** Mexico. */
    mx: new Sketch().columns(["green", "white", "red"]).place(
        12,
        12,
        0.0178,
        new Sketch()
            .strokeRound(
                "M58 212C62 288 118 346 206 356M386 212C382 288 326 346 238 356",
                "green",
                17,
            )
            .strokeRound(
                "M64 250L92 244M84 294L112 280M126 328L144 306M380 250L352 244M360 294L332 280M318 328L300 306",
                "green",
                17,
            )
            .strokeRound("M206 356L190 372M238 356L254 372", "red", 14)
            .fill("M184 296H260V332H184Z", "azure")
            .strokeRound("M122 238L166 266M166 266H296M296 266L318 250M222 266V300", "teal", 30)
            .strokeRound(
                "M150 124C118 92 112 120 134 138C156 158 100 162 118 188C132 208 156 196 170 214",
                "green",
                14,
            )
            .curve(
                [
                    [140, 130, 1],
                    [152, 106],
                    [180, 90],
                    [206, 104, 1],
                    [222, 66],
                    [256, 36],
                    [306, 22, 1],
                    [304, 46, 1],
                    [334, 62, 1],
                    [326, 82, 1],
                    [352, 108, 1],
                    [340, 124, 1],
                    [358, 156, 1],
                    [342, 166, 1],
                    [350, 206, 1],
                    [316, 196],
                    [300, 204, 1],
                    [330, 252, 1],
                    [276, 246],
                    [238, 238],
                    [204, 222],
                    [184, 194],
                    [178, 160],
                    [184, 140],
                    [164, 134],
                ],
                "brown",
            )
            .strokeRound(
                "M214 112C214 152 244 184 296 194M250 74C246 116 276 148 322 158M284 56C284 86 302 104 326 114",
                "white",
                5,
            )
            .curve(
                [
                    [164, 112],
                    [168, 134],
                    [140, 134, 1],
                    [148, 114],
                ],
                "yellow",
            )
            .strokeRound("M244 238V256M214 228L190 228", "yellow", 12),
        [222, 215],
    ),

    /** Nicaragua. */
    ni: new Sketch()
        .rows(["azure", "white", "azure"])
        .outlined("M12 9.8L14.2 13.7H9.8Z", "sky", "yellow", 0.5)
        .fill("M10.4 13.4L11.4 12.2L12 12.8L12.6 12.2L13.6 13.4Z", "green"),

    /** Nepal. */
    np: new Sketch()
        .fill("M4.6 4.5L17.6 12.2H10.4L17.6 19.5H4.6Z", "red")
        .stroke("M4.6 4.5L17.6 12.2H10.4L17.6 19.5H4.6Z", "blue", 1.8)
        .star(7.8, 9.6, 1, "white", { points: 12, inner: 0.6 })
        .group(
            "rotate(-90 7.8 9.7)",
            new Sketch().crescent(7.8, 9.7, 1.65, "white", { inner: 0.96, shift: 0.42 }),
        )
        .star(8.2, 15.4, 1.9, "white", { points: 12, inner: 0.6 }),

    /** Oman. */
    om: new Sketch()
        .field("white")
        .rectangle(1.5, 9.5, 21, 10, "red")
        .rectangle(8, 14.5, 14.5, 5, "green")
        .rectangle(1.5, 4.5, 6.5, 15, "red")
        .place(
            4.75,
            8.4,
            0.0148,
            new Sketch()
                .mirrored(
                    215,
                    new Sketch().taper(
                        [
                            [-108, 68, 11],
                            [-40, 176, 15],
                            [38, 266, 17],
                            [142, 352, 15],
                        ],
                        "white",
                    ),
                )
                .stroke("M104 208H326", "red", 60)
                .stroke("M108 208H322", "white", 38)
                .stroke(
                    "M196 88C198.17 80.67 208.67 72 215 72C221.33 72 231.83 80.67 234 88C236.17 95.33 226.67 103.67 228 116C229.33 128.33 239.33 145.67 242 162C244.67 178.33 246 198.33 244 214C242 229.67 238.33 245.67 230 256C221.67 266.33 209 274 194 276C179 278 150.33 274 140 268C129.67 262 134.67 249.33 132 240C146.67 237.33 166.33 237.67 176 232C185.67 226.33 188 217.67 190 206C192 194.33 186 177 188 162C190 147 200.67 128.33 202 116C203.33 103.67 193.83 95.33 196 88Z",
                    "red",
                    22,
                )
                .fill(
                    "M196 88C198.17 80.67 208.67 72 215 72C221.33 72 231.83 80.67 234 88C236.17 95.33 226.67 103.67 228 116C229.33 128.33 239.33 145.67 242 162C244.67 178.33 246 198.33 244 214C242 229.67 238.33 245.67 230 256C221.67 266.33 209 274 194 276C179 278 150.33 274 140 268C129.67 262 134.67 249.33 132 240C146.67 237.33 166.33 237.67 176 232C185.67 226.33 188 217.67 190 206C192 194.33 186 177 188 162C190 147 200.67 128.33 202 116C203.33 103.67 193.83 95.33 196 88Z",
                    "white",
                ),
            [215, 220],
        ),

    /** Portugal. */
    pt: new Sketch()
        .columns(["green", "red"], [2, 3])
        .ring(9.9, 12, 3.3, "yellow", 0.9)
        .stroke("M6.6 12H13.2M9.9 8.7V15.3", "yellow", 0.6)
        .place(
            9.9,
            12,
            0.5,
            new Sketch().shield(
                "arms",
                "red",
                new Sketch()
                    .fill("M-2.4 -3.2H2.4V.4C2.4 2 1.2 3 0 3.6C-1.2 3 -2.4 2 -2.4 .4Z", "white")
                    .fill(
                        "M-.6 -2.6H.6V-1.4H-.6ZM-.6 -.4H.6V.8H-.6ZM-.6 1.6H.6V2.8H-.6ZM-2 -.4H-.9V.8H-2ZM.9 -.4H2V.8H.9Z",
                        "blue",
                    ),
            ),
        ),

    /** Paraguay. */
    py: new Sketch()
        .rows(["red", "white", "blue"])
        .ring(12, 12, 1.9, "green", 0.6)
        .star(12, 12.1, 1.05, "yellow"),

    /** Serbia. */
    rs: new Sketch()
        .rows(["red", "navy", "white"])
        .place(
            9,
            13,
            0.8,
            new Sketch().shield(
                "arms",
                "red",
                new Sketch()
                    .place(
                        0,
                        0.2,
                        0.46,
                        new Sketch().mirroredCurve(
                            [
                                [0, -4.4, 1],
                                [0.9, -5.4],
                                [0.8, -7.4],
                                [2, -8.8],
                                [4.8, -7.8, 1],
                                [3, -7],
                                [2.6, -5.2],
                                [4.8, -6],
                                [7, -4.4],
                                [7.7, -0.6],
                                [7.2, 3.4],
                                [6, 7, 1],
                                [5.2, 4.6, 1],
                                [4.2, 6, 1],
                                [3.5, 3.6, 1],
                                [2.1, 4.6],
                                [1.9, 6],
                                [3.2, 9, 1],
                                [0, 9.8],
                            ],
                            "white",
                        ),
                    )
                    .place(
                        0,
                        0.2,
                        0.32,
                        new Sketch().shield(
                            "heart",
                            "red",
                            new Sketch().stroke("M0 -5V6M-5 0H5", "white", 1.8),
                            null,
                        ),
                    ),
            ),
        )
        .place(9, 7.3, 0.5, new Sketch().crown("yellow")),

    /** Slovenia. */
    si: new Sketch().rows(["white", "blue", "red"]).place(
        7,
        9.4,
        0.5,
        new Sketch().shield(
            "arms",
            "blue",
            new Sketch()
                .fill("M-4 1.6L-1.6 -1L-1 -.2L0 -2L1 -.2L1.6 -1L4 1.6L4 3H-4Z", "white")
                .wave(3.7, "white", 0.7)
                .stars(
                    [
                        [-1.2, -3.4, 0.7],
                        [1.2, -3.4, 0.7],
                        [0, -2.6, 0.7],
                    ],
                    "yellow",
                ),
            "red",
        ),
    ),

    /** Slovakia. */
    sk: new Sketch()
        .rows(["white", "blue", "red"])
        .place(
            8,
            12,
            0.92,
            new Sketch().shield(
                "arms",
                "red",
                new Sketch()
                    .fill(
                        "M-4 6V3.2C-3.4 1.8 -2 1.8 -1.5 2.8C-1 1.2 1 1.2 1.5 2.8C2 1.8 3.4 1.8 4 3.2V6Z",
                        "blue",
                    )
                    .stroke("M0 -3.8V2.2M-1.4 -2.2H1.4M-2.1 -.2H2.1", "white", 1),
            ),
        ),

    /** San Marino. */
    sm: new Sketch().rows(["white", "sky"]).place(
        12,
        12.4,
        0.5,
        new Sketch()
            .strokeBoth("M1.4 7.4C5 6.6 7 3.4 6.8 -2.4", "green", 0.7)
            .strokeBoth(
                "M3.4 6.6L5 7M5 5L6.8 5M6 3L7.8 2.4M6.7 .6L8.2 -.4M6.4 1.4L5.2 .6M5.6 3.6L4.6 2.6",
                "green",
                1.1,
            )
            .outlined(
                "M0 -5C2 -5.8 5 -5 4.6 -2C5.4 2 2.6 4.6 0 6C-2.6 4.6 -5.4 2 -4.6 -2C-5 -5 -2 -5.8 0 -5Z",
                "sky",
                "yellow",
                1.1,
            )
            .curve(
                [
                    [-3.6, 2.6],
                    [-2, 1.2],
                    [0, 2],
                    [2, 1.2],
                    [3.6, 2.6],
                    [0, 5.2, 1],
                ],
                "green",
            )
            .fill("M-2.9 1.8V-1.8H-1.5V1.8ZM-.8 2.2V-2.8H.8V2.2ZM1.5 1.8V-1.8H2.9V1.8Z", "white")
            .place(0, -7.6, 0.6, new Sketch().crown("yellow"))
            .strokeRound("M-3.6 8C-1.4 7.2 1.4 7.2 3.6 8", "white", 1.4),
    ),

    /** El Salvador. */
    sv: new Sketch()
        .rows(["blue", "white", "blue"])
        .place(
            12,
            12,
            0.42,
            new Sketch()
                .wreath(4.7, "green", 1.8, 0.85)
                .outlined("M0 -3L2.8 2H-2.8Z", "sky", "yellow", 0.9)
                .fill("M-2 1.6L-.8 .4L0 1L.8 .4L2 1.6Z", "green"),
        ),

    /** Eswatini. */
    sz: new Sketch()
        .rows(["blue", "yellow", "crimson", "yellow", "blue"], [3, 1, 8, 1, 3])
        .stroke("M5 10.6H19M4 12H20M5 13.4H19", "yellow", 0.5)
        .fill("M11.9 8.7H12C14 8.7 15.6 9.4 17.2 12C15.6 14.6 14 15.3 12 15.3H11.9Z", "white")
        .fill("M6.8 12C8.4 9.4 10 8.7 12 8.7V15.3C10 15.3 8.4 14.6 6.8 12Z", "black")
        .stroke("M9 11.2H12M9 12.8H12", "white", 0.7, ".5 .4")
        .stroke("M12.3 11.2H15.2M12.3 12.8H15.2", "black", 0.7, ".5 .4")
        .fill("M4.4 11.4H5.8L5.1 13.4ZM18.2 11.4H19.6L18.9 13.4Z", "azure"),

    /** Tajikistan. */
    tj: new Sketch()
        .rows(["red", "white", "green"], [2, 3, 2])
        .fill(
            "M9.9 13.8L9.6 11.9L10.9 12.7L11.4 11.2L12 12.4L12.6 11.2L13.1 12.7L14.4 11.9L14.1 13.8Z",
            "yellow",
        )
        .stars(
            [
                [8.9382, 12.1776, 0.5],
                [9.492, 11.013, 0.5],
                [10.5926, 10.1943, 0.5],
                [12, 9.9, 0.5],
                [13.4074, 10.1943, 0.5],
                [14.508, 11.013, 0.5],
                [15.0618, 12.1776, 0.5],
            ],
            "yellow",
        ),

    /** Turkmenistan. */
    tm: new Sketch()
        .field("green")
        .rectangle(4.2, 4.5, 3.6, 15, "red")
        .fill("M6 4.9L7.4 5.9L6 6.9L4.6 5.9Z", "yellow")
        .fill("M6 5.45L6.7 5.9L6 6.35L5.3 5.9Z", "green")
        .fill("M6 7.4L7.4 8.4L6 9.4L4.6 8.4Z", "yellow")
        .fill("M6 7.95L6.7 8.4L6 8.85L5.3 8.4Z", "green")
        .fill("M6 9.9L7.4 10.9L6 11.9L4.6 10.9Z", "yellow")
        .fill("M6 10.45L6.7 10.9L6 11.35L5.3 10.9Z", "green")
        .fill("M6 12.4L7.4 13.4L6 14.4L4.6 13.4Z", "yellow")
        .fill("M6 12.95L6.7 13.4L6 13.85L5.3 13.4Z", "green")
        .fill("M6 14.9L7.4 15.9L6 16.9L4.6 15.9Z", "yellow")
        .fill("M6 15.45L6.7 15.9L6 16.35L5.3 15.9Z", "green")
        .stroke("M4.7 17.5C5.2 18.7 6.8 18.7 7.3 17.5", "yellow", 0.6)
        .group(
            "rotate(-145 13.2 8.6)",
            new Sketch().crescent(13.2, 8.6, 2.3, "white", { inner: 0.9, shift: 0.3 }),
        )
        .stars(
            [
                [9.6, 6.3, 0.5],
                [10.9, 5.7, 0.5],
                [8.9, 7.7, 0.5],
                [10.4, 7.4, 0.5],
                [9.8, 8.9, 0.5],
            ],
            "white",
        ),

    /** Uganda. */
    ug: new Sketch()
        .rows(["black", "yellow", "red", "black", "yellow", "red"])
        .disc(12, 12, 2.8, "white")
        .place(
            12.1,
            12.2,
            0.46,
            new Sketch()
                .stroke("M-.8 0Q-2 -1.6 -1.2 -3", "black", 0.9)
                .group("rotate(28 .5 .5)", new Sketch().ellipse(0.5, 0.5, 2.2, 1.3, "black"))
                .fill("M.4 .4L2.9 1.5L2 2.7L.8 1.7Z", "red")
                .disc(-1.1, -3.1, 0.75, "black")
                .stroke("M-1.6 -3.2L-3 -2.7", "black", 0.55)
                .stroke("M-1 -3.8L-1.7 -5.1M-.8 -3.8L-.7 -5.3M-.6 -3.6L.4 -4.8", "yellow", 0.6)
                .stroke("M.2 1.6V4.6M1 1.8L1.4 3.4V4.6", "black", 0.5),
        ),

    /** Vatican City. */
    va: new Sketch()
        .rectangle(4.5, 4.5, 7.5, 15, "yellow")
        .rectangle(12, 4.5, 7.5, 15, "white")
        .place(
            15.75,
            12.8,
            0.62,
            new Sketch()
                .group(
                    "rotate(40)",
                    new Sketch()
                        .stroke("M0 4.4V-2.6M0 -2.6H1.7M0 -1.2H1.7", "yellow", 0.95)
                        .ring(0, 4.6, 1.2, "yellow", 0.9),
                )
                .group(
                    "rotate(-40)",
                    new Sketch()
                        .stroke("M0 4.4V-2.6M0 -2.6H1.7M0 -1.2H1.7", "silver", 0.95)
                        .ring(0, 4.6, 1.2, "silver", 0.9),
                )
                .fill("M-1.7 -3.2C-2.3 -5.4 -1.2 -7 0 -7.4C1.2 -7 2.3 -5.4 1.7 -3.2Z", "silver")
                .stroke("M-1.9 -3.6H1.9M-1.9 -5H1.9", "yellow", 0.6)
                .stroke("M0 1.4V4.6", "red", 0.7),
        ),

    /** Zambia. */
    zm: new Sketch()
        .field("green")
        .rectangle(14.4, 11, 2.7, 8.5, "red")
        .rectangle(17.1, 11, 2.7, 8.5, "black")
        .rectangle(19.8, 11, 2.7, 8.5, "orange")
        .place(
            18.35,
            7.8,
            0.0131,
            new Sketch()
                .curve(
                    [
                        [262, 160],
                        [266, 138],
                        [284, 122],
                        [312, 118],
                        [334, 130],
                        [350, 150, 1],
                        [326, 150],
                        [320, 162],
                        [346, 168],
                        [420, 158],
                        [500, 130],
                        [598, 98, 1],
                        [546, 138, 1],
                        [606, 126, 1],
                        [540, 156, 1],
                        [594, 158, 1],
                        [526, 172, 1],
                        [570, 186, 1],
                        [504, 186, 1],
                        [538, 210, 1],
                        [472, 198, 1],
                        [496, 226, 1],
                        [430, 212],
                        [380, 218],
                        [350, 236],
                        [344, 262],
                        [370, 322, 1],
                        [340, 306, 1],
                        [316, 326, 1],
                        [292, 306, 1],
                        [262, 320, 1],
                        [288, 262],
                        [272, 234],
                        [240, 218],
                        [190, 212],
                        [124, 226, 1],
                        [148, 198, 1],
                        [82, 210, 1],
                        [116, 186, 1],
                        [50, 186, 1],
                        [94, 172, 1],
                        [26, 158, 1],
                        [80, 156, 1],
                        [14, 126, 1],
                        [74, 138, 1],
                        [22, 98, 1],
                        [120, 130],
                        [200, 152],
                    ],
                    "orange",
                )
                .disc(318, 137, 5, "black"),
            [310, 210],
        ),
};
