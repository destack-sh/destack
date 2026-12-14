import { expect, test } from "@destack/test";
import { flush } from "@destack/view";
import { renderHook } from "@destack/view/test";
import { type CropArea, CropperState, type CropperOptions, type CropPosition } from "./index.ts";

/** Crop an image of a size in a view of a size. */
function cropper(options: CropperOptions, width = 800, height = 600): CropperState {
    const crop = renderHook(() => new CropperState(options)).result;
    const image = document.createElement("img");
    Object.defineProperties(image, {
        naturalWidth: { value: width },
        naturalHeight: { value: height },
    });
    crop.load(image);
    crop.resize({ width: 400, height: 400 });
    flush();

    return crop;
}

/** Read a part as its place and size, rounded. */
function read({ x, y, width, height }: CropArea): readonly number[] {
    return [x, y, width, height].map(Math.round);
}

/** Read the place of the frame and of the image, and the pixels of the screen one takes. */
function placed(crop: CropperState): readonly number[] {
    const { x, y, width, height } = crop.frame();
    const origin = crop.origin();

    return [x, y, width, height, origin.x, origin.y, crop.scale()].map(
        (value) => Math.round(value * 100) / 100,
    );
}

/** Do something to a cropper, and read the part it has then. */
function after(crop: CropperState, change: () => void): readonly number[] {
    change();
    flush();

    return read(crop.area());
}

test("fit the largest part", () => {
    expect([
        read(cropper({}).area()),
        read(cropper({ aspectRatio: 1 }).area()),
        read(cropper({ aspectRatio: 4 }).area()),
        read(
            cropper({
                aspectRatio: 1,
                defaultValue: { x: -50, y: 500, width: 100, height: 400 },
            }).area(),
        ),
    ]).toEqual([
        [0, 0, 800, 600],
        [100, 0, 600, 600],
        [0, 200, 800, 200],
        [0, 200, 400, 400],
    ]);
});

test("move and zoom a part", () => {
    const crop = cropper({ aspectRatio: 1 });

    expect([
        after(crop, () => crop.zoomTo(2)),
        after(crop, () => crop.zoomTo(3, { x: 250, y: 150 })),
        after(crop, () => crop.moveBy(-500, 90)),
        after(crop, () => crop.moveBy(5000, 5000)),
        after(crop, () => crop.zoomTo(99)),
        after(crop, () => crop.zoomTo(0)),
    ]).toEqual([
        [250, 150, 300, 300],
        [250, 150, 200, 200],
        [0, 240, 200, 200],
        [600, 400, 200, 200],
        [600, 400, 200, 200],
        [200, 0, 600, 600],
    ]);
});

test.for([
    [
        "top",
        [
            [300, 240, 200, 160],
            [320, 240, 160, 160],
            [300, 384, 200, 16],
            [200, 0, 400, 400],
        ],
    ],
    [
        "top-right",
        [
            [300, 240, 260, 160],
            [300, 140, 260, 260],
            [300, 384, 16, 16],
            [300, 0, 400, 400],
        ],
    ],
    [
        "right",
        [
            [300, 200, 260, 200],
            [300, 170, 260, 260],
            [300, 200, 16, 200],
            [300, 50, 500, 500],
        ],
    ],
    [
        "bottom-right",
        [
            [300, 200, 260, 240],
            [300, 200, 260, 260],
            [300, 200, 16, 16],
            [300, 200, 400, 400],
        ],
    ],
    [
        "bottom",
        [
            [300, 200, 200, 240],
            [280, 200, 240, 240],
            [300, 200, 200, 16],
            [200, 200, 400, 400],
        ],
    ],
    [
        "bottom-left",
        [
            [360, 200, 140, 240],
            [260, 200, 240, 240],
            [484, 200, 16, 16],
            [100, 200, 400, 400],
        ],
    ],
    [
        "left",
        [
            [360, 200, 140, 200],
            [360, 230, 140, 140],
            [484, 200, 16, 200],
            [0, 50, 500, 500],
        ],
    ],
    [
        "top-left",
        [
            [360, 240, 140, 160],
            [340, 240, 160, 160],
            [484, 384, 16, 16],
            [100, 0, 400, 400],
        ],
    ],
] as const)(
    "move the %s of a part, the opposite kept",
    ([side, expected]: readonly [CropPosition, readonly (readonly number[])[]]) => {
        const defaultValue = { x: 300, y: 200, width: 200, height: 200 };
        const free = cropper({ defaultValue });
        const ratio = cropper({ defaultValue, aspectRatio: 1 });

        expect([
            after(free, () => free.resizeBy(side, 60, 40)),
            after(ratio, () => ratio.resizeBy(side, 60, 40)),
            after(free, () =>
                free.resizeBy(
                    side,
                    side.includes("left") ? 9999 : -9999,
                    side.includes("top") ? 9999 : -9999,
                ),
            ),
            after(ratio, () =>
                ratio.resizeBy(
                    side,
                    side.includes("left") ? -9999 : 9999,
                    side.includes("top") ? -9999 : 9999,
                ),
            ),
        ]).toEqual(expected);
    },
);

