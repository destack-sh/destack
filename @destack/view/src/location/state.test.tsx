import { MemoryNavigation } from "@destack/environment/browser";
import { present, schema } from "@destack/schema";
import type { JSX } from "@solidjs/web";
import { expect, test, vi } from "@destack/test";
import { type LocationList, LocationState } from "./location.ts";
import { usePageEntry } from "../page/entry.ts";
import { Show } from "../solid/flow.ts";
import { Loading } from "../solid/loading.ts";
import { createEffect, createMemo, flush } from "../solid/reactive.ts";
import { render, renderHook, testBrowser } from "../test/index.ts";
import { useLocationState } from "./index.ts";

/** The list of every task. */
const TASKS: LocationList = {
    object: { packageId: import.meta.destack.package.id, type: "task" },
    within: {},
    filter: {},
};

test("restore a list after going back", async () => {
    // follow the entry of a page
    const navigation = new MemoryNavigation("https://tasks.example.test/");
    const { result: entry } = renderHook(useLocationState, {
        environment: { ...testBrowser(), navigation },
    });
    const list = async () => {
        await Promise.resolve();
        flush();

        return entry.state().list;
    };

    // filter its list, open a task, then step back
    const filtered = { ...TASKS, filter: { status: "started" } };
    const before = await list();
    entry.change({ list: filtered });
    const changed = await list();
    navigation.navigate("https://tasks.example.test/task-1");
    const opened = await list();
    navigation.back();

    expect({ before, changed, opened, back: await list() }).toEqual({
        before: undefined,
        changed: filtered,
        opened: undefined,
        back: filtered,
    });
});

test("open an earlier version's entry at its address with an empty state", async () => {
    // open an entry with an outdated state
    const navigation = new MemoryNavigation("https://tasks.example.test/");
    const task = { ...TASKS.object, id: "task-1" };
    navigation.navigate("https://tasks.example.test/task-1", {
        state: { objects: { task }, selection: [task], focus: null },
    });
    const { result: entry } = renderHook(useLocationState, {
        environment: { ...testBrowser(), navigation },
    });
    const opened = { url: navigation.currentEntry.url, state: entry.state() };

    // change the entry, leave it and go back
    entry.change({ list: TASKS });
    navigation.navigate("https://tasks.example.test/task-2");
    navigation.back();
    await Promise.resolve();
    flush();

    const empty = {
        objects: {},
        selection: [],
        focus: null,
        sections: [],
        details: null,
        scroll: null,
    };
    expect({ opened, back: entry.state() }).toEqual({
        opened: { url: "https://tasks.example.test/task-1", state: empty },
        back: { ...empty, list: TASKS },
    });
});

test("end at the last state written in one update", () => {
    // select a task and filter its list at once, then filter it again
    const { result: entry } = renderHook(useLocationState);
    const task = { ...TASKS.object, scope: "space-1", id: "task-1" };
    entry.change({ selection: [task] });
    entry.change({ list: { ...TASKS, filter: { status: "started" } } });
    entry.change({ list: { ...TASKS, filter: { status: "done" } } });
    flush();

    const { selection, list } = entry.state();
    expect({ selection, list }).toEqual({
        selection: [task],
        list: { ...TASKS, filter: { status: "done" } },
    });
});

test("write from an effect to its own entry", async () => {
    // list the tasks from an effect of each entry, as a page does
    const navigation = new MemoryNavigation("https://tasks.example.test/");
    const urls: string[] = [];
    const { entry } = showEntry(navigation, (state) => {
        const page = usePageEntry();
        const url = createMemo(() => {
            const shown = page.shown().entry.url;
            urls.push(shown);

            return shown;
        });
        createEffect(state.key, () => state.changeOnFlush({ list: TASKS }));

        return <p>{url()}</p>;
    });

    // write to the first task, then open the second before the write
    navigation.navigate("https://tasks.example.test/task-1");
    await vi.waitFor(() => expect(entry.state().list).toEqual(TASKS));
    entry.changeOnFlush({ list: { ...TASKS, filter: { status: "done" } } });
    navigation.navigate("https://tasks.example.test/task-2");
    await vi.waitFor(() => expect(entry.state().list).toEqual(TASKS));
    navigation.back();
    await vi.waitFor(() => expect(navigation.currentEntry.url).toBe(urls.at(-1)));

    expect(entry.state().list).toEqual(TASKS);
});

test("show the page until another loaded", async () => {
    // show a page that loads by its entry's address
    const navigation = new MemoryNavigation("https://tasks.example.test/one");
    const answers = new Map(
        ["/one", "/two"].map((path) => [path, Promise.withResolvers<string>()]),
    );
    const Content = (properties: { readonly path: string }) => {
        const text = createMemo(() => answers.get(properties.path)?.promise);

        return <p>{text()}</p>;
    };
    const { container, entry } = showEntry(navigation, () => {
        const page = usePageEntry();

        return (
            <Loading fallback="loading">
                <Show when={new URL(page.shown().entry.url).pathname} keyed>
                    {(path) => <Content path={path} />}
                </Show>
            </Loading>
        );
    });
    answers.get("/one")?.resolve("One");
    await vi.waitFor(() => expect(container.textContent).toBe("One"));

    // write to the entry left, then to the one that loads
    navigation.navigate("https://tasks.example.test/two");
    entry.change({ list: TASKS });
    const { state } = navigation.currentEntry;
    LocationState.update(navigation, navigation.currentEntry.key, { list: TASKS });
    await Promise.resolve();
    flush();
    const loading = container.textContent;
    answers.get("/two")?.resolve("Two");
    await vi.waitFor(() => expect(container.textContent).toBe("Two"));

    expect({ left: LocationState.read({ state }).list, loading, list: entry.state().list }).toEqual(
        {
            left: undefined,
            loading: "One",
            list: TASKS,
        },
    );
});

test("type between letters", () => {
    // follow a field's text in the entry's filter
    const { container, entry } = showEntry(
        new MemoryNavigation("https://tasks.example.test/"),
        (state) => {
            const title = () =>
                schema.string().catch("").parse(state.state().list?.filter["title"]);

            return (
                <input
                    value={title()}
                    onInput={({ currentTarget: { value } }) =>
                        state.change({ list: { ...TASKS, filter: { title: value } } })
                    }
                />
            );
        },
    );
    const input = present(container.querySelector("input"), "the field");

    // type three letters in one update, the last between the others
    const type = (letter: string, at: number) => {
        input.value = `${input.value.slice(0, at)}${letter}${input.value.slice(at)}`;
        input.setSelectionRange(at + 1, at + 1);
        input.dispatchEvent(new InputEvent("input", { bubbles: true }));
    };
    type("p", 0);
    type("n", 1);
    type("a", 1);
    flush();

    expect({
        text: input.value,
        caret: input.selectionStart,
        filter: entry.state().list?.filter,
    }).toEqual({ text: "pan", caret: 2, filter: { title: "pan" } });
});

/** Render content with the state of its entry in a browser's history. */
function showEntry(
    navigation: MemoryNavigation,
    content: (entry: ReturnType<typeof useLocationState>) => JSX.Element,
): { readonly container: HTMLElement; readonly entry: ReturnType<typeof useLocationState> } {
    let shown: ReturnType<typeof useLocationState> | undefined;
    const { container } = render(
        () => {
            shown = useLocationState();

            return content(shown);
        },
        { environment: { ...testBrowser(), navigation } },
    );

    return { container, entry: present(shown, "the entry's state") };
}
