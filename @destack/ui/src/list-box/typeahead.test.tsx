import { expect, test } from "@destack/test";
import { flush } from "@destack/view";
import { createPageRoot } from "@destack/view/test";
import { TypeaheadState } from "./typeahead.tsx";

test("reopen a closed trigger once it is typed again", () => {
    // open on a trigger, flushing after each event as the editor does
    const [typeahead, dispose] = createPageRoot(
        (end) => [new TypeaheadState("@", null), end] as const,
    );
    const opened = typeahead.read("@", 1);
    flush();

    // close it
    typeahead.close();
    flush();

    // read the same trigger, then its deletion, then a new one in the same spot
    const again = typeahead.read("@a", 2);
    flush();
    const deleted = typeahead.read("", 0);
    flush();
    const retyped = typeahead.read("@", 1);
    dispose();

    // stay closed only while the closed trigger stands
    expect({ opened, again, deleted, retyped }).toEqual({
        opened: true,
        again: false,
        deleted: false,
        retyped: true,
    });
});

test("open only on a name", () => {
    // follow names of two letters or more after a colon
    const [typeahead, dispose] = createPageRoot(
        (end) => [new TypeaheadState(":", null, /[a-z]{2,}/u), end] as const,
    );
    const opens = (before: string): boolean => {
        const isOpen = typeahead.read(before, before.length);
        flush();

        return isOpen;
    };

    // leave smileys, times and names within a word alone
    const texts = ["see :ro", ":r", ":)", "12:30", "a:ro", ":ro:ck", ":ro ck"];
    const read = texts.map(opens);
    dispose();

    expect(read).toEqual([true, false, false, false, false, false, false]);
});
