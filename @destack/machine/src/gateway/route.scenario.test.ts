import { PLAN_PACKAGE } from "@destack/universe/test";
import { type Crypto } from "@destack/environment";
import accountPackage from "@destack/account/package";
import { TestDns } from "@destack/account/test";
import * as accountObject from "@destack/account/object";
import { ObjectCollection } from "@destack/object/client";
import { eq } from "@destack/db";
import { PackageVersion } from "@destack/package";
import type { BuildReader } from "@destack/package/manifest";
import { Identifier, present } from "@destack/schema";
import * as stackObject from "@destack/installation/object";
import installationPackage from "@destack/installation/package";
import { expect, test } from "@destack/test";
import { HEAD_PLACEHOLDER, PageHead } from "@destack/view/declare";
import { TestViewBuild } from "./test/view.ts";
import { type Served, openHome, install, answered } from "./test/origin.ts";

/** The chunk a page's entry script loads at an origin, by digest. */
const PAGE_SCRIPT =
    /<script type="module" src="\/\.destack\/chunk\/([0-9a-f]{64})\.js" async><\/script>/u;

/** The resolver the universe reads DNS over HTTPS from, Cloudflare's. */
const RESOLVER = "cloudflare-dns.com";

/** The DNS response code of an answered lookup (RFC 1035 4.1.1). */
const NO_ERROR = 0;

/** The resource record type of TXT records (RFC 1035 3.2.2). */
const TXT = 16;

/** The domain the owner verifies and serves a site's hostname below. */
const SITE_DOMAIN = "example.com";

/** Write a site's build in memory: a static view's pages, an asset and a not-found page. */
function siteBuild(crypto: Crypto, views: readonly string[]): Promise<BuildReader> {
    const encoder = new TextEncoder();
    const files = new Map([
        ["browser/view/site/index.html", encoder.encode(`${HEAD_PLACEHOLDER}<h1>Home</h1>`)],
        [
            "browser/view/site/blog/hello/index.html",
            encoder.encode(`${HEAD_PLACEHOLDER}<h1>Hello</h1>`),
        ],
        ["browser/view/site/assets/site.js", encoder.encode("export {};")],
        ["browser/view/site/404.html", encoder.encode(`${HEAD_PLACEHOLDER}<h1>Not found</h1>`)],
        ["browser/assets/hydrate.js", encoder.encode("export const hydrated = 1;\n")],
        ["browser/asset/type.woff2", encoder.encode("type")],
        [
            "browser/public/_redirects",
            encoder.encode("/install https://download.example/install\n/old/* /:splat 301\n"),
        ],
        [
            "browser/public/_headers",
            encoder.encode(
                "/assets/*\n  X-Robots-Tag: noindex\n  Permissions-Policy: camera=*\n  Cache-Control: public, max-age=60\n",
            ),
        ],
        ["src/server.ts", encoder.encode("export const secret = 1;")],
        ...views.map(
            (view) =>
                [
                    `browser/view/${view}/index.html`,
                    encoder.encode(`${HEAD_PLACEHOLDER}<h1>${view}</h1>`),
                ] as const,
        ),
    ]);
    const site = PackageVersion.parse({
        id: "package-01996ab0-0000-7000-8000-0000000000d1",
        name: "@example/site",
        version: "2026.9.0",
    });

    // declare the site and each other view as static
    const view = {
        entrypoint: "browser/assets/hydrate.js",
        stylesheets: [],
        sandbox: {},
        routes: [],
        panels: [],
        actions: [],
        opens: [],
        categories: [],
        audience: "person" as const,
        packages: [],
        render: { mode: "static" as const },
    };

    return TestViewBuild.of(
        site,
        Object.fromEntries(["site", ...views].map((name) => [name, view])),
        { files },
        crypto,
    );
}

