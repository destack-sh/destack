import { SourceMap } from "node:module";
import { testHost } from "@destack/test/host";
import { schema } from "@destack/schema";
import type { CDPSession } from "playwright";

/** The milliseconds a page has to answer a pause, far past its next statement. */
const PAUSE_TIME = 5000;

/** The address of the probe script. */
const PROBE_URL = "destack-probe";

/** The probe script, where an idle page pauses. */
const PROBE_SCRIPT = `void 0;\n//# sourceURL=${PROBE_URL}`;

/** The stacks a report samples: three tell a loop from one long call. */
const SAMPLES = 3;

/** The milliseconds a page runs between samples, about six frames at 60 Hz. */
const SAMPLE_GAP = 100;

/** The frames a report writes from each end of a stack: the caller and the hot loop fit in 15. */
const STACK_ENDS = 15;

/** The characters of a script line a stack shows, about two lines of a terminal. */
const CODE_WIDTH = 160;

/** A script position in a stack, such as `http://host/chunk.js:12:5`. */
const SCRIPT_POSITION = /(https?:\/\/[^\s()'"]+?):(\d+):(\d+)/gu;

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
    /** The script's URL, empty for an inline script. */
    readonly url: string;
    /** The URL of its source map, empty or absent without one. */
    readonly sourceMapURL?: string | undefined;
}

/** A source map, as a script's map file stores it. */
const SourceMapPayload = schema.looseObject({
    version: schema.number(),
    file: schema.string().default(""),
    sourceRoot: schema.string().default(""),
    sources: schema.array(schema.string()),
    names: schema.array(schema.string()),
    mappings: schema.string(),
});

/**
 * A page's debugger, which samples where the page runs.
 *
 * It enables the debugger when the page opens, since a busy page ignores later requests.
 */
export class PageDebugger {
    /** The page's DevTools session. */
    readonly session: CDPSession;
    /** The scripts the page parsed, by script id. */
    readonly #scripts = new Map<string, Script>();
    /** The source maps by URL, undefined where loading failed. */
    readonly #maps = new Map<string, Promise<SourceMap | undefined>>();
    /** The scripts' texts by URL, empty where loading failed. */
    readonly #texts = new Map<string, Promise<string>>();

    /** Follow a page's scripts through its session. */
    private constructor(session: CDPSession) {
        this.session = session;
        session.on("Debugger.scriptParsed", (script) => this.#scripts.set(script.scriptId, script));
    }

    /** Enable a page's debugger and record its scripts. */
    static async open(session: CDPSession): Promise<PageDebugger> {
        const opened = new PageDebugger(session);
        await session.send("Debugger.enable");

        return opened;
    }

    /** Sample the page's stack. */
    async stacks(): Promise<string> {
        // sample the stack each gap
        const samples: string[] = [];
        for (let sample = 1; sample <= SAMPLES; sample += 1) {
            samples.push(`sample ${String(sample)}:`, await this.#stack());
            await testHost().clock.sleep(SAMPLE_GAP);
        }

        return samples.join("\n");
    }

    /** Pause the page, write its stack, then resume it. */
    async #stack(): Promise<string> {
        // pause the page
        const paused = new Promise<readonly CallFrame[]>((resolve) => {
            this.session.once("Debugger.paused", (event) => resolve(event.callFrames));
        });
        await this.session.send("Debugger.pause");

        // run the probe, where an idle page pauses
        void this.session.send("Runtime.evaluate", { expression: PROBE_SCRIPT }).catch(() => {});

        // wait for the pause
        const unanswered = testHost()
            .clock.sleep(PAUSE_TIME)
            .then(() => undefined);
        const answer = await Promise.race([paused, unanswered]);
        if (answer === undefined) {
            return `    (the page does not pause within ${String(PAUSE_TIME)} ms)`;
        }

        // report an idle page, paused in the probe
        const [top] = answer;
        if (top !== undefined && this.#scripts.get(top.location.scriptId)?.url === PROBE_URL) {
            await this.session.send("Debugger.resume");

            return "    (idle, waiting)";
        }

        // write the frames at each end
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

    /** Write a frame at its source position. */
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

        // write the original position
        const column = location.columnNumber ?? 0;
        const entry = map?.findEntry(location.lineNumber, column);
        const isMapped = entry !== undefined && "originalSource" in entry;
        const at = url === "" ? `script ${location.scriptId}` : url;

        return isMapped
            ? `${name} (${entry.originalSource}:${String(entry.originalLine + 1)}:${String(entry.originalColumn + 1)})`
            : `${name} (${at}:${String(location.lineNumber + 1)}:${String(column + 1)})`;
    }

    /** Write a stack's script positions at their source positions, where a map answers. */
    async source(stack: string): Promise<string> {
        // map each position in a script the page loaded
        const positions = [...stack.matchAll(SCRIPT_POSITION)];
        const sources = await Promise.all(
            positions.map(async ([position, url = "", line = "", column = ""]) => {
                // find the position in the script's source map
                const script = [...this.#scripts.values()].find((each) => each.url === url);
                const mapUrl = script?.sourceMapURL ?? "";
                const map = mapUrl === "" ? undefined : await this.#map(new URL(mapUrl, url).href);
                const entry = map?.findEntry(Number(line) - 1, Number(column) - 1);

                // write the source position where the map answers
                if (entry !== undefined && "originalSource" in entry) {
                    return `${entry.originalSource}:${String(entry.originalLine + 1)}:${String(entry.originalColumn + 1)}`;
                }

                // else write the script's line
                const code = (await this.#text(url)).split("\n")[Number(line) - 1]?.trim() ?? "";

                return code === "" ? position : `${position} \`${code.slice(0, CODE_WIDTH)}\``;
            }),
        );

        // replace them in order
        let index = 0;

        return stack.replace(SCRIPT_POSITION, () => sources[index++] ?? "");
    }

    /** Read a script's text once. */
    async #text(url: string): Promise<string> {
        // read it once per script
        const known = this.#texts.get(url);
        if (known !== undefined) {
            return await known;
        }

        // read the script
        const read = testHost()
            .network.fetch(new Request(url))
            .then(async (response) => (response.ok ? await response.text() : ""));
        this.#texts.set(url, read);

        return await read;
    }

    /** Read a source map once. */
    async #map(url: string): Promise<SourceMap | undefined> {
        // read it once per map
        const known = this.#maps.get(url);
        if (known !== undefined) {
            return await known;
        }

        // read the map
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
