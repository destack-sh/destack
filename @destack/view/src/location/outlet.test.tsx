import { t } from "@destack/locale";
import { present, schema } from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import { expect, test } from "@destack/test";
import { createMemo, createSignal, flush, untrack } from "../solid/reactive.ts";
import { For, Show } from "../solid/flow.ts";
import { Loading } from "../solid/loading.ts";
import { defineRoute, defineView } from "../declare/view.ts";
import { render } from "../test/dom.ts";
import { testBrowser } from "../test/browser.ts";
import { NotFound, Outlet } from "./outlet.tsx";
import { type LocationList, LocationState } from "./location.ts";
import { useLink } from "./link.tsx";
import { Failure } from "@destack/error";
import { TestStates } from "../test/declared.tsx";
import { ViewContent } from "../page/mount.ts";

test("hold the shown route while the next one loads", async () => {
    // show a start route, and an archive whose rows arrive once released
    const rows = Promise.withResolvers<string>();
    let isArchiveRendered = false;
    const archive = defineRoute("/archive", {
        title: t`Archive`,
        component: async () => ({
            default: () => {
                isArchiveRendered = true;
                const loaded = createMemo(async () => await rows.promise);

                return <p>{loaded()}</p>;
            },
        }),
    });
    const notes = defineView({
        name: "notes",
        title: t`Notes`,
        routes: [
            defineRoute("/", {
                title: t`Start`,
                component: async () => ({ default: () => <p>Start</p> }),
            }),
            archive,
        ],
        component: async () => ({
            default: () => {
                const link = useLink(notes);

                return (
                    <>
                        <a {...link({ route: archive, parameters: {} })}>Archive</a>
                        <Outlet view={notes} />
                    </>
                );
            },
        }),
        render: {
            mode: "static",
            origin: "https://example.test",
            pages: async () => ({ paths: ["/", "/archive"] }),
        },
    });
    await notes.preload();
    const { container } = render(() => <ViewContent view={notes} />, {
        environment: testBrowser(),
    });
    const shown = () => container.querySelector("p")?.textContent;
    await expect.poll(shown).toBe("Start");

    // move to the archive, then release its rows
    const click = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
    container.querySelector("a")?.dispatchEvent(click);
    await expect.poll(() => isArchiveRendered).toBe(true);
    const waiting = shown();
    rows.resolve("Archived");
    await expect.poll(shown).toBe("Archived");

    // keep the start route while the archive waits, never the loading fallback
    expect(waiting).toBe("Start");
});

test("show the next route before its loading boundaries", async () => {
    // show a start route, and an archive that loads its rows in a boundary
    const rows = Promise.withResolvers<string>();
    const archive = defineRoute("/archive", {
        title: t`Archive`,
        component: async () => ({
            default: () => {
                const loaded = createMemo(async () => await rows.promise);

                return (
                    <Loading fallback={<p>Loading</p>}>
                        <p>{loaded()}</p>
                    </Loading>
                );
            },
        }),
    });
    const notes = defineView({
        name: "notes",
        title: t`Notes`,
        routes: [
            defineRoute("/", {
                title: t`Start`,
                component: async () => ({ default: () => <p>Start</p> }),
            }),
            archive,
        ],
        component: async () => ({
            default: () => {
                const link = useLink(notes);

                return (
                    <>
                        <a {...link({ route: archive, parameters: {} })}>Archive</a>
                        <Outlet view={notes} />
                    </>
                );
            },
        }),
        render: {
            mode: "static",
            origin: "https://example.test",
            pages: async () => ({ paths: ["/", "/archive"] }),
        },
    });
    await notes.preload();
    const { container } = render(() => <ViewContent view={notes} />, {
        environment: testBrowser(),
    });
    const shown = () => container.querySelector("p")?.textContent;
    await expect.poll(shown).toBe("Start");

    // record what each change shows
    const seen = [shown()];
    const observer = new MutationObserver(() => {
        if (shown() !== seen.at(-1)) {
            seen.push(shown());
        }
    });
    observer.observe(container, { childList: true, subtree: true, characterData: true });

    // move to the archive, then release its rows
    const click = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
    container.querySelector("a")?.dispatchEvent(click);
    await expect.poll(shown).toBe("Loading");
    rows.resolve("Archived");
    await expect.poll(shown).toBe("Archived");

    observer.disconnect();
    expect(seen).toEqual(["Start", "Loading", "Archived"]);
});

