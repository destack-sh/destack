import { Sketch } from "./sketch.ts";

/** The flags of crosses, by code. */
export const CROSSES: Readonly<Record<string, Sketch>> = {
    /** The Åland Islands. */
    ax: new Sketch().field("blue").nordicCross("yellow", 4.8).nordicCross("red", 2.2),

    /** Burundi. */
    bi: new Sketch()
        .field("red")
        .fill("M1.5 4.5L12 12L1.5 19.5ZM22.5 4.5L12 12L22.5 19.5Z", "green")
        .stroke("M-1.3 2.5L25.3 21.5M25.3 2.5L-1.3 21.5", "white", 2.6)
        .disc(12, 12, 4.3, "white")
        .star(12, 9.9, 1.75, "green", { points: 6, inner: 0.58 })
        .star(12, 9.9, 1.15, "red", { points: 6, inner: 0.58 })
        .star(10.1, 13.3, 1.75, "green", { points: 6, inner: 0.58 })
        .star(10.1, 13.3, 1.15, "red", { points: 6, inner: 0.58 })
        .star(13.9, 13.3, 1.75, "green", { points: 6, inner: 0.58 })
        .star(13.9, 13.3, 1.15, "red", { points: 6, inner: 0.58 }),

    /** Switzerland. */
    ch: new Sketch().field("red").stroke("M12 7.5V16.5M7.5 12H16.5", "white", 3),

    /** Denmark. */
    dk: new Sketch().field("red").nordicCross("white", 2.6),

    /** Dominica. */
    dm: new Sketch()
        .field("green")
        .stroke("M1.5 10.4H22.5M10.4 4.5V19.5", "yellow", 1.6)
        .stroke("M1.5 12H22.5M12 4.5V19.5", "black", 1.6)
        .stroke("M1.5 13.6H22.5M13.6 4.5V19.5", "white", 1.6)
        .disc(12, 12, 3.9, "red")
        .starCircle(12, 12, 3.05, 10, 0.62, "green")
        .place(
            12,
            12,
            0.46,
            new Sketch()
                .fill(
                    "M-2 -3.2C-1.7 -5 1.4 -4.9 1.7 -2.6C2.3 0 1.7 2.4 1 4.9H-.2C-1.5 3 -1.9 0 -1.2 -2.1L-2.3 -1.5Z",
                    "navy",
                )
                .fill("M-.4 -1.4C1 -2 1.9 .4 1.1 3C-.3 1.8 -1 .2 -.4 -1.4Z", "green")
                .disc(-0.5, -3.3, 0.4, "white"),
        ),

    /** Dominican Republic. */
    do: new Sketch()
        .field("white")
        .fill("M1.5 4.5H10.5V10.5H1.5ZM13.5 13.5H22.5V19.5H13.5Z", "navy")
        .fill("M13.5 4.5H22.5V10.5H13.5ZM1.5 13.5H10.5V19.5H1.5Z", "red")
        .place(
            12,
            12,
            0.3,
            new Sketch()
                .wreath(5.2, "green", 2.2)
                .shield(
                    "arms",
                    "navy",
                    new Sketch()
                        .fill("M-5 -5H0V.5H-5ZM0 .5H5V6H0Z", "red")
                        .stroke("M0 -5V6M-5 .5H5", "white", 1.6),
                    null,
                ),
        ),

    /** Finland. */
    fi: new Sketch().field("white").nordicCross("navy", 4),

    /** Faroe Islands. */
    fo: new Sketch().field("white").nordicCross("blue", 4.8).nordicCross("red", 2.2),

    /** United Kingdom. */
    gb: new Sketch().union(),

    /** England. */
    "gb-eng": new Sketch().field("white").stroke("M12 3.5V20.5M0.5 12H23.5", "red", 3),

    /** Scotland. */
    "gb-sct": new Sketch().field("blue").stroke("M1.5 4.5L22.5 19.5M22.5 4.5L1.5 19.5", "white", 3),

    /** Georgia. */
    ge: new Sketch()
        .field("white")
        .stroke("M12 3.5V20.5M0.5 12H23.5", "red", 3)
        .stroke(
            "M6 6v3M4.5 7.5h3M18 6v3M16.5 7.5h3M6 15v3M4.5 16.5h3M18 15v3M16.5 16.5h3",
            "red",
            1.1,
        ),

    /** Guernsey. */
    gg: new Sketch()
        .field("white")
        .stroke("M12 3.5V20.5M0.5 12H23.5", "red", 4.4)
        .stroke("M12 6.7V17.3M6.7 12H17.3", "yellow", 1.4)
        .fill(
            "M10.6 6.2H13.4L12.7 7.4H11.3ZM10.6 17.8H13.4L12.7 16.6H11.3ZM6.2 10.6V13.4L7.4 12.7V11.3ZM17.8 10.6V13.4L16.6 12.7V11.3Z",
            "yellow",
        ),

    /** Greece. */
    gr: new Sketch()
        .rows(["blue", "white", "blue", "white", "blue", "white", "blue", "white", "blue"])
        .rectangle(1.5, 4.5, 8.33, 8.33, "blue")
        .stroke("M5.67 4.5V12.83M1.5 8.67H9.83", "white", 1.67),

    /** Iceland. */
    is: new Sketch().field("blue").nordicCross("white", 4.8).nordicCross("red", 2.2),

    /** Jersey. */
    je: new Sketch()
        .field("white")
        .stroke("M-1.3 2.5L25.3 21.5M25.3 2.5L-1.3 21.5", "red", 1.9)
        .place(
            12,
            8.5,
            0.36,
            new Sketch()
                .shield(
                    "arms",
                    "red",
                    new Sketch().stroke("M-2.4 -2H2.4M-2.4 .3H2.4M-1.6 2.6H1.6", "yellow", 1.1),
                    null,
                )
                .place(0, -6.2, 0.5, new Sketch().crown("yellow")),
        ),

    /** Jamaica. */
    jm: new Sketch()
        .field("green")
        .fill("M1.5 4.5L12 12L1.5 19.5ZM22.5 4.5L12 12L22.5 19.5Z", "black")
        .stroke("M-1.3 2.5L25.3 21.5M25.3 2.5L-1.3 21.5", "yellow", 3),

    /** Malta. */
    mt: new Sketch()
        .columns(["white", "red"])
        .stroke("M5 5.9V10.7M2.6 8.3H7.4", "red", 1.9)
        .stroke("M5 6.3V10.3M3 8.3H7", "white", 1.1)
        .disc(5, 8.3, 0.75, "red"),

    /** Norway. */
    no: new Sketch().field("crimson").nordicCross("white", 4.8).nordicCross("navy", 2.2),

    /** Sweden. */
    se: new Sketch().field("blue").nordicCross("yellow", 3),

    /** Tonga. */
    to: new Sketch()
        .field("red")
        .rectangle(1.5, 4.5, 9, 7, "white")
        .stroke("M6 5.6V10.4M3.6 8H8.4", "red", 1.7),
};
