import { WORKLOAD_FORMAT } from "@destack/object/workload";
import { Digest, present, schema, toJsonShape } from "@destack/schema";
import { expect, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { Failure } from "@destack/error";
import { principal } from "@destack/access";
import { Scope } from "@destack/sync";
import { ViewContext } from "./context.ts";
import { FailurePage, FrameFailure, PageHead, RenderRequest, THEME_KEY } from "./render.ts";

test("digest the render request beside the sandbox format", async () => {
    // compare the digest beside the tag: a changed request takes a raised sandbox number and a new digest
    const { crypto } = testSimulation().environment("test");
    expect(await WORKLOAD_FORMAT.describe(toJsonShape(RenderRequest), crypto)).toEqual({
        format: "destack.object.workload/7",
        oldest: 7,
        digest: "0e7f01f7d3ebf4d51b91c491abf41eea0b5f811a05db2a4cd361b6b8f058ac35",
    });
});

test("prerender links to the origins below a domain", () => {
    // read the rule for the space domain: links below it, except the page's own origin's
    const html = PageHead.speculation(new URL("https://space.example"));
    const rules = /<script type="speculationrules">(.*?)<\/script>/u.exec(html)?.[1];
    expect(JSON.parse(present(rules, "the speculation rules"))).toEqual({
        prerender: [
            {
                source: "document",
                where: {
                    and: [
                        { href_matches: "https://*.space.example/*" },
                        { not: { href_matches: "/*" } },
                    ],
                },
                eagerness: "moderate",
            },
        ],
    });
});

test("post a frame's failure to its host's origin alone", () => {
    // write the page for a failure whose message closes a script element
    const failure = Failure.of(Failure.http("NOT_FOUND", "view '</script>' not found"));
    const html = FrameFailure.page(failure, new URL("https://home.space.example/apps?tab=1"));
    const posted = /^<!doctype html><script>parent\.postMessage\((.*), (".*")\);<\/script>$/u.exec(
        html,
    );

    // expect the message and the origin back, the script element closed once
    expect({
        message: FrameFailure.parse(JSON.parse(present(posted?.[1], "the posted message"))),
        origin: schema.string().parse(JSON.parse(present(posted?.[2], "the posted origin"))),
        closes: html.split("</script>").length - 1,
    }).toEqual({
        message: { destack: "frame.fail", failure },
        origin: "https://home.space.example",
        closes: 1,
    });
});

test("show a failure's state, loading the page again while it passes", () => {
    // write the page of a starting space, of one that says no time, of an outdated app and of a missing space
    const starting = Failure.http("SERVICE_UNAVAILABLE", "space '<b>' is unavailable: starting");
    const outdated = {
        ...Failure.http("NOT_IMPLEMENTED", "unsupported"),
        reason: "RELEASE_UNSUPPORTED",
    };
    const missing = Failure.http("NOT_FOUND", "space '<b>' not found");
    const page = {
        role: "status",
        title: ["Starting", "Starting"],
        description: "The app opens in a moment.",
        link: [undefined, undefined],
    };
    const pages = [{ ...starting, retryAfter: 2500 }, starting, outdated, missing];
    expect(pages.map((failure) => pageOf(failure))).toEqual([
        { refresh: "3", ...page },
        { refresh: "2", ...page },
        {
            refresh: "2",
            role: "alert",
            title: ["Outdated app", "Outdated app"],
            description: "A new version opens here once it arrives.",
            link: [undefined, undefined],
        },
        {
            refresh: undefined,
            role: "alert",
            title: ["Not found", "Not found"],
            description: "No page has this address.",
            link: [undefined, undefined],
        },
    ]);
});

test("link a signed-out person to sign in", () => {
    // refuse a page, and the callback of a sign-in, which starts again from the start
    const refused = Failure.http("UNAUTHORIZED", "authentication required: missing session");
    const pages = ["/notes?tag=a&sort=b", "/.destack/callback?state=1"];
    expect(pages.map((path) => pageOf(refused, path).link)).toEqual([
        ["/.destack/request?return=%2Fnotes%3Ftag%3Da%26sort%3Db&amp;assurance=1", "Sign in"],
        ["/.destack/request?return=%2F&amp;assurance=1", "Sign in"],
    ]);

    // tell a person without a session from one whose session ended
    const ended = { ...refused, reason: "SESSION_UNAUTHENTICATED" };
    expect([refused, ended].map((each) => pageOf(each).title[1])).toEqual([
        "Sign in",
        "Session ended",
    ]);
});

test("style a page in the theme last seen, before its stylesheets and modules", async () => {
    // write a page, and find its first script
    const context = ViewContext.parse({
        installation: { id: "installation-01a0c80b-614e-739e-a21a-66fd749e17cc", name: "home" },
        space: "space-01a0c80b-614e-739e-a21a-66fd749e17cd",
        account: "account-01996ab0-0000-7000-8000-00000000f006",
        address: "@example",
        view: "tasks",
        build: Digest.parse("a".repeat(64)),
        base: "",
        root: "/tasks",
        user: principal.user.reference(
            Scope.universe.id,
            "user-01a0c80b-614e-739e-a21a-66fd749e17cb",
        ),
        universe: "https://destack.example",
        catalogs: [],
        locale: "en",
        timeZone: "UTC",
    });
    const head = { script: "/entry.js", stylesheets: ["/theme.css"], preloads: [] };
    const html = await PageHead.document(context, head, null).text();
    const code = present(/<script>(.*?)<\/script>/su.exec(html)?.[1], "the page's first script");

    // run it over storages with a theme, without one, and refused
    const styled = (getItem: (key: string) => string | null) => {
        const set: [string, string][] = [];
        const setProperty = (name: string, value: string) => void set.push([name, value]);
        const root = { documentElement: { style: { setProperty } } };
        // oxlint-disable-next-line typescript/no-implied-eval, typescript/no-unsafe-call -- run the page's own script
        new Function("localStorage", "document", code)({ getItem }, root);

        return set;
    };
    const variables = { "color-scheme": "light", "--destack-color-background": "#fbfaf8" };
    expect({
        kept: styled((key) => (key === THEME_KEY ? JSON.stringify(variables) : null)),
        first: styled(() => null),
        refused: styled(() => {
            throw new DOMException("denied", "SecurityError");
        }),
        isFirst: html.indexOf(code) < html.indexOf("/theme.css"),
    }).toEqual({ kept: Object.entries(variables), first: [], refused: [], isFirst: true });
});

/** Read the refresh, role and words of a failure's page. */
function pageOf(failure: Failure, path = "/") {
    const html = FailurePage.document(failure, new URL(path, "http://notes.localhost"));
    const first = (pattern: RegExp) => pattern.exec(html)?.[1];

    return {
        refresh: first(/<meta http-equiv="refresh" content="(.*?)">/u),
        role: first(/<main role="(.*?)">/u),
        title: [first(/<title>(.*?)<\/title>/u), first(/<h1>(.*?)<\/h1>/u)],
        description: first(/<p>(.*?)<\/p>/u),
        link: [first(/<a href="(.*?)">/u), first(/<a .*?>(.*?)<\/a>/u)],
    };
}
