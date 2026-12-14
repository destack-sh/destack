import { KeyPress, type Stroke, t } from "@destack/locale";
import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { color, stroke, swatch } from "@destack/theme/tokens.stylex";
import { createSignal, type JSX, Show, useActions, useLocale } from "@destack/view";
import { Button, type ButtonProperties } from "../button/index.ts";
import { KbdShortcut } from "../kbd/index.ts";
import type { ValueInputProperties } from "./value-field.tsx";

/** The most strokes a recorder takes: two, as in `g m`. */
const MOST_STROKES = 2;

/** The styles of a shortcut's recorder. */
const styles = style.create({
    // show the keys bare, and frame them in the accent while recording
    recorder: {
        boxShadow: {
            default: null,
            ":is([aria-pressed=true])": {
                default: `inset 0 0 0 ${stroke.border} ${swatch.accentMark}`,
                [media.forcedColors]: `inset 0 0 0 ${stroke.border} Highlight`,
            },
        },
    },
    placeholder: {
        color: color.mutedForeground,
    },
});

/** Render a framed shortcut input. */
export function ShortcutInput(properties: ValueInputProperties): JSX.Element {
    const locale = useLocale();

    return (
        <ShortcutRecorder
            value={typeof properties.value === "string" ? properties.value : null}
            onValueChange={properties.onValueChange}
            isRemovable={properties.required !== true}
            placeholder={locale().render(t.context("label")`Record shortcut`)}
            variant="outline"
            size="sm"
            aria-label={properties["aria-label"]}
            aria-describedby={properties["aria-describedby"]}
            disabled={properties.disabled === true}
        />
    );
}

/** The properties of a shortcut's recorder. */
export interface ShortcutRecorderProperties {
    /** The shortcut, or null. */
    readonly value: string | null;
    /** Handle a recorded shortcut, null where the person removes it. */
    readonly onValueChange: (value: string | null) => void;
    /** Whether Backspace removes the shortcut. */
    readonly isRemovable: boolean;
    /** The placeholder text. */
    readonly placeholder: string;
    /** The look of its button: bare keys in a row, or framed in a toolbar. */
    readonly variant: "ghost" | "outline";
    /** The size of its button, as tall as the controls beside it. */
    readonly size: ButtonProperties["size"];
    /** What the recorder is called. */
    readonly "aria-label": string | undefined;
    /** The id of its description element. */
    readonly "aria-describedby"?: string | undefined;
    /** Whether it takes no input. */
    readonly disabled: boolean;
}

/** Render a shortcut's keys, and record new ones after a click. */
export function ShortcutRecorder(properties: ShortcutRecorderProperties): JSX.Element {
    // record the strokes since the click, or null while idle
    const locale = useLocale();
    const actions = useActions();
    const [strokes, setStrokes] = createSignal<readonly Stroke[] | null>(null);
    const save = (recorded: readonly Stroke[]): void => {
        properties.onValueChange(recorded.join(" "));
        setStrokes(null);
    };

    // read each press while recording
    const record = (event: KeyboardEvent): void => {
        // stop the press from reaching the page's own shortcuts
        event.preventDefault();
        event.stopPropagation();

        // read the press as a stroke
        const press = KeyPress.of(event);
        const recorded = strokes() ?? [];
        const keystroke = actions.keyboard().stroke(press);
        const isRemoving = press.key === "Backspace" || press.key === "Delete";

        // cancel on Escape
        if (press.key === "Escape") {
            setStrokes(null);
        }
        // save the strokes so far on Enter
        else if (press.key === "Enter" && recorded.length > 0) {
            save(recorded);
        }
        // remove the shortcut on Backspace before any stroke
        else if (isRemoving && recorded.length === 0 && properties.isRemovable) {
            properties.onValueChange(null);
            setStrokes(null);
        }
        // take a stroke, and save a full sequence
        else if (keystroke !== undefined) {
            const next = [...recorded, keystroke];
            if (next.length === MOST_STROKES) {
                save(next);
            } else {
                setStrokes(next);
            }
        }
    };

    return (
        <Button
            variant={properties.variant}
            size={properties.size}
            xstyle={styles.recorder}
            aria-label={properties["aria-label"]}
            aria-describedby={properties["aria-describedby"]}
            aria-pressed={strokes() === null ? "false" : "true"}
            disabled={properties.disabled}
            onClick={() => void setStrokes([])}
            onBlur={() => void setStrokes(null)}
            onKeyDown={(event) => {
                // record presses only while recording
                if (strokes() !== null) {
                    record(event);
                }
            }}
        >
            <Show
                when={strokes()}
                fallback={
                    <Show
                        when={properties.value}
                        fallback={
                            <span {...style.attrs(styles.placeholder)}>
                                {properties.placeholder}
                            </span>
                        }
                    >
                        {(keys) => <KbdShortcut keys={keys()} />}
                    </Show>
                }
            >
                {(recorded) => (
                    <Show
                        when={recorded().length > 0}
                        fallback={locale().render(t.context("label")`Press keys…`)}
                    >
                        <KbdShortcut keys={recorded().join(" ")} />…
                    </Show>
                )}
            </Show>
        </Button>
    );
}
