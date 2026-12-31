import { t } from "@destack/locale";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color, icon, space } from "@destack/theme/tokens.stylex";
import { Glyph } from "@destack/ui/glyph";
import { Icon } from "@destack/ui/icon";
import { PanelMenuButton, PanelMenuItem } from "@destack/ui/panel";
import type { TextNodeProperties } from "@destack/ui/text";
import {
    TEXT_EDITOR_BLOCKS,
    TEXT_EDITOR_MARKS,
    TextEditor,
    TextEditorBubble,
    TextEditorBubbleActions,
    TextEditorContent,
    TextEditorMenu,
    TextEditorMenuBlocks,
    TextEditorMenuItem,
} from "@destack/ui/text-editor";
import { For, Show, useLocale } from "@destack/view";
import { useDemo } from "./demo";
import { AppFrame } from "./frame";
import { ObjectMention } from "./mention";
import type { Page } from "./object";
import { ObjectFollowing } from "./peek";
import { ObjectChip, People, part } from "./part";
import { windows } from "./window.stylex";

/** Draw Pages: the list of your pages beside the one open, which you edit in place. */
export function Pages() {
    // open the first page at first
    const demo = useDemo();
    const locale = useLocale();
    const page = () => {
        const id = demo().opened();

        return (
            (id === undefined ? undefined : demo().space.pages.find(id)) ??
            demo().space.pages.all()[0]
        );
    };

    // list each page over those in it
    const tree = () => {
        const all = demo().space.pages.all();

        return all
            .filter(({ parent }) => parent === null)
            .flatMap((top) => [top, ...all.filter(({ parent }) => parent === top.id)]);
    };

    // lead to the page through the one it is in
    const trail = () => {
        const above = demo().space.pages.find(page()?.parent ?? "");

        return [
            locale().render(t.context("title")`Pages`),
            ...(above === undefined ? [] : [above.title]),
            page()?.title ?? "",
        ];
    };

    return (
        <AppFrame
            trail={trail()}
            create={{
                label: t.context("action")`New page`,
                run: () => demo().create("page"),
            }}
            actions={
                <>
                    <Show when={page()}>
                        {(shown) => (
                            <span {...style.attrs(styles.following)}>
                                <ObjectFollowing id={shown().id} />
                            </span>
                        )}
                    </Show>
                    <People ids={["mia", "claude"]} />
                </>
            }
            entries={
                <For each={tree()} keyed={(each) => each.id}>
                    {(each) => (
                        <PanelMenuItem>
                            <PanelMenuButton
                                xstyle={each().parent !== null && styles.nested}
                                data-object={each().id}
                                active={each().id === page()?.id}
                                onClick={() => demo().open(each())}
                            >
                                <Glyph glyph={{ emoji: each().emoji }} size="sm" />
                                <span {...style.attrs(part.line)}>{each().title}</span>
                            </PanelMenuButton>
                        </PanelMenuItem>
                    )}
                </For>
            }
        >
            <div {...style.attrs(styles.pages)}>
                {/* The page open */}
                <Show when={page()?.id} keyed>
                    {(id) => (
                        <Show when={demo().space.pages.find(id)}>
                            {(shown) => <PageEditor page={shown()} />}
                        </Show>
                    )}
                </Show>
            </div>
        </AppFrame>
    );
}

