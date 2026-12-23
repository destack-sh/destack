import { createContext, useContext } from "@destack/view";
import type { View } from "@destack/view/declare";

/** The view a frame shows, null outside a frame. */
export const FrameContext = createContext<View | null>(null);

/** Read the view of the nearest frame, refusing a caller outside one. */
export function useFrame(): View {
    const view = useContext(FrameContext);
    if (view === null) {
        throw new TypeError("a frame's part needs a frame around it");
    }

    return view;
}
