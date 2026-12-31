import { expect, test } from "@destack/test";
import { ALIASES } from "../core/catalog/alias.ts";
import { ICON_NAMES } from "../core/catalog/name.ts";
import { Emblem, EMBLEMS } from "./index.ts";

/** A plain look, each color by its name. */
const LOOK = {
    colors: { hue: "hue", band: "band", paper: "paper", ink: "ink", shadow: "shadow" },
    edge: 6,
    weight: 1,
    reach: 5,
    lean: 1,
    isDetailed: false,
};

test("match every emblem to an icon", () => {
    const names = new Set<string>([...ICON_NAMES, ...Object.keys(ALIASES)]);

    expect([...EMBLEMS.keys()].filter((name) => !names.has(name))).toEqual([]);
});

test("shade a side of every emblem", () => {
    // find the emblems that could not show their app busy
    const plain = [...EMBLEMS].filter(([, drawing]) => {
        const { shade, object } = new Emblem(drawing).draw(LOOK, "id");

        return !object.includes(`url(#${shade.id})`);
    });

    expect(plain).toEqual([]);
});

test("move the parts of every emblem", () => {
    // find a gesture without a move, or with one of a part the emblem lacks
    const faults = [...EMBLEMS].filter(([, { gesture, parts }]) => {
        const names = new Set(parts.map((part) => part.name));

        return (
            gesture.length === 0 ||
            gesture.some((move) => move.parts?.some((name) => !names.has(name)) === true)
        );
    });

    expect(faults.map(([name]) => name)).toEqual([]);
});

test("start every gesture at rest", () => {
    // find a gesture that jumps at its first frame, or lacks a frame every 20 ms
    const still = "translate(50px, 92px) scale(1, 1) translate(-50px, -92px)";
    const moved = [...EMBLEMS].filter(([, drawing]) =>
        [...new Emblem(drawing).gesture().frames.values()].some(
            (frames) => frames.length !== 56 || frames[0]?.transform.startsWith(still) !== true,
        ),
    );

    expect(moved.map(([name]) => name)).toEqual([]);
});

test("hide a travelling object where it jumps", () => {
    // find a jump from one side to the other in sight
    const seen = [...EMBLEMS].filter(([, drawing]) =>
        [...new Emblem(drawing).gesture().frames.values()].some((frames) =>
            frames.some(
                (frame, index) =>
                    frame.easing === "step-end" &&
                    (frame.opacity !== 0 || frames[index + 1]?.opacity !== 0),
            ),
        ),
    );

    expect(seen.map(([name]) => name)).toEqual([]);
});

test("draw an icon on a card", () => {
    const { object } = Emblem.card("<path/>").draw(LOOK, "id");

    expect(object).toMatchInlineSnapshot(
        `"<g data-part="card"><path d="M25 18H75Q83 18 83 26V80Q83 88 75 88H25Q17 88 17 80V26Q17 18 25 18Z" fill="paper"/><path d="M25 18H75Q83 18 83 26V80Q83 88 75 88H25Q17 88 17 80V26Q17 18 25 18Z" fill="url(#id-shade)"/><g clip-path="url(#id-0)"><path d="M25 18H75Q83 18 83 26V80Q83 88 75 88H25Q17 88 17 80V26Q17 18 25 18Z" fill="paper" transform="translate(-14 0)"/></g><path d="M25 18H75Q83 18 83 26V80Q83 88 75 88H25Q17 88 17 80V26Q17 18 25 18Z" fill="none" stroke="ink" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/></g><g data-part="card"><g transform="translate(20.5 28) scale(2.1)" color="ink" fill="none" stroke="ink" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path/></g></g>"`,
    );
});
