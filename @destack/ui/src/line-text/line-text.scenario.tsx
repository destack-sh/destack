import { Search } from "@destack/db";
import { defineScenario } from "@destack/scenario";
import { LineText } from "./index.ts";

/** Draw a title with the name of a function in code. */
export const lineTextDefault = defineScenario({
    of: LineText,
    name: "default",
    render: () => <LineText text="Fix `sorts()` in the release notes" />,
});

/** Mark the matches of a search in a title, its code included. */
export const lineTextSearch = defineScenario({
    of: LineText,
    name: "search",
    render: () => <LineText text="Fix `sorts()` in the release notes" search={Search.of("sort")} />,
});