/** Verify the owner's domain by its TXT record from a resolver in the world, and add a hostname. */
async function verifyHostname(served: Served, name: string): Promise<void> {
    // answer the universe's DNS over HTTPS lookups from the published records
    const { simulation, universe, owner } = served.computer.world;
    const dns = new TestDns();
    simulation.network.server(RESOLVER).http({
        hostname: RESOLVER,
        port: 443,
        fetch: async (request) => {
            const asked = new URL(request.url).searchParams.get("name") ?? "";
            const records = await dns.txt(asked);

            return Response.json({
                Status: NO_ERROR,
                Answer: records.map((data) => ({
                    name: asked,
                    type: TXT,
                    data: JSON.stringify(data),
                })),
            });
        },
    });

    // claim and verify the domain as the owner, entitled to custom domains, then add the hostname
    await universe.grant(owner.account, {
        packageId: PLAN_PACKAGE,
        feature: "domain",
        value: null,
        kind: "boolean",
        resource: "domain",
    });
    const accounts = owner.client(accountPackage);
    const claimed = await accounts.domain.create({
        scope: owner.account,
        name: SITE_DOMAIN,
    });
    dns.publish({ scope: owner.account, name: SITE_DOMAIN });
    await accounts.domain.verify({ scope: owner.account, id: claimed.id });
    await accounts.hostname.create({ accountId: owner.account, name });
    await simulation.idle();
}

/** Serve a site space on a hostname, its site installed with more static views. */
async function openSite(views: readonly string[]): Promise<{
    readonly served: Served;
    readonly hostname: string;
    readonly installationId: Identifier<"installation">;
    readonly visit: (path: string, init?: RequestInit) => Promise<[number, string]>;
}> {
    // serve a space of the owner's account on the region's managed machine, which its hostnames reach
    const home = await openHome();
    const { computer } = home;
    const { owner } = computer.world;
    const login = (await computer.device.signedIn(home.login)).row;
    const spaceId = await computer.space(login.id, owner.account, "site");
    const served = { ...home, spaceId, address: `@${owner.handle}/site` };
    const hostname = `www.${SITE_DOMAIN}`;
    await verifyHostname(served, hostname);

    // wait until the space's replica of its account's hostnames has the new one
    const database = (await computer.machine.space(spaceId)).database;
    await computer.waitUntil(database, async () => {
        const [found] = await database
            .select({ id: accountObject.hostname.table.id })
            .from(accountObject.hostname.table)
            .where(eq(accountObject.hostname.table.name, hostname));

        return found !== undefined;
    });

    // install the site
    const build = await siteBuild(computer.environment.crypto, views);
    const site = await install(served, build, "site");

    // visit as an anonymous visitor through the machine, reading each answer
    const visit = async (path: string, init: RequestInit = {}): Promise<[number, string]> => {
        const response = await computer.computer.fetch(
            new Request(`https://${hostname}${path}`, init),
        );
        const location = response.headers.get("location");

        return [response.status, location ?? (await response.text())];
    };

    return { served, hostname, installationId: site.id, visit };
}

/** Create a route in a space as its owner, serving it once the space applies it. */
async function createRoute(
    served: Served,
    route: {
        readonly hostname: string;
        readonly path: string;
        readonly match: "exact" | "prefix";
        readonly installationId: Identifier<"installation">;
        readonly rules: readonly stackObject.RouteRule[];
    },
): Promise<void> {
    // create the route as the owner, at the machine serving the space
    const { device, environment } = served.computer;
    const login = await device.session(served.login);
    const host = await device.host({ space: served.spaceId });
    const stacks = ObjectCollection.http(
        installationPackage,
        login.endpoint(installationPackage.id, host),
        environment,
    );
    await stacks.route.create({
        spaceId: served.spaceId,
        hostname: route.hostname,
        path: route.path,
        match: route.match,
        installation: stackObject.installation.reference(served.spaceId, route.installationId),
        rules: [...route.rules],
    });
    await served.computer.world.simulation.idle();
}

