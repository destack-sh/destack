import { Failure } from "@destack/error";
import { expect, test } from "@destack/test";
import { FailurePage } from "./failure.ts";

test("show a failure's state, loading the page again while it passes", () => {
    // write the page of a starting space, of one that says no time, and of a missing one
    const starting = Failure.http("SERVICE_UNAVAILABLE", "space '<b>' is unavailable: starting");
    const missing = Failure.http("NOT_FOUND", "space '<b>' not found");
    const page = {
        language: "en",
        role: "status",
        planet: FailurePage.planet("whole"),
        title: ["Starting", "Starting"],
        description: undefined,
        link: [undefined, undefined],
    };
    expect([pageOf({ ...starting, retryAfter: 2500 }), pageOf(starting), pageOf(missing)]).toEqual([
        { refresh: "3", ...page },
        { refresh: "2", ...page },
        {
            language: "en",
            refresh: undefined,
            role: "alert",
            planet: FailurePage.planet("absent"),
            title: ["Page not found", "Page not found"],
            description: "The link may be wrong, or the page was deleted.",
            link: [undefined, undefined],
        },
    ]);
});

test("draw the planet of a failure", () => {
    // refuse a page for each planet
    const codes = ["UNAUTHORIZED", "NOT_FOUND", "FORBIDDEN", "INTERNAL_SERVER_ERROR"] as const;
    const drawn = codes.map((code) => pageOf(Failure.http(code, "the page is refused")).planet);

    // draw it whole, absent, forbidden and broken
    const states = ["whole", "absent", "forbidden", "broken"] as const;
    expect(drawn).toEqual(states.map((state) => FailurePage.planet(state)));
    expect(new Set(drawn).size).toBe(states.length);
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
        "You are signed out",
    ]);
});

test("write the page in the browser's language", () => {
    // ask in a regional language, in one the package lacks first, and in none it has
    const missing = Failure.http("NOT_FOUND", "space 'a' not found");
    const read = (header: string) => {
        const { language, title } = pageOf(missing, "/", header);

        return [language, title[1]];
    };
    expect(["de-CH,de;q=0.9,en;q=0.8", "ja,fr;q=0.5", "ja", ""].map(read)).toEqual([
        ["de", "Seite nicht gefunden"],
        ["fr", "Page introuvable"],
        ["en", "Page not found"],
        ["en", "Page not found"],
    ]);
});

test("write what a page shows when its files stay away, in the person's language", () => {
    expect([words("de"), words("ja")]).toEqual([
        [
            "destack-unreachable",
            "Destack ist nicht erreichbar",
            "Neu laden",
            "destack-outdated",
            "Neue Version",
            "Neu laden",
        ],
        [
            "destack-unreachable",
            "Cannot reach Destack",
            "Reload",
            "destack-outdated",
            "New version",
            "Reload",
        ],
    ]);
});

test("reload a failed page", () => {
    // fail a page and a sent form at one address
    const failed = Failure.http("INTERNAL_SERVER_ERROR", "the page is broken");
    const links = ["GET", "POST"].map(
        (method) => pageOf(failed, "/notes?tag=a", "en", method).link,
    );

    expect(links).toEqual([
        ["", "Reload"],
        [undefined, undefined],
    ]);
});

/** Read the names and words of a page's templates. */
function words(locale: "de" | "ja") {
    const pattern = /id="(.*?)"|<h1 .*?>(.*?)<|<button>(.*?)</gu;

    return [...FailurePage.templates(locale).matchAll(pattern)].map(([, ...found]) =>
        found.find((each) => each !== undefined),
    );
}

/** Read the refresh, role and words of a failure's page. */
function pageOf(failure: Failure, path = "/", language = "en", method = "GET") {
    const request = new Request(new URL(path, "http://notes.localhost"), {
        method,
        headers: { "accept-language": language },
    });
    const html = FailurePage.document(failure, request);
    const first = (pattern: RegExp) => pattern.exec(html)?.[1];

    return {
        planet: first(/(<svg viewBox[^]*?<\/svg>)/u),
        language: first(/<html lang="(.*?)">/u),
        refresh: first(/<meta http-equiv="refresh" content="(.*?)">/u),
        role: first(/<main role="(.*?)">/u),
        title: [first(/<title>(.*?)<\/title>/u), first(/<h1>(.*?)<\/h1>/u)],
        description: first(/<p>(.*?)<\/p>/u),
        link: [first(/<a href="(.*?)">/u), first(/<a .*?>(.*?)<\/a>/u)],
    };
}