test("turn and mirror a part", () => {
    const crop = cropper({ defaultValue: { x: 10, y: 20, width: 300, height: 200 } });

    expect([
        after(crop, () => crop.rotate()),
        after(crop, () => crop.flip()),
        after(crop, () => crop.flip()),
        after(crop, () => crop.rotate(-1)),
        after(crop, () => crop.reset()),
    ]).toEqual([
        [380, 10, 200, 300],
        [20, 10, 200, 300],
        [380, 10, 200, 300],
        [10, 20, 300, 200],
        [0, 0, 800, 600],
    ]);
});

test("turn a mirrored image", () => {
    const crop = cropper({ defaultValue: { x: 10, y: 20, width: 300, height: 200 } });
    const state = (): readonly unknown[] => [
        crop.rotation(),
        crop.mirror().horizontal,
        crop.mirror().vertical,
        ...read(crop.area()),
    ];
    const states: (readonly unknown[])[] = [];
    for (const change of [
        () => crop.flip(),
        () => crop.rotate(),
        () => crop.flip("vertical"),
        () => crop.rotate(),
    ]) {
        change();
        flush();
        states.push(state());
    }

    expect(states).toEqual([
        [0, true, false, 490, 20, 300, 200],
        [270, true, false, 380, 490, 200, 300],
        [270, true, true, 380, 10, 200, 300],
        [0, true, true, 490, 380, 300, 200],
    ]);
});

test("follow owner rotation", () => {
    const given: unknown[] = [];
    const crop = cropper({
        rotation: 90,
        flip: { horizontal: true, vertical: false },
        minWidth: 300,
        minHeight: 100,
        onRotationChange: (rotation) => void given.push(rotation),
        onFlipChange: (flip) => void given.push(flip),
        onZoomChange: (zoom) => void given.push(zoom),
    });
    crop.rotate();
    crop.flip();
    crop.zoomTo(9);
    flush();

    expect([crop.turned(), crop.maxZoom(), given]).toEqual([
        { width: 600, height: 800 },
        2,
        [0, { horizontal: false, vertical: false }, 2],
    ]);
});

test("report the settled part", () => {
    const committed: (readonly number[])[] = [];
    const crop = cropper({
        defaultValue: { x: 10, y: 20, width: 300, height: 200 },
        onValueCommitted: (value) => void committed.push(read(value)),
    });
    crop.moveBy(5, 5);
    crop.commit();
    crop.rotate();
    crop.flip();
    crop.reset();

    expect(committed).toEqual([
        [15, 25, 300, 200],
        [375, 15, 200, 300],
        [25, 15, 200, 300],
        [0, 0, 800, 600],
    ]);
});

test("place frame over image", () => {
    const moving = cropper({ defaultValue: { x: 400, y: 300, width: 400, height: 300 } });
    const still = cropper({ fixedCropArea: true, aspectRatio: 1 });
    expect([placed(moving), placed(still)]).toEqual([
        [200, 200, 176, 132, 24, 68, 0.44],
        [24, 24, 352, 352, -34.67, 24, 0.59],
    ]);
});

test("ignore a disabled cropper", () => {
    const given: CropArea[] = [];
    const crop = cropper({ disabled: true, onValueChange: (value) => void given.push(value) });

    expect([after(crop, () => crop.moveBy(5, 5)), given]).toEqual([[0, 0, 800, 600], []]);
});
