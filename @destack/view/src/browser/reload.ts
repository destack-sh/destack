import { type Environment, waitAborted } from "@destack/environment";
import { Version } from "@destack/schema";
import { type Accessor, createSignal } from "solid-js";
import { TelemetryScope } from "@destack/telemetry";
import type { BrowserCapability } from "@destack/environment/browser";
import { BUILD_PARAMETER, RELOAD_EVENT } from "../declare/context.ts";
import { ViewError } from "../error/error.ts";
import { isPageLeaveBlocked } from "../location/leave.ts";
import { isTextField } from "../page/action.ts";
import { isEscapeTaken } from "../primitives/escape.ts";

/**
 * The wait before reopening a lost reload stream.
 *
 * Browsers wait this long to reconnect an `EventSource`: Chromium 3 s, HTML "a few seconds".
 */
const RECONNECT_MILLISECONDS = 3_000;

/** The status of a briefly unavailable origin (RFC 9110). */
const UNAVAILABLE_STATUS = 503;

/** The lock each open page of an origin shares while it lives. */
const PAGE_LOCK = "destack:page";

/** How a reload stream ends: a change of build, or the page's stop. */
export type ReloadEnd = "change" | "stop";

/** A page's reload stream, ending once its origin serves another build. */
export class ReloadStream {
    /** The stream's address, with the link of the page's build. */
    readonly url: string;
    /** The link of the page's build, which the origin compares with the one it serves. */
    readonly #link: string;
    /** The page's environment. */
    readonly #environment: Pick<
        Environment<BrowserCapability>,
        "network" | "navigation" | "clock" | "telemetry" | "locks"
    >;

    /** Address the stream at an origin's reload path for the link of the page's build. */
    constructor(
        path: string,
        link: string,
        environment: Pick<
            Environment<BrowserCapability>,
            "network" | "navigation" | "clock" | "telemetry" | "locks"
        >,
    ) {
        // add the link to the path
        this.url = `${path}?${new URLSearchParams({ [BUILD_PARAMETER]: link }).toString()}`;
        this.#link = link;
        this.#environment = environment;
    }

    /** Follow the build until a change or a stop, with one stream among the browser's tabs. */
    async follow(signal: AbortSignal): Promise<ReloadEnd> {
        // wait while another tab reads the stream: browsers open six HTTP/1.1 connections per origin
        const { locks } = this.#environment;

        return await locks
            .request(this.url, { signal }, async () => await this.#read(signal))
            .catch((error: unknown) => {
                // stop waiting once the page stops
                if (signal.aborted) {
                    return "stop";
                }
                throw error;
            });
    }

    /** Read the stream until a change or a stop, reopening it when lost. */
    async #read(signal: AbortSignal): Promise<ReloadEnd> {
        const { network, navigation, clock, telemetry } = this.#environment;
        while (!signal.aborted) {
            // open the stream
            const response = await network.fetch(new Request(this.url, { signal })).then(
                async (opened) => {
                    // read an unavailable origin as lost
                    if (opened.status === UNAVAILABLE_STATUS) {
                        await opened.body?.cancel();

                        return undefined;
                    }

                    return opened;
                },
                () => undefined,
            );

            // refuse a refused stream, since a reopened stream meets the same refusal
            if (response !== undefined && !response.ok) {
                throw ViewError.of(
                    "RESPONSE_INVALID",
                    `reload stream is invalid: its origin returned '${String(response.status)}'`,
                );
            }

            // read the stream to the end, or to the loss of the origin
            const text = await (response?.text() ?? Promise.resolve("")).then(
                (read) => read,
                () => "",
            );

            // end on a change
            if (ReloadStream.isChanged(text)) {
                TelemetryScope.of(import.meta.destack.package, telemetry).log.info(
                    "destack.view.outdated",
                    { "url.full": navigation.currentEntry.url, "destack.link": this.#link },
                );

                return "change";
            }

            // wait before reopening, and stop once the page stops the stream
            await clock.sleep(RECONNECT_MILLISECONDS, signal).catch((error: unknown) => {
                if (!signal.aborted) {
                    throw error;
                }
            });
        }

        return "stop";
    }

    /** Check whether the text of a stream has a frame of the reload event. */
    static isChanged(text: string): boolean {
        return text
            .split("\n\n")
            .some((frame) => frame.split("\n").includes(`event: ${RELOAD_EVENT}`));
    }
}

/** A page's update: whether its origin serves a later build, and the reload to it. */
export class PageUpdate {
    /** Whether the origin serves another build than one on the page. */
    readonly isOutdated: Accessor<boolean>;
    /** Mark the page outdated. */
    readonly #outdate: () => void;
    /** The builds the page follows, by their reload path and build. */
    readonly #builds = new Set<string>();
    /** The page's environment. */
    readonly #environment: Pick<
        Environment<BrowserCapability>,
        "network" | "navigation" | "clock" | "telemetry" | "locks" | "display"
    >;

