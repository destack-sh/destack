import * as style from "@destack/style";
import type { JSX } from "../solid/component.ts";
import type { Address } from "@destack/object";
import { OpenPath } from "../declare/address.ts";
import { createEffect, onCleanup, untrack } from "../solid/reactive.ts";
import type { Frame } from "./frame.ts";

/** The styles of a framed view: it fills its box, without the frame's own border. */
const styles = style.create({
    frame: {
        blockSize: "100%",
        borderWidth: 0,
        display: "block",
        inlineSize: "100%",
    },
});

/** Frame an installation's view on its own origin, opened through the page's open path. */
export function FrameElement(properties: {
    /** The address of the view to open, read as it loads. */
    readonly address: Address;
    /** The revision the installation serves, whose change opens the view again. */
    readonly revision?: string | undefined;
    /** The frame's accessible name, such as the installation's title. */
    readonly title: string;
    /** The framed app as the shell sees it. */
    readonly frame: Frame;
    /** Styles beside the frame's own. */
    readonly xstyle?: style.Styles;
}): JSX.Element {
    // read the framed view's events until the frame goes
    const closing = new AbortController();
    onCleanup(() => closing.abort());

    // open the address once, and again at each new revision the installation serves,
    //  the app moving itself and its shell moving it through the frame in between
    let element: HTMLIFrameElement | undefined;
    let opened = properties.revision;
    createEffect(
        () => properties.revision,
        (revision) => {
            if (element !== undefined && revision !== opened) {
                opened = revision;
                element.src = OpenPath.of(untrack(() => properties.address));
            }
        },
    );

    return (
        <iframe
            ref={(framing) => {
                element = framing;
                properties.frame.attach(framing, closing.signal);
            }}
            src={untrack(() => OpenPath.of(properties.address))}
            title={properties.title}
            allow="clipboard-read; clipboard-write; fullscreen"
            {...style.attrs([styles.frame, properties.xstyle])}
        />
    );
}
