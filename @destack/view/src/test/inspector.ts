import { SourceMap } from "node:module";
import { testHost } from "@destack/test/host";
import { schema } from "@destack/schema";
import type { CDPSession } from "playwright";

/** The milliseconds a page has to pause and answer, long past a busy page's next interrupt. */
const PAUSE_TIME = 5000;

/** The stacks a report takes of a page, enough to tell a loop from a single moment. */
const SAMPLES = 3;

/** The milliseconds a page runs between samples, long enough to move on within a loop. */
const SAMPLE_GAP = 100;

/** The frames a report lists from each end of a stack: where it runs, and what began it. */
const STACK_ENDS = 15;

/** A frame of a paused page's stack, as the DevTools protocol gives it. */
interface CallFrame {
    /** The function running, empty for an anonymous one. */
    readonly functionName: string;
    /** Where in its script it runs, zero-based. */
    readonly location: {
        readonly scriptId: string;
        readonly lineNumber: number;
        readonly columnNumber?: number | undefined;
    };
}

/** A script a page parsed, as the DevTools protocol gives it. */
interface Script {
    /** The script's URL, empty for one without. */
    readonly url: string;
    /** The URL of its source map, empty or absent without one. */
    readonly sourceMapURL?: string | undefined;
}

/** A source map as a script's map file holds it. */
const SourceMapPayload = schema.looseObject({
    version: schema.number(),
    file: schema.string().default(""),
    sourceRoot: schema.string().default(""),
    sources: schema.array(schema.string()),
    names: schema.array(schema.string()),
    mappings: schema.string(),
});

/**
 * A page's debugger, which pauses the page to show where it runs.
 *
 * It enables the debugger as the page opens, since a busy page never answers that later.
 * A pause then interrupts the busy page.
 */
export class Inspector {
    /** The page's DevTools session. */
    readonly session: CDPSession;
    /** The scripts the page parsed, by script id. */
    readonly #scripts = new Map<string, Script>();
    /** The source maps of the page's scripts, by map URL, none for a map that does not load. */
    readonly #maps = new Map<string, Promise<SourceMap | undefined>>();

    /** Follow a page's scripts through its session. */
    private constructor(session: CDPSession) {
        this.session = session;
        session.on("Debugger.scriptParsed", (script) => this.#scripts.set(script.scriptId, script));
    }

    /** Enable a page's debugger through its session, noting each script it parses. */
    static async open(session: CDPSession): Promise<Inspector> {
        const inspector = new Inspector(session);
        await session.send("Debugger.enable");

        return inspector;
    }

    /** Sample where the page runs a few times, pausing it for each sample. */
    async stacks(): Promise<string> {
        // pause, write and resume the page for each sample
        const samples: string[] = [];
        for (let sample = 1; sample <= SAMPLES; sample += 1) {
            samples.push(`sample ${String(sample)}:`, await this.#stack());
            await testHost().clock.sleep(SAMPLE_GAP);
        }

        return samples.join("\n");
    }

    /** Pause the page, write its stack at its sources, then resume it. */
    async #stack(): Promise<string> {
        // pause the page, waiting for its stack
        const paused = new Promise<readonly CallFrame[]>((resolve) => {
            this.session.once("Debugger.paused", (event) => resolve(event.callFrames));
        });
        await this.session.send("Debugger.pause");

        // wait for the pause, or say the page does not answer
        const unanswered = testHost()
            .clock.sleep(PAUSE_TIME)
            .then(() => undefined);
        const answer = await Promise.race([paused, unanswered]);
        if (answer === undefined) {
            return `    (the page does not pause within ${String(PAUSE_TIME)} ms)`;
        }

        // write the frames at each end at their sources, noting those between
        const callFrames = answer;
        const skipped = callFrames.length - 2 * STACK_ENDS;
        const ends =
            skipped > 0
                ? [...callFrames.slice(0, STACK_ENDS), undefined, ...callFrames.slice(-STACK_ENDS)]
                : callFrames;
        const frames = await Promise.all(
            ends.map(async (frame) =>
                frame === undefined
                    ? `    … ${String(skipped)} frames …`
                    : `    at ${await this.#frame(frame)}`,
            ),
        );

        // let the page run on
        await this.session.send("Debugger.resume");

        return frames.join("\n");
    }

    /** Write a frame's function at its source position, else at its script's. */
    async #frame(frame: CallFrame): Promise<string> {
        // find the frame's script and its source map
        const { functionName, location } = frame;
        const name = functionName === "" ? "(anonymous)" : functionName;
        const script = this.#scripts.get(location.scriptId);
        const url = script?.url ?? "";
        const mapUrl = script?.sourceMapURL ?? "";
        const map =
            mapUrl === ""
                ? undefined
                : await this.#map(new URL(mapUrl, url === "" ? undefined : url).href);

        // write the original position where the map has one
        const column = location.columnNumber ?? 0;
        const entry = map?.findEntry(location.lineNumber, column);
        const isMapped = entry !== undefined && "originalSource" in entry;
        const at = url === "" ? `script ${location.scriptId}` : url;

        return isMapped
            ? `${name} (${entry.originalSource}:${String(entry.originalLine + 1)}:${String(entry.originalColumn + 1)})`
            : `${name} (${at}:${String(location.lineNumber + 1)}:${String(column + 1)})`;
    }

    /** Read a source map once, none for a map that does not load. */
    async #map(url: string): Promise<SourceMap | undefined> {
        // read it once per map
        const known = this.#maps.get(url);
        if (known !== undefined) {
            return await known;
        }

        // read the map, none when it does not load
        const read = testHost()
            .network.fetch(new Request(url))
            .then(async (response) =>
                response.ok
                    ? new SourceMap({
                          ...SourceMapPayload.parse(await response.json()),
                          sourcesContent: [],
                      })
                    : undefined,
            );
        this.#maps.set(url, read);

        return await read;
    }
}