test("say an object is gone inside the outlet, keeping the frame around it", async () => {
    // show a note until it is gone, beside the frame's own part
    const note = ObjectReference.parse({
        packageId: "package-01996ab0-0000-7000-8000-000000000009",
        type: "note",
        scope: "space-01996ab0-0000-7000-8000-000000000001",
        id: "note-01996ab0-0000-7000-8000-000000000002",
    });
    const [isFound, setFound] = createSignal(true);
    const notes = defineView({
        name: "notes",
        title: t`Notes`,
        routes: [
            defineRoute("/", {
                title: t`Start`,
                component: async () => ({
                    default: () => (
                        <Show when={isFound()} fallback={<NotFound object={note} />}>
                            <p>Groceries</p>
                        </Show>
                    ),
                }),
            }),
        ],
        component: async () => ({
            default: () => (
                <>
                    <Outlet view={notes} />
                    <p>Frame</p>
                </>
            ),
        }),
        render: {
            mode: "static",
            origin: "https://example.test",
            pages: async () => ({ paths: ["/"] }),
        },
    });
    await notes.preload();
    const { container } = render(() => <ViewContent view={notes} />, {
        environment: testBrowser(),
    });
    const shown = () => [...container.querySelectorAll("p, h1")].map((each) => each.textContent);
    await expect.poll(shown).toEqual(["Groceries", "Frame"]);

    // lose the note
    setFound(false);

    // expect the outlet to say so, the frame staying
    const failed = () =>
        [...container.querySelectorAll("p, [role=alert]")].map((each) => each.textContent);
    await expect.poll(failed).toEqual(["NOT_FOUND", "Frame"]);
});

test("keep the shown route's parameters while the next one loads", async () => {
    // show a folder, and an archive with held rows
    const rows = Promise.withResolvers<string>();
    let isArchiveRendered = false;
    const named: (string | undefined)[] = [];
    const [count, setCount] = createSignal(0, { ownedWrite: true });
    const archive = defineRoute("/archive", {
        title: t`Archive`,
        component: async () => ({
            default: () => {
                isArchiveRendered = true;
                const loaded = createMemo(async () => await rows.promise);

                return <p>{loaded()}</p>;
            },
        }),
    });
    const folder = defineRoute("/folders/:folder", {
        title: t`Folder`,
        parameters: { folder: schema.string() },
        component: async () => ({
            default: (properties: { readonly parameters: { readonly folder: string } }) => {
                // list the folder's name for each row
                const names = () => {
                    count();
                    named.push(properties.parameters.folder);

                    return [properties.parameters.folder];
                };

                return <For each={names()}>{(name) => <p>{name}</p>}</For>;
            },
        }),
    });
    const notes = defineView({
        name: "notes",
        title: t`Notes`,
        routes: [folder, archive],
        component: async () => ({
            default: () => {
                const link = useLink(notes);

                return (
                    <>
                        <a {...link({ route: archive, parameters: {} })}>Archive</a>
                        <Outlet view={notes} />
                    </>
                );
            },
        }),
        render: {
            mode: "static",
            origin: "https://example.test",
            pages: async () => ({ paths: ["/folders/drafts", "/archive"] }),
        },
    });
    await notes.preload();
    const environment = testBrowser();
    environment.navigation.replace("https://example.test/folders/drafts");
    const { container } = render(() => <ViewContent view={notes} />, { environment });
    const shown = () => container.querySelector("p")?.textContent;
    await expect.poll(shown).toBe("drafts");

    // move to the archive, change the folder's rows, then release the archive's rows
    const click = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
    container.querySelector("a")?.dispatchEvent(click);
    await expect.poll(() => isArchiveRendered).toBe(true);
    setCount(1);
    await Promise.resolve();
    const waiting = shown();
    rows.resolve("Archived");
    await expect.poll(shown).toBe("Archived");

    // expect the folder's name at each step
    expect({ waiting, named }).toEqual({ waiting: "drafts", named: ["drafts", "drafts"] });
});

