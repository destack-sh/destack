import { t } from "@destack/locale";
import { PackageVersion } from "@destack/package";
import { Digest } from "@destack/schema";
import { testHost } from "@destack/test/host";
import { ViewContext } from "../declare/context.ts";
import { defineView } from "../declare/view.ts";
import { useEnvironment, ViewMount } from "../page/context.ts";
import { Loading } from "../solid/loading.ts";
import { createMemo } from "../solid/reactive.ts";
import { ViewServer } from "../static/server.ts";
import { Redirect } from "./redirect.ts";

/** Where the page sends its visitor to sign in. */
export const SIGN_IN = "https://destack.example/sign-in";

/** The package of the served view. */
const START_PACKAGE = PackageVersion.parse({
    id: "package-01a0c80b-614e-739e-a21a-66fd749e17cd",
    name: "@example/start",
    version: "2026.12.0",
});

/** What the host gives the served view. */
const CONTEXT = ViewContext.parse({
    installation: "installation-01996ab0-0000-7000-8000-00000000f004",
    space: "space-01996ab0-0000-7000-8000-00000000f005",
    account: "account-01996ab0-0000-7000-8000-00000000f006",
    address: "@example",
    view: "start",
    objects: {},
    build: Digest.parse("b".repeat(64)),
    base: "",
    user: { packageId: START_PACKAGE.id, type: "anonymous", scope: "universe", id: "anonymous" },
    universe: "https://destack.example",
    catalogs: [],
    locale: "en",
    timeZone: "UTC",
});

/** Send the visitor to sign in once a read after the page's shell settles. */
function Start() {
    const { clock } = useEnvironment();
    const target = createMemo(async () => {
        await clock.sleep(0);

        return SIGN_IN;
    });

    return (
        <Loading fallback={<p>opening</p>}>
            <Redirect href={target()} />
        </Loading>
    );
}

/** A view that redirects after its shell streamed. */
export const view = defineView(
    {
        name: "start",
        title: t.context("title")`Views`,
        component: async () => ({ default: Start }),
    },
    { package: START_PACKAGE },
);

/** Mount the view on a lifetime, reaching no origin or store. */
export function mount(signal: AbortSignal): ViewMount {
    return ViewMount.detached({
        context: CONTEXT,
        clients: () => new Map(),
        signal,
        open: unreachable,
    });
}

/** Serve the view's page, which streams its shell before the redirect. */
export async function serve(): Promise<string> {
    const server = await ViewServer.open(view, { actions: [], icons: [] }, testHost(), []);
    const response = await server.respond(
        new Request("https://start--home--ada.space.example/start"),
        { script: "/view.js", stylesheets: [], preloads: [], context: CONTEXT },
        mount,
    );

    return await response.text();
}

/** Refuse a reach the page makes. */
function unreachable(): never {
    throw new TypeError("a render reaches no origin or store");
}
