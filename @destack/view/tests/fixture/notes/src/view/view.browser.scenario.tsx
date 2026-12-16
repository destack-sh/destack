import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { notebooks } from "./view.ts";

/** List a space's notebooks by name. */
export const notebooksList = defineScenario({
    of: notebooks,
    interaction: viewInteraction,
    name: "list",
    parameters: {},
    when: [
        { call: "notebook.create", as: "owner", input: { name: "Recipes" } },
        { call: "notebook.create", as: "owner", input: { name: "Garden" } },
    ],
    then: [{ text: { role: "list" }, is: "GardenRecipes" }],
});

/** Add notebooks one by one to a list. */
export const notebooksAdd = defineScenario({
    of: notebooks,
    interaction: viewInteraction,
    name: "add",
    parameters: { added: 20, warmup: 5 },
    when: [
        { call: "notebook.create", as: "owner", input: { name: "Listed" } },
        {
            click: { role: "button", name: "Add" },
            operation: "notebook.add",
            times: "{added}",
            warmup: "{warmup}",
        },
    ],
    then: [{ count: { role: "heading", name: "Notebooks" }, is: 1 }],
});

/** List the notebooks again, over the replica that has them. */
export const notebooksListAgain = defineScenario({
    of: notebooks,
    interaction: viewInteraction,
    name: "listAgain",
    parameters: { lists: 20, warmup: 5 },
    when: [
        { call: "notebook.create", as: "owner", input: { name: "Listed" } },
        {
            click: { role: "button", name: "List again" },
            operation: "notebook.list",
            times: "{lists}",
            warmup: "{warmup}",
        },
    ],
    then: [{ count: { role: "heading", name: "Notebooks" }, is: 1 }],
});
