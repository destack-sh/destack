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
    /** The stream's address, with the page's build. */
    readonly url: string;
    /** The page's build, which the origin compares with the one it serves. */
    readonly #build: string;
    /** The page's environment. */
    readonly #environment: Pick<
        Environment<BrowserCapability>,
        "network" | "navigation" | "clock" | "telemetry" | "locks"
    >;

    /** Address the stream at an origin's reload path for the page's build. */
    constructor(
        path: string,
        build: string,
        environment: Pick<
            Environment<BrowserCapability>,
            "network" | "navigation" | "clock" | "telemetry" | "locks"
        >,
    ) {
        // add the page's build to the path
        this.url = `${path}?${new URLSearchParams({ [BUILD_PARAMETER]: build }).toString()}`;
        this.#build = build;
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
                    { "url.full": navigation.currentEntry.url, "destack.build": this.#build },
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

/** The builds on a page: its own and its attached views'. */
export class PageBuilds {
    /** Whether the origin serves another build than one on the page. */
    readonly isOutdated: Accessor<boolean>;
    /** Mark the page outdated. */
    readonly #outdate: () => void;
    /** The builds the page follows, by their reload path and build. */
    readonly #builds = new Set<string>();
    /** The catalog JSON bodies fetched on this page, by URL. */
    readonly #catalogs = new Map<string, Promise<unknown>>();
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

    /** Report whether no other page of the origin is open. */
    async #isAlone(): Promise<boolean> {
        const { held } = await this.#environment.locks.query();

        return held.filter(({ name }) => name === PAGE_LOCK).length <= 1;
    }

    /** Reload the page once nobody uses it, marking it outdated until then. */
    async #renew(signal: AbortSignal): Promise<void> {
        // leave a page in a frame to the shell around it
        const { display, navigation } = this.#environment;
        if (window.parent !== window) {
            this.#outdate();

            return;
        }

        // offer first on a page a reload brought here, which would reload without end
        let isOffering = isReloaded();
        while (!signal.aborted) {
            // look for other pages, whose device a new build would take
            const isAlone = await this.#isAlone();
            if (signal.aborted) {
                return;
            }

            // read whether the person left it or never touched it
            const isTouched = navigator.userActivation.hasBeenActive;
            const isLeft =
                display.visibility() === "hidden" && !isTextField(document.activeElement);

            // reload it where nothing is lost
            const isUnused = (isLeft || !isTouched) && !isBusy(isTouched);
            if (!isOffering && isAlone && isUnused) {
                navigation.reload();

                return;
            }

            // offer the reload
            this.#outdate();

            // look again the next time the person leaves it
            await display.until("visible", signal);
            await display.until("hidden", signal);
            isOffering = false;
        }
    }

    /** Fetch and cache one catalog JSON body by URL on this page, evicting on failure. */
    catalog(url: string, path: string): Promise<unknown> {
        // reuse an in-flight or resolved catalog body, evicting on failure
        let pending = this.#catalogs.get(url);
        if (pending === undefined) {
            pending = this.#environment.network
                .fetch(new Request(url))
                .then(async (response) => {
                    if (!response.ok) {
                        throw ViewError.peer(
                            "CATALOG",
                            response.status,
                            `could not read the catalog at '${path}': status ${response.status}`,
                        );
                    }

                    const parsed: unknown = await response.json();

                    return parsed;
                })
                .catch((error: unknown) => {
                    if (this.#catalogs.get(url) === pending) {
                        this.#catalogs.delete(url);
                    }
                    throw error;
                });
            this.#catalogs.set(url, pending);
        }

        return pending;
    }
}

/** Report whether a reload brought the page here. */
function isReloaded(): boolean {
    return performance
        .getEntriesByType("navigation")
        .some((entry) => "type" in entry && entry.type === "reload");
}

/** Report whether a reload may lose unsaved work, an open layer, a frame's state or a sound. */
function isBusy(isTouched: boolean): boolean {
    // count each frame of another origin, which nobody touched before the page around it
    const frames = [...document.querySelectorAll("iframe")];
    const isFraming = frames.some((frame) => frame.contentDocument === null);

    // count what plays
    const media = [...document.querySelectorAll<HTMLMediaElement>("audio, video")];
    const isPlaying = media.some((each) => !each.paused);

    return isPageLeaveBlocked() || isEscapeTaken() || (isTouched && isFraming) || isPlaying;
}
