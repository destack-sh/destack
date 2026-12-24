import { type Direction, t } from "@destack/locale";
import * as style from "@destack/style";
import { size, space } from "@destack/theme/tokens.stylex";
import { type Accessor, createSignal, type JSX, untrack, useLocale } from "@destack/view";
import { AutocompleteContext, AutocompleteState } from "../autocomplete/index.ts";
import { Popover, PopoverContent } from "../popover/index.ts";
import type { Align, Anchor, Side } from "../position/index.ts";
import { ListBox, ListBoxState, ListBoxEmpty } from "./list-box.tsx";

/** The styles of a typeahead's list. */
const styles = style.create({
    content: {
        width: `calc(64 * ${space[1]})`,
        maxHeight: `calc(10 * ${size[3]})`,
        overflowY: "auto",
    },
});

/** Any search up to a space, the empty one included. */
const ANY_SEARCH = /\S*/u;

/** A search a trigger character starts in a text, such as a slash or an at sign, and its list. */
export class TypeaheadState {
    /** The search, which drives the list. */
    readonly autocomplete: AutocompleteState;
    /** The list of choices. */
    readonly list: ListBoxState;
    /** The search after the trigger before the caret, undefined while none asks. */
    readonly search: Accessor<string | undefined>;
    /** Set the search. */
    readonly #setSearch: (search: string | undefined) => void;
    /** The trigger at a word's start, then the search up to the caret. */
    readonly #pattern: RegExp;
    /** Where the trigger stands in the text. */
    #start: number;
    /** Where the trigger a person closed the list on stands, which stays closed. */
    #closed: number | undefined;
    /** Find the choices of a new search, null where the list filters its own items. */
    readonly #onSearch: ((search: string) => void) | null;
    /** The key that ends a name and chooses, the trigger again, none for a search up to a space. */
    readonly #closing: string | undefined;

    /**
     * Follow the searches after a trigger, which an owner answers or the list filters.
     *
     * Names are what stands between two triggers, such as :rocket:, else any text up to a space.
     */
    constructor(trigger: string, onSearch: ((search: string) => void) | null, names?: RegExp) {
        // drive the list by the search
        const [search, setSearch] = createSignal<string | undefined>(undefined, {
            ownedWrite: true,
        });
        this.search = search;
        this.#setSearch = (next) => void setSearch(() => next);
        this.autocomplete = new AutocompleteState({
            get value() {
                return search() ?? "";
            },
            ...(onSearch === null ? {} : { filter: null }),
        });
        this.list = new ListBoxState({ autocomplete: this.autocomplete });

        // find the trigger at a word's start, then a search without another trigger
        const escaped = RegExp.escape(trigger);
        this.#pattern = new RegExp(
            `(?:^|\\s)${escaped}(?!.*${escaped})(${(names ?? ANY_SEARCH).source})$`,
            "u",
        );
        this.#start = 0;
        this.#closed = undefined;
        this.#onSearch = onSearch;
        this.#closing = names === undefined ? undefined : trigger;
    }

    /** Read the text before a collapsed caret, undefined for none, and report whether it opens. */
    read(before: string | undefined, caret: number): boolean {
        // find the trigger and where it stands
        const search = before === undefined ? undefined : this.#pattern.exec(before)?.[1];
        const start = search === undefined ? undefined : caret - search.length - 1;

        // close without a search or trigger
        if (search === undefined || start === undefined) {
            this.#closed = undefined;
            this.#setSearch(undefined);

            return false;
        }
        // stay closed on the trigger a person closed
        else if (start === this.#closed) {
            this.#setSearch(undefined);

            return false;
        }

        // open on the trigger, and start the list again on a new search
        this.#closed = undefined;
        this.#start = start;
        if (search !== untrack(this.search)) {
            this.#setSearch(search);
            this.#onSearch?.(search);
            this.list.focus.reset();
        }

        return true;
    }

    /** Read where the trigger stands in the text. */
    start(): number {
        return this.#start;
    }

    /** Close the list, keeping it closed for the trigger it was open on. */
    close(): void {
        this.#closed = untrack(this.search) === undefined ? undefined : this.#start;
        this.#setSearch(undefined);
    }

    /** Close the list once a choice replaced the trigger and its search. */
    finish(): void {
        this.#setSearch(undefined);
    }

    /** Steer the open list by a key pressed in the text, and report whether the list took it. */
    press(event: KeyboardEvent, direction: Direction): boolean {
        // leave every key to the text while the list is closed
        if (untrack(this.search) === undefined || event.isComposing) {
            return false;
        }

        // close on Escape, choose on Tab or the closing trigger as on Enter, and move through the list
        if (event.key === "Escape") {
            event.preventDefault();
            this.close();

            return true;
        } else if ((event.key === "Tab" && !event.shiftKey) || event.key === this.#closing) {
            const active = this.list.focus.current();
            if (active === undefined) {
                return false;
            }
            event.preventDefault();
            this.list.choose(active);

            return true;
        }

        return this.autocomplete.steer(event, direction);
    }
}

/** The properties of a typeahead's list. */
export interface TypeaheadProperties {
    /** The typeahead. */
    readonly state: TypeaheadState;
    /** What the list stands beside, such as the trigger's box or the text field. */
    readonly anchor: Anchor | undefined;
    /** The side of the anchor it stands on. */
    readonly side: Side;
    /** The alignment along that side. */
    readonly align: Align;
    /** The accessible label, such as Blocks. */
    readonly "aria-label": string;
    /** The slot name, such as text-editor-menu. */
    readonly "data-slot": string;
    /** The list's items. */
    readonly children: JSX.Element;
}

/** Render a typeahead's list beside its anchor while a search asks, the focus in the text. */
export function Typeahead(properties: TypeaheadProperties): JSX.Element {
    const locale = useLocale();

    return (
        <Popover open={properties.state.search() !== undefined}>
            <PopoverContent
                popover="manual"
                anchor={properties.anchor}
                side={properties.side}
                align={properties.align}
                width="fit"
                data-slot={properties["data-slot"]}
                aria-label={properties["aria-label"]}
                xstyle={styles.content}
            >
                <AutocompleteContext value={properties.state.autocomplete}>
                    <ListBox state={properties.state.list} aria-label={properties["aria-label"]}>
                        {properties.children}
                        <ListBoxEmpty status="complete">
                            {locale().render(t.context("title")`No results`)}
                        </ListBoxEmpty>
                    </ListBox>
                </AutocompleteContext>
            </PopoverContent>
        </Popover>
    );
}
