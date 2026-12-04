import type { JSX } from "@solidjs/web";
import type { schema } from "@destack/schema";
import type { ScreenParameters, View } from "../declare/view.ts";
import { omit } from "../solid/reactive.ts";
import { useLocation, type ViewDestination } from "./location.ts";

/** The properties of a link to another location of a view, an anchor's properties included. */
export type LinkProperties<State extends schema.Object, Declared extends ScreenParameters> = Omit<
    JSX.AnchorHTMLAttributes<HTMLAnchorElement>,
    "href"
> & {
    /** The view whose page moves. */
    readonly view: View<State>;
    /** Where the link goes. */
    readonly to: ViewDestination<State, Declared>;
};

/** Link to another location of a view: a real address the browser opens, moved within the page. */
export function Link<State extends schema.Object, Declared extends ScreenParameters>(
    properties: LinkProperties<State, Declared>,
): JSX.Element {
    // move the page for a plain primary click, leaving modified clicks to the browser
    const [, navigate] = useLocation(properties.view);
    const rest = omit(properties, "view", "to", "onClick");
    const click = (event: MouseEvent & { currentTarget: HTMLAnchorElement; target: Element }) => {
        // run the caller's handler first
        const handler = properties.onClick;
        if (typeof handler === "function") {
            handler(event);
        } else if (Array.isArray(handler)) {
            handler[0](handler[1], event);
        }

        // move within the page unless a handler or a modifier asks otherwise
        if (!event.defaultPrevented && isPlain(event)) {
            event.preventDefault();
            navigate(properties.to, { history: "push" });
        }
    };

    return <a data-slot="link" {...rest} href={navigate.href(properties.to)} onClick={click} />;
}

/** Report whether a click is a plain primary click the page moves for. */
function isPlain(event: MouseEvent): boolean {
    return (
        event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey
    );
}
