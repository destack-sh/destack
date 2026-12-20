import { MemoryNavigation } from "@destack/environment/browser";
import { expect, test } from "@destack/test";
import { FrameNavigation } from "./navigation.ts";

test("show entries below a named root and an empty root", () => {
    const shell = { navigate: () => {}, traverse: () => {}, leave: () => {} };
    const cases = ["/board", ""].flatMap((root) =>
        ["/", "/task-1"].map((path) => {
            // show the path below the root
            const page = new MemoryNavigation(`https://tasks.example.test${root}?panel=end`);
            const navigation = new FrameNavigation(page.currentEntry.url, { root }, shell, page);
            navigation.show({ path, key: path, index: 0, state: null, type: "push" });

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
