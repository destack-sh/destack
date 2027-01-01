import { principal } from "@destack/access";
import { BrowserSimulation } from "@destack/environment/browser/simulation";
import { OriginPath } from "@destack/package";
import { FileResponse } from "@destack/package/file";
import { Digest } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { CONTEXT_ELEMENT, ViewContext } from "../declare/context.ts";
import { OfflinePageSet } from "../declare/render.ts";
import { PageCache } from "./page.ts";
import { PageStorage } from "./storage.ts";

/** The origin of the pages. */
const ORIGIN = "https://home.example";

/** The person whose browser it is. */
const ADA = principal.user.reference(
    Scope.universe.id,
    "user-01996ab0-0000-7000-8000-000000000001",
);

/** The next person in the same browser. */
const BOB = principal.user.reference(
    Scope.universe.id,
    "user-01996ab0-0000-7000-8000-000000000002",
);

/** Describe the pages of a person at a build: Home's shell, and the board it mounts. */
function describe(user: ViewContext["user"], build: string): OfflinePageSet {
    const digest = Digest.parse(build.repeat(64));
    const context = (name: string, view: string) =>
        ViewContext.parse({
            installation: { id: "installation-01996ab0-0000-7000-8000-00000000f007", name },
            space: "space-01996ab0-0000-7000-8000-00000000f002",
            account: "account-01996ab0-0000-7000-8000-00000000f008",
            address: "@example",
            view,
            build: digest,
            link: digest,
            base: "",
            root: "",
            universe: "https://destack.app",
            pages: "https://destack.app",
            catalogs: [],
            locale: "en",
            timeZone: "UTC",
            user,
        });
    const page = (name: string, view: string, mode: "document" | "mount") => {
        const script = `${ORIGIN}/${name}-${build}.js`;
        const head = { script, stylesheets: [], preloads: [], context: context(name, view) };
        const categories = [mode === "document" ? ("home" as const) : ("main" as const)];

        return {
            installation: name,
            views: { [view]: { categories, routes: [], mode, head } },
            files: [script],
        };
    };

    return OfflinePageSet.parse({
        user,
        headers: { "content-security-policy": "frame-ancestors 'none'" },
        pages: [page("home", "shell", "document"), page("tasks", "board", "mount")],
        unavailable: [],
    });
}

/** Open a browser whose server describes some pages and has their files. */
function open(set: OfflinePageSet) {
    // serve the pages and their files, except the lost ones
    const environment = new BrowserSimulation(testSimulation()).environment("device");
    const requests: string[] = [];
    const server = { set, lost: new Set<string>(), requests };
    const headers = { "cache-control": FileResponse.cacheControl("immutable") };
    const fetch = async ({ url }: Request) => {
        const { pathname } = new URL(url);
        server.requests.push(pathname);
        if (pathname === OriginPath.page) {
            return Response.json(server.set);
        }

        return server.lost.has(pathname)
            ? new Response("lost", { status: 404 })
            : new Response("code", { headers });
    };
    const network = { ...environment.network, fetch };
    const pages = new PageCache(ORIGIN, { ...environment, network });
    const store = new PageStorage(ORIGIN, environment.storage);

    /** Read the person and the build of each page the device opens. */
    const read = async () => {
        const document = await store.document(new URL("/tasks/board?a=1", ORIGIN));
        const html = (await document?.text()) ?? "";
        const element = `id="${CONTEXT_ELEMENT}">(.*?)</script>`;
        const [, json] = new RegExp(element, "u").exec(html) ?? [];
        const shell = json === undefined ? undefined : ViewContext.parse(JSON.parse(json));
        const board = await pages.head("tasks", "/");

        return [shell, board?.context].map((each) =>
            each === undefined
                ? "none"
                : `${each.user.id === ADA.id ? "ada" : "bob"} ${each.build[0]}`,
        );
    };

    return { server, pages, store, read };
}

