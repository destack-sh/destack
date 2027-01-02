import type { LookupObject } from "../scope/lookup.ts";
import { ObjectPermalink } from "@destack/object";
import { HOME_INSTALLATION } from "@destack/account/object";
import { principal } from "@destack/access";
import { present, type schema } from "@destack/schema";
import type { ObjectReference } from "@destack/sync";
import { ViewAddress } from "../declare/address.ts";
import type { RouteParameters, View } from "../declare/view.ts";
import { FrameNavigation } from "../frame/navigation.ts";
import { FramePlacement } from "../frame/placement.ts";
import { useShell } from "../frame/shell.tsx";
import { useEnvironment, useMount } from "../page/context.ts";
import { ViewError } from "../error/error.ts";
import { useLocation, type ViewDestination } from "./location.ts";

/** The attributes that link an anchor to a location of a view. */
export interface LinkAttributes {
    /** The location's address, at the shell where one frames the view. */
    readonly href: string;
    /** The path of the object the location shows, which the actions on the link read. */
    readonly [ObjectPermalink.attribute]: string | undefined;
    /** Move the page for a plain primary click. */
    readonly onClick: (event: MouseEvent) => void;
}

/** Where an object opens: where a frame places it, or beside the page that links it. */
export type LinkPlacement = FramePlacement | "peek";

/** Link anchors to locations of a view and to objects, and open objects without an anchor. */
export interface ViewLink<State extends schema.Object> {
    /** Link an anchor to a location of the view. */
    <Declared extends RouteParameters>(to: ViewDestination<State, Declared>): LinkAttributes;
    /** Link an anchor to an object, none for a person or an agent without a route of the view. */
    readonly object: (object: ObjectReference, found?: LookupObject) => LinkAttributes | undefined;
    /** Link an anchor to a location above the page, stepping back where it is the entry behind. */
    readonly up: <Declared extends RouteParameters>(
        to: ViewDestination<State, Declared>,
    ) => LinkAttributes;
    /** Open an object: on the view's route showing it here, else through the shell. */
    readonly open: (object: ObjectReference, placement: LinkPlacement) => void;
    /** Open an object here and move the focus into it, through the shell that frames the view. */
    readonly enter: (object: ObjectReference) => void;
    /** Show the page at a path of the space, such as another app's list. */
    readonly show: (path: string, placement: FramePlacement) => void;
}

/** Link anchors to locations of a view and to objects: real addresses, moved within the page. */
export function useLink<State extends schema.Object>(view: View<State>): ViewLink<State> {
    // read the view's moves, its host, and the shell the browser connects to it, if any
    const [, navigate] = useLocation(view);
    const mount = useMount();
    const shell = useShell();
    const environment = useEnvironment();

    // write the path of a location of the view at the space's origin
    const pathOf = <Declared extends RouteParameters>(
        to: ViewDestination<State, Declared>,
    ): string => {
        const { installation, root } = mount().context;
        const address = new URL(navigate.href(to), environment.navigation.currentEntry.url);

        return ViewAddress.path({
            installation: installation.name,
            path: FrameNavigation.path(address, root),
        });
    };

    // write a location's address, at the shell where one frames the view
    const addressOf = <Declared extends RouteParameters>(
        to: ViewDestination<State, Declared>,
    ): string => {
        const host = view.render.mode === "static" ? null : mount().host;

        return host === null ? navigate.href(to) : new URL(pathOf(to), host.origin).href;
    };

    // link a location of the view, moved within the page
    const link = <Declared extends RouteParameters>(
        to: ViewDestination<State, Declared>,
        move: () => void = () => navigate(to, { history: "push" }),
    ): LinkAttributes => ({
        href: addressOf(to),
        [ObjectPermalink.attribute]: shownBy(to),
        onClick: (event: MouseEvent) => {
            // leave a handled click, and any other button to the browser
            if (event.defaultPrevented || event.button !== 0) {
                return;
            }

            // move the page
            const placement = FramePlacement.of(event);
            if (placement === "here") {
                event.preventDefault();
                move();
            }
            // show it where the click asks through the shell
            else if (shell !== null) {
                event.preventDefault();
                shell.show(pathOf(to), placement);
            }
        },
    });

    // read the host the shell opens an object at, failing without one
    const hostOf = (object: ObjectReference) => {
        const { host } = mount();
        if (host === null) {
            throw ViewError.of(
                "SHELL_REQUIRED",
                `shell is required: a link to ${object.type} '${object.id}' needs one`,
            );
        }

        return host;
    };

    // open an object on the view's route here, else in Home through the shell
    const open = (object: ObjectReference, placement: LinkPlacement): void => {
        const destination = view.destination(object);
        // move the view's own route here
        if (destination !== undefined && placement === "here") {
            navigate(destination, { history: "push" });
        }
        // show it beside the page
        else if (destination !== undefined && placement === "peek") {
            navigate.peek(destination);
        }
        // open any other placement through Home, such as a tab beside the view
        else {
            present(shell, "the shell").open(object, placement === "peek" ? "here" : placement);
        }
    };

    // link an object to the view's route showing it, else to Home, which the shell opens it in
    const objectLink = (
        object: ObjectReference,
        found?: LookupObject,
    ): LinkAttributes | undefined => {
        // link the view's own route
        const destination = view.destination(object, found?.row);
        if (destination !== undefined) {
            return link(destination);
        }
        // link no person or agent, which no app has a page of
        else if (principal.user.is(object) || principal.agent.is(object)) {
            return undefined;
        }

        // link the object at the shell, else at the host
        return {
            href:
                shell === null
                    ? new URL(
                          ViewAddress.path({
                              installation: HOME_INSTALLATION,
                              path: ObjectPermalink.of(object),
                          }),
                          hostOf(object).origin,
                      ).href
                    : shell.address(object),
            [ObjectPermalink.attribute]: ObjectPermalink.of(object),
            onClick: (event: MouseEvent) => {
                if (!event.defaultPrevented && event.button === 0) {
                    event.preventDefault();
                    open(object, FramePlacement.of(event));
                }
            },
        };
    };

    // link a location above the page
    const up = <Declared extends RouteParameters>(to: ViewDestination<State, Declared>) =>
        link(to, () => navigate.up(to));

    // enter an object here
    const enter = (object: ObjectReference): void => {
        // enter through the shell, which focuses the frame
        if (shell !== null) {
            shell.open(object, "here");
        }
        // open it here without a shell
        else {
            open(object, "here");
        }
    };

    // show a page of the space through the shell
    const show = (path: string, placement: FramePlacement): void =>
        present(shell, "the shell").show(path, placement);

    return Object.assign(link, { object: objectLink, up, open, enter, show });
}

/** Write the path of the last object a location's route shows, none on the current route. */
function shownBy<State extends schema.Object, Declared extends RouteParameters>(
    to: ViewDestination<State, Declared>,
): string | undefined {
    if (to.route === undefined) {
        return undefined;
    }
    const objects = to.route.objects(to.parameters);

    // take the last of its parameters
    const last = Object.keys(to.route.parameters)
        .flatMap((name) => objects[name] ?? [])
        .at(-1);

    return last === undefined ? undefined : ObjectPermalink.of(last);
}
