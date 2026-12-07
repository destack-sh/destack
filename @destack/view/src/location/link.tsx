import type { schema } from "@destack/schema";
import type { ScreenParameters, View } from "../declare/view.ts";
import { useLocation, type ViewDestination } from "./location.ts";

/** The attributes that link an anchor to a location of a view. */
export interface LinkAttributes {
    /** The location's address, which the browser opens for a modified click. */
    readonly href: string;
    /** Move the page for a plain primary click. */
    readonly onClick: (event: MouseEvent) => void;
}

/** Link anchors to locations of a view: a real address the browser opens, moved within the page. */
export function useLink<State extends schema.Object>(
    view: View<State>,
): <Declared extends ScreenParameters>(to: ViewDestination<State, Declared>) => LinkAttributes {
    const [, navigate] = useLocation(view);

    return <Declared extends ScreenParameters>(to: ViewDestination<State, Declared>) => ({
        href: navigate.href(to),
        onClick: (event: MouseEvent) => {
            // move within the page unless a handler or a modifier asks otherwise
            if (!event.defaultPrevented && isPlain(event)) {
                event.preventDefault();
                navigate(to, { history: "push" });
            }
        },
    });
}

/** Report whether a click is a plain primary click the page moves for. */
function isPlain(event: MouseEvent): boolean {
    return (
        event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey
    );
}
