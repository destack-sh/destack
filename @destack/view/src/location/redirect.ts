import { httpHeader, httpStatus, isServer, type JSX } from "../solid/component.ts";
import { onSettled } from "../solid/reactive.ts";
import { useEnvironment } from "../page/context.ts";

/** The status a redirect answers with: See Other, which loads its location with GET. */
const SEE_OTHER = 303;

/** The properties of a redirect: where the page goes instead. */
export interface RedirectProperties {
    /** The URL the page goes to. */
    readonly href: string;
}

/**
 * Send the page elsewhere, in place of its own entry.
 *
 * A server answers with the redirect before the page streams.
 * Past that, the browser loads it once hydrated.
 */
export function Redirect(properties: RedirectProperties): JSX.Element {
    // answer the request with the redirect, which a response takes until it streams,
    //  reading where it goes first so a pending location sets nothing
    if (isServer) {
        const { href } = properties;
        httpStatus(SEE_OTHER);
        httpHeader("Location", href);
    }
    // load the location in place of the page in a browser, once the page settled
    else {
        const { navigation } = useEnvironment();
        onSettled(() => navigation.replace(properties.href));
    }

    return undefined;
}
