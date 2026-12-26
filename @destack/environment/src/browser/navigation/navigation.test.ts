import { expect, test } from "@destack/test";
import { MemoryNavigation, Navigation } from "./navigation.ts";

test("refuse moves during a render", () => {
    // render at an address with a query
    const url = "https://tasks.example.test/board?label=bug";
    const rendered = Navigation.rendered(url);
    const moved = [
        () => rendered.navigate("/other"),
        () => rendered.assign("/other"),
        () => rendered.reload(),
        () => rendered.go(-1),
        () => rendered.back(),
    ].map((move) => {
        try {
            move();

            return "moved";
        } catch (error) {
            return error instanceof Error ? error.message : "not an error";
        }
    });

    // read the entry, and refuse each move with the same blocked capability
    const refused = `cannot navigate from '${url}': server render`;
    expect([rendered.currentEntry, rendered.canGoBack, rendered.canGoForward, moved]).toEqual([
        { url, key: "rendered", index: 0, state: undefined, previous: null },
        false,
        false,
        [refused, refused, refused, refused, refused],
    ]);
});

test("go back to the earlier entry and forward again, none past either end", () => {
    // move from a list to a task, then back twice
    const navigation = new MemoryNavigation("https://tasks.example.test/views/all");
    const read = () => ({
        url: navigation.currentEntry.url,
        canGoBack: navigation.canGoBack,
        canGoForward: navigation.canGoForward,
    });
    const first = read();
    navigation.navigate("/release-notes");
    const opened = read();
    navigation.back();
    const backed = read();
    navigation.go(1);

    const list = { url: "https://tasks.example.test/views/all", canGoBack: false };
    const task = { url: "https://tasks.example.test/release-notes", canGoBack: true };
    expect([first, opened, backed, read()]).toEqual([
        { ...list, canGoForward: false },
        { ...task, canGoForward: false },
        { ...list, canGoForward: true },
        { ...task, canGoForward: false },
    ]);
});

test("refuse another origin, and load it as a document", () => {
    // go to another origin in the history, which stays where it is
    const navigation = new MemoryNavigation("https://tasks.example.test/views/all");
    const navigate = (): unknown => {
        try {
            return navigation.navigate("https://home.example.test/");
        } catch (error) {
            return error;
        }
    };
    const refused = navigate();
    const kept = navigation.currentEntry.url;

    // load it instead
    navigation.assign("https://home.example.test/");
    expect([refused, kept, navigation.currentEntry.url]).toEqual([
        new DOMException(
            "cannot navigate to 'https://home.example.test/': it is outside 'https://tasks.example.test'",
            "SecurityError",
        ),
        "https://tasks.example.test/views/all",
        "https://home.example.test/",
    ]);
});

test("tell each load of a new document until disposed", () => {
    // assign, replace and reload, then reload once more after disposing
    const navigation = new MemoryNavigation("https://tasks.example.test/views/all");
    const loaded: string[] = [];
    const listening = navigation.onLoad((url) => loaded.push(url));
    navigation.assign("/release-notes");
    navigation.replace("/roadmap");
    navigation.reload();
    listening[Symbol.dispose]();
    navigation.reload();

    // expect three loads told, and all four recorded
    expect({ loaded, loads: navigation.loads }).toEqual({
        loaded: [
            "https://tasks.example.test/release-notes",
            "https://tasks.example.test/roadmap",
            "https://tasks.example.test/roadmap",
        ],
        loads: [
            "https://tasks.example.test/release-notes",
            "https://tasks.example.test/roadmap",
            "https://tasks.example.test/roadmap",
            "https://tasks.example.test/roadmap",
        ],
    });
});

test("hand the person's way back to the latest handler", () => {
    // go back with two handlers, with one, then with none
    const navigation = new MemoryNavigation("https://tasks.example.test/views/all");
    navigation.navigate("/release-notes");
    const log: string[] = [];
    const listening = navigation.on(({ entry }) => log.push(new URL(entry.url).pathname));
    const menu = navigation.onBack(() => log.push("menu"));
    const sheet = navigation.onBack(() => log.push("sheet"));
    navigation.goBack();
    sheet[Symbol.dispose]();
    navigation.goBack();
    menu[Symbol.dispose]();
    navigation.goBack();
    listening[Symbol.dispose]();

    expect(log).toEqual(["sheet", "menu", "/views/all"]);
});
