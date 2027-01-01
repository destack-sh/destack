import { argument, t } from "@destack/locale";
import { present } from "@destack/schema";
import * as style from "@destack/style";
import { surface } from "@destack/theme/surface";
import { text } from "@destack/theme/text";
import { color, radius, shadow, size, space, stroke } from "@destack/theme/tokens.stylex";
import {
    type Accessor,
    createContext,
    createMemo,
    createSignal,
    type JSX,
    onCleanup,
    Show,
    useActions,
    useContext,
    useLocale,
} from "@destack/view";
import { Button, type ButtonProperties } from "../button/index.ts";
import { Icon } from "../icon/index.ts";
import { Input, type InputProperties } from "../input/index.ts";
import { contentOr, type ElementProperties, renderElement } from "../render/index.ts";
import { searchShapes } from "./action.ts";
import { type CanvasState, useCanvas } from "./state.ts";
import { type CanvasShape } from "./shape.ts";

/** The styles of the bar: at the top of the canvas, between its menu and the style panel. */
const styles = style.create({
    bar: {
        position: "absolute",
        insetBlockStart: space[4],
        insetInline: 0,
        marginInline: "auto",
        display: "flex",
        alignItems: "center",
        gap: space[1],
        inlineSize: "20rem",
        maxInlineSize: `calc(100% - 2 * (2 * ${space[4]} + ${size[3]}))`,
        padding: space[1],
        borderRadius: radius[4],
        borderWidth: stroke.border,
        borderStyle: "solid",
        borderColor: color.border,
        boxShadow: shadow.overlay,
    },
    input: {
        flexGrow: 1,
        minInlineSize: 0,
        paddingInlineStart: space[2],
    },
    count: {
        flexShrink: 0,
        color: color.mutedForeground,
        fontVariantNumeric: "tabular-nums",
    },
});

/** A person's search for shapes by their text. */
export class CanvasSearchState {
    /** The text the person looks for. */
    readonly text: Accessor<string>;
    /** Set the text, and show the first match. */
    readonly setText: (text: string) => void;
    /** The matches, from the top down. */
    readonly found: Accessor<readonly CanvasShape[]>;
    /** End the search. */
    readonly close: () => void;
    /** The canvas. */
    readonly #canvas: CanvasState;

    /** Search a canvas until closed. */
    constructor(canvas: CanvasState, close: () => void) {
        // find the shapes as the person types, and as shapes change
        const [typed, setTyped] = createSignal("");
        this.#canvas = canvas;
        this.close = close;
        this.text = typed;
        this.found = createMemo(() => canvas.search(typed()));
        this.setText = (next) => {
            setTyped(next);
            queueMicrotask(() => this.#show(0));
        };
    }

    /** The place of the selected match, -1 without one. */
    index(): number {
        return this.found().findIndex(({ id }) => this.#canvas.selection().includes(id));
    }

    /** Show the match after or before the selected one, going round at the ends. */
    step(by: 1 | -1): void {
        // start at the first or the last without a match selected
        const from = this.index();
        this.#show(from === -1 ? Math.min(by, 0) : from + by);
    }

    /** Select a match and bring it into view. */
    #show(index: number): void {
        const shape = this.found().at(index % Math.max(this.found().length, 1));
        if (shape !== undefined) {
            this.#canvas.select([shape.id]);
            this.#canvas.show(this.#canvas.bounds(shape));
        }
    }
}

/** The search around, null outside one. */
const CanvasSearchContext = createContext<CanvasSearchState | null>(null);

/** Read the search around, refusing a caller outside one. */
export function useCanvasSearch(): CanvasSearchState {
    return present(useContext(CanvasSearchContext), "a canvas search around");
}

/** Render a bar searching the canvas once a person asks for it, by default with every part. */
export function CanvasSearch(
    properties: ElementProperties & Omit<JSX.HTMLAttributes<HTMLDivElement>, "class" | "style">,
): JSX.Element {
    // open it by its action, and select its text where it is open
    const canvas = useCanvas();
    const actions = useActions();
    const [isOpen, setOpen] = createSignal(false);
    let element: HTMLElement | undefined;
    onCleanup(
        actions.handle(searchShapes, {
            run: () => {
                setOpen(true);
                element?.querySelector("input")?.select();
            },
        }),
    );

    return (
        <Show when={isOpen()}>
            <CanvasSearchContext value={new CanvasSearchState(canvas, () => setOpen(false))}>
                {renderElement("div", "canvas-search", properties, [surface.popover, styles.bar], {
                    ref: (created: HTMLElement) => (element = created),
                    role: "search",
                    get children() {
                        return contentOr(properties, () => (
                            <>
                                <CanvasSearchInput />
                                <CanvasSearchCount />
                                <CanvasSearchPrevious />
                                <CanvasSearchNext />
                                <CanvasSearchClose />
                            </>
                        ));
                    },
                })}
            </CanvasSearchContext>
        </Show>
    );
}

/** Render the field a person types the text into: Enter goes on, with Shift back. */
export function CanvasSearchInput(properties: InputProperties): JSX.Element {
    // step through the matches and close by keys
    const search = useCanvasSearch();
    const locale = useLocale();
    const press = (event: KeyboardEvent): void => {
        // go on by Enter, back with Shift, and close by Escape
        if (event.key === "Enter" && !event.isComposing) {
            event.preventDefault();
            search.step(event.shiftKey ? -1 : 1);
        } else if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            search.close();
        }
    };

