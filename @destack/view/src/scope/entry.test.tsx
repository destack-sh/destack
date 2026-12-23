import { MemoryNavigation } from "@destack/environment/browser";
import { expect, test } from "@destack/test";
import type { LocationList } from "../location/location.ts";
import { flush } from "../solid/reactive.ts";
import { renderHook, testBrowser } from "../test/index.ts";
import { useEntryState } from "./index.ts";

/** The list of every task. */
const TASKS: LocationList = {
    object: { packageId: import.meta.destack.package.id, type: "task" },
    within: {},
    filter: {},
};

test("keep an entry's list through a step away and back", () => {
    // follow the entry of a page
    const navigation = new MemoryNavigation("https://tasks.example.test/");
    const { result: entry } = renderHook(useEntryState, {
        environment: { ...testBrowser(), navigation },
    });
    const list = () => {
        flush();

        return entry.state().list;
    };

    // filter its list, open a task, then step back
    const filtered = { ...TASKS, filter: { status: "started" } };
    const before = list();
    entry.change({ list: filtered });
    const changed = list();
    navigation.navigate("https://tasks.example.test/task-1");
    const opened = list();
    navigation.back();

    expect({ before, changed, opened, back: list() }).toEqual({
        before: null,
        changed: filtered,
        opened: null,
        back: filtered,
    });
});
