import { isServer } from "@solidjs/web";
import { SimulatedClock } from "@destack/environment/simulation";
import { t } from "@destack/locale";
import { PackageVersion } from "@destack/package";
import { Digest } from "@destack/schema";
import { testHost } from "@destack/test/host";
import type { ViewContext } from "../declare/context.ts";
import { defineView } from "../declare/view.ts";
import { ViewMount } from "../page/context.ts";
import { useMount } from "../page/context.ts";
import { firstOnServer } from "../scope/query.ts";
import { Loading } from "../solid/loading.ts";
import { createMemo } from "../solid/reactive.ts";
import { RENDER_DEADLINE } from "../declare/render.ts";
import { ViewServer } from "./server.ts";

/** The package of the served view. */
const ROWS_PACKAGE = PackageVersion.parse({
    id: "package-01a0c80b-614e-739e-a21a-66fd749e17cb",
    name: "@example/rows",
    version: "2026.12.0",
});

/** What the host gives the served view. */
export const CONTEXT: ViewContext = {
    installation: "installation-rows",
    space: "space-home",
    account: "account-ada",
    address: "@example",
    view: "rows",
    objects: {},
    build: Digest.parse("b".repeat(64)),
    base: "",
    user: { packageId: ROWS_PACKAGE.id, type: "anonymous", scope: "universe", id: "anonymous" },
    universe: "https://destack.example",
    catalogs: [],
};

/** Follow the rows: never on the server, at once in the browser. */
async function* follow(): AsyncGenerator<readonly string[]> {
    if (isServer) {
        await Promise.withResolvers<never>().promise;
    }
    yield ["bread", "milk"];
}

/** Count the rows, while they load. */
function Rows() {
    const mounted = useMount();
    const rows = createMemo(() =>
        firstOnServer(follow(), mounted, { kind: "setting", name: "rows" }),
    );

    return (
        <Loading fallback={<p>loading</p>}>
            <p>{rows().length} rows</p>
        </Loading>
    );
}

/** A view of rows with a server read that never answers. */
export const view = defineView(
    { name: "rows", title: t.context("title")`Views`, component: async () => ({ default: Rows }) },
    { package: ROWS_PACKAGE },
);

/** Mount the view on a lifetime, reaching no origin or store. */
export function mount(signal: AbortSignal): ViewMount {
    return {
        describe: ViewMount.refuse,
        lifts: ViewMount.unlifted,
        context: CONTEXT,
        signal,
        clients: () => new Map(),
        open: unreachable,
        packages: new Map(),
        origin: unreachable,
        connect: unreachable,
        host: null,
        attach: null,
    };
}

/** Serve the view's page past its render deadline. */
export async function serve(): Promise<string> {
    // serve the page on a clock the test moves
    const clock = new SimulatedClock(0);
    const server = await ViewServer.open(
        view,
        { actions: [], icons: [] },
        { ...testHost(), clock },
    );
    const response = await server.respond(
        new Request("https://rows--home--ada.space.example/rows"),
        { script: "/view.js", stylesheets: [], preloads: [], context: CONTEXT },
        mount,
    );

    // pass the deadline, then read the page it ends with
    clock.advance(RENDER_DEADLINE);

    return await response.text();
}

/** Refuse a reach the page makes. */
function unreachable(): never {
    throw new TypeError("a render reaches no origin or store");
}
