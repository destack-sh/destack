import { InstallationOrigin } from "@destack/account/address";
import { HOST_PARAMETER } from "../declare/context.ts";
import { ViewEvent } from "./message.ts";

/** The installation of the page's own space that frames the page, by its origin. */
export class PageHost {
    /** The host's origin. */
    readonly origin: string;

    /** Take the host at an origin. */
    constructor(origin: string) {
        this.origin = origin;
    }

    /** Read the host a page's address names, an installation of the page's own space. */
    static of(url: URL): PageHost | undefined {
        // NOTE #Security: only an installation of the page's own space may host it and hear its events
        const asked = URL.parse(url.searchParams.get(HOST_PARAMETER) ?? "");

        return asked !== null && InstallationOrigin.isSameSpace(url, asked)
            ? new PageHost(asked.origin)
            : undefined;
    }

    /** Send the host an event of the page, none where nothing frames the page. */
    send(event: ViewEvent): void {
        ViewEvent.send(event, this.origin);
    }

    /** Tell the host the page's title, then each title after, until the signal. */
    follow(document: Document, signal: AbortSignal): void {
        // send the first screen's title
        this.send({ destack: "title", title: document.title });

        // send each title the page moves to
        let title = document.title;
        const observer = new MutationObserver(() => {
            if (document.title !== title) {
                title = document.title;
                this.send({ destack: "title", title });
            }
        });
        observer.observe(document.head, { subtree: true, childList: true, characterData: true });
        signal.addEventListener("abort", () => observer.disconnect(), { once: true });
    }
}
