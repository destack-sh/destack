import { MemoryNavigation } from "@destack/environment/browser";
import { expect, test } from "@destack/test";
import type { LocationList } from "./location.ts";
import { flush } from "../solid/reactive.ts";
import { renderHook, testBrowser } from "../test/index.ts";
import { useLocationState } from "./index.ts";

/** The list of every task. */
const TASKS: LocationList = {
    object: { packageId: import.meta.destack.package.id, type: "task" },
    within: {},
    filter: {},
};

test("keep an entry's list through a step away and back", async () => {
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

test("open an earlier version's entry at its address with an empty state", () => {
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
    flush();

    const empty = {
        objects: {},
        selection: [],
        focus: null,
        details: null,
        scroll: null,
    };
    expect({ opened, back: entry.state() }).toEqual({
        opened: { url: "https://tasks.example.test/task-1", state: empty },
        back: { ...empty, list: TASKS },
    });
});
