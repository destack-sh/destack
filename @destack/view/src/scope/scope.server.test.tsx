import { ViewMount } from "../page/context.ts";
import { ANONYMOUS } from "@destack/access";
import { t } from "@destack/locale";
import { PackageId, PackageVersion } from "@destack/package";
import { Digest } from "@destack/schema";
import { setting } from "@destack/setting/object";
import { Scope } from "@destack/sync";
import { expect, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { ViewContext } from "../declare/context.ts";
import { defineView } from "../declare/view.ts";
import { objectViews } from "../setting/view.ts";
import { ViewServer } from "../static/server.ts";
import { useSetting } from "./scope.ts";

/** The package of the served view. */
const tasks = PackageVersion.parse({
    id: PackageId.parse("package-01a0c80b-614e-739e-a21a-66fd749e17ca"),
    name: "@example/tasks",
    version: "2026.11.0",
});

/** The person the view renders for. */
const ADA = "user-01a0c80b-614e-739e-a21a-66fd749e17cb";

/** What the host gives the served view: Tasks in Ada's home, for Ada. */
const CONTEXT = ViewContext.parse({
    installation: "installation-01a0c80b-614e-739e-a21a-66fd749e17cc",
    space: "space-01a0c80b-614e-739e-a21a-66fd749e17cd",
    account: "account-01996ab0-0000-7000-8000-00000000f006",
    address: "@example",
    view: "tasks",
    objects: {},
    build: Digest.parse("a".repeat(64)),
    base: "",
    user: { packageId: tasks.id, type: "user", scope: Scope.universe.id, id: ADA },
    universe: "https://destack.example",
    catalogs: [],
    locale: "en",
    timeZone: "UTC",
});

/** Show how many views the person arranged. */
function Arranged(): string {
    const [views] = useSetting(objectViews);

    return `arranged ${Object.keys(views() ?? {}).length}`;
}

/** Refuse what a render must not reach: another origin or store. */
function unreachable(): never {
    throw new TypeError("a render reaches no origin or store");
}

test("end a visitor's server render with a user setting's default", async () => {
    // render the view for an anonymous visitor, who opens no replica
    const environment = testHost();
    const visitor = { ...CONTEXT, user: ANONYMOUS };
    const view = defineView(
        {
            name: "tasks",
            title: t`Tasks`,
            objects: [setting],
            component: async () => ({ default: Arranged }),
        },
        { package: tasks },
    );
    const server = await ViewServer.open(view, { actions: [], icons: [] }, environment, []);
    const response = await server.respond(
        new Request("https://tasks--home--ada.space.example/tasks"),
        { script: "/view.js", stylesheets: [], preloads: [], context: visitor },
        (lifetime) =>
            ViewMount.detached({
                context: visitor,
                clients: () => new Map(),
                signal: lifetime,
                open: unreachable,
            }),
    );
    const html = await response.text();

    // show the setting's default, with no refusal's alert
    expect([html.includes(">arranged 0<"), html.includes('role="alert"')]).toEqual([true, false]);
});
