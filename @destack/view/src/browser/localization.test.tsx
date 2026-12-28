import { waitAborted } from "@destack/environment";
import { Catalog, type Message, t } from "@destack/locale";
import { ModuleMetadata, PackageId } from "@destack/package";
import { Digest, present } from "@destack/schema";
import { expect, onTestFinished, test, vi } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { createRoot } from "solid-js";
import { flush } from "../solid/reactive.ts";
import { CatalogSet } from "../declare/context.ts";
import { testMount } from "../test/index.ts";
import { createEffect } from "../solid/effect.ts";
import { CatalogCache, PageLocalization } from "./localization.ts";

/** The page's own package. */
const PAGE = PackageId.parse("package-01996ab0-0000-7000-8000-000000000001");

/** A library of the page's build. */
const LIBRARY = PackageId.parse("package-01996ab0-0000-7000-8000-000000000002");

/** An app of the page's space. */
const APP = PackageId.parse("package-01996ab0-0000-7000-8000-000000000003");

/** Another app of the page's space. */
const MAIL = PackageId.parse("package-01996ab0-0000-7000-8000-000000000004");

/** The build of the mail app. */
const MAIL_BUILD = Digest.parse("b".repeat(64));

/** The digest in the address of a page's catalogs. */
const DIGEST = "a".repeat(64);

test("ask for listed catalogs alone", async () => {
    // open a page in a language without catalogs
    const world = testSimulation().environment("test");
    const asked: string[] = [];
    const context = {
        ...testMount(null).context,
        catalogs: [setOf("de", LIBRARY)],
        locale: "en-CH",
    };
    const cache = new CatalogCache({
        clock: world.clock,
        network: {
            ...world.network,
            fetch: async (request) => {
                asked.push(request.url);

                return new Response(null, { status: 404 });
            },
        },
    });
    const page = await PageLocalization.open(context, "https://example.test", PAGE, cache);

    // render a message of each package, including an unknown app
    for (const id of [PAGE, LIBRARY, APP, PAGE, LIBRARY, APP]) {
        page.localization().render(closeOf(id));
    }

    expect(asked).toEqual([]);
});

test("retry a failing catalog", async () => {
    // open a German page whose registered mail app fails once while online
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const context = {
        ...testMount(null).context,
        catalogs: [setOf("de", APP), setOf("fr", APP)],
        locale: "de",
    };
    const unread = ["https://mail.test/.destack/catalog?path=locale%2Ffr.json"];
    const asked: string[] = [];
    const broken = new TypeError("broken");
    const cache = new CatalogCache({
        clock: world.clock,
        network: {
            ...world.network,
            fetch: async (request) => {
                if (unread.at(-1) === request.url) {
                    unread.pop();
                    throw broken;
                }
                asked.push(request.url);
                const isMail = new URL(request.url).origin === "https://mail.test";

                return answer(request, isMail ? MAIL : PAGE);
            },
        },
    });
    const page = await PageLocalization.open(context, "https://example.test", PAGE, cache);
    const stopping = new AbortController();
    onTestFinished(() => stopping.abort());
    void page
        .follow(
            () =>
                waitAborted(stopping.signal).then(() => {
                    throw new Error("aborted");
                }),
            stopping.signal,
        )
        .catch(() => undefined);
    cache.register(
        ["de", "fr"].map((locale) => ({ locale, paths: [`locale/${locale}.json`] })),
        MAIL,
        MAIL_BUILD,
        "https://mail.test",
    );

    // record each render of a message of the page and of both apps
    const reported = vi.spyOn(globalThis, "reportError").mockImplementation(() => undefined);
    onTestFinished(() => reported.mockRestore());
    const renders: string[] = [];
    const draw = () => [PAGE, APP, MAIL].map((id) => page.localization().render(closeOf(id)));
    onTestFinished(
        createRoot((dispose) => {
            createEffect(draw, (drawn) => void renders.push(drawn.join(", ")));

            return dispose;
        }),
    );
    await vi.waitFor(() => expect(renders.at(-1)).toBe("Close (de), Close (de), Close (de)"));

    // switch to French while mail fails once
    renders.length = 0;
    asked.length = 0;
    page.change({ locale: "fr", timeZone: "UTC" });
    await vi.waitFor(() => expect(renders.at(-1)).toBe("Close (fr), Close (fr), Close"));
    await simulation.sleep(5_000);
    await vi.waitFor(() => expect(renders.at(-1)).toBe("Close (fr), Close (fr), Close (fr)"));
    expect({ asked, renders: [...renders], reported: reported.mock.calls }).toEqual({
        asked: [
            `https://example.test/.destack/catalog?digest=${DIGEST}&path=locale%2Ffr.json&path=locale%2F${APP}%2Ffr.json`,
            "https://mail.test/.destack/catalog?path=locale%2Ffr.json",
        ],
        renders: ["Close (fr), Close (fr), Close", "Close (fr), Close (fr), Close (fr)"],
        reported: [[broken]],
    });
});

