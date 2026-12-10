import { present, type schema } from "@destack/schema";
import type { ObjectReference } from "@destack/sync";
import { ObjectPath } from "../declare/address.ts";
import type { ScreenParameters, View } from "../declare/view.ts";
import { FramePlacement } from "../frame/method.ts";
import { useShell } from "../frame/shell.tsx";
import { useMount } from "../page/context.ts";
import { ViewError } from "../error/error.ts";
import { useLocation, type ViewDestination } from "./location.ts";

/** The attributes that link an anchor to a location of a view. */
export interface LinkAttributes {
    /** The location's address, which the browser opens for a modified click. */
    readonly href: string;
    /** Move the page for a plain primary click. */
    readonly onClick: (event: MouseEvent) => void;
}

/** Link anchors to locations of a view and to objects: real addresses, moved within the page. */
export function useLink<State extends schema.Object>(
    view: View<State>,
): <Declared extends ScreenParameters>(
    to: ViewDestination<State, Declared> | ObjectReference,
) => LinkAttributes {
    // read the view's moves, its host, and the shell the browser connects to it, if any
    const [, navigate] = useLocation(view);
    const mount = useMount();
    const shell = useShell();

    // link a location of the view, moved within the page
    const screenLink = <Declared extends ScreenParameters>(
        to: ViewDestination<State, Declared>,
    ): LinkAttributes => ({
        href: navigate.href(to),
        onClick: (event: MouseEvent) => {
            if (!event.defaultPrevented && isPlain(event)) {
                event.preventDefault();
                navigate(to, { history: "push" });
            }
        },
    });

    // link an object to the view's screen showing it, else to Home, which the shell opens it in
    const objectLink = (object: ObjectReference): LinkAttributes => {
        // link the view's own screen
        const destination = view.destination(object);
        if (destination !== undefined) {
            return screenLink(destination);
        }

        // fail without a host around the view
        const { host } = mount();
        if (host === null) {
            throw ViewError.of(
                "SHELL_REQUIRED",
                `shell is required: a link to ${object.type} '${object.id}' needs one`,
            );
        }

        // link Home's screen of the object at the host, opened by the shell where the click asks
        return {
            href: new URL(ObjectPath.of(object), host.origin).href,
            onClick: (event: MouseEvent) => {
                if (!event.defaultPrevented && event.button === 0) {
                    event.preventDefault();
                    present(shell, "the shell").open(object, FramePlacement.of(event));
                }
            },
        };
    };

    return <Declared extends ScreenParameters>(
        to: ViewDestination<State, Declared> | ObjectReference,
    ) => ("packageId" in to ? objectLink(to) : screenLink(to));
}

/** Report whether a click is a plain primary click the page moves for. */
function isPlain(event: MouseEvent): boolean {
    return (
        event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey
    );
}
