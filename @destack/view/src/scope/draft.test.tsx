import { ViewMount } from "../page/context.ts";
import { testWorld } from "../test/browser.ts";
import { IconLibrary } from "@destack/icon";
import { Localization, SOURCE_LOCALE } from "@destack/locale";
import { principal } from "@destack/access";
import { TestDatabase } from "@destack/db/test";
import { draft } from "@destack/object";
import { ObjectRemote } from "@destack/object/client";
import { DeviceReplica } from "@destack/object/device";
import { Digest } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, onTestFinished, test } from "@destack/test";
import { renderView } from "../page/mount.ts";
import { ActionRegistry } from "../page/action.ts";
import { changed } from "../test/dom.ts";
import { useDraft } from "./draft.ts";

/** How long a view may take to show a change. */
const RENDER_MILLISECONDS = 2000;

/** The person whose drafts the view keeps. */
const USER = principal.user.reference(
    Scope.universe.id,
    "user-01996ab0-0000-7000-8000-000000000003",
);

/** The installation whose form keeps the draft. */
const INSTALLATION = "installation-01996ab0-0000-7000-8000-000000000006";

/** Refuse a call a test page cannot make. */
function refuse(target: string): never {
    throw new TypeError(`the test page reaches no '${target}'`);
}

/** Show the kept title of a task's draft, keeping a new one on click. */
function Title() {
    const { kept, keep } = useDraft(() => "task-1/edit");

    return <p onClick={() => keep({ title: "Pears" })}>{JSON.stringify(kept() ?? null)}</p>;
}

test("keep a draft after a pause", async () => {
    // keep the person's drafts offline
    const { simulation, tab } = testWorld();
    const storage = await TestDatabase.create(DeviceReplica.tables({ draft }), {
        environment: simulation.environment("view"),
    });
    const client = await DeviceReplica.open({
        environment: simulation.environment("view"),
        database: storage.database,
        objects: { draft },
        scope: USER.id,
        caller: USER,
        remote: ObjectRemote.unanswered(),
    });
    onTestFinished(async () => {
        await client.$close();
        await storage.close();
    });
    const rows = async () =>
        client.$database
            .select({ key: draft.table.key, value: draft.table.value })
            .from(draft.table);

    // render the title in a view of the installation
    const element = document.createElement("main");
    onTestFinished(
        renderView(() => <Title />, element, {
            package: import.meta.destack.package,
            actions: new ActionRegistry(),
            components: () => [],
            icons: new IconLibrary([]),
            mount: {
                describe: ViewMount.refuse,
                lifts: ViewMount.unlifted,
                context: {
                    installation: INSTALLATION,
                    space: "space-01996ab0-0000-7000-8000-000000000005",
                    account: "account-01996ab0-0000-7000-8000-000000000002",
                    address: "@example",
                    view: "tasks",
                    objects: {},
                    build: Digest.parse(
                        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
                    ),
                    base: "",
                    universe: "https://destack.app",
                    catalogs: [],
                    user: USER,
                },
                signal: new AbortController().signal,
                clients: () => new Map([[USER.id, client]]),
                packages: new Map(),
                open: refuse,
                origin: refuse,
                connect: refuse,
                host: null,
                attach: null,
            },
            localization: Localization.of(SOURCE_LOCALE, []),
            environment: tab,
        }),
    );
    await changed(element, () => element.textContent === "null", RENDER_MILLISECONDS);

    // show the edit at once, and keep it only once the person pauses
    element.querySelector("p")?.click();
    await changed(element, () => element.textContent === '{"title":"Pears"}', RENDER_MILLISECONDS);
    const before = await rows();
    await simulation.jump(tab.clock.now() + 3000);
    await expect.poll(rows).toEqual([{ key: "task-1/edit", value: { title: "Pears" } }]);

    expect(before).toEqual([]);
});