test("serve a released site's scripts and assets from its bundle", async () => {
    // serve the site on its hostname
    const { served, hostname, installationId, visit } = await openSite([]);
    await createRoute(served, {
        hostname,
        path: "/",
        match: "prefix",
        installationId,
        rules: [{ entry: { kind: "origin" } }],
    });

    // read the page, then its script's chunk and an asset its build publishes
    const before = served.computer.world.simulation.telemetry.spans.length;
    const [status, page] = await visit("/");
    const digest = present(PAGE_SCRIPT.exec(page)?.[1], "the page's chunk");
    expect({
        status,
        page,
        script: await visit(`/.destack/chunk/${digest}.js`),
        asset: await visit("/.destack/asset/type.woff2"),
    }).toEqual({
        status: 200,
        page: `${PageHead.links({ stylesheets: [], preloads: [], script: `/.destack/chunk/${digest}.js` })}<h1>Home</h1>`,
        script: [200, "const e=1;export{e as hydrated};"],
        asset: [200, "type"],
    });

    // expect no import map, module resolution or asset index
    const spans = served.computer.world.simulation.telemetry.spans.slice(before);
    const names = new Set(
        ["imports", "resolution", "assets"].map((name) => `destack.build.${name}`),
    );
    expect(
        spans
            .filter((span) => names.has(span.name))
            .map((span) => [span.name, span.attributes["destack.build.count"]]),
    ).toEqual([]);
});

test("let a service worker answer its mount", async () => {
    // serve the site below a path
    const { served, hostname, installationId, visit } = await openSite([]);
    await createRoute(served, {
        hostname,
        path: "/docs",
        match: "prefix",
        installationId,
        rules: [{ entry: { kind: "origin" } }],
    });
    const [, page] = await visit("/docs");
    const script = present(/src="([^"]+)"/u.exec(page)?.[1], "the page's script");

    // read its script as a page does, and as a browser does for a service worker
    const allowed = async (headers: Record<string, string>) => {
        const url = new URL(script, `https://${hostname}/docs`);
        const response = await served.computer.computer.fetch(new Request(url.href, { headers }));

        return [response.status, response.headers.get("service-worker-allowed")];
    };
    expect([await allowed({}), await allowed({ "service-worker": "script" })]).toEqual([
        [200, null],
        [200, "/docs/"],
    ]);
});

