import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import * as style from "@destack/style";
import { space } from "@destack/theme/tokens.stylex";
import { Icon } from "@destack/ui/icon";
import { Button } from "../button/index.ts";
import {
    Item,
    ItemActions,
    ItemButton,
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
    narrow: { width: "18rem" },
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
                    <Icon icon="notebook" />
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
                    <Icon icon="notebook" />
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

/** An app's card in a narrow column, its whole description shown. */
export const itemAppCard = defineScenario({
    of: Item,
    name: "appCard",
    description: t`An app's card in a narrow column, its whole description shown.`,
    render: (properties) => (
        <div {...style.attrs(styles.narrow)}>
            <Item {...properties}>
                <ItemMedia variant="icon">
                    <Icon icon="notebook" />
                </ItemMedia>
                <ItemContent>
                    <ItemTitle>Pages</ItemTitle>
                    <ItemDescription>
                        Write the space's pages, from notes to documents, linked to anything in any
                        app.
                    </ItemDescription>
                </ItemContent>
                <ItemActions>
                    <Button variant="outline">Add</Button>
                </ItemActions>
            </Item>
        </div>
    ),
    when: [{ set: { variant: "outline" } }],
});

/** A note's row, its picture framed on its own. */
export const itemMediaDefault = defineScenario({
    of: ItemMedia,
    name: "default",
    description: t`A note's row, its picture framed on its own.`,
    render: (properties) => (
        <Item variant="outline">
            <ItemMedia {...properties}>
                <Icon icon="notebook" />
            </ItemMedia>
            <ItemContent>
                <ItemTitle>Trip to Lisbon</ItemTitle>
                <ItemDescription>Edited yesterday</ItemDescription>
            </ItemContent>
        </Item>
    ),
    when: [{ set: { variant: "icon" } }],
});

/** A list of notes, each opened by a button covering its row, one also archivable. */
export const itemButtonNotes = defineScenario({
    of: ItemButton,
    name: "notes",
    description: t`A list of notes, each opened by a button covering its row, one also archivable.`,
    render: (properties) => (
        <ItemGroup aria-label="Notes">
            <Item size="sm">
                <ItemMedia variant="icon">
                    <Icon icon="notebook" />
                </ItemMedia>
                <ItemContent>
                    <ItemTitle>
                        <ItemButton {...properties}>Groceries</ItemButton>
                    </ItemTitle>
                </ItemContent>
                <ItemActions>
                    <Button variant="outline" size="sm">
                        Archive
                    </Button>
                </ItemActions>
            </Item>
            <Item size="sm">
                <ItemContent>
                    <ItemTitle>
                        <ItemButton>Trip to Lisbon</ItemButton>
                    </ItemTitle>
                </ItemContent>
            </Item>
        </ItemGroup>
    ),
});

/** A notebook's settings as a group of rows. */
export const itemGroupNotebookSettings = defineScenario({
    of: ItemGroup,
    name: "notebookSettings",
    description: t`A notebook's settings as a group of rows.`,
    render: (properties) => (
        <ItemGroup aria-label="Notebook" {...properties}>
            <Item>
                <ItemContent>
                    <ItemTitle>Sort notes</ItemTitle>
                    <ItemDescription>By when they last changed</ItemDescription>
                </ItemContent>
            </Item>
            <ItemSeparator />
            <Item>
                <ItemContent>
                    <ItemTitle>Archive after</ItemTitle>
                    <ItemDescription>30 days without a change</ItemDescription>
                </ItemContent>
            </Item>
        </ItemGroup>
    ),
});
