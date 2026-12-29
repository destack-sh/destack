import { WORKLOAD_FORMAT } from "@destack/object/workload";
import { Digest, present, schema, toJsonShape } from "@destack/schema";
import { expect, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { OUTAGE_WAIT } from "@destack/environment";
import { Failure } from "@destack/error";
import { principal } from "@destack/access";
import { Scope } from "@destack/sync";
import { ViewContext } from "./context.ts";
import { FrameFailure, FAILURE_TEMPLATES, PageHead, RenderRequest, THEME_KEY } from "./render.ts";

test("digest the render request beside the sandbox format", async () => {
    // compare the digest beside the tag: a changed request takes a raised sandbox number and a new digest
    const { crypto } = testSimulation().environment("test");
    expect(await WORKLOAD_FORMAT.describe(toJsonShape(RenderRequest), crypto)).toEqual({
        format: "destack.object.workload/9",
        oldest: 9,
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

test("style a page in the theme last seen, before its stylesheets and modules", async () => {
    // write a page, and find its first script
    const context = ViewContext.parse({
        installation: { id: "installation-01a0c80b-614e-739e-a21a-66fd749e17cc", name: "home" },
        space: "space-01a0c80b-614e-739e-a21a-66fd749e17cd",
        account: "account-01996ab0-0000-7000-8000-00000000f006",
        address: "@example",
        view: "tasks",
        build: Digest.parse("a".repeat(64)),
        link: Digest.parse("a".repeat(64)),
        base: "",
        root: "/tasks",
        user: principal.user.reference(
            Scope.universe.id,
            "user-01a0c80b-614e-739e-a21a-66fd749e17cb",
        ),
        universe: "https://universe.destack.example",
        pages: "https://destack.example",
        catalogs: [],
        locale: "en",
        timeZone: "UTC",
    });
    const head = { script: "/entry.js", stylesheets: ["/theme.css"], preloads: [] };
    const html = await PageHead.document(context, head, "", null).text();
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

test("load a page's modules again once its server has them", async () => {
    // answer nothing, then every file, refuse one for a while or for good, or take over 10 s
    const { unreachable, outdated } = FAILURE_TEMPLATES;
    const framed = "?host=https%3A%2F%2Fhome.example";
    const back = [
        [0, 0],
        [200, 200],
    ];
    expect({
        back: await start(back),
        partly: await start([
            [200, 0],
            [200, 200],
        ]),
        limited: await start([
            [200, 429],
            [200, 200],
        ]),
        gone: await start([[200, 404]]),
        refused: await start([[200, 403]]),
        slow: await start(back, { isSlow: true }),
        framed: await start([[0, 0]], { search: framed }),
        reframed: await start([[200, 200]], { search: framed }),
    }).toEqual({
        back: { waits: [10_000, 50, 500], script: "/entry.js", log: ["read", "stop"] },
        partly: { waits: [10_000, 50, 500], script: "/entry.js", log: ["read", "stop"] },
        limited: { waits: [10_000, 50, 500], script: "/entry.js", log: ["read", "stop"] },
        gone: {
            waits: [10_000, 50],
            script: null,
            log: ["read", "stop", `show ${outdated}`, "reload"],
        },
        refused: {
            waits: [10_000, 50],
            script: null,
            log: ["read", "stop", `show ${outdated}`, "reload"],
        },
        slow: {
            waits: [10_000, 50, 500],
            script: "/entry.js",
            log: ["read", "stop", `show ${unreachable}`, "reload", `remove ${unreachable}`],
        },
        framed: {
            waits: [50],
            script: null,
            log: ["frame.start", "read", "stop", "frame.fail"],
        },
        reframed: { waits: [50], script: "/entry.js", log: ["frame.start", "read", "stop"] },
    });
});

/** Run a page's start script as its entry fails, over the statuses of each round of files. */
async function start(
    rounds: number[][],
    options: { readonly search?: string; readonly isSlow?: boolean } = {},
) {
    // read the script
    const head = { script: "/entry.js", stylesheets: [], preloads: ["/chunk.js"] };
    const html = PageHead.links(head);
    const code = present(/<script>(.*?)<\/script>/su.exec(html)?.[1], "the page's start script");

    // keep what the page waits for, tells and shows, pressing each button it shows
    const waits: number[] = [];
    const log: string[] = [];
    const statuses = rounds.flat();
    const { promise, resolve } = Promise.withResolvers<string | null>();
    /** A script element. */
    class Script {
        /** The kind of script. */
        type = "module";
        /** What runs once it loads. */
        onload = () => {};
        /** Take the place of the failed script, and load. */
        replaceWith(next: Script & Pick<HTMLScriptElement, "src">) {
            next.onload();
            resolve(next.src);
        }
    }
    const script = () => Object.assign(new Script(), { src: "/entry.js" });
    const template = (id: string) => ({
        content: {
            firstElementChild: {
                cloneNode: () => {
                    const button = { onclick: () => {} };

                    return {
                        id,
                        button,
                        querySelector: () => button,
                        remove: () => void log.push(`remove ${id}`),
                    };
                },
            },
        },
    });
    const listeners = new Map<string, (event: { target: Script }) => Promise<void>>();
    let slow: (() => void) | undefined;
    const page = {
        Math: { min: Math.min, random: () => 0.5 },
        location: {
            href: `https://tasks.example/${options.search ?? ""}`,
            reload: () => void log.push("reload"),
        },
        parent: { postMessage: (message: { destack: string }) => void log.push(message.destack) },
        HTMLScriptElement: Script,
        document: {
            readyState: "loading",
            querySelectorAll: () => [{ href: "/chunk.js" }],
            createElement: script,
            getElementById: template,
            body: {
                append: ({ id, button }: { id: string; button: { onclick: () => void } }) => {
                    log.push(`show ${id}`);
                    button.onclick();
                },
            },
        },
        fetch: async () => {
            const status = present(statuses.shift(), "a file's status");
            if (status === 0) {
                throw new TypeError("load failed");
            }

            return { status, arrayBuffer: async () => new ArrayBuffer(0) };
        },
        setTimeout: (run: () => void, wait: number) => {
            // run each wait at once, the long one within the second try where the page is slow
            waits.push(wait);
            if (wait === OUTAGE_WAIT) {
                slow = run;
            } else {
                if (options.isSlow === true && waits.length === 3) {
                    slow?.();
                }
                run();
            }
        },
        clearTimeout: () => {},
        stop: () => void log.push("stop"),
        addEventListener: (
            name: string,
            listener: (event: { target: Script }) => Promise<void>,
        ) => {
            // read the document to its end once the page waits for it
            listeners.set(name, listener);
            if (name === "DOMContentLoaded") {
                log.push("read");
                void listener({ target: script() });
            }
        },
    };

    // oxlint-disable-next-line typescript/no-implied-eval, typescript/no-unsafe-call -- run the page's own script
    new Function(...Object.keys(page), code)(...Object.values(page));
    await present(listeners.get("error"), "the listener of lost modules")({ target: script() });
    resolve(null);

    return { waits, script: await promise, log };
}
