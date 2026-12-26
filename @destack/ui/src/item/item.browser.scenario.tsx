import { defineScenario } from "@destack/scenario";
import * as style from "@destack/style";
import { viewInteraction } from "@destack/view/scenario";
import { Icon } from "../icon/index.ts";
import { Item, ItemContent, ItemGroup, ItemMedia, ItemTitle } from "./item.tsx";

/** The styles of a list as narrow as a phone's. */
const styles = style.create({
    narrow: { width: "18rem" },
});

/** An inset item whose long title wraps beside its icon. */
export const itemWraps = defineScenario({
    of: Item,
    interaction: viewInteraction,
    name: "wraps",
    layout: "padded",
    parameters: {},
    render: (properties) => (
        <div {...style.attributes(styles.narrow)}>
            <ItemGroup variant="inset" aria-label="Permissions">
                <Item {...properties} size="sm">
                    <ItemMedia variant="icon">
                        <Icon icon="trash" />
                    </ItemMedia>
                    <ItemContent>
                        <ItemTitle>Delete the field “Color” of all mailboxes</ItemTitle>
                    </ItemContent>
                </Item>
            </ItemGroup>
        </div>
    ),
    // two lines of text and the padding, without a line for the icon
    then: [{ style: "height", of: { css: "[data-slot=item]" }, is: "64px" }],
});
