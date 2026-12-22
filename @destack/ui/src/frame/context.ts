import { createContext } from "@destack/view";
import type { View } from "@destack/view/declare";

/** The view a frame shows, absent outside a frame. */
export const FrameContext = createContext<View | undefined>(undefined);
