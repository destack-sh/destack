import { t } from "@destack/locale";
import { ObjectTypePool } from "@destack/object";
import { ObjectStoreDescription } from "@destack/object/client";
import { PackageVersion } from "@destack/package";
import { Digest } from "@destack/schema";
import { testHost } from "@destack/test/host";
import { ViewContext } from "../declare/context.ts";
import { defineView } from "../declare/view.ts";
import { ViewMount } from "../page/context.ts";
import { Loading } from "../solid/loading.ts";
import { ViewServer } from "../static/server.ts";
import { useObjectStoreDescription } from "./description.ts";

/** The package of the served view. */
const STORE_PACKAGE = PackageVersion.parse({
    id: "package-01a0c80b-614e-739e-a21a-66fd749e17cd",
    name: "@example/store",
    version: "2026.12.0",
});

/** What the host gives the served view. */
const CONTEXT = ViewContext.parse({
    installation: "installation-01996ab0-0000-7000-8000-00000000f00a",
    space: "space-01996ab0-0000-7000-8000-00000000f005",
    account: "account-01996ab0-0000-7000-8000-00000000f006",
    address: "@example",
    view: "store",
    objects: {},
    build: Digest.parse("c".repeat(64)),
    base: "",
    user: { packageId: STORE_PACKAGE.id, type: "anonymous", scope: "universe", id: "anonymous" },
    universe: "https://destack.example",
    catalogs: [],
    locale: "en",
    timeZone: "UTC",
});

/** The digest of what the browser's machine serves. */
export const DIGEST = Digest.parse("d".repeat(64));

/** Show the digest of what the machine serves, while the page describes it. */
function Served() {
    const description = useObjectStoreDescription();

    return (
        <Loading fallback={<p>describing</p>}>
            <p>{description().digest}</p>
        </Loading>
    );
}

/** A view that describes what its machine serves. */
export const view = defineView(
    {
        name: "store",
        title: t.context("title")`Views`,
        component: async () => ({ default: Served }),
    },
    { package: STORE_PACKAGE },
);

/** Mount the view in a browser, whose machine serves no packages. */
export function mount(signal: AbortSignal): ViewMount {
    const description = new ObjectStoreDescription(
        { digest: DIGEST, packages: [] },
        ObjectTypePool.of([]),
    );

    return { ...detached(signal), describe: async () => description };
}

/** Serve the view's page, its server reaching no store. */
export async function serve(): Promise<string> {
    const server = await ViewServer.open(view, { actions: [], icons: [] }, testHost(), []);
    const response = await server.respond(
        new Request("https://store--home--ada.space.example/store"),
        { script: "/view.js", stylesheets: [], preloads: [], context: CONTEXT },
        detached,
    );

    return await response.text();
}

/** Mount the view on a lifetime, reaching no origin or store. */
function detached(signal: AbortSignal): ViewMount {
    return ViewMount.detached({
        context: CONTEXT,
        clients: () => new Map(),
        signal,
        open: unreachable,
    });
}

/** Refuse a reach the page makes. */
function unreachable(): never {
    throw new TypeError("a render reaches no origin or store");
}
