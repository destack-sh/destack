import { createContext } from "@destack/view";
import type { View } from "@destack/view/declare";

/** The view a frame shows, null outside a frame. */
export const FrameContext = createContext<View | null>(null);
