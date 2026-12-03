import * as style from "@destack/style";
import { surface } from "../layout/lattice.stylex";

/** The lattice cells under the sky, left clear so the sky shows through them. */
export const clearCells = style.createTheme(surface, { cell: "transparent" });
