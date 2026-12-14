import { none } from "@destack/access";
import { Failure } from "@destack/error";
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

/** A note the view lists. */
const note = defineObject({
    name: "note",
    plural: "notes",
    title: t.context("title")`Views`,
    scope: Scope.universe.id,
    fields: { title: field.string() },
    access: { permissions: { read: none() } },
});

/** The refusal of every read of the notes. */
const REFUSAL = Failure.error(
    Failure.http("FORBIDDEN", "note 'notes' is forbidden: ada cannot read"),
);

/** Follow the titles, refused. */
function followTitles(): Subscription<readonly string[]> {
    return {
        ready: Promise.reject(REFUSAL),
        read: async () => await Promise.reject(REFUSAL),
        latest: () => undefined,
        watch: async function* () {
            yield* [];
            throw REFUSAL;
        },
        close: async () => {},
    };
}

/** The notes' titles, through a refusing remote. */
const titles = ObjectQuery.of(
    note,
    {},
    new Observable<ObjectConnectionState>(ObjectConnectionState.online),
    followTitles,
);

/** List the titles, while they load. */
function Notes() {
    const listed = useQuery(() => titles);

    return (
        <Loading fallback={<p>loading</p>}>
            <p>{listed().join(", ")}</p>
        </Loading>
    );
}

/** A view of notes that the server refuses. */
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

/** Serve the view's page with the server's refusal. */
export async function serve(): Promise<string> {
    const server = await ViewServer.open(view, { actions: [], icons: [] }, testHost(), []);
    const response = await server.respond(
        new Request("https://notes--home--ada.space.example/notes"),
        { script: "/view.js", stylesheets: [], preloads: [], context: CONTEXT },
        mount,
    );

    return await response.text();
}

/** Refuse each request of the page. */
function unreachable(): never {
    throw new TypeError("a render reaches no origin or store");
}
