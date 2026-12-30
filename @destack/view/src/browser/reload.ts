import { type Environment, waitAborted } from "@destack/environment";
import { HOME_INSTALLATION } from "@destack/account/object";
import { JsonValue, Version } from "@destack/schema";
import { type Accessor, createSignal } from "solid-js";
import { TelemetryScope } from "@destack/telemetry";
import type { BrowserCapability } from "@destack/environment/browser";
import {
    BUILD_PARAMETER,
    RELOAD_EVENT,
    ReloadVersions,
    type ViewContext,
} from "../declare/context.ts";
import { ViewError } from "../error/error.ts";
import { isPageLeaveBlocked } from "../location/leave.ts";
import { isTextField } from "../page/action.ts";
import type { ReloadRelease } from "../page/context.ts";
import { isEscapeTaken } from "../primitives/escape.ts";

/**
 * The wait before reopening a lost reload stream.
 *
 * Browsers wait this long to reconnect an `EventSource`: Chromium 3 s, HTML "a few seconds".
 */
const RECONNECT_MILLISECONDS = 3_000;

/** The status of a briefly unavailable origin (RFC 9110). */
const UNAVAILABLE_STATUS = 503;

/** The field of a server-sent event with its data. */
const DATA_FIELD = "data:";

/** The lock each open page of an origin shares while it lives. */
const PAGE_LOCK = "destack:page";

/** How a reload stream ends: a change of build, or the page's stop. */
export type ReloadEnd =
    | {
          readonly kind: "change";
          /** The versions the origin serves now, null where it does not send them. */
          readonly versions: ReloadVersions | null;
      }
    | { readonly kind: "stop" };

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
                    return { kind: "stop" };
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
            const versions = ReloadStream.versions(text);
            if (versions !== undefined) {
                TelemetryScope.of(import.meta.destack.package, telemetry).log.info(
                    "destack.view.outdated",
                    { "url.full": navigation.currentEntry.url, "destack.link": this.#link },
                );

                return { kind: "change", versions };
            }

            // wait before reopening, and stop once the page stops the stream
            await clock.sleep(RECONNECT_MILLISECONDS, signal).catch((error: unknown) => {
                if (!signal.aborted) {
                    throw error;
                }
            });
        }

        return { kind: "stop" };
    }

    /** Read the versions of a stream's reload event, null without data, undefined without one. */
    static versions(text: string): ReloadVersions | null | undefined {
        // find the event
        const frames = text.split("\n\n").map((frame) => frame.split("\n"));
        const event = frames.find((lines) => lines.includes(`event: ${RELOAD_EVENT}`));
        if (event === undefined) {
            return undefined;
        }

        // read its data
        const data = event.find((line) => line.startsWith(DATA_FIELD))?.slice(DATA_FIELD.length);

        return data === undefined || data.trim() === ""
            ? null
            : ReloadVersions.parse(JsonValue.parse(data));
    }
}

/** The reload of a page to the later releases that its origin serves. */
export class Reload {
    /** The releases the origin serves in place of those on the page, the first change first. */
    readonly releases: Accessor<readonly ReloadRelease[]>;
    /** Add a release. */
    readonly #add: (release: ReloadRelease) => void;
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
        const [releases, setReleases] = createSignal<readonly ReloadRelease[]>([], {
            ownedWrite: true,
        });
        this.releases = releases;

        // replace an earlier release of the same package
        this.#add = (release) =>
            setReleases((added) => [
                ...added.filter((each) => each.package !== release.package),
                release,
            ]);
        this.#environment = environment;
    }

    /** Follow a view's build at its origin's reload path until the signal aborts. */
    follow(
        path: string,
        { link, installation }: Pick<ViewContext, "link" | "installation">,
        current: ReloadRelease & { readonly version: Version },
        signal: AbortSignal,
    ): void {
        // mark or reload the page once its build changes
        new ReloadStream(path, link, this.#environment)
            .follow(signal)
            .then(async (ending) => {
                // leave a stopped page
                if (ending.kind === "stop") {
                    return;
                }
                // reload a development page at once
                else if (!Version.isRelease(current.version)) {
                    this.#environment.navigation.reload();
                }
                // renew a release page
                else {
                    const isHome = installation.name === HOME_INSTALLATION;
                    const release = Reload.#release(current, ending.versions, isHome);
                    await this.#renew(release, signal);
                }
            })
            .catch((error: unknown) => {
                if (!signal.aborted) {
                    reportError(error);
                }
            });
    }

    /** Read which release replaced one on the page: its app's, or Destack's own. */
    static #release(
        current: ReloadRelease,
        versions: ReloadVersions | null,
        isHome: boolean,
    ): ReloadRelease {
        // read the app's release without versions
        const version = versions?.version ?? null;
        const isChanged = version !== current.version;
        if (!isHome && isChanged) {
            return { package: current.package, version };
        }

        // read Home's version, or the engine's while Home stays the same
        return { package: null, version: isChanged ? version : (versions?.destack ?? null) };
    }

    /** Count the page among its origin's open pages until the signal aborts. */
    async stand(signal: AbortSignal): Promise<void> {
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
    async #renew(release: ReloadRelease, signal: AbortSignal): Promise<void> {
        // leave a page in a frame to the shell around it
        const { display, navigation } = this.#environment;
        if (window.parent !== window) {
            this.#add(release);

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
        this.#add(release);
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