test("follow parameters in a page", async () => {
    // show a search by its text, counting its mounts
    const mounted: string[] = [];
    const search = defineRoute("/search/:text", {
        title: t`Search`,
        parameters: { text: schema.string() },
        component: async () => ({
            default: (properties: { readonly parameters: { readonly text: string } }) => {
                mounted.push(untrack(() => properties.parameters.text));

                return <p>{properties.parameters.text}</p>;
            },
        }),
    });
    const notes = defineView({
        name: "notes",
        title: t`Notes`,
        routes: [search],
        component: async () => ({ default: () => <Outlet view={notes} /> }),
        render: {
            mode: "static",
            origin: "https://example.test",
            pages: async () => ({ paths: ["/search/a"] }),
        },
    });
    await notes.preload();
    const environment = testBrowser();
    environment.navigation.replace("https://example.test/search/a");
    const { container } = render(() => <ViewContent view={notes} />, { environment });
    const shown = () => container.querySelector("p")?.textContent;
    await expect.poll(shown).toBe("a");
    const page = container.querySelector("p");

    // type on, and expect the same page with the new text
    environment.navigation.replace("https://example.test/search/ab");
    await expect.poll(shown).toBe("ab");
    expect({ mounted, isSame: container.querySelector("p") === page }).toEqual({
        mounted: ["a"],
        isSame: true,
    });
});

/** Render notes at Start, with an archive link around the outlet and one in the route. */
async function renderFocus(isAutofocus: boolean) {
    // show a start route, and an archive whose rows arrive once released
    const rows = Promise.withResolvers<string>();
    let isArchiveRendered = false;
    const archive = defineRoute("/archive", {
        title: t`Archive`,
        component: async () => ({
            default: () => {
                isArchiveRendered = true;
                const loaded = createMemo(async () => await rows.promise);

                return (
                    <>
                        <p>{loaded()}</p>
                        <input aria-label="Search" autofocus={isAutofocus} />
                    </>
                );
            },
        }),
    });
    const notes = defineView({
        name: "notes",
        title: t`Notes`,
        routes: [
            defineRoute("/", {
                title: t`Start`,
                component: async () => ({
                    default: () => {
                        const link = useLink(notes);

                        return (
                            <p>
                                <a {...link({ route: archive, parameters: {} })}>Open</a>
                            </p>
                        );
                    },
                }),
            }),
            archive,
        ],
        component: async () => ({
            default: () => {
                const link = useLink(notes);

                return (
                    <>
                        <a {...link({ route: archive, parameters: {} })}>Archive</a>
                        <Outlet view={notes} />
                    </>
                );
            },
        }),
        render: {
            mode: "static",
            origin: "https://example.test",
            pages: async () => ({ paths: ["/", "/archive"] }),
        },
    });
    await notes.preload();
    const { container } = render(() => <ViewContent view={notes} />, {
        environment: testBrowser(),
    });
    const shown = () => container.querySelector("p")?.textContent;
    await expect.poll(shown).toBe("Open");

    // click a link by its name, then release the rows once the archive renders
    const follow = async (name: string) => {
        const link = present(
            [...container.querySelectorAll("a")].find((each) => each.textContent === name),
            `the link '${name}'`,
        );
        link.focus();
        link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
        await expect.poll(() => isArchiveRendered).toBe(true);
        rows.resolve("Archived");
        await expect.poll(shown).toBe("Archived");

        return link;
    };

    return { container, follow };
}

