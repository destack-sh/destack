import { defineScenario } from "@destack/scenario";
import { type JSX, Show, useClient, useQuery } from "@destack/view";
import { viewInteraction } from "@destack/view/scenario";
import { Stack } from "../stack/index.ts";
import { article, articles } from "../test/article.ts";
import { Toaster } from "../toast/index.ts";
import { ObjectText } from "./text.tsx";
import { ObjectTitleInput } from "./title.tsx";

/** An article one only reads: its title and text take no caret. */
export const objectTextReadonly = defineScenario({
    of: articles,
    interaction: viewInteraction,
    name: "readonly",
    parameters: {},
    render: () => <Article />,
    when: [
        {
            call: "article.create",
            as: "owner",
            input: { title: "Offsite", body: [{ text: "We meet in Zurich." }] },
        },
    ],
    then: [
        { count: { text: "Offsite" }, is: 1 },
        { count: { text: "We meet in Zurich." }, is: 1 },
        { count: { css: "[contenteditable=true], input, textarea" }, is: 0 },
    ],
});

/** Render the first article as its page does. */
function Article(): JSX.Element {
    const client = useClient({ article });
    const rows = useQuery(() => client.article.findMany());

    return (
        <Toaster>
            <Show when={rows()[0]}>
                {(row) => (
                    <Stack>
                        <h1>
                            <ObjectTitleInput object={article} row={row()} />
                        </h1>
                        <ObjectText
                            object={article}
                            scope={row().scope}
                            id={row().id}
                            field="body"
                            placeholder="Write"
                        />
                    </Stack>
                )}
            </Show>
        </Toaster>
    );
}
