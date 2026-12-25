import { MemoryNavigation } from "@destack/environment/browser";
import { ObjectReference } from "@destack/sync";
import { expect, test, vi } from "@destack/test";
import { type LocationChange, LocationState } from "../location/location.ts";
import { FrameNavigation } from "./navigation.ts";

/** A task the framed app shows. */
const TASK = ObjectReference.parse({
    packageId: "package-01996ab0-0000-7000-8000-000000000009",
    type: "task",
    scope: "space-01996ab0-0000-7000-8000-000000000001",
    id: "task-01996ab0-0000-7000-8000-000000000002",
});

test("show entries below a named root and an empty root", () => {
    const shell = {
        navigate: () => {},
        update: async () => {},
        traverse: () => {},
        leave: () => {},
    };
    const cases = ["/board", ""].flatMap((root) =>
        ["/", "/task-1"].map((path) => {
            // show the path below the root
            const page = new MemoryNavigation(`https://tasks.example.test${root}?panel=end`);
            const navigation = new FrameNavigation(page.currentEntry.url, { root }, shell, page);
            navigation.show({
                path,
                key: path,
                index: 0,
                state: null,
                previous: null,
                type: "push",
            });

            // read the address back to its path
            const { url } = navigation.currentEntry;

            return { url, path: FrameNavigation.path(new URL(url), root) };
        }),
    );

    // write each start as the root alone, with the host's parameters
    expect(cases).toEqual([
        { url: "https://tasks.example.test/board?panel=end", path: "/" },
        { url: "https://tasks.example.test/board/task-1?panel=end", path: "/task-1" },
        { url: "https://tasks.example.test/?panel=end", path: "/" },
        { url: "https://tasks.example.test/task-1?panel=end", path: "/task-1" },
    ]);
});

test("leave the app through the shell", () => {
    // assign and replace a URL outside the app
    const left: [string, "push" | "replace"][] = [];
    const shell = {
        navigate: () => {},
        update: async () => {},
        traverse: () => {},
        leave: (url: string, history: "push" | "replace") => void left.push([url, history]),
    };
    const page = new MemoryNavigation("https://tasks.example.test/board");
    const navigation = new FrameNavigation(page.currentEntry.url, { root: "/board" }, shell, page);
    navigation.assign("https://destack.test/grants?grant=1");
    navigation.replace("https://destack.test/sign-in");

    // expect both at the shell, the page's entry unchanged
    expect([left, page.currentEntry.url]).toEqual([
        [
            ["https://destack.test/grants?grant=1", "push"],
            ["https://destack.test/sign-in", "replace"],
        ],
        "https://tasks.example.test/board",
    ]);
});

test("show each change at once, and the shell's entry once it answered", async () => {
    // select a task, then point at it, while the shell has answered neither
    const updated: [string, LocationChange][] = [];
    const { promise: answer, resolve } = Promise.withResolvers<void>();
    const shell = {
        navigate: () => {},
        update: async (key: string, change: LocationChange) => {
            updated.push([key, change]);
            await answer;
        },
        traverse: () => {},
        leave: () => {},
    };
    const page = new MemoryNavigation("https://tasks.example.test/board");
    const navigation = new FrameNavigation(page.currentEntry.url, { root: "/board" }, shell, page);
    const entry = { path: "/", key: "list", index: 0, previous: null, type: "replace" } as const;
    navigation.show({ ...entry, state: null });
    const read = () => LocationState.read(navigation.currentEntry);
    const empty = read();
    navigation.updateCurrentEntry({ state: { ...empty, selection: [TASK] } });
    navigation.updateCurrentEntry({ state: { ...read(), focus: TASK } });
    const changed = read();

    // keep both while the shell shows the first alone, then follow the shell once it answers
    navigation.show({ ...entry, state: { ...empty, selection: [TASK] } });
    const partly = read();
    resolve();
    await vi.waitFor(() => expect(read()).toEqual({ ...empty, selection: [TASK] }));

    const both = { ...empty, selection: [TASK], focus: TASK };
    expect({ updated, changed, partly }).toEqual({
        updated: [
            ["list", { selection: [TASK] }],
            ["list", { focus: TASK }],
        ],
        changed: both,
        partly: both,
    });
});

test("send changes made before the shell's first entry under its key, at the same path alone", () => {
    const cases = ["/task-1", "/task-2"].map((path) => {
        // look up the task of the page's address before the shell sends an entry
        const updated: [string, LocationChange][] = [];
        const shell = {
            navigate: () => {},
            update: async (key: string, change: LocationChange) => void updated.push([key, change]),
            traverse: () => {},
            leave: () => {},
        };
        const page = new MemoryNavigation("https://tasks.example.test/board/task-1?panel=end");
        const navigation = new FrameNavigation(
            page.currentEntry.url,
            { root: "/board" },
            shell,
            page,
        );
        const empty = LocationState.read(navigation.currentEntry);
        navigation.updateCurrentEntry({ state: { ...empty, objects: { task: TASK } } });
        const early = [...updated];
        const { objects: waiting } = LocationState.read(navigation.currentEntry);

        // take the tab's entry from the shell
        navigation.show({
            path,
            key: "tab",
            index: 0,
            state: null,
            previous: null,
            type: "replace",
        });
        const { objects } = LocationState.read(navigation.currentEntry);

        return { early, waiting, updated, objects };
    });

    // keep the task only for the entry showing it
    const early = { early: [], waiting: { task: TASK } };
    expect(cases).toEqual([
        { ...early, updated: [["tab", { objects: { task: TASK } }]], objects: { task: TASK } },
        { ...early, updated: [], objects: {} },
    ]);
});

test("close what is open on the way back before the shell steps back", () => {
    // go back with a dialog open, then with none
    const log: (string | number)[] = [];
    const shell = {
        navigate: () => {},
        update: async () => {},
        traverse: (delta: number) => void log.push(delta),
        leave: () => {},
    };
    const page = new MemoryNavigation("https://tasks.example.test/board");
    const navigation = new FrameNavigation(page.currentEntry.url, { root: "/board" }, shell, page);
    const dialog = navigation.onBack(() => log.push("dialog"));
    navigation.goBack();
    dialog[Symbol.dispose]();
    navigation.goBack();

    expect(log).toEqual(["dialog", -1]);
});
