/** A backdrop's box in CSS pixels. */
export type BackdropSize = { readonly width: number; readonly height: number };

/**
 * Size a canvas to its box at the screen's density, then answer its context in CSS pixels.
 *
 * A static page inlines it by its source, so it reads nothing but the canvas.
 */
export function fit(
    canvas: HTMLCanvasElement,
    box?: BackdropSize,
): { context: CanvasRenderingContext2D; size: BackdropSize } | undefined {
    // skip a canvas without a context or a box
    const context = canvas.getContext("2d");
    const ratio = globalThis.devicePixelRatio || 1;
    const size = box ?? { width: canvas.clientWidth, height: canvas.clientHeight };
    if (context === null || size.width === 0 || size.height === 0) {
        return undefined;
    }

    // match the bitmap to the box's device pixels, clearing in place when the size holds
    const pixelWidth = Math.round(size.width * ratio);
    const pixelHeight = Math.round(size.height * ratio);
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
        canvas.width = pixelWidth;
        canvas.height = pixelHeight;
        context.setTransform(ratio, 0, 0, ratio, 0, 0);
    }
    // reset transform and clear the existing bitmap
    else {
        context.setTransform(ratio, 0, 0, ratio, 0, 0);
        context.clearRect(0, 0, size.width, size.height);
    }

    return { context, size };
}

/**
 * Resolve CSS colours where a canvas stands, such as a theme's `light-dark()` variables.
 *
 * A static page inlines it by its source, so it reads nothing but its arguments.
 */
export function resolve<Name extends string>(
    canvas: HTMLCanvasElement,
    colors: Readonly<Record<Name, string>>,
): Record<Name, string> {
    // set each colour as the canvas's own, and read it back computed
    const resolved: Record<Name, string> = { ...colors };
    for (const name in resolved) {
        canvas.style.color = resolved[name];
        resolved[name] = getComputedStyle(canvas).color;
    }
    canvas.style.removeProperty("color");

    return resolved;
}
