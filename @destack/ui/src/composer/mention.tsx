import { t } from "@destack/locale";
import type { Choice } from "@destack/object";
import { Mention } from "@destack/object/markdown";
import { present } from "@destack/schema";
import * as style from "@destack/style";
import { truncate } from "@destack/theme/text";
import { Subject } from "@destack/sync";
import { color, space } from "@destack/theme/tokens.stylex";
import { For, type JSX, Show, useLocale } from "@destack/view";
import { ChoiceIcon } from "../choice-icon/index.ts";
import { ListBoxItem, Typeahead, TypeaheadState } from "../list-box/index.ts";
import { type ComposerState, useComposer } from "./composer.tsx";
import { LineText } from "../line-text/index.ts";

/** The styles of a composer's mention list. */
const styles = style.create({
    item: {
        display: "flex",
        alignItems: "center",
        gap: space[2],
    },
    description: {
        marginInlineStart: "auto",
        color: color.mutedForeground,
    },
});

/** The properties of a composer's mention list. */
export interface ComposerMentionProperties {
    /** The people and objects the search found, each valued by its subject. */
    readonly choices: readonly Choice[];
    /** Find the choices of what a person types after an @, empty for a bare @. */
    readonly onSearch: (text: string) => void;
    /** Write the text a choice puts in place of its @ search, its Markdown mention by default. */
    readonly onMention?: (choice: Choice) => string;
}

/** The @ typeahead of a composer's text, which finds people and objects to mention. */
export class ComposerMentionState {
    /** The @, its search and the list. */
    readonly typeahead: TypeaheadState;
    /** The properties of the mention list. */
    readonly #properties: ComposerMentionProperties;
    /** The composer whose text it reads. */
    readonly #composer: ComposerState;

    /** Follow the @ searches of a composer's text, leaving the owner to find their choices. */
    constructor(properties: ComposerMentionProperties, composer: ComposerState) {
        this.typeahead = new TypeaheadState("@", (search) => properties.onSearch(search));
        this.#properties = properties;
        this.#composer = composer;
    }

    /** Read the text before a collapsed caret, asking the owner for a new search's choices. */
    read(input: HTMLTextAreaElement): void {
        // read before a collapsed caret
        const caret = input.selectionStart;
        const before = input.selectionEnd === caret ? input.value.slice(0, caret) : undefined;
        this.typeahead.read(before, caret);
    }

    /** Put a choice's mention in place of its @ search, and tell the text's owner. */
    insert(choice: Choice): void {
        // write the mention and a space after it, the caret after both
        const input = present(this.#composer.input, "the composer's text");
        const written = this.#properties.onMention?.(choice) ?? markdownOf(choice);
        const caret = input.selectionStart;
        input.setRangeText(`${written} `, this.typeahead.start(), caret, "end");

        // close the list and tell the owner of the text as typing does
        this.typeahead.finish();
        input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
        input.focus();
    }
}

/** Render the people and objects an @ in a composer's text finds, inserting a mention. */
export function ComposerMention(properties: ComposerMentionProperties): JSX.Element {
    // follow the composer's text and show the list while an @ asks
    const composer = useComposer();
    const locale = useLocale();
    const state = new ComposerMentionState(properties, composer);
    composer.mention(state, () => locale().direction);

    return (
        <Typeahead
            state={state.typeahead}
            anchor={composer.input}
            side="top"
            align="start"
            data-slot="composer-mention"
            aria-label={locale().render(t.context("label")`Mention`)}
        >
            <For each={properties.choices}>
                {(choice, index) => (
                    <ListBoxItem
                        value={String(index())}
                        textValue={choice.title}
                        onSelect={() => state.insert(choice)}
                        xstyle={styles.item}
                    >
                        <ChoiceIcon choice={choice} />
                        <LineText text={choice.title} />
                        <Show when={choice.description}>
                            {(description) => (
                                <span {...style.attrs(truncate, styles.description)}>
                                    {description()}
                                </span>
                            )}
                        </Show>
                    </ListBoxItem>
                )}
            </For>
        </Typeahead>
    );
}

/** Write a choice's Markdown mention: its title linked to its subject. */
function markdownOf(choice: Choice): string {
    return Mention.markdown(Subject.parse(choice.value), choice.title);
}
