import { defineObject, field } from "@destack/object";
import { space } from "@destack/account/object";
import { none } from "@destack/access";
import { t } from "@destack/locale";
import { expect, test } from "@destack/test";
import { defineRoute, defineView } from "../declare/view.ts";
import { testBrowser } from "../test/browser.ts";
import { LocationState } from "./location.ts";
import { PeekNavigation } from "./peek.ts";

/** Load a page without content. */
const component = async () => ({ default: () => <p /> });

/** Declare a view of a list of notes, a board and a note's own page. */
function notes() {
    const note = defineObject({
        name: "note",
        plural: "notes",
        title: t`Notes`,
        scope: space,
        fields: { title: field.string() },
        access: { permissions: { read: none() } },
    });

    return defineView({
        name: "main",
        title: t`Main`,
        categories: ["main"],
        objects: [note],
        routes: [
            defineRoute("/notes", { collection: note, component }),
            defineRoute("/board", { title: t`Board`, component }),
            defineRoute("/notes/:note", { parameters: { note }, component }),
        ],
        component,
    });
}

/** Open a tab at the list, with the history of the object beside the list. */
function opened() {
    const { navigation } = testBrowser();
    navigation.assign(new URL("/notes?layout=mine", navigation.currentEntry.url).href);
    const peek = new PeekNavigation(navigation, notes(), "");

    // read the path and query of the tab, and of the object
    const read = () => {
        const { pathname, search } = new URL(navigation.currentEntry.url);

        return [pathname + search, peek.path];
    };

    return { navigation, peek, read };
}

test("open objects beside a page in one entry", () => {
    const { navigation, peek, read } = opened();
    peek.open("/notes/first", {});
    peek.open("/notes/second", {});
    expect(read()).toEqual(["/notes?layout=mine&peek=%2Fnotes%2Fsecond", "/notes/second"]);

    // go back to the page alone
    navigation.back();
    expect(read()).toEqual(["/notes?layout=mine", undefined]);
});

test("close the object beside a page", () => {
    // step back to the page before the object
    const { navigation, peek, read } = opened();
    const { key } = navigation.currentEntry;
    peek.open("/notes/first", {});
    peek.close();
    expect([...read(), navigation.currentEntry.key]).toEqual([
        "/notes?layout=mine",
        undefined,
        key,
    ]);

    // remove the object from an address a person opened
    navigation.assign(new URL("/board?peek=/notes/first", navigation.currentEntry.url).href);
    peek.close();
    expect(read()).toEqual(["/board", undefined]);
});

test("show the object beside a page as a page", () => {
    const { navigation, peek, read } = opened();
    peek.open("/notes/first", {});
    peek.expand();
    expect(read()).toEqual(["/notes/first", undefined]);

    // go back to the page with the object beside it
    navigation.back();
    expect(read()).toEqual(["/notes?layout=mine&peek=%2Fnotes%2Ffirst", "/notes/first"]);
});

test("navigate from the object beside a page", () => {
    // show another object beside the same page
    const { peek, read } = opened();
    peek.open("/notes/first", {});
    peek.navigate("/notes/second");
    expect(read()).toEqual(["/notes?layout=mine&peek=%2Fnotes%2Fsecond", "/notes/second"]);

    // move the page to another list
    peek.navigate("/board");
    expect(read()).toEqual(["/board", undefined]);
});

test("store the state of the object apart from the page", () => {
    const { navigation, peek } = opened();
    peek.open("/notes/first", {});
    const page = LocationState.read(navigation.currentEntry);
    const focused = { ...LocationState.read(peek.currentEntry), sections: [] };
    peek.updateCurrentEntry({ state: focused });

    const { peek: stored, ...rest } = LocationState.read(navigation.currentEntry);
    const { peek: _peek, ...before } = page;
    expect({ stored, rest }).toEqual({ stored: focused, rest: before });
});
