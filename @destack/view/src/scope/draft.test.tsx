import { destackTheme } from "@destack/theme/declare";
import { ViewMount } from "../page/context.ts";
import { ViewContext } from "../declare/context.ts";
import { openOfflineReplica } from "@destack/object/test";
import { settingReplica } from "@destack/setting/test";
import { testWorld } from "../test/browser.ts";
import { IconSprite } from "@destack/icon";
import { IconLibrary } from "@destack/icon/library";
import { Localization, SOURCE_LOCALE } from "@destack/locale";
import { principal } from "@destack/access";
import { draft } from "@destack/object";
import { Digest, type JsonValue, schema } from "@destack/schema";
import { ObjectReference, Scope } from "@destack/sync";
import { expect, onTestFinished, test, vi } from "@destack/test";
import { renderView } from "../page/mount.ts";
import { ActionRegistry } from "../page/action.ts";
import { changed } from "../test/dom.ts";
import { wait } from "../test/index.ts";
import { isPageLeaveBlocked } from "../location/leave.ts";
import { useDraft } from "./draft.ts";
import type { JSX } from "@solidjs/web";
import { IconSpriteDocument } from "../page/sprite.ts";

/** How long a view may take to show a change. */
const RENDER_MILLISECONDS = 2000;

/** The person whose drafts the page shows. */
const USER = principal.user.reference(
    Scope.universe.id,
    "user-01996ab0-0000-7000-8000-000000000003",
);

/** The installation whose page writes the draft. */
const INSTALLATION = "installation-01996ab0-0000-7000-8000-000000000006";

/** The task the draft is on. */
const TASK = ObjectReference.parse({
    packageId: "package-01996ab0-0000-7000-8000-000000000007",
    type: "task",
    scope: "space-01996ab0-0000-7000-8000-000000000008",
    id: "task-01996ab0-0000-7000-8000-000000000009",
});

/** Refuse a call a test page cannot make. */
function refuse(target: string): never {
    throw new TypeError(`the test page reaches no '${target}'`);
}

/** A draft's title. */
const Titled = schema.object({ title: schema.string() });

/** Show a task's draft, with a button that writes a title and one that deletes the draft. */
function Title(properties: { readonly title: string }): JSX.Element {
    const { value, set } = useDraft(() => ({ object: TASK, field: "title" }), Titled);

    return (
        <p>
            <button onClick={() => set({ title: properties.title })} />
            <button onClick={() => set(undefined)} />
            {value()?.title ?? "none"}
        </p>
    );
}

/** Open a page with the person's drafts. */
async function open(page: () => JSX.Element) {
    // keep the person's drafts offline, beside their settings
    const { simulation, tab } = testWorld();
    const client = await openOfflineReplica(
        USER,
        { ...settingReplica, objects: { draft } },
        simulation.environment("view"),
    );

    // render the page in a view of the installation
    const element = document.createElement("main");
    onTestFinished(
        renderView(page, element, {
            package: import.meta.destack.package,
            actions: new ActionRegistry(),
            theme: destackTheme,
            sprite: new IconSprite(new IconLibrary([]), new IconSpriteDocument(document)),
            mount: ViewMount.of({
                context: ViewContext.parse({
                    installation: { id: INSTALLATION, name: "home" },
                    space: "space-01996ab0-0000-7000-8000-000000000005",
                    account: "account-01996ab0-0000-7000-8000-000000000002",
                    address: "@example",
                    view: "tasks",
                    build: Digest.parse(
                        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
                    ),
                    link: Digest.parse(
                        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
                    ),
                    base: "",
                    root: "/tasks",
                    universe: "https://destack.app",
                    pages: "https://destack.app",
                    catalogs: [],
                    locale: "en",
                    timeZone: "UTC",
                    user: USER,
                }),
                clients: () => new Map([[USER.id, client]]),
                signal: new AbortController().signal,
                open: refuse,
            }),
            localization: () => Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" }),
            environment: tab,
        }),
    );

    return {
        /** Click a button by its place on the page. */
        click: (index: number) => element.querySelectorAll("button")[index]?.click(),
        /** Wait until the page shows a text. */
        shows: async (text: string) =>
            await changed(element, () => element.textContent === text, RENDER_MILLISECONDS),
        /** Read the text the page shows. */
        text: () => element.textContent,
        /** Follow each text the page shows. */
        follow: (onText: (text: string) => void) => {
            const observer = new MutationObserver(() => onText(element.textContent));
            observer.observe(element, { childList: true, characterData: true, subtree: true });

            return () => observer.disconnect();
        },
        /** Let the person pause. */
        pause: async () => await simulation.jump(tab.clock.now() + 3000),
        /** Store a draft as another device does. */
        store: async (value: JsonValue) =>
            await client.draft.set({
                installation: INSTALLATION,
                object: TASK,
                field: "title",
                value,
            }).predicted,
        /** Read the stored drafts. */
        rows: async () =>
            await client.$database
                .select({
                    object: draft.table.objectId,
                    field: draft.table.field,
                    value: draft.table.value,
                })
                .from(draft.table),
    };
}

