import { expect, test } from "@destack/test";
import { createRoot, flush } from "@destack/view";
import { TypeaheadState } from "./typeahead.tsx";

test("reopen a closed trigger once it is typed again", () => {
    // open on a trigger, flushing after each event as the editor does
    const [typeahead, dispose] = createRoot((end) => [new TypeaheadState("@", null), end] as const);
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
