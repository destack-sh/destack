import { isServer } from "@solidjs/web";
import * as style from "@destack/style";
import type { JSX } from "../solid/component.ts";
import { OpenRequest, type ViewAddress } from "../declare/address.ts";
import { createEffect, onCleanup } from "../solid/reactive.ts";
import { InstallationOrigin } from "@destack/account/address";
import { ViewEvent } from "../page/message.ts";
import { useEnvironment } from "../page/context.ts";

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
export function Frame(properties: {
    /** The view to open. */
    readonly address: ViewAddress;
    /** The revision the installation serves, whose change opens the view again. */
    readonly revision?: string | undefined;
    /** The frame's accessible name, such as the installation's title. */
    readonly title: string;
    /** Take each event the framed view sends, such as its title. */
    readonly onEvent?: (event: ViewEvent) => void;
    /** Styles beside the frame's own. */
    readonly xstyle?: style.Styles;
}): JSX.Element {
    // open the view again at each new revision the installation serves
    let frame: HTMLIFrameElement | undefined;
    let opened = properties.revision;
    createEffect(
        () => properties.revision,
        (revision) => {
            if (frame !== undefined && revision !== opened) {
                opened = revision;
                frame.src = OpenRequest.path({ kind: "view", address: properties.address });
            }
        },
    );

    // take the events of this frame's own window in the browser, from an installation of the page's own space
    if (!isServer) {
        const { navigation } = useEnvironment();
        const receive = (event: MessageEvent<unknown>) => {
            // NOTE #Security: a frame navigated elsewhere is no installation of the space, as PageHost sends to one alone
            const isOwn =
                frame !== undefined &&
                event.source === frame.contentWindow &&
                InstallationOrigin.isSameSpace(
                    new URL(navigation.currentEntry.url),
                    new URL(event.origin),
                );
            const received = isOwn ? ViewEvent.read(event, event.origin) : undefined;
            if (received !== undefined) {
                properties.onEvent?.(received);
            }
        };
        window.addEventListener("message", receive);
        onCleanup(() => window.removeEventListener("message", receive));
    }

    return (
        <iframe
            ref={frame}
            src={OpenRequest.path({ kind: "view", address: properties.address })}
            title={properties.title}
            allow="clipboard-read; clipboard-write; fullscreen"
            {...style.attrs([styles.frame, properties.xstyle])}
        />
    );
}
