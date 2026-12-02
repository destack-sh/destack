import notebookIcon from "@destack/icon/phosphor/notebook";
import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import * as style from "@destack/style";
import { space } from "@destack/theme/tokens.stylex";
import { Icon } from "@destack/ui/icon";
import { Button } from "../button/index.ts";
import {
    Item,
    ItemActions,
    ItemContent,
    ItemDescription,
    ItemGroup,
    ItemMedia,
    ItemSeparator,
    ItemTitle,
} from "./item.tsx";

/** The styles of a group of outlined items, set apart. */
const styles = style.create({
    apart: { gap: space[2] },
});

/** A notebook's recent notes, one archivable and one opened by a link. */
export const itemRecentNotes = defineScenario({
    of: Item,
    name: "recentNotes",
    description: t`A notebook's recent notes, one archivable and one opened by a link.`,
    render: (properties) => (
        <ItemGroup aria-label="Recent notes">
            <Item {...properties}>
                <ItemMedia variant="icon">
                    <Icon icon={notebookIcon} />
                </ItemMedia>
                <ItemContent>
                    <ItemTitle>Groceries</ItemTitle>
                    <ItemDescription>Oat milk, lemons, rye bread</ItemDescription>
                </ItemContent>
                <ItemActions>
                    <Button variant="outline">Archive</Button>
                </ItemActions>
            </Item>
            <ItemSeparator />
            <div role="listitem">
                <a href="/notes/trip" {...style.attrs(Item.styles({ size: "sm" }))}>
                    <ItemContent>
                        <ItemTitle>Trip to Lisbon</ItemTitle>
                    </ItemContent>
                </a>
            </div>
        </ItemGroup>
    ),
});

/** Recent notes as outlined items. */
export const itemRecentNotesOutlined = defineScenario({
    of: Item,
    name: "recentNotesOutlined",
    description: t`Recent notes as outlined items.`,
    render: (properties) => (
        <ItemGroup aria-label="Recent notes" xstyle={styles.apart}>
            <Item {...properties}>
                <ItemMedia variant="icon">
                    <Icon icon={notebookIcon} />
                </ItemMedia>
                <ItemContent>
                    <ItemTitle>Groceries</ItemTitle>
                    <ItemDescription>Oat milk, lemons, rye bread</ItemDescription>
                </ItemContent>
                <ItemActions>
                    <Button variant="outline">Archive</Button>
                </ItemActions>
            </Item>
            <div role="listitem">
                <a
                    href="/notes/trip"
                    {...style.attrs(Item.styles({ variant: "outline", size: "sm" }))}
                >
                    <ItemContent>
                        <ItemTitle>Trip to Lisbon</ItemTitle>
                    </ItemContent>
                </a>
            </div>
        </ItemGroup>
    ),
    when: [
        {
            set: {
                variant: "outline",
            },
        },
    ],
});

/** A note's row, its picture framed on its own. */
export const itemMediaDefault = defineScenario({
    of: ItemMedia,
    name: "default",
    description: t`A note's row, its picture framed on its own.`,
    render: (properties) => (
        <Item variant="outline">
            <ItemMedia {...properties}>
                <Icon icon={notebookIcon} />
            </ItemMedia>
            <ItemContent>
                <ItemTitle>Trip to Lisbon</ItemTitle>
                <ItemDescription>Edited yesterday</ItemDescription>
            </ItemContent>
        </Item>
    ),
    when: [{ set: { variant: "icon" } }],
});