    return (
        <Input
            variant="plain"
            size="sm"
            placeholder={locale().render(searchShapes.title)}
            aria-label={locale().render(searchShapes.title)}
            {...properties}
            ref={(element: HTMLInputElement) => queueMicrotask(() => element.focus())}
            value={search.text()}
            onInput={(event: InputEvent & { readonly currentTarget: HTMLInputElement }) =>
                search.setText(event.currentTarget.value)
            }
            onKeyDown={press}
            xstyle={[styles.input, properties.xstyle]}
        />
    );
}

/** Render which match shows of how many, once the person typed a text. */
export function CanvasSearchCount(): JSX.Element {
    const search = useCanvasSearch();
    const locale = useLocale();

    return (
        <Show when={search.text().trim() !== ""}>
            <span role="status" {...style.attrs(text.xs, styles.count)}>
                {search.found().length === 0
                    ? locale().render(t.context("title")`No results`)
                    : locale().render(t`${argument("place")} of ${argument("count")}`, {
                          place: search.index() + 1,
                          count: search.found().length,
                      })}
            </span>
        </Show>
    );
}

/** Render the button showing the match before. */
export function CanvasSearchPrevious(properties: ButtonProperties): JSX.Element {
    const search = useCanvasSearch();
    const locale = useLocale();

    return (
        <Button
            variant="ghost"
            size="sm"
            isIconOnly
            disabled={search.found().length === 0}
            aria-label={locale().render(t.context("action")`Previous`)}
            onClick={() => search.step(-1)}
            {...properties}
        >
            {contentOr(properties, () => (
                <Icon icon="chevron-up" />
            ))}
        </Button>
    );
}

/** Render the button showing the match after. */
export function CanvasSearchNext(properties: ButtonProperties): JSX.Element {
    const search = useCanvasSearch();
    const locale = useLocale();

    return (
        <Button
            variant="ghost"
            size="sm"
            isIconOnly
            disabled={search.found().length === 0}
            aria-label={locale().render(t.context("action")`Next`)}
            onClick={() => search.step(1)}
            {...properties}
        >
            {contentOr(properties, () => (
                <Icon icon="chevron-down" />
            ))}
        </Button>
    );
}

/** Render the button closing the search. */
export function CanvasSearchClose(properties: ButtonProperties): JSX.Element {
    const search = useCanvasSearch();
    const locale = useLocale();

    return (
        <Button
            variant="ghost"
            size="sm"
            isIconOnly
            aria-label={locale().render(t.context("action")`Close`)}
            onClick={() => search.close()}
            {...properties}
        >
            {contentOr(properties, () => (
                <Icon icon="x" />
            ))}
        </Button>
    );
}