test("read the catalogs of a build once", async () => {
    // open a German page with an app's catalogs in its own set
    const world = testSimulation().environment("test");
    const asked: string[] = [];
    const context = { ...testMount(null).context, catalogs: [setOf("de", APP)], locale: "de" };
    const cache = new CatalogCache({
        clock: world.clock,
        network: {
            ...world.network,
            fetch: async (request) => {
                asked.push(request.url);

                return answer(request, PAGE);
            },
        },
    });
    const page = await PageLocalization.open(context, "https://example.test", PAGE, cache);

    // attach a view of the same build at its installation's origin
    const root = "https://home.example.test";
    const own = { ...context, catalogs: [setOf("de")] };
    PageLocalization.preload(own, root, cache);
    cache.register(own.catalogs, PAGE, own.build, root);
    const installed = Catalog.path({ package: APP, locale: "de" }, PAGE);
    cache.register([{ locale: "de", paths: [installed] }], PAGE, own.build, root);

    await vi.waitFor(() =>
        expect([page.localization().render(closeOf(APP)), asked]).toEqual([
            "Close (de)",
            [CatalogSet.url("https://example.test", setOf("de", APP))],
        ]),
    );
});

test("translate an unopened app", async () => {
    // open a German page with no app catalogs yet
    const world = testSimulation().environment("test");
    const context = { ...testMount(null).context, catalogs: [setOf("de")], locale: "de" };
    const cache = new CatalogCache({
        clock: world.clock,
        network: {
            ...world.network,
            fetch: async (request) => answer(request, PAGE),
        },
    });
    const page = await PageLocalization.open(context, "https://example.test", PAGE, cache);
    const stopping = new AbortController();
    onTestFinished(() => stopping.abort());
    void page
        .follow(
            () =>
                waitAborted(stopping.signal).then(() => {
                    throw new Error("aborted");
                }),
            stopping.signal,
        )
        .catch(() => undefined);

    // register two unopened apps at the page's origin
    cache.register(
        [{ locale: "de", paths: [Catalog.path({ package: APP, locale: "de" }, PAGE)] }],
        PAGE,
        context.build,
        "https://example.test",
    );
    cache.register(
        [{ locale: "de", paths: [Catalog.path({ package: MAIL, locale: "de" }, PAGE)] }],
        PAGE,
        context.build,
        "https://example.test",
    );

    await vi.waitFor(() =>
        expect([APP, MAIL].map((id) => page.localization().render(closeOf(id)))).toEqual([
            "Close (de)",
            "Close (de)",
        ]),
    );
});

test("evict earlier builds of an owner package", () => {
    // register five builds of the same package
    const world = testSimulation().environment("test");
    const cache = new CatalogCache({ clock: world.clock, network: world.network });
    for (const digit of ["1", "2", "3", "4", "5"]) {
        const build = Digest.parse(digit.repeat(64));
        cache.register(
            [{ locale: "de", paths: ["locale/de.json"], digest: build }],
            MAIL,
            build,
            "https://mail.test",
        );
    }

    // expect only the latest build in the cache
    flush();
    expect(cache.entries().map((entry) => entry.url)).toEqual([
        CatalogSet.url("https://mail.test", {
            locale: "de",
            paths: ["locale/de.json"],
            digest: Digest.parse("5".repeat(64)),
        }),
    ]);
});

/** List the page's catalogs of a language, with those of some packages beside its own. */
function setOf(locale: string, ...packages: readonly PackageId[]): CatalogSet {
    const paths = [PAGE, ...packages].map((id) => Catalog.path({ package: id, locale }, PAGE));

    return { locale, digest: Digest.parse(DIGEST), paths };
}

/** Answer the catalogs a request asks an origin for, those of its own package at their paths. */
function answer(request: Request, owner: PackageId): Response {
    const paths = new URL(request.url).searchParams.getAll("path");
    const catalogs = paths.map((path) => {
        const { dependency = owner, locale } = present(Catalog.at(path), "a catalog's path");
        const messages = { [closeOf(dependency).id]: `Close (${locale})` };

        return { package: dependency, locale, messages };
    });

    return Response.json(catalogs);
}

/** Write the same message in a package. */
function closeOf(id: PackageId): Message {
    const module = ModuleMetadata.parse({
        package: { id, name: "@example/any", version: "2026.12.0" },
    });

    return t.withModule(module)`Close`;
}