test("keep the focus of a link around the route", async () => {
    const { follow } = await renderFocus(true);
    const link = await follow("Archive");

    expect(document.activeElement).toBe(link);
});

test("focus the next route's autofocus element once it settles", async () => {
    const { container, follow } = await renderFocus(true);
    await follow("Open");

    await expect.poll(() => document.activeElement).toBe(container.querySelector("input"));
});

test("focus the next route where it has no autofocus element", async () => {
    // land on the outlet's route, which holds the archive's rows
    const { container, follow } = await renderFocus(false);
    await follow("Open");
    const route = container.querySelector("p")?.closest("[tabindex='-1']");

    await expect.poll(() => document.activeElement).toBe(route);
});

test("build a failed route again on retry", async () => {
    // fail the read of the route's first draw, then read
    let draws = 0;
    const Flaky = () => {
        draws += 1;
        const draw = draws;
        const title = createMemo(async () => {
            if (draw === 1) {
                throw Failure.error(Failure.http("SERVICE_UNAVAILABLE", "app 'notes' is starting"));
            }

            return "Groceries";
        });

        return <p>{title()}</p>;
    };
    const notes = defineView({
        name: "notes",
        title: t`Notes`,
        routes: [
            defineRoute("/", { title: t`Start`, component: async () => ({ default: Flaky }) }),
        ],
        component: async () => ({ default: () => <Outlet view={notes} /> }),
        render: {
            mode: "static",
            origin: "https://example.test",
            pages: async () => ({ paths: ["/"] }),
        },
    });
    await notes.preload();
    const { container } = render(
        () => (
            <TestStates>
                <ViewContent view={notes} />
            </TestStates>
        ),
        { environment: testBrowser() },
    );
    const shown = () => container.textContent;
    await expect.poll(shown).toBe("SERVICE_UNAVAILABLE");

    // retry from the failure
    container.querySelector("button")?.click();
    await expect.poll(shown).toBe("Groceries");
});

test("write a null list for a failed page", async () => {
    // fail the start route, and have no route for any other path
    const notes = defineView({
        name: "notes",
        title: t`Notes`,
        routes: [
            defineRoute("/", {
                title: t`Start`,
                component: async () => ({
                    default: () => {
                        throw Failure.error(Failure.http("SERVICE_UNAVAILABLE", "app is starting"));
                    },
                }),
            }),
        ],
        component: async () => ({ default: () => <Outlet view={notes} /> }),
        render: {
            mode: "static",
            origin: "https://example.test",
            pages: async () => ({ paths: ["/"] }),
        },
    });
    await notes.preload();

    // open a path in an entry with or without a list, then read the list once it failed
    const environment = testBrowser();
    const { navigation } = environment;
    const listAt = async (path: string, state?: { readonly list: LocationList }) => {
        navigation.navigate(new URL(path, navigation.currentEntry.url).href, {
            state: {
                objects: {},
                selection: [],
                focus: null,
                scroll: null,
                sections: [],
                details: null,
                ...state,
            },
        });
        const { container, unmount } = render(
            () => (
                <TestStates>
                    <ViewContent view={notes} />
                </TestStates>
            ),
            { environment },
        );
        await expect.poll(() => container.textContent).not.toBe("");
        flush();
        const { textContent } = container;
        const { list } = LocationState.read(navigation.currentEntry);
        unmount();

        return [textContent, list];
    };
    const list = {
        object: { packageId: import.meta.destack.package.id, type: "note" },
        within: {},
        filter: {},
    };

    // expect null without a list, and the list where the entry has one
    expect([
        await listAt("/nowhere"),
        await listAt("/nowhere", { list }),
        await listAt("/"),
        await listAt("/", { list }),
    ]).toEqual([
        ["NOT_FOUND", null],
        ["NOT_FOUND", list],
        ["SERVICE_UNAVAILABLE", null],
        ["SERVICE_UNAVAILABLE", list],
    ]);
});
