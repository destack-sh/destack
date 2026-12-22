import { CatalogIconName } from "@destack/icon/name";
import { InlineIcon } from "@destack/object/markdown";
import { t } from "@destack/locale";
import * as style from "@destack/style";
import { createSignal, For, type JSX, Show, useLocale } from "@destack/view";
import { useEmojiSearch } from "../emoji-picker/index.ts";
import { Icon } from "../icon/index.ts";
import { useIconSearch } from "../icon-picker/index.ts";
import { ListBoxGroup, ListBoxGroupLabel } from "../list-box/index.ts";
import { TextEditorMenu, TextEditorMenuItem } from "./menu.tsx";
import { useTextEditor } from "./state.ts";

/** The most emoji, and the most icons, a search offers: a short list's height together. */
const GLYPHS = 6;

/** A name of two characters or more, which leaves a typed :) or :D alone. */
const GLYPH_NAME = /[\p{L}+][\p{L}\p{M}\d_+-]+/u;

/** The styles of a glyph menu's own parts. */
const styles = style.create({
    // center each glyph in one width, as an emoji is wider than an icon
    glyph: {
        display: "inline-flex",
        flexShrink: 0,
        justifyContent: "center",
        width: "1.25em",
    },
});

/** Render the emoji and icons a colon and a name find, such as :rocket:. */
export function TextEditorGlyphMenu(): JSX.Element {
    // load the emoji and icons with the first search
    const editor = useTextEditor();
    const locale = useLocale();
    const [search, setSearch] = createSignal<string | undefined>(undefined, { ownedWrite: true });

    return (
        <TextEditorMenu
            trigger=":"
            names={GLYPH_NAME}
            aria-label={locale().render(t.context("title")`Emoji and icons`)}
            onSearch={setSearch}
        >
            <Show when={search()}>
                {(name) => (
                    <>
                        <TextEditorEmojiChoices name={name()} />

                        {/* Icons, in a text that takes them */}
                        <Show when={editor.text.schema.nodes.has("icon")}>
                            <TextEditorIconChoices name={name()} />
                        </Show>
                    </>
                )}
            </Show>
        </TextEditorMenu>
    );
}

/** The properties of the choices a name finds. */
interface TextEditorGlyphChoicesProperties {
    /** The name, with underscores for spaces. */
    readonly name: string;
}

/** Render the emoji a name finds. */
function TextEditorEmojiChoices(properties: TextEditorGlyphChoicesProperties): JSX.Element {
    const locale = useLocale();
    const found = useEmojiSearch(() => properties.name.replaceAll("_", " "), GLYPHS);

    return (
        <Show when={(found() ?? []).length > 0}>
            <ListBoxGroup>
                <ListBoxGroupLabel>{locale().render(t.context("title")`Emoji`)}</ListBoxGroupLabel>
                <For each={found() ?? []} keyed={(entry) => entry.emoji}>
                    {(entry) => (
                        <TextEditorMenuItem
                            textValue={entry().label}
                            onSelect={(menu) => menu.write(entry().emoji)}
                        >
                            <span aria-hidden="true" {...style.attrs(styles.glyph)}>
                                {entry().emoji}
                            </span>
                            {entry().label}
                        </TextEditorMenuItem>
                    )}
                </For>
            </ListBoxGroup>
        </Show>
    );
}

/** Render the icons a name finds. */
function TextEditorIconChoices(properties: TextEditorGlyphChoicesProperties): JSX.Element {
    const locale = useLocale();
    const found = useIconSearch(() => properties.name.replaceAll("_", "-"), GLYPHS);

    return (
        <Show when={(found() ?? []).length > 0}>
            <ListBoxGroup>
                <ListBoxGroupLabel>{locale().render(t.context("title")`Icons`)}</ListBoxGroupLabel>
                <For each={found() ?? []} keyed={(icon) => icon}>
                    {(icon) => (
                        <TextEditorMenuItem
                            textValue={CatalogIconName.words(icon())}
                            onSelect={(menu) => menu.choose(InlineIcon.node(icon()))}
                        >
                            <span {...style.attrs(styles.glyph)}>
                                <Icon icon={icon()} />
                            </span>
                            {CatalogIconName.words(icon())}
                        </TextEditorMenuItem>
                    )}
                </For>
            </ListBoxGroup>
        </Show>
    );
}
