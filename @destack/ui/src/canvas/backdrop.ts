import { swatches } from "@destack/theme/swatch";
import { color } from "@destack/theme/tokens.stylex";
import type { CanvasBackdrop } from "./state.ts";

/** Read the color of a backdrop: the page itself, else the tint of its swatch. */
export function backdropFill(name: CanvasBackdrop["color"]): string {
    return name === "background" ? color.background : swatches[name].tint;
}
