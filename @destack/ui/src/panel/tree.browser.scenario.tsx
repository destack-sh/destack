import { defineScenario } from "@destack/scenario";
import { type JSX, useClient, useQuery } from "@destack/view";
import { viewInteraction } from "@destack/view/scenario";
import { ActionMenu } from "../action/index.ts";
import { FrameContext } from "../frame/context.ts";
import { ObjectNavigationContext } from "../object-chip/index.ts";
import { article, articles } from "../test/article.ts";
import { ObjectTree } from "./tree.tsx";

/** The article's row. */
const ROW = { role: "treeitem", name: "Offsite" } as const;

/** Refuse to rename an article that nobody changes. */
export const objectTreeReadonly = defineScenario({
    of: articles,
    interaction: viewInteraction,
    name: "readonlyRow",
    parameters: {},
    // link nothing, as no frame around opens objects
    render: () => (
        <ObjectNavigationContext
            value={{
                link: () => undefined,
                open: () => undefined,
                enter: () => undefined,
                show: () => undefined,
            }}
        >
            <FrameContext value={articles}>
                <Articles />
            </FrameContext>
        </ObjectNavigationContext>
    ),
    when: [
        {
            call: "article.create",
            as: "owner",
            input: { title: "Offsite", body: [{ text: "We meet in Zurich." }] },
        },

        // press the key on its row
        { focus: ROW },
        { press: "F2", then: [{ count: { role: "textbox" }, is: 0 }] },

        // open its menu, which lists no refused action
        {
            click: ROW,
            button: "secondary",
            then: [{ count: { role: "menuitem", name: "Rename" }, is: 0 }],
        },
    ],
});

/** Render the articles as a sidebar lists them, beside the page's menu. */
function Articles(): JSX.Element {
    const client = useClient({ article });
    const rows = useQuery(() => client.article.findMany());

    return (
        <>
            <ObjectTree
                type={article}
                isOpening={false}
                rows={rows()}
                status={rows.status()}
                order="ascending"
                toggle="hover"
                creation={undefined}
                current={undefined}
                onPick={() => undefined}
            />
            <ActionMenu />
        </>
    );
}
