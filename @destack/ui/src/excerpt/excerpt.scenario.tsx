import { Search } from "@destack/db";
import { defineScenario } from "@destack/scenario";
import { Excerpt } from "./excerpt.tsx";

/** The text around a search's match in a note, the match marked. */
export const excerptNote = defineScenario({
    of: Excerpt,
    name: "note",
    render: () => (
        <Excerpt
            spans={[{ text: "Oat milk, lemons and coffee beans." }]}
            search={Search.of("lemons")}
        />
    ),
});
