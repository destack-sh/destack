import type { Environment } from "@destack/environment";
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

/** A development page's reload stream, sending a change once its origin serves another build. */
export class ReloadStream {
    /** The stream's address, with the page's build. */
    readonly url: string;
    /** The page's build, which the origin compares with the one it serves. */
    readonly #build: string;
    /** The network that opens the stream, the page's navigation and the clock. */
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

    /** Reload the page once the stream sends a change, reopening it each time it is lost. */
    async follow(signal: AbortSignal): Promise<void> {
        const { network, navigation, clock, telemetry } = this.#environment;
        while (!signal.aborted) {
            // open the stream, a lost origin ending it at once
            const response = await network.fetch(new Request(this.url, { signal })).then(
                (opened) => opened,
                () => undefined,
            );

            // refuse a refused stream, which reopening would only meet again
            if (response !== undefined && !response.ok) {
                throw ViewError.of(
                    "RESPONSE_INVALID",
                    `reload stream is invalid: its origin answered '${String(response.status)}'`,
                );
            }

            // read the stream to its end, a lost origin ending it early
            const text = await (response?.text() ?? Promise.resolve("")).then(
                (read) => read,
                () => "",
            );

            // reload on a change, else wait and reopen the lost stream
            if (ReloadStream.isChanged(text)) {
                TelemetryScope.of(import.meta.destack.package, telemetry).log.info(
                    "destack.view.reload",
                    { "url.full": navigation.currentEntry.url, "destack.build": this.#build },
                );
                navigation.reload();

                return;
            }
            // the sleep ends early, rejecting, once the page stops the stream
            await clock.sleep(RECONNECT_MILLISECONDS, signal).catch(() => undefined);
        }
    }

    /** Decide whether a stream's text sends a change: an event frame of the reload event. */
    static isChanged(text: string): boolean {
        return text
            .split("\n\n")
            .some((frame) => frame.split("\n").includes(`event: ${RELOAD_EVENT}`));
    }
}