test("write a draft after a pause", async () => {
    // show the title at once
    const page = await open(() => <Title title="Pears" />);
    await page.shows("none");
    page.click(0);
    await page.shows("Pears");
    const before = await page.rows();

    // write it once the person pauses
    await page.pause();
    await expect
        .poll(page.rows)
        .toEqual([{ object: TASK.id, field: "title", value: { title: "Pears" } }]);

    expect(before).toEqual([]);
});

test("delete a draft at once", async () => {
    // write a title
    const page = await open(() => <Title title="Pears" />);
    await page.shows("none");
    page.click(0);
    await page.pause();
    await expect.poll(page.rows).toHaveLength(1);

    // delete it without a pause, and with a change on its way
    page.click(0);
    page.click(1);
    await page.shows("none");
    await expect.poll(page.rows).toEqual([]);

    // write nothing later
    await page.pause();
    await page.shows("none");

    expect(await page.rows()).toEqual([]);
});

test("share a draft between two fields", async () => {
    // write in one field, then in the other
    const page = await open(() => (
        <>
            <Title title="Pears" />
            <Title title="Plums" />
        </>
    ));
    await page.shows("nonenone");
    page.click(0);
    page.click(2);
    await page.shows("PearsPlums");

    // show the later title in both
    await page.pause();
    await page.shows("PlumsPlums");

    expect(await page.rows()).toEqual([
        { object: TASK.id, field: "title", value: { title: "Plums" } },
    ]);
});

test("skip a draft of another shape", async () => {
    // store a number as the title
    const page = await open(() => <Title title="Pears" />);
    await page.store({ title: 4 });
    await page.shows("none");

    // write over it
    page.click(0);
    await page.pause();
    await page.shows("Pears");

    expect(await page.rows()).toEqual([
        { object: TASK.id, field: "title", value: { title: "Pears" } },
    ]);
});

test("show each change once", async () => {
    // start from a stored title
    const page = await open(() => <Title title="Pears" />);
    await page.store({ title: "Plums" });
    await page.shows("Plums");

    // write over it, and follow what the page shows until the store has it
    const texts: string[] = [];
    onTestFinished(page.follow((text) => void texts.push(text)));
    page.click(0);
    await page.shows("Pears");
    await page.pause();
    await expect
        .poll(page.rows)
        .toEqual([{ object: TASK.id, field: "title", value: { title: "Pears" } }]);
    await wait(20);

    expect(new Set(texts)).toEqual(new Set(["Pears"]));
});

test("retain a change that fails", async () => {
    // refuse a draft over its size
    const report = vi.spyOn(globalThis, "reportError").mockImplementation(() => undefined);
    onTestFinished(() => report.mockRestore());
    const long = "a".repeat(70_000);
    const page = await open(() => <Title title={long} />);
    await page.shows("none");
    page.click(0);
    await page.pause();
    await expect.poll(() => report.mock.calls.length).toBe(1);

    // show the text still, and ask before the page leaves
    const retained = { isShown: page.text() === long, isBlocked: isPageLeaveBlocked() };
    expect({ ...retained, rows: await page.rows() }).toEqual({
        isShown: true,
        isBlocked: true,
        rows: [],
    });

    // delete the draft, which lets the page leave
    page.click(1);
    await page.shows("none");
    await expect.poll(isPageLeaveBlocked).toBe(false);
});
