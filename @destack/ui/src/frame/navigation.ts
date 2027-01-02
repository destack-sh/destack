import { useLink } from "@destack/view";
import type { View } from "@destack/view/declare";
import { useHost } from "@destack/view/frame";
import type { ObjectNavigation } from "../object-chip/index.ts";

/** Link and open objects on the view's own route, else at the shell, none without either. */
export function useFrameNavigation(view: View): ObjectNavigation {
    const host = useHost();
    const link = useLink(view);

    return {
        link: (reference, found) =>
            host === null && view.destination(reference) === undefined
                ? undefined
                : link.object(reference, found),
        open: (reference, placement) => link.open(reference, placement),
        enter: (reference) => link.enter(reference),
        show: (path, placement) => link.show(path, placement),
    };
}