test("store each page after its files and open it", async () => {
    // store the pages twice
    const { server, pages, store, read } = open(describe(ADA, "a"));
    const { signal } = new AbortController();
    const before = await read();
    await pages.follow(ADA, signal);
    await pages.follow(ADA, signal);

    // expect one load of each file, and the server's headers on the document
    const document = await store.document(new URL("/", ORIGIN));
    expect({
        before,
        after: await read(),
        requests: server.requests,
        files: await store.files(),
        policy: document?.headers.get("content-security-policy"),
    }).toEqual({
        before: ["none", "none"],
        after: ["ada a", "ada a"],
        requests: [OriginPath.page, "/home-a.js", "/tasks-a.js", OriginPath.page],
        files: [`${ORIGIN}/home-a.js`, `${ORIGIN}/tasks-a.js`],
        policy: "frame-ancestors 'none'",
    });
});

test("leave an app at its last build until its files load", async () => {
    // lose the board's file at the next build
    const { server, pages, read } = open(describe(ADA, "a"));
    const { signal } = new AbortController();
    await pages.follow(ADA, signal);
    server.set = describe(ADA, "b");
    server.lost.add("/tasks-b.js");
    await expect(pages.follow(ADA, signal)).rejects.toMatchObject({ code: "NOT_FOUND" });
    const partial = await read();

    // load it, fail to describe the board, then uninstall it
    server.lost.clear();
    await pages.follow(ADA, signal);
    const whole = await read();
    server.set = {
        ...server.set,
        pages: server.set.pages.slice(0, 1),
        unavailable: ["tasks"],
    };
    await pages.follow(ADA, signal);
    const unavailable = await read();
    server.set = { ...server.set, unavailable: [] };
    await pages.follow(ADA, signal);

    expect([partial, whole, unavailable, await read()]).toEqual([
        ["ada b", "ada a"],
        ["ada b", "ada b"],
        ["ada b", "ada b"],
        ["ada b", "none"],
    ]);
});

test("remove another person's pages before the server answers", async () => {
    // sign Bob in to the browser of Ada while a file is missing
    const { server, pages, read } = open(describe(ADA, "a"));
    const { signal } = new AbortController();
    await pages.follow(ADA, signal);
    server.set = describe(BOB, "a");
    server.lost.add("/home-a.js");
    const stopping = new AbortController();
    const following = pages.follow(BOB, stopping.signal);
    stopping.abort(new Error("page left"));
    await expect(following).rejects.toThrow("page left");
    const left = await read();

    // store the pages of Bob
    await pages.follow(BOB, signal);
    expect([left, await read()]).toEqual([
        ["none", "none"],
        ["bob a", "bob a"],
    ]);
});

test("store a changed page set only", async () => {
    // serve page sets with strong ETags and honor If-None-Match
    const environment = new BrowserSimulation(testSimulation()).environment("device");
    let current = describe(ADA, "a");
    let tag = '"etag-a"';
    const statuses: number[] = [];
    const headers = { "cache-control": FileResponse.cacheControl("immutable") };
    const network = {
        ...environment.network,
        fetch: async (request: Request) => {
            const { pathname } = new URL(request.url);
            if (pathname === OriginPath.page) {
                if (request.headers.get("if-none-match") === tag) {
                    statuses.push(304);

                    return new Response(null, { status: 304, headers: { etag: tag } });
                }
                statuses.push(200);

                return Response.json(current, { headers: { etag: tag } });
            }

            return new Response("code", { headers });
        },
    };
    const pages = new PageCache(ORIGIN, { ...environment, network });
    const store = new PageStorage(ORIGIN, environment.storage);
    const { signal } = new AbortController();

    // first follow gets 200 and stores the tag; second follow gets 304
    await pages.follow(ADA, signal);
    const firstTag = await store.tag();
    await pages.follow(ADA, signal);

    // switch to a new build: ETag changes, 200 updates stored files and tag
    current = describe(ADA, "b");
    tag = '"etag-b"';
    await pages.follow(ADA, signal);

    expect({
        statuses,
        firstTag,
        secondTag: await store.tag(),
        files: await store.files(),
    }).toEqual({
        statuses: [200, 304, 200],
        firstTag: '"etag-a"',
        secondTag: '"etag-b"',
        files: [`${ORIGIN}/home-b.js`, `${ORIGIN}/tasks-b.js`],
    });
});
