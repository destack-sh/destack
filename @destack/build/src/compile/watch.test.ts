import { basename, join } from "node:path";
import { expect, refusal, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { BuildWatch } from "./watch.ts";

/** The milliseconds between moving a module and taking the bundle, around the watcher's delay. */
const DELAYS = [0, 1, 2, 5, 10, 20, 40];

/** The bundles closed while a wait for their next output runs. */
const CLOSES = 5;

test.for([
    { title: "before its rebuild", isRebuilt: false },
    { title: "after its rebuild", isRebuilt: true },
])("fail a wait for the next output once closed $title", async ({ isRebuilt }) => {
    // bundle an entry exporting a title module
    const environment = testHost();
    const { files, clock } = environment;
    const directory = await files.makeTemporaryDirectory("build-watch-close-");
    const entry = join(directory, "index.ts");
    await files.writeTextFile(join(directory, "title.ts"), 'export const title = "Old";\n');
    await files.writeTextFile(entry, 'export { title } from "./title.ts";\n');

    // edit the module, wait for the bundle, and close it at once, a few times
    const reasons: string[] = [];
    for (let round = 0; round < CLOSES; round += 1) {
        const watch = await BuildWatch.start(
            { input: entry, cwd: directory },
            { dir: join(directory, "out") },
            directory,
            environment,
            undefined,
            undefined,
        );
        await watch.latest();
        const builds = watch.builds + (isRebuilt ? 1 : 0);
        await files.writeTextFile(
            join(directory, "title.ts"),
            `export const title = "${round}";\n`,
        );
        while (watch.builds < builds) {
            await clock.sleep(1);
        }
        const waiting = refusal(watch.latest());
        await watch[Symbol.asyncDispose]();
        const settled = await waiting;
        reasons.push(settled[1]);
    }
    await files.remove(directory, { recursive: true });

    // fail each wait as cancelled
    expect(reasons).toEqual(Array.from({ length: CLOSES }, () => "BUILD_CANCELLED"));
});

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

test("read the modules of each build", async () => {
    // bundle an entry exporting a title module
    const environment = testHost();
    const { files } = environment;
    const directory = await files.makeTemporaryDirectory("build-watch-modules-");
    const entry = join(directory, "index.ts");
    const titlePath = join(directory, "title.ts");
    const extraPath = join(directory, "extra.ts");
    await files.writeTextFile(titlePath, 'export const title = "first";\n');
    await files.writeTextFile(extraPath, 'export const extra = "added";\n');
    await files.writeTextFile(entry, 'export { title } from "./title.ts";\n');

    // gate build 2 in buildStart and fail build 3 in a later post generateBundle hook
    let buildNumber = 0;
    const secondStarted = Promise.withResolvers<void>();
    const releaseSecond = Promise.withResolvers<void>();
    const gatePlugin = {
        name: "test-build-gate",
        async buildStart() {
            buildNumber += 1;
            if (buildNumber === 2) {
                secondStarted.resolve();
                await releaseSecond.promise;
            }
        },
        generateBundle: {
            order: "post" as const,
            handler() {
                if (buildNumber === 3) {
                    throw new Error("simulated post-generateBundle failure");
                }
            },
        },
    };
    await using watch = await BuildWatch.start(
        { input: entry, cwd: directory, plugins: [gatePlugin] },
        { dir: join(directory, "out") },
        directory,
        environment,
        undefined,
        undefined,
    );
    const first = await watch.latest();

    // edit the module while build 2 is paused, then release and take the settled output
    await files.writeTextFile(titlePath, 'export const title = "mid-build";\n');
    await secondStarted.promise;
    await files.writeTextFile(titlePath, 'export const title = "final";\n');
    releaseSecond.resolve();
    await watch.latest();

    // trigger build 3 (which fails after reading.generateBundle), then add extra.ts for build 4
    await files.writeTextFile(
        entry,
        'export { title } from "./title.ts";\nexport { extra } from "./extra.ts";\n',
    );
    const settled = await watch.latest();
    await files.remove(directory, { recursive: true });

    // build 4 must report its own three modules rather than build 3's leftover two
    expect({
        firstModules: first.modules.map((id) => basename(id)).toSorted(),
        settledModules: settled.modules.map((id) => basename(id)).toSorted(),
    }).toEqual({
        firstModules: ["index.ts", "title.ts"],
        settledModules: ["extra.ts", "index.ts", "title.ts"],
    });
});
