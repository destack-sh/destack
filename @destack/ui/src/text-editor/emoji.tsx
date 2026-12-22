import { t } from "@destack/locale";
import { createSignal, For, type JSX, Show, useLocale } from "@destack/view";
import { useEmojiSearch } from "../emoji-picker/index.ts";
import { TextEditorMenu, TextEditorMenuItem } from "./menu.tsx";

/** The most emoji a search offers, a short list's height. */
const EMOJI = 8;

/** A name of two characters or more, which leaves a typed :) or :D alone. */
const EMOJI_NAME = /[\p{L}+][\p{L}\p{M}\d_+-]+/u;

/** Render the emoji a colon and a name find, such as :rocket:. */
export function TextEditorEmojiMenu(): JSX.Element {
    // load the emoji with the first search
    const locale = useLocale();
    const [search, setSearch] = createSignal<string | undefined>(undefined, { ownedWrite: true });

    return (
        <TextEditorMenu
            trigger=":"
            names={EMOJI_NAME}
            aria-label={locale().render(t.context("title")`Emoji`)}
            onSearch={setSearch}
        >
            <Show when={search()}>{(name) => <TextEditorEmojiChoices name={name()} />}</Show>
        </TextEditorMenu>
    );
}

/** Render the emoji a name finds. */
function TextEditorEmojiChoices(properties: {
    /** The name, with underscores for spaces. */
    readonly name: string;
}): JSX.Element {
    const found = useEmojiSearch(() => properties.name.replaceAll("_", " "), EMOJI);

    return (
        <For each={found() ?? []} keyed={(entry) => entry.emoji}>
            {(entry) => (
                <TextEditorMenuItem
                    textValue={entry().label}
                    onSelect={(menu) => menu.write(entry().emoji)}
                >
                    <span aria-hidden="true">{entry().emoji}</span>
                    {entry().label}
                </TextEditorMenuItem>
            )}
        </For>
    );
}
