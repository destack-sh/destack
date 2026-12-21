import type { Environment } from "@destack/environment";
import { Version } from "@destack/schema";
import { type Accessor, createSignal } from "solid-js";
import { TelemetryScope } from "@destack/telemetry";
import type { BrowserCapability } from "@destack/environment/browser";
import { BUILD_PARAMETER, RELOAD_EVENT } from "../declare/context.ts";
import { ViewError } from "../error/error.ts";

/**
 * The wait before reopening a lost reload stream.
 *
 * Browsers wait this long to reconnect an `EventSource`: Chromium 3 s, HTML "a few seconds".
 */
const RECONNECT_MILLISECONDS = 3_000;

/** The status of an origin that is down for a moment, such as during a publish, per RFC 9110. */
const UNAVAILABLE_STATUS = 503;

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
        "network" | "navigation" | "clock" | "telemetry"
    >;

    /** Address the stream at an origin's reload path for the page's build. */
    constructor(
        path: string,
        build: string,
        environment: Pick<
            Environment<BrowserCapability>,
            "network" | "navigation" | "clock" | "telemetry"
        >,
    ) {
        // add the page's build to the path
        this.url = `${path}?${new URLSearchParams({ [BUILD_PARAMETER]: build }).toString()}`;
        this.#build = build;
        this.#environment = environment;
    }

    /** Follow the stream until a change or a stop, reopening it when lost. */
    async follow(signal: AbortSignal): Promise<ReloadEnd> {
        const { network, navigation, clock, telemetry } = this.#environment;
        while (!signal.aborted) {
            // open the stream, or read a lost or unavailable origin as an ended stream
            const response = await network.fetch(new Request(this.url, { signal })).then(
                async (opened) => {
                    // free an unavailable answer's body before reading it as lost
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
    /** The page's environment. */
    readonly #environment: Pick<
        Environment<BrowserCapability>,
        "network" | "navigation" | "clock" | "telemetry"
    >;

    /** Start with every build on the page current. */
    constructor(
        environment: Pick<
            Environment<BrowserCapability>,
            "network" | "navigation" | "clock" | "telemetry"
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

        // NOTE #Robustness: each build holds one stream, a connection apiece on HTTP/1.1
        new ReloadStream(path, build, this.#environment)
            .follow(signal)
            .then((ending) => {
                // leave a stopped page
                if (ending === "stop") {
                    return;
                }
                // reload a development page at once
                else if (!Version.isRelease(release)) {
                    this.#environment.navigation.reload();
                }
                // mark a release page outdated
                else {
                    this.#outdate();
                }
            })
            .catch(reportError);
    }
}
