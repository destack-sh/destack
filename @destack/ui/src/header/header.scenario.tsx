import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import * as style from "@destack/style";
import { Button } from "../button/index.ts";
import { Header, HeaderActions, HeaderTitle } from "./header.tsx";

/** The narrow pane a long title runs out of room in. */
const styles = style.create({
    narrow: { inlineSize: "16rem" },
});

/** A pane's header: the list it shows, then a button to add to it. */
export const headerPane = defineScenario({
    of: Header,
    name: "pane",
    description: t`A pane's header with the list it shows and a button that adds to it.`,
    layout: "padded",
    render: (properties) => (
        <Header {...properties}>
            <HeaderTitle>Launch notes</HeaderTitle>
            <HeaderActions>
                <Button variant="ghost" size="sm">
                    New note
                </Button>
            </HeaderActions>
        </Header>
    ),
});

/** A header whose long title runs out of room, cut short before its actions. */
export const headerLongTitle = defineScenario({
    of: Header,
    name: "longTitle",
    description: t`A narrow header whose long title is cut short before its actions.`,
    layout: "padded",
    render: (properties) => (
        <div {...style.attrs(styles.narrow)}>
            <Header {...properties}>
                <HeaderTitle>Answers for the questions people ask most often</HeaderTitle>
                <HeaderActions>
                    <Button variant="ghost" size="sm">
                        Share
                    </Button>
                </HeaderActions>
            </Header>
        </div>
    ),
});
