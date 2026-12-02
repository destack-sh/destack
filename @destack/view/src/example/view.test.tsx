import { testBrowser } from "../test/browser.ts";
import { principal, relation } from "@destack/access";
import { defineObject, field } from "@destack/object";
import { defineScenario } from "@destack/package/declare";
import { viewInteraction } from "../scenario/interaction.ts";
import { schema } from "@destack/schema";
import { onTestFinished, test } from "@destack/test";
import { defineView } from "../declare/view.ts";
import { useClient, useQuery } from "../scope/index.ts";
import { For } from "../solid/flow.ts";
import { renderScenario } from "./frame.ts";
import { changed } from "../test/dom.ts";
import { argument, plural, t } from "@destack/locale";

/** The longest a test waits for a render, far above the few microtasks a local resource takes. */
const RENDER_MILLISECONDS = 2000;

/** A card in a space. */
const card = defineObject(
    {
        name: "card",
        plural: "cards",
        title: t`${plural(argument("count"), { one: "Card", other: "Cards" })}`,
        fields: {
            owner: field.reference(principal.user).caller(),
            title: field.string(schema.string().min(1)),
        },
        access: {
            permissions: { read: relation("owner"), edit: relation("owner") },
        },
    },
    (method) => ({
        list: method.list("read"),
        create: method.create("edit"),
    }),
);

/** List the space's cards by title. */
function Cards() {
    const objects = useClient({ card });
    const cards = useQuery(() => objects.card.findMany({ orderBy: { title: "asc" } }));

    return (
        <ul>
            <For each={cards()}>{(entry) => <li>{entry.title}</li>}</For>
        </ul>
    );
}

/** The cards of a space. */
const cards = defineView({
    name: "cards",
    title: t`Cards`,
    objects: [card],
    component: async () => ({ default: Cards }),
});

/** The view holding two cards. */
export const cardsTwoCards = defineScenario({
    of: cards,
    interaction: viewInteraction,
    name: "twoCards",
    description: t`The view holding two cards.`,
    when: [
        { call: "card.create", as: "owner", input: { title: "Bread" } },
        { call: "card.create", as: "owner", input: { title: "Apples" } },
    ],
});

test("render over a scenario's calls", async () => {
    // render the view holding two cards, with its package's types as its page gives them
    const element = document.createElement("main");
    const frame = { scenario: cardsTwoCards, objects: [card] };
    onTestFinished(renderScenario(element, frame, testBrowser()));

    // list the cards in the view's order
    await changed(element, () => element.textContent === "ApplesBread", RENDER_MILLISECONDS);
});
