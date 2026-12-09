import { basename, join } from "node:path";
import { expect, refusal, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { BuildWatch } from "./watch.ts";

/** The milliseconds between moving a module and taking the bundle, around the watcher's delay. */
const DELAYS = [0, 1, 2, 5, 10, 20, 40];

test("fail a rebuild after its import moves away, and bundle again", async () => {
    // bundle an entry exporting a title module
    const environment = testHost();
    const { clock, files } = environment;
    const directory = await files.makeTemporaryDirectory("build-watch-");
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
        await clock.sleep(delay);
        const [, reason] = await refusal(watch.latest());
        await files.rename(join(directory, "heading.ts"), join(directory, "title.ts"));
        await clock.sleep(delay);
        const { modules } = await watch.latest();
        const names = modules.map((id) => basename(id)).toSorted();
        taken.push(`${reason} ${names.join(" ")}`);
    }
    await files.remove(directory, { recursive: true });

    // fail on the moved module, then bundle the entry and the module again
    expect(taken).toEqual(DELAYS.map(() => "BUNDLE_INVALID index.ts title.ts"));
});