test("serve a site on a hostname", async () => {
    // serve the site and route the whole hostname to its origin
    const { served, hostname, installationId, visit } = await openSite([]);
    const { computer } = served;
    await createRoute(served, {
        hostname,
        path: "/",
        match: "prefix",
        installationId,
        rules: [{ entry: { kind: "origin" } }],
    });
    const etag = (
        await computer.computer.fetch(new Request(`https://${hostname}/assets/site.js`))
    ).headers.get("etag");
    const [, root] = await visit("/");
    const digest = present(PAGE_SCRIPT.exec(root)?.[1], "the page's chunk");
    const script = PageHead.links({
        stylesheets: [],
        preloads: [],
        script: `/.destack/chunk/${digest}.js`,
    });

    // serve the site, and leave tokens and links to the installation's origin
    expect({
        root: await visit("/"),
        slashed: await visit("/blog/hello/"),
        unslashed: await visit("/blog/hello"),
        index: await visit("/blog/hello/index.html"),
        asset: await visit("/assets/site.js"),
        assetHeaders: Object.fromEntries(
            [
                ...(
                    await computer.computer.fetch(new Request(`https://${hostname}/assets/site.js`))
                ).headers,
            ].filter(([name]) =>
                ["x-robots-tag", "permissions-policy", "cache-control"].includes(name),
            ),
        ),
        installed: await visit("/install"),
        moved: await visit("/old/blog/hello/"),
        escaping: await visit("/old//evil.example/"),
        rules: await visit("/_redirects"),
        unchanged: await visit("/assets/site.js", { headers: { "if-none-match": etag ?? "" } }),
        head: await visit("/assets/site.js", { method: "HEAD" }),
        posted: await visit("/assets/site.js", { method: "POST" }),
        missing: await visit("/nowhere"),
        outside: await visit("//evil.example/blog/hello"),
        source: await visit("/src/server.ts"),
        launched: await visit("/?token=forged"),
        linked: await visit(`/?link=${"a".repeat(64)}`),
    }).toEqual({
        root: [200, `${script}<h1>Home</h1>`],
        slashed: [200, `${script}<h1>Hello</h1>`],
        unslashed: [307, "/blog/hello/"],
        index: [307, "/blog/hello/"],
        asset: [200, "export {};"],
        assetHeaders: {
            "x-robots-tag": "noindex",
            "permissions-policy":
                "camera=(), microphone=(), geolocation=(), display-capture=(), clipboard-read=(), fullscreen=(), midi=(), usb=(), hid=(), serial=(), bluetooth=(), screen-wake-lock=(), idle-detection=(), local-fonts=(), window-management=(), xr-spatial-tracking=()",
            "cache-control": "public, max-age=60",
        },
        installed: [302, "https://download.example/install"],
        moved: [301, "/blog/hello/"],
        escaping: [301, "/evil.example/"],
        rules: [404, `${script}<h1>Not found</h1>`],
        unchanged: [304, ""],
        head: [200, ""],
        posted: [405, ""],
        missing: [404, `${script}<h1>Not found</h1>`],
        outside: [404, `${script}<h1>Not found</h1>`],
        source: [404, `${script}<h1>Not found</h1>`],
        launched: answered(
            "FORBIDDEN",
            "INSTALLATION_ORIGIN_DENIED",
            403,
            "view is forbidden: a route serves anonymous visitors, so open the view at its installation's origin",
        ),
        linked: answered(
            "FORBIDDEN",
            "INSTALLATION_ORIGIN_DENIED",
            403,
            "link is forbidden: a route serves anonymous visitors, so open links at the installation's origin",
        ),
    });
});

test("serve the view a route names", async () => {
    // route the hostname to the site view, and one path to the welcome view beside it
    const { served, hostname, installationId, visit } = await openSite(["welcome"]);
    await createRoute(served, {
        hostname,
        path: "/",
        match: "prefix",
        installationId,
        rules: [{ entry: { kind: "view", view: "site" } }],
    });
    await createRoute(served, {
        hostname,
        path: "/welcome",
        match: "exact",
        installationId,
        rules: [{ entry: { kind: "view", view: "welcome" } }],
    });

    // refuse a route below the reserved root, which serves the pages' code
    const reserved = await createRoute(served, {
        hostname,
        path: "/welcome/.destack",
        match: "exact",
        installationId,
        rules: [{ entry: { kind: "view", view: "welcome" } }],
    }).catch((error: unknown) => (error instanceof Error ? error.message : error));

    // serve each route's view at its path, linked to the view's entry below the route's path
    const root = await visit("/");
    const digest = present(PAGE_SCRIPT.exec(root[1])?.[1], "the page's chunk");
    const script = (base: string) =>
        PageHead.links({
            stylesheets: [],
            preloads: [],
            script: `${base}/.destack/chunk/${digest}.js`,
        });
    const code = "const e=1;export{e as hydrated};";
    expect({
        root,
        welcome: await visit("/welcome"),
        rootScript: await visit(`/.destack/chunk/${digest}.js`),
        welcomeScript: await visit(`/welcome/.destack/chunk/${digest}.js`),
        reserved,
    }).toEqual({
        root: [200, `${script("")}<h1>Home</h1>`],
        welcome: [200, `${script("/welcome")}<h1>welcome</h1>`],
        rootScript: [200, code],
        welcomeScript: [200, code],
        reserved: "record is invalid: fails check 'route_path'",
    });
});
