import { basename, join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { expect, refusal, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { BuildWatch } from "./watch.ts";

/** The milliseconds between moving a module and taking the bundle, around the watcher's delay. */
const DELAYS = [0, 1, 2, 5, 10, 20, 40];

/** The milliseconds a test of every delay takes at most, far above its few builds. */
const TIMEOUT_MILLISECONDS = 5000;

test(
    "fail a rebuild after its import moves away, and bundle again",
    async () => {
        // bundle an entry exporting a title module
        const environment = testHost();
        const { files } = environment;
        const temporary = await files.makeTemporaryDirectory("build-watch-");
        const directory = await files.realPath(temporary);
        const entry = join(directory, "index.ts");
        await files.writeTextFile(join(directory, "title.ts"), 'export const title = "Moved";\n');
        await files.writeTextFile(entry, 'export { title } from "./title.ts";\n');
        await using watch = await BuildWatch.start(
            { input: entry, cwd: directory },
            { dir: join(directory, "out") },
            directory,
            environment,
            undefined,
            undefined,
        );
        await watch.latest();

        // move the module away and back after each delay, taking the bundle each time
        const taken: string[] = [];
        for (const delay of DELAYS) {
            await files.rename(join(directory, "title.ts"), join(directory, "heading.ts"));
            await setTimeout(delay);
            const [, reason] = await refusal(watch.latest());
            await files.rename(join(directory, "heading.ts"), join(directory, "title.ts"));
            await setTimeout(delay);
            const { modules } = await watch.latest();
            taken.push(`${reason} ${modules.map((id) => basename(id)).toSorted().join(" ")}`);
        }
        await files.remove(directory, { recursive: true });

        // fail on the moved module, then bundle the entry and the module again
        expect(taken).toEqual(DELAYS.map(() => "BUNDLE_INVALID index.ts title.ts"));
    },
    TIMEOUT_MILLISECONDS,
);
