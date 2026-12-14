import { none, principal, relation } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field } from "@destack/object";
import { PackageId, PackageVersion } from "@destack/package";
import { Digest } from "@destack/schema";
import { deviceSetting, setting } from "@destack/setting/object";
import { openSettingStore } from "@destack/setting/test";
import { Scope } from "@destack/sync";
import { expect, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { ViewContext } from "../declare/context.ts";
import { defineView } from "../declare/view.ts";
import { ViewMount } from "../page/context.ts";
import { Loading } from "../solid/loading.ts";
import { ViewServer } from "../static/server.ts";
import { useTextField } from "./text.ts";

/** The package of the served view. */
const notes = PackageVersion.parse({
    id: PackageId.parse("package-01a0c80b-614e-739e-a21a-66fd749e17ca"),
    name: "@example/notes",
    version: "2026.11.0",
});

/** The person the view renders for. */
const ADA = "user-01a0c80b-614e-739e-a21a-66fd749e17cb";

/** A notebook with notes. */
const notebook = defineObject({
    name: "notebook",
    plural: "notebooks",
    title: t`${plural(argument("count"), { one: "Notebook", other: "Notebooks" })}`,
    scope: Scope.universe.id,
    fields: {},
    container: "scope",
    access: { permissions: { read: none() } },
});

/** A note with a body. */
const note = defineObject({
    name: "note",
    plural: "notes",
    title: t`${plural(argument("count"), { one: "Note", other: "Notes" })}`,
    scope: notebook,
    fields: { owner: field.reference(principal.user).caller(), body: field.text() },
    access: { permissions: { read: relation("owner") } },
});

/** What the host gives the served view: Notes in Ada's home, for Ada. */
const CONTEXT = ViewContext.parse({
    installation: "installation-01a0c80b-614e-739e-a21a-66fd749e17cc",
    space: "space-01a0c80b-614e-739e-a21a-66fd749e17cd",
    account: "account-01996ab0-0000-7000-8000-00000000f006",
    address: "@example",
    view: "notes",
    objects: {},
    build: Digest.parse("a".repeat(64)),
    base: "",
    user: principal.user.reference(Scope.universe.id, ADA),
    universe: "https://destack.example",
    catalogs: [],
    locale: "en",
    timeZone: "UTC",
});

/** Show a note's body once the browser opens it. */
function Body() {
    const body = useTextField(note, "note-01a0c80b-614e-739e-a21a-66fd749e17ce", "body");

    return <Loading fallback={<p>opening the body</p>}>{body().read().read().text()}</Loading>;
}

/** Refuse what a render must not reach: another origin or store. */
function unreachable(): never {
    throw new TypeError("a render reaches no origin or store");
}

test("leave a text field to the browser in a server render", async () => {
    // follow Ada's settings, which the page shows her in, from her home
    const environment = testHost();
    const user = principal.user.reference(Scope.universe.id, ADA);
    await using served = await openSettingStore({ settings: [], scope: user });
    const settings = await served.replicate(
        { setting, deviceSetting },
        { scope: ADA, caller: user },
    );

    // render a view following a note's body on the server
    const view = defineView(
        {
            name: "notes",
            title: t`Notes`,
            objects: [note],
            component: async () => ({ default: Body }),
        },
        { package: notes },
    );
    const server = await ViewServer.open(view, { actions: [], icons: [] }, environment, []);
    const response = await server.respond(
        new Request("https://notes--home--ada.space.example/notes"),
        { script: "/view.js", stylesheets: [], preloads: [], context: CONTEXT },
        (lifetime) =>
            ViewMount.detached({
                context: CONTEXT,
                clients: () => new Map([[ADA, settings]]),
                signal: lifetime,
                open: unreachable,
            }),
    );
    const html = await response.text();

    // render the boundary's fallback and no failure, as the document opens in the browser
    expect([
        response.status,
        html.includes(">opening the body<"),
        html.includes("Something went wrong"),
    ]).toEqual([200, true, false]);
});
