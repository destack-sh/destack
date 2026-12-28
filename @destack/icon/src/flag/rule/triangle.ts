import { Sketch } from "./sketch.ts";

/** The flags of triangles and diagonals, by code. */
export const TRIANGLES: Readonly<Record<string, Sketch>> = {
    /** Antigua & Barbuda. */
    ag: new Sketch()
        .field("red")
        .clip(
            "wedge",
            "M1.5 4.5H22.5L12 19.5Z",
            new Sketch()
                .rectangle(1.5, 4.5, 21, 6, "black")
                .star(12, 10.5, 4.7, "yellow", { points: 16, inner: 0.6 })
                .rectangle(1.5, 10.5, 21, 3.4, "azure")
                .rectangle(1.5, 13.9, 21, 5.6, "white"),
        ),

    /** American Samoa. */
    as: new Sketch()
        .field("navy")
        .fill("M23.5 4.5H22.5L1.5 12L22.5 19.5H23.5Z", "red")
        .fill("M23.5 5.2L4.3 12L23.5 18.8Z", "white")
        .place(
            18.1,
            12,
            0.0138,
            new Sketch()
                .taper(
                    [
                        [222, 428, 12],
                        [188, 452, 24],
                        [226, 482, 28],
                        [320, 486, 20],
                        [420, 504, 3],
                    ],
                    "yellow",
                )
                .strokeRound("M214 420L452 392M228 364H462", "yellow", 14)
                .fill("M88 361L164 334L240 361L164 388Z", "yellow")
                .outlined(
                    "M440 176C466.67 170 499 160 520 158C541 156 557 158.67 566 164C575 169.33 578.33 181.67 574 190C569.67 198.33 562.33 209.67 540 214C517.67 218.33 473.33 215.33 440 216C440 202.67 440 189.33 440 176Z",
                    "white",
                    "brown",
                    9,
                )
                .strokeRound("M400 300L382 356M410 310L398 370L352 400", "brown", 26)
                .strokeRound("M356 364H386M320 408H350", "yellow", 30)
                .curve(
                    [
                        [220, 252],
                        [206, 214],
                        [214, 168],
                        [240, 140],
                        [284, 116],
                        [350, 60],
                        [462, -34, 1],
                        [452, 8, 1],
                        [506, -18, 1],
                        [488, 30, 1],
                        [530, 20, 1],
                        [504, 66, 1],
                        [532, 70, 1],
                        [494, 104, 1],
                        [508, 122, 1],
                        [462, 150],
                        [474, 176],
                        [470, 214],
                        [440, 240],
                        [446, 282],
                        [420, 326],
                        [378, 322],
                        [340, 290],
                        [292, 272],
                    ],
                    "brown",
                )
                .strokeRound(
                    "M258 184C330 160 400 90 452 24M282 212C350 190 424 124 478 58M312 236C370 222 420 180 474 104",
                    "white",
                    8,
                )
                .outlined(
                    "M222 232C235.33 236.67 248.67 241.33 262 246C272 256 282 266 292 276C282 281.33 271.33 286 262 292C252.67 298 245.33 307 236 312C226.67 317 214.33 322 206 322C197.67 322 188.33 319.33 186 312C183.67 304.67 186 291.33 192 278C198 264.67 212 247.33 222 232Z",
                    "white",
                    "brown",
                    8,
                )
                .curve(
                    [
                        [192, 300],
                        [214, 312],
                        [226, 326, 1],
                        [204, 330],
                        [196, 350, 1],
                        [172, 332],
                        [174, 310],
                    ],
                    "yellow",
                )
                .disc(218, 288, 6, "black"),
            [325, 280],
        ),

    /** Bosnia & Herzegovina. */
    ba: new Sketch()
        .field("blue")
        .fill("M7.5 4.5H20.5V19.5Z", "yellow")
        .stars(
            [
                [5.6, 5, 1.1],
                [7.6, 7.3, 1.1],
                [9.6, 9.6, 1.1],
                [11.6, 11.9, 1.1],
                [13.6, 14.2, 1.1],
                [15.6, 16.5, 1.1],
                [17.6, 18.8, 1.1],
            ],
            "white",
        ),

    /** Brunei. */
    bn: new Sketch()
        .field("yellow")
        .fill("M0 5.25L24 11.2V15.4L0 9.45Z", "white")
        .fill("M0 9.4L24 15.35V18.9L0 12.95Z", "black")
        .place(
            12,
            12.1,
            0.46,
            new Sketch()
                .fill(
                    "M-5 -3.6C-6.4 2.8 -3 6 0 6C3 6 6.4 2.8 5 -3.6C5.2 1.2 2.8 3.4 0 3.4C-2.8 3.4 -5.2 1.2 -5 -3.6Z",
                    "red",
                )
                .curve(
                    [
                        [-0.45, -7.4],
                        [0.45, -7.4],
                        [0.5, 0],
                        [1.1, 4],
                        [-1.1, 4],
                        [-0.5, 0],
                    ],
                    "red",
                )
                .mirroredCurve(
                    [
                        [0, -6, 1],
                        [2, -6.4],
                        [4.2, -4, 1],
                        [2.8, -4],
                        [2.2, -2.8, 1],
                        [1.2, -3.4],
                        [0, -2.6, 1],
                    ],
                    "red",
                )
                .fill("M.2 -9.8L2.2 -8.9L.2 -8Z", "red")
                .strokeRound("M0 -9.6V-7", "red", 0.5)
                .strokeRound("M-4.4 7.6C-2.2 6.8 2.2 6.8 4.4 7.6", "red", 1.6)
                .strokeBoth("M7.4 5V.6", "red", 1.5)
                .strokeBoth("M7.2 .4L6.7 -2.6M7.8 .4L8.1 -3.4M8.1 .8L9.4 -2.6", "red", 0.75),
        ),

    /** Bahamas. */
    bs: new Sketch().rows(["teal", "yellow", "teal"]).wedge(9, "black"),

    /** Bhutan. */
    bt: new Sketch()
        .field("yellow")
        .fill("M22.5 4.5V19.5H1.5Z", "orange")
        .group(
            "translate(1.5 4.5)scale(.04375 .0469)",
            new Sketch()
                .strokeRound(
                    "M302 140L336 154L358 142M290 178C300 200 314 208 330 210M204 184L214 200L222 208M172 212C184 228 194 246 196 262",
                    "white",
                    16,
                )
                .fill(
                    "M104 247L100 226L128 236L142 250L118 261ZM134 226L128 200L154 210L168 224L148 240ZM160 200L146 176L174 180L188 194L174 214ZM182 166L176 142L204 148L218 162L196 180ZM214 144L214 120L238 140L252 154L228 158ZM256 130L230 112L256 108L270 122L270 144ZM258 104L240 88L268 86L282 100L272 118Z",
                    "white",
                )
                .taper(
                    [
                        [70, 272, 1],
                        [112, 252, 9],
                        [150, 228, 16],
                        [178, 196, 21],
                        [208, 170, 24],
                        [246, 162, 25],
                        [288, 166, 24],
                    ],
                    "white",
                )
                .taper(
                    [
                        [286, 170, 22],
                        [282, 140, 23],
                        [276, 112, 21],
                        [286, 86, 19],
                    ],
                    "white",
                )
                .taper(
                    [
                        [318, 66, 6],
                        [286, 50, 6],
                        [250, 46, 1],
                    ],
                    "white",
                )
                .taper(
                    [
                        [300, 72, 8],
                        [264, 66, 6],
                        [234, 72, 1],
                    ],
                    "white",
                )
                .taper(
                    [
                        [284, 86, 8],
                        [256, 96, 6],
                        [240, 112, 1],
                    ],
                    "white",
                )
                .taper(
                    [
                        [362, 78, 5],
                        [380, 62, 4],
                        [388, 38, 1],
                    ],
                    "white",
                )
                .taper(
                    [
                        [362, 84, 5],
                        [386, 80, 4],
                        [408, 66, 1],
                    ],
                    "white",
                )
                .curve(
                    [
                        [266, 92],
                        [282, 66],
                        [304, 56],
                        [324, 62],
                        [334, 58],
                        [342, 68],
                        [354, 72],
                        [366, 76],
                        [370, 88],
                        [362, 95],
                        [332, 93, 1],
                        [344, 104],
                        [354, 112],
                        [346, 120],
                        [326, 118],
                        [300, 114],
                        [282, 110],
                    ],
                    "white",
                )
                .fill("M356 94L352 101L348 94ZM344 94L340 100L336 94Z", "white")
                .disc(372, 136, 17, "white")
                .disc(344, 212, 18, "white")
                .disc(226, 216, 15, "white")
                .disc(198, 270, 17, "white")
                .stroke(
                    "M356 127A19 19 0 0 0 358 147M327 206A19 19 0 0 0 332 226M184 258A19 19 0 0 1 210 257",
                    "orange",
                    4,
                )
                .disc(330, 74, 4.5, "orange"),
        ),

    /** Congo - Kinshasa. */
    cd: new Sketch()
        .field("azure")
        .risingBand("yellow", 4.6)
        .risingBand("red", 3)
        .star(5.7, 8.4, 2.6, "yellow"),

    /** Congo - Brazzaville. */
    cg: new Sketch()
        .field("yellow")
        .fill("M1.5 4.5H15.5L1.5 18.5Z", "green")
        .fill("M22.5 19.5H8.5L22.5 5.5Z", "red"),

    /** Cuba. */
    cu: new Sketch()
        .rows(["navy", "white", "navy", "white", "navy"])
        .wedge(10, "red")
        .star(5, 12, 2.3, "white"),

    /** Christmas Island. */
    cx: new Sketch()
        .field("green")
        .fill("M1.5 4.5L22.5 19.5H1.5Z", "navy")
        .stars(
            [
                [5.4, 9.3, 0.95],
                [3.2, 12.9, 0.95],
                [7.7, 11.9, 0.95],
                [5.5, 17.2, 0.95],
            ],
            "white",
            { points: 7, inner: 0.5 },
        )
        .star(6.3, 13.9, 0.7, "white")
        .disc(12, 12, 2.3, "yellow")
        .place(
            12,
            12,
            0.5,
            new Sketch().curve(
                [
                    [-3, 0],
                    [-1.8, -0.9],
                    [0.4, -0.8],
                    [1.6, -2.4],
                    [2.9, -2.4, 1],
                    [2.6, -0.4],
                    [2.2, 1],
                    [2.3, 2.8],
                    [0.9, 3],
                    [0.4, 1.2],
                    [-1, 0.8],
                    [-2.4, 1.8, 1],
                ],
                "green",
            ),
        )
        .group(
            "translate(1.7 3.6)scale(.0438 .0625)",
            new Sketch().curve(
                [
                    [306, 146, 1],
                    [372, 138],
                    [414, 116],
                    [406, 100],
                    [388, 78],
                    [360, 58, 1],
                    [388, 66],
                    [404, 68],
                    [403, 44],
                    [392, 14, 1],
                    [418, 42],
                    [430, 82],
                    [442, 92],
                    [458, 99, 1],
                    [444, 106],
                    [424, 124],
                    [372, 146],
                ],
                "yellow",
            ),
        ),

    /** Czechia. */
    cz: new Sketch().rows(["white", "red"]).wedge(10.5, "blue"),

    /** Djibouti. */
    dj: new Sketch().rows(["sky", "green"]).wedge(10, "white").star(4.9, 12, 2.1, "red"),

    /** Western Sahara. */
    eh: new Sketch()
        .rows(["black", "white", "green"])
        .wedge(6.5, "red")
        .crescent(13.6, 12, 1.9, "red")
        .star(15.7, 12, 1.1, "red", { turn: -90 }),

    /** Eritrea. */
    er: new Sketch()
        .field("green")
        .fill("M1.5 12H22.5V20.5H1.5Z", "azure")
        .wedge(21, "red")
        .place(
            6.6,
            12,
            0.66,
            new Sketch()
                .wreath(4.4, "yellow", 1.5, 0.85)
                .strokeRound(
                    "M0 4.6V-1.8M0 3L1.6 1.7M0 3L-1.6 1.7M0 1L1.5 -.4M0 1L-1.5 -.4",
                    "yellow",
                    0.5,
                )
                .fill("M0 -3.6C1 -2.6 1 -1.6 0 -.9C-1 -1.6 -1 -2.6 0 -3.6Z", "yellow")
                .strokeBoth("M1.5 1.8L2.2 1.2M1.4 -.3L2 -1", "yellow", 1.1),
        ),

    /** Equatorial Guinea. */
    gq: new Sketch()
        .rows(["green", "white", "red"])
        .wedge(5.5, "azure")
        .place(
            12.6,
            12.3,
            0.4,
            new Sketch().shield(
                "arms",
                "white",
                new Sketch()
                    .stroke("M0 4V0", "brown", 1.4)
                    .fill("M-3.2 -.6C-3 -3.6 3 -3.6 3.2 -.6C1.4 .4 -1.4 .4 -3.2 -.6Z", "green"),
                "black",
            ),
        )
        .stars(
            [
                [10.6, 10, 0.36],
                [11.3, 9.6, 0.36],
                [12.15, 9.4, 0.36],
                [13.05, 9.4, 0.36],
                [13.9, 9.6, 0.36],
                [14.6, 10, 0.36],
            ],
            "yellow",
        ),

    /** Guyana. */
    gy: new Sketch()
        .field("green")
        .wedge(21, "white")
        .fill("M1.5 5.4L20.7 12L1.5 18.6Z", "yellow")
        .wedge(10.8, "black")
        .fill("M1.5 5.8L10.9 12L1.5 18.2Z", "red"),

    /** Jordan. */
    jo: new Sketch()
        .rows(["black", "white", "green"])
        .wedge(10, "red")
        .star(4.9, 12, 1.8, "white", { points: 7, inner: 0.5 }),

    /** Comoros. */
    km: new Sketch()
        .rows(["yellow", "white", "red", "blue"])
        .wedge(10, "green")
        .crescent(4.5, 12, 2.4, "white", { inner: 0.85, shift: 0.32 })
        .stars(
            [
                [5.6, 10.2, 0.6],
                [5.6, 11.4, 0.6],
                [5.6, 12.6, 0.6],
                [5.6, 13.8, 0.6],
            ],
            "white",
        ),

    /** Saint Kitts & Nevis. */
    kn: new Sketch()
        .field("green")
        .fill("M22.5 4.5V19.5H1.5Z", "red")
        .risingBand("yellow", 6)
        .risingBand("black", 4.4)
        .star(7.9, 14.9, 1.8, "white", { turn: -35 })
        .star(16.1, 9.1, 1.8, "white", { turn: -35 }),

    /** Marshall Islands. */
    mh: new Sketch()
        .field("blue")
        .fill("M1.5 19.2L22.5 4.5V12L1.5 19.5Z", "orange")
        .fill("M1.5 19.5L22.5 8.2V12Z", "white")
        .star(6.4, 9, 3.4, "white", { points: 12, inner: 0.5 })
        .fill("M6.4 4.9L6.9 9L6.4 13.1L5.9 9ZM2.3 9L6.4 8.5L10.5 9L6.4 9.5Z", "white"),

    /** Martinique. */
    mq: new Sketch().rows(["green", "black"]).wedge(10.5, "red"),

    /** Mozambique. */
    mz: new Sketch()
        .rows(["teal", "white", "black", "white", "yellow"], [6, 1, 6, 1, 6])
        .wedge(9.5, "red")
        .star(4.9, 12.2, 3.2, "yellow")
        .place(
            4.9,
            12.2,
            0.0165,
            new Sketch()
                .curve(
                    [
                        [126, 194, 1],
                        [160, 188],
                        [200, 200],
                        [240, 188],
                        [276, 194, 1],
                        [302, 294, 1],
                        [244, 286],
                        [200, 300],
                        [156, 286],
                        [100, 294, 1],
                    ],
                    "white",
                )
                .stroke("M200 202V296", "black", 6)
                .strokeRound("M152 120L318 318", "black", 20)
                .curve(
                    [
                        [62, 182, 1],
                        [108, 122],
                        [134, 106],
                        [160, 112],
                        [168, 134],
                        [146, 142],
                        [94, 218, 1],
                    ],
                    "black",
                )
                .stroke("M88 286L250 128", "black", 24)
                .stroke("M240 138L300 88", "black", 14)
                .fill("M286 90L352 66L302 110Z", "black")
                .fill("M48 306L92 262L118 284L76 330Z", "black")
                .strokeRound("M158 226C180 246 198 250 218 246", "black", 20)
                .strokeRound("M128 262L144 288", "black", 13),
            [200, 230],
        ),

    /** Namibia. */
    na: new Sketch()
        .field("navy")
        .fill("M22.5 4.5V19.5H1.5Z", "green")
        .risingBand("white", 5.8)
        .risingBand("red", 4)
        .star(6, 8.4, 2.6, "yellow", { points: 12, inner: 0.7 })
        .disc(6, 8.4, 1.85, "navy")
        .disc(6, 8.4, 1.5, "yellow"),

    /** Papua New Guinea. */
    pg: new Sketch()
        .field("red")
        .fill("M1.5 4.5L22.5 19.5H1.5Z", "black")
        .stars(
            [
                [6.6, 11.1, 1.15],
                [4.3, 13.8, 1.15],
                [8.8, 13.6, 1.15],
                [6.6, 17.6, 1.15],
                [7.7, 15.5, 0.6],
            ],
            "white",
        )
        .place(
            16.5,
            9.4,
            0.0188,
            new Sketch()
                .curve(
                    [
                        [90, 122, 1],
                        [132, 124],
                        [160, 120],
                        [180, 142],
                        [200, 146],
                        [189, 110],
                        [196, 70],
                        [224, 40],
                        [258, 20, 1],
                        [266, 56, 1],
                        [256, 66, 1],
                        [264, 88, 1],
                        [244, 118],
                        [282, 108],
                        [322, 122, 1],
                        [320, 136, 1],
                        [350, 158, 1],
                        [346, 172, 1],
                        [372, 200, 1],
                        [364, 212, 1],
                        [380, 242, 1],
                        [320, 234],
                        [282, 238],
                        [298, 288, 1],
                        [286, 292, 1],
                        [294, 332, 1],
                        [248, 314, 1],
                        [238, 300, 1],
                        [212, 296, 1],
                        [170, 270],
                        [148, 224],
                        [128, 242, 1],
                        [114, 224, 1],
                        [90, 240, 1],
                        [74, 224, 1],
                        [34, 238, 1],
                        [54, 196],
                        [84, 164],
                        [120, 155],
                        [158, 164],
                        [152, 142],
                        [128, 130],
                    ],
                    "yellow",
                )
                .strokeRound(
                    "M292 236C348 268 376 330 344 358C324 374 296 370 276 360M334 240C372 286 408 356 380 398C362 422 330 422 308 416",
                    "yellow",
                    11,
                ),
            [215, 220],
        ),

    /** Philippines. */
    ph: new Sketch()
        .rows(["blue", "red"])
        .wedge(12, "white")
        .star(5.6, 12, 2.3, "yellow", { turn: 22.5, points: 8, inner: 0.5 })
        .stars(
            [
                [2.7, 7.3, 0.8],
                [2.7, 16.8, 0.8],
                [11, 12, 0.8],
            ],
            "yellow",
        ),

    /** Puerto Rico. */
    pr: new Sketch()
        .rows(["red", "white", "red", "white", "red"])
        .wedge(10, "blue")
        .star(5, 12, 2.3, "white"),

    /** Palestinian Territories. */
    ps: new Sketch().rows(["black", "white", "green"]).wedge(7.5, "red"),

    /** Solomon Islands. */
    sb: new Sketch()
        .field("blue")
        .fill("M22.5 4.5V19.5H1.5Z", "green")
        .risingBand("yellow", 1.4)
        .stars(
            [
                [3.7, 6.5, 1],
                [8.5, 6.5, 1],
                [6.1, 8.5, 1],
                [3.7, 10.5, 1],
                [8.5, 10.5, 1],
            ],
            "white",
        ),

    /** Seychelles. */
    sc: new Sketch()
        .field("green")
        .fill("M1.5 19.5L23.5 13.8V3.5H1.5Z", "white")
        .fill("M1.5 19.5L23.5 9V3.5H1.5Z", "red")
        .fill("M1.5 19.5L15.5 4.5V3.5H1.5Z", "yellow")
        .fill("M1.5 19.5L8.5 4.5V3.5H1.5Z", "navy"),

    /** Sudan. */
    sd: new Sketch().rows(["red", "white", "black"]).wedge(7, "green"),

    /** South Sudan. */
    ss: new Sketch()
        .rows(["black", "white", "red", "white", "green"], [6, 1, 6, 1, 6])
        .wedge(9.5, "sky")
        .star(4.8, 12, 2.4, "yellow", { turn: -18 }),

    /** São Tomé & Príncipe. */
    st: new Sketch()
        .rows(["green", "yellow", "green"], [2, 3, 2])
        .wedge(5.5, "red")
        .stars(
            [
                [12.3, 12.1, 2.2],
                [18.3, 12.1, 2.2],
            ],
            "black",
        ),

    /** Sint Maarten. */
    sx: new Sketch()
        .rows(["crimson", "blue"])
        .wedge(10, "white")
        .place(
            4.9,
            12.1,
            0.46,
            new Sketch()
                .shield(
                    "arms",
                    "sky",
                    new Sketch().fill("M-2.6 2.8V-.2H-1V-1.6L0 -2.8L1 -1.6V-.2H2.6V2.8Z", "white"),
                    "crimson",
                )
                .stroke("M-4.6 4.4C-2.6 7.4 2.6 7.4 4.6 4.4", "yellow", 1.5),
        ),

    /** Timor-Leste. */
    tl: new Sketch()
        .field("red")
        .wedge(10.5, "yellow")
        .wedge(7, "black")
        .star(4, 12, 1.8, "white", { turn: -25 }),

    /** Trinidad & Tobago. */
    tt: new Sketch().field("red").fallingBand("white", 5.6).fallingBand("black", 3.8),

    /** Tanzania. */
    tz: new Sketch()
        .fill("M1.5 4.5H22.5L1.5 19.5Z", "green")
        .fill("M22.5 4.5V19.5H1.5Z", "cyan")
        .stroke("M-0.5 20.93L24.5 3.07", "yellow", 6)
        .stroke("M-0.5 20.93L24.5 3.07", "black", 3.6),

    /** Vanuatu. */
    vu: new Sketch()
        .rows(["red", "green"])
        .stroke("M-.6 3L8.6 12L-.6 21M8.6 12H22.5", "black", 4.6)
        .fill("M1.5 6L7.6 12L1.5 18Z", "black")
        .stroke("M-.6 3L8.6 12L-.6 21M8.6 12H22.5", "yellow", 1.5)
        .stroke("M4.6 13.8A1.8 1.8 0 1 1 5.3 11.4", "yellow", 0.9)
        .stroke("M2.9 11.2L4.4 13M4.4 11.2L2.9 13", "yellow", 0.45),

    /** South Africa. */
    za: new Sketch()
        .rows(["red", "navy"])
        .stroke("M1.5 4.5L9 12L1.5 19.5M9 12H22.5", "white", 5.2)
        .fill("M1.5 4.8L8.7 12L1.5 19.2Z", "yellow")
        .fill("M1.5 8.6L4.9 12L1.5 15.4Z", "black")
        .stroke("M1.5 4.5L9 12L1.5 19.5M9 12H22.5", "green", 3),

    /** Zimbabwe. */
    zw: new Sketch()
        .rows(["green", "yellow", "red", "black", "red", "yellow", "green"])
        .wedge(9.8, "black")
        .fill("M0.5 5.3H1.5L10.4 12L1.5 18.7H0.5Z", "white")
        .star(4.8, 12, 2.9, "red")
        .place(
            4.9,
            12.1,
            0.0165,
            new Sketch()
                .curve(
                    [
                        [174, 114, 1],
                        [186, 100],
                        [212, 97],
                        [229, 114],
                        [232, 146],
                        [272, 172],
                        [318, 218, 1],
                        [292, 230],
                        [284, 250, 1],
                        [276, 302, 1],
                        [188, 302, 1],
                        [176, 262, 1],
                        [190, 226],
                        [196, 182],
                        [195, 136],
                        [188, 122],
                    ],
                    "yellow",
                )
                .stroke("M196 238H286M184 266H282", "red", 7),
            [236, 200],
        ),
};