    /** Start with every build on the page current. */
    constructor(
        environment: Pick<
            Environment<BrowserCapability>,
            "network" | "navigation" | "clock" | "telemetry" | "locks" | "display"
        >,
    ) {
        // start every build current
        const [isOutdated, setOutdated] = createSignal(false, { ownedWrite: true });
        this.isOutdated = isOutdated;
        this.#outdate = () => setOutdated(true);
        this.#environment = environment;
    }

    /** Follow a build of the page at its origin's reload path until the signal aborts. */
    follow(path: string, build: string, release: string, signal: AbortSignal): void {
        // follow each build once
        const key = `${path} ${build}`;
        if (this.#builds.has(key)) {
            return;
        }
        this.#builds.add(key);

        // count the page among its origin's open pages with its first build
        if (this.#builds.size === 1) {
            this.#stand(signal).catch(reportError);
        }

        // mark or reload the page once its build changes
        new ReloadStream(path, build, this.#environment)
            .follow(signal)
            .then(async (ending) => {
                // leave a stopped page
                if (ending === "stop") {
                    return;
                }
                // reload a development page at once
                else if (!Version.isRelease(release)) {
                    this.#environment.navigation.reload();
                }
                // renew a release page
                else {
                    await this.#renew(signal);
                }
            })
            .catch((error: unknown) => {
                if (!signal.aborted) {
                    reportError(error);
                }
            });
    }

    /** Share the lock of the origin's open pages until the signal aborts. */
    async #stand(signal: AbortSignal): Promise<void> {
        const { locks } = this.#environment;
        await locks
            .request(PAGE_LOCK, { mode: "shared", signal }, async () => await waitAborted(signal))
            .catch((error: unknown) => {
                if (!signal.aborted) {
                    throw error;
                }
            });
    }

    /** Report whether a reload loses nothing, here or on another page of the origin. */
    async #isUnused(signal: AbortSignal): Promise<boolean> {
        // look for other pages, whose device a new build would take
        const { held } = await this.#environment.locks.query();
        const isAlone = held.filter(({ name }) => name === PAGE_LOCK).length <= 1;

        return isAlone && !isBusy() && !signal.aborted;
    }

    /** Offer the reload, and reload the page itself once it is hidden with nothing to lose. */
    async #renew(signal: AbortSignal): Promise<void> {
        // leave a page in a frame to the shell around it
        const { display, navigation } = this.#environment;
        if (window.parent !== window) {
            this.#outdate();

            return;
        }

        // reload a hidden page at once, unless a reload just brought it here
        if (display.visibility() === "hidden" && !isReloaded() && (await this.#isUnused(signal))) {
            navigation.reload();

            return;
        }

        // offer the reload unless the page stopped, and look again each time the person leaves it
        if (signal.aborted) {
            return;
        }
        this.#outdate();
        while (!signal.aborted) {
            await display.until("visible", signal);
            await display.until("hidden", signal);
            if (await this.#isUnused(signal)) {
                navigation.reload();

                return;
            }
        }
    }
}

/** Report whether a reload brought the page here, which another would repeat without end. */
function isReloaded(): boolean {
    return performance
        .getEntriesByType("navigation")
        .some((entry) => "type" in entry && entry.type === "reload");
}

/** Report whether a reload may lose typing, unsaved work, an open layer, a frame or a sound. */
function isBusy(): boolean {
    // count each frame of another origin, whose drafts the page cannot read
    const frames = [...document.querySelectorAll("iframe")];
    const isFraming = frames.some((frame) => frame.contentDocument === null);

    // count what plays
    const media = [...document.querySelectorAll<HTMLMediaElement>("audio, video")];
    const isPlaying = media.some((each) => !each.paused);

    // count a field the person typed in as they left
    const isTyping = isTextField(document.activeElement);

    return isTyping || isPageLeaveBlocked() || isEscapeTaken() || isFraming || isPlaying;
}
