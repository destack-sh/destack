import { Failure } from "@destack/error";
import { IconSprite } from "@destack/icon";
import { ICON_KIND } from "@destack/icon/declare";
import { IconLibrary } from "@destack/icon/library";
import { ObjectStoreDescription } from "@destack/object/client";
import { type graph, PackageVersion } from "@destack/package";
import { Digest } from "@destack/schema";
import { expect, test } from "@destack/test";
import type { ViewMount } from "../page/context.ts";
import { Loading } from "../solid/loading.ts";
import { MountRoot, render, testMount, testWorld } from "../test/index.ts";
import { loadIcons, usePackages } from "./description.ts";

/** The space that serves the packages. */
const SPACE = "space-01996ab0-0000-7000-8000-00000000f002";

/** The package that is always available. */
const NOTES = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-00000000000c",
    name: "@example/notes",
    version: "2026.9.0",
});

/** The package that comes and goes. */
const METERS = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-00000000000d",
    name: "@example/meters",
    version: "2026.9.0",
});

/** The build of each package. */
const BUILDS = [
    { owner: NOTES, build: Digest.parse("a".repeat(64)) },
    { owner: METERS, build: Digest.parse("b".repeat(64)) },
];

/** What a package fails with while it is unavailable. */
const OUTAGE = Failure.http("SERVICE_UNAVAILABLE", "the package is unavailable");

/** Serve both packages, each with an icon `square` once `answer` is there, and record the reads. */
function serve(isAvailable: () => boolean, answer = Promise.resolve()) {
    const reads: string[] = [];
    const describe = async () =>
        await ObjectStoreDescription.read(
            {
                describe: async () => ({
                    digest: Digest.parse("c".repeat(64)),
                    packages: BUILDS.map(({ owner, build }) => ({
                        packageId: owner.id,
                        scope: SPACE,
                        installation: null,
                        build,
                        types: [],
                    })),
                }),
                types: async () => [],
                declarations: async (_scope, build): Promise<graph.Declaration[]> => {
                    // refuse the meters during an outage
                    const { owner } = BUILDS.find((each) => each.build === build) ?? {
                        owner: NOTES,
                    };
                    const isAnswered = owner === NOTES || isAvailable();
                    reads.push(`${owner.name} ${isAnswered ? "read" : "unavailable"}`);
                    await answer;
                    if (!isAnswered) {
                        throw Failure.error(OUTAGE);
                    }

                    return [
                        {
                            ...ICON_KIND.identity,
                            moniker: "",
                            symbol: "square",
                            name: "square",
                            description: {
                                package: owner,
                                name: "square",
                                drawing: { body: `<path d="${owner.name}"/>` },
                            },
                        },
                    ];
                },
            },
            SPACE,
        );

    return { describe, reads };
}

/** Show the names of the icons that each package declares, read one after another. */
function Declared() {
    const packages = usePackages();
    const names = () =>
        packages().map(
            (each) =>
                each
                    .declarations(ICON_KIND)
                    ?.map(({ name }) => name)
                    .join(" ") ?? "unavailable",
        );

    return <p>{names().join(", ")}</p>;
}

/** Show how many packages the space has. */
function Counted() {
    const packages = usePackages();

    return <p>{String(packages().length)}</p>;
}

test("read a returned package", async () => {
    // show the icons that each package declares
    const { simulation, tab } = testWorld();
    let isBack = false;
    const { describe, reads } = serve(() => isBack);
    const { container } = render(
        () => (
            <MountRoot mount={{ ...testMount(null), describe }}>
                <Loading fallback={null}>
                    <Declared />
                </Loading>
            </MountRoot>
        ),
        { environment: tab },
    );
    await expect.poll(() => container.innerHTML).toBe("<p>square, unavailable</p>");

    // read the other alone again
    isBack = true;
    await simulation.jump(tab.clock.now() + 1000);
    await expect.poll(() => container.innerHTML).toBe("<p>square, square</p>");
    expect(reads).toEqual([
        "@example/notes read",
        "@example/meters unavailable",
        "@example/meters read",
    ]);
});

test("read a package added to the space", async () => {
    // describe the notes alone at first
    const { tab } = testWorld();
    const { promise, resolve } = Promise.withResolvers<void>();
    const store = async (packages: readonly (typeof BUILDS)[number][], digest: string) =>
        await ObjectStoreDescription.read(
            {
                describe: async () => ({
                    digest: Digest.parse(digest.repeat(64)),
                    packages: packages.map(({ owner, build }) => ({
                        packageId: owner.id,
                        scope: SPACE,
                        installation: null,
                        build,
                        types: [],
                    })),
                }),
                types: async () => [],
                declarations: async () => [],
            },
            SPACE,
        );
    const last = await store(BUILDS.slice(0, 1), "c");
    const describe: ViewMount["describe"] = async (_scope, options) => {
        // answer what the machine serves now after the last description
        if (options?.isCurrent !== true) {
            return last;
        }
        await promise;

        return await store(BUILDS, "d");
    };
    const { container } = render(
        () => (
            <MountRoot mount={{ ...testMount(null), describe }}>
                <Loading fallback={null}>
                    <Counted />
                </Loading>
            </MountRoot>
        ),
        { environment: tab },
    );
    await expect.poll(() => container.innerHTML).toBe("<p>1</p>");

    // show the package once the machine answered
    resolve();
    await expect.poll(() => container.innerHTML).toBe("<p>2</p>");
});

test("read packages at once", async () => {
    // read both before either answers
    const { promise, resolve } = Promise.withResolvers<void>();
    const { describe, reads } = serve(() => true, promise);
    const { container } = render(
        () => (
            <MountRoot mount={{ ...testMount(null), describe }}>
                <Loading fallback={null}>
                    <Declared />
                </Loading>
            </MountRoot>
        ),
        { environment: testWorld().tab },
    );
    await expect.poll(() => reads).toEqual(["@example/notes read", "@example/meters read"]);

    // show both
    resolve();
    await expect.poll(() => container.innerHTML).toBe("<p>square, square</p>");
});

test("draw a returned package's icon", async () => {
    // draw the icon of an unavailable package
    const { simulation, tab } = testWorld();
    let isBack = false;
    const { describe, reads } = serve(() => isBack);
    const mount = { describe, signal: new AbortController().signal };
    const appended: string[] = [];
    const sprite = new IconSprite(new IconLibrary([], (owner) => loadIcons(owner, mount, tab)), {
        has: () => false,
        append: (symbol) => appended.push(symbol),
    });
    const id = sprite.use({ package: METERS, name: "square" });
    await expect.poll(() => reads).toEqual(["@example/meters unavailable"]);
    const during = [...appended];

    // append its symbol by itself
    isBack = true;
    await simulation.jump(tab.clock.now() + 1000);
    await expect.poll(() => appended.length).toBe(1);

    expect({ during, appended }).toEqual({
        during: [],
        appended: [`<symbol id="${id}" viewBox="0 0 24 24"><path d="@example/meters"/></symbol>`],
    });
});
