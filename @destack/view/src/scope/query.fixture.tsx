import { none } from "@destack/access";
import { abortable } from "@destack/environment";
import { t } from "@destack/locale";
import { defineObject, field, ObjectConnectionState } from "@destack/object";
import { ObjectQuery, Observable, type Subscription } from "@destack/object/client";
import { PackageVersion } from "@destack/package";
import { Digest } from "@destack/schema";
import { Scope } from "@destack/sync";
import { testHost } from "@destack/test/host";
import { ViewContext } from "../declare/context.ts";
import { defineView } from "../declare/view.ts";
import { ViewMount } from "../page/context.ts";
import { Loading } from "../solid/loading.ts";
import { Show } from "../solid/flow.ts";
import { ViewServer } from "../static/server.ts";
import { useQuery } from "./query.ts";

/** The package of the served view. */
const NOTES_PACKAGE = PackageVersion.parse({
    id: "package-01a0c80b-614e-739e-a21a-66fd749e17cc",
    name: "@example/notes",
    version: "2026.12.0",
});

/** What the host gives the served view. */
const CONTEXT = ViewContext.parse({
    installation: "installation-01996ab0-0000-7000-8000-00000000f001",
    space: "space-01996ab0-0000-7000-8000-00000000f005",
    account: "account-01996ab0-0000-7000-8000-00000000f006",
    address: "@example",
    view: "notes",
    objects: {},
    build: Digest.parse("b".repeat(64)),
    base: "",
    user: { packageId: NOTES_PACKAGE.id, type: "anonymous", scope: "universe", id: "anonymous" },
    universe: "https://destack.example",
    catalogs: [],
    locale: "en",
    timeZone: "UTC",
});

/** The titles every read of the notes finds. */
const TITLES: readonly string[] = ["bread", "milk"];

/** The position the titles stand at, in a log of their own. */
const TITLES_POSITION = { log: "titles", epoch: "0", sequence: 1 };

/** A note the view lists. */
const note = defineObject({
    name: "note",
    plural: "notes",
    title: t.context("title")`Views`,
    scope: Scope.universe.id,
    fields: { title: field.string() },
    access: { permissions: { read: none() } },
});

/** How many times the page followed the notes, and how many of those follows it closed. */
export const follows = { opened: 0, closed: 0 };

/** Follow the titles: ready at once, then unchanged until aborted. */
function followTitles(): Subscription<readonly string[]> {
    follows.opened += 1;

    return {
        ready: Promise.resolve(),
        read: async () => TITLES,
        latest: () => undefined,
        watch: async function* (signal) {
            yield { value: TITLES, position: TITLES_POSITION };
            await abortable(Promise.withResolvers<never>().promise, signal);
        },
        close: async () => {
            follows.closed += 1;
        },
    };
}

/** The notes' titles, read through a remote that answers. */
const titles = ObjectQuery.of(
    note,
    {},
    new Observable<ObjectConnectionState>(ObjectConnectionState.online),
    followTitles,
);

/** List the titles, marked once complete. */
function Notes() {
    const listed = useQuery(() => titles);

    return (
        <Loading fallback={<p>loading</p>}>
            <p>{listed().join(", ")}</p>
            <Show when={listed.status() === "complete"}>
                <output>complete</output>
            </Show>
        </Loading>
    );
}

/** A view of notes its server reads before the page follows them. */
export const view = defineView(
    {
        name: "notes",
        title: t.context("title")`Views`,
        component: async () => ({ default: Notes }),
    },
    { package: NOTES_PACKAGE },
);

/** Mount the view on a lifetime, without an origin or store. */
export function mount(signal: AbortSignal): ViewMount {
    return ViewMount.detached({
        context: CONTEXT,
        clients: () => new Map(),
        signal,
        open: unreachable,
    });
}

/** Serve the view's page with the titles its server read. */
export async function serve(): Promise<string> {
    const server = await ViewServer.open(view, { actions: [], icons: [] }, testHost(), []);
    const response = await server.respond(
        new Request("https://notes--home--ada.space.example/notes"),
        { script: "/view.js", stylesheets: [], preloads: [], context: CONTEXT },
        mount,
    );

    return await response.text();
}

/** Refuse a reach the page makes. */
function unreachable(): never {
    throw new TypeError("a render reaches no origin or store");
}
