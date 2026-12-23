import { argument, t } from "@destack/locale";
import * as style from "@destack/style";
import { surface } from "@destack/theme/surface";
import { text } from "@destack/theme/text";
import { color, radius, shadow, space, stroke } from "@destack/theme/tokens.stylex";
import {
    createMemo,
    createSignal,
    type JSX,
    onCleanup,
    Show,
    useActions,
    useLocale,
} from "@destack/view";
import { Button } from "../button/index.ts";
import { Icon } from "../icon/index.ts";
import { Input } from "../input/index.ts";
import { findShapes } from "./action.ts";
import { useCanvas } from "./state.ts";

/** The styles of the bar: at the top end of the canvas, clear of the canvas menu. */
const styles = style.create({
    bar: {
        position: "absolute",
        insetBlockStart: space[4],
        insetInlineEnd: space[4],
        display: "flex",
        alignItems: "center",
        gap: space[1],
        inlineSize: "20rem",
        maxInlineSize: `calc(100% - 2 * ${space[4]})`,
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

/** Render the bar that finds shapes by their text once a person asks for it. */
export function CanvasFind(): JSX.Element {
    // open it by its action, and focus it again where it is open
    const actions = useActions();
    const [isOpen, setOpen] = createSignal(false);
    let input: HTMLInputElement | undefined;
    onCleanup(
        actions.handle(findShapes, {
            run: () => {
                setOpen(true);
                input?.select();
            },
        }),
    );

    return (
        <Show when={isOpen()}>
            <FindBar onInput={(element) => (input = element)} onClose={() => setOpen(false)} />
        </Show>
    );
}

/** Render the bar: the text, which match shows of how many, the ones around it, and a close. */
function FindBar(properties: {
    /** Take the field once it is drawn. */
    readonly onInput: (element: HTMLInputElement) => void;
    /** Close the bar. */
    readonly onClose: () => void;
}): JSX.Element {
    // find the shapes as the person types, and as shapes change
    const canvas = useCanvas();
    const locale = useLocale();
    const [typed, setTyped] = createSignal("");
    const found = createMemo(() => canvas.find(typed()));
    const place = () => found().findIndex(({ id }) => canvas.selection().includes(id));

    // select a match and bring it into view, going round at the ends
    const show = (index: number): void => {
        const shape = found().at(index % Math.max(found().length, 1));
        if (shape !== undefined) {
            canvas.select([shape.id]);
            canvas.show(canvas.bounds(shape));
        }
    };
    const step = (by: 1 | -1): void => {
        // start at the first or the last without a match selected
        const from = place();
        show(from === -1 ? Math.min(by, 0) : from + by);
    };
    const keys = (event: KeyboardEvent): void => {
        // go on by Enter, back with Shift, and close by Escape
        if (event.key === "Enter" && !event.isComposing) {
            event.preventDefault();
            step(event.shiftKey ? -1 : 1);
        } else if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            properties.onClose();
        }
    };

    return (
        <div data-slot="canvas-find" role="search" {...style.attrs(surface.popover, styles.bar)}>
            {/* Text */}
            <Input
                ref={(element: HTMLInputElement) => {
                    properties.onInput(element);
                    queueMicrotask(() => element.focus());
                }}
                variant="plain"
                size="sm"
                placeholder={locale().render(findShapes.title)}
                aria-label={locale().render(findShapes.title)}
                value={typed()}
                onInput={(event: InputEvent & { readonly currentTarget: HTMLInputElement }) => {
                    setTyped(event.currentTarget.value);
                    queueMicrotask(() => show(0));
                }}
                onKeyDown={keys}
                xstyle={styles.input}
            />

            {/* Match shown, of how many */}
            <Show when={typed().trim() !== ""}>
                <span role="status" {...style.attrs(text.xs, styles.count)}>
                    {found().length === 0
                        ? locale().render(t.context("title")`No results`)
                        : locale().render(t`${argument("place")} of ${argument("count")}`, {
                              place: place() + 1,
                              count: found().length,
                          })}
                </span>
            </Show>

            {/* Match before and after */}
            <Button
                variant="ghost"
                size="sm"
                isIconOnly
                disabled={found().length === 0}
                aria-label={locale().render(t.context("action")`Previous`)}
                onClick={() => step(-1)}
            >
                <Icon icon="chevron-up" />
            </Button>
            <Button
                variant="ghost"
                size="sm"
                isIconOnly
                disabled={found().length === 0}
                aria-label={locale().render(t.context("action")`Next`)}
                onClick={() => step(1)}
            >
                <Icon icon="chevron-down" />
            </Button>

            {/* Close */}
            <Button
                variant="ghost"
                size="sm"
                isIconOnly
                aria-label={locale().render(t.context("action")`Close`)}
                onClick={() => properties.onClose()}
            >
                <Icon icon="x" />
            </Button>
        </div>
    );
}