/** Draw a page to edit: its emoji, title and text. */
function PageEditor(properties: { readonly page: Page }) {
    const demo = useDemo();
    const locale = useLocale();

    return (
        <article {...style.attrs(styles.page)}>
            {/* Emoji and title */}
            <Glyph glyph={{ emoji: properties.page.emoji }} size="lg" />
            <span data-note="title" {...style.attrs(styles.heading)}>
                <textarea
                    rows={1}
                    value={properties.page.title}
                    aria-label={locale().render(t.context("label")`Title`)}
                    onInput={(event) =>
                        demo().space.pages.update(properties.page.id, {
                            title: event.currentTarget.value.replaceAll("\n", " "),
                        })
                    }
                    onKeyDown={(event) => {
                        if (event.key === "Enter" && !event.isComposing) {
                            event.preventDefault();
                            event.currentTarget.blur();
                        }
                    }}
                    {...style.attrs(text.title, styles.title)}
                />
            </span>

            {/* Backlinks */}
            <Backlinks page={properties.page} />

            {/* Text */}
            <TextEditor
                text={properties.page.body}
                kinds={TEXT_EDITOR_BLOCKS}
                marks={TEXT_EDITOR_MARKS}
            >
                <TextEditorContent
                    aria-label={locale().render(t.context("label")`Text`)}
                    components={{ nodes: { mention: PageMention } }}
                />
                <TextEditorMenu
                    trigger="/"
                    aria-label={locale().render(t.context("title")`Blocks`)}
                >
                    <TextEditorMenuBlocks />
                </TextEditorMenu>
                <TextEditorMenu
                    trigger="@"
                    aria-label={locale().render(t.context("title")`Objects`)}
                >
                    <For each={demo().space.objects()}>
                        {(object) => (
                            <TextEditorMenuItem
                                textValue={object.title}
                                onSelect={(menu) => {
                                    menu.choose(ObjectMention.node(object));
                                    demo().space.link(properties.page.id, object.id);
                                }}
                            >
                                {object.title}
                            </TextEditorMenuItem>
                        )}
                    </For>
                </TextEditorMenu>
                <TextEditorBubble>
                    <TextEditorBubbleActions />
                </TextEditorBubble>
            </TextEditor>
        </article>
    );
}

/** Draw a row of the objects that link to a page, none for a page without. */
function Backlinks(properties: { readonly page: Page }) {
    // find them, whichever side the link started on
    const demo = useDemo();
    const locale = useLocale();
    const linked = () => demo().space.linked(properties.page.id);

    return (
        <Show when={linked().length > 0}>
            <div
                role="group"
                aria-label={locale().render(t.context("label")`Backlinks`)}
                data-note="backlinks"
                {...style.attrs(text.sm, styles.backlinks)}
            >
                <Icon icon="corner-left-up" size={14} xstyle={styles.arrow} />
                <For each={linked()}>{(object) => <ObjectChip object={object} />}</For>
            </div>
        </Show>
    );
}

/** Draw a mention of an object as its chip. */
function PageMention(properties: TextNodeProperties) {
    const demo = useDemo();

    return (
        <Show when={demo().space.find(ObjectMention.id(properties.value))}>
            {(object) => <ObjectChip object={object()} />}
        </Show>
    );
}

/** The styles of the pages. */
const styles = style.create({
    // leave the title its room in a narrow window
    following: { display: { default: "contents", [windows.narrow]: "none" } },
    // stand under the page it is in
    nested: { paddingInlineStart: `calc(${space.rowInset} + ${icon.base})` },
    pages: { display: "flex", flexGrow: 1, minHeight: 0 },
    page: {
        flexGrow: 1,
        minWidth: 0,
        overflowY: "auto",
        paddingBlock: space[8],
        paddingInline: `max(${space[6]}, (100% - 36rem) / 2)`,
    },
    heading: {
        display: "block",
        inlineSize: "fit-content",
        marginBlock: space[3],
        maxInlineSize: "100%",
    },
    backlinks: {
        alignItems: "center",
        columnGap: space[3],
        display: "flex",
        flexWrap: "wrap",
        inlineSize: "fit-content",
        marginBlockEnd: space[4],
        rowGap: space[1],
    },
    arrow: { color: color.mutedForeground },
    title: {
        backgroundColor: "transparent",
        borderWidth: 0,
        color: "inherit",
        fieldSizing: "content",
        outline: "none",
        maxInlineSize: "100%",
        overflow: "hidden",
        padding: 0,
        resize: "none",
    },
});
