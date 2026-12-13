import { Shortcut } from "@destack/locale";
import { Keybinding } from "@destack/object";
import * as style from "@destack/style";
import { surface } from "@destack/theme/surface";
import { text } from "@destack/theme/text";
import { motion, space } from "@destack/theme/tokens.stylex";
import {
    createEffect,
    For,
    type JSX,
    Show,
    STROKE_TIME,
    useActions,
    useEnvironment,
    useLocale,
} from "@destack/view";
import { KbdShortcut } from "../kbd/index.ts";

/** The styles of a hint of shortcuts. */
const styles = style.create({
    hint: {
        position: "fixed",
        insetBlockEnd: space[5],
        insetInlineEnd: space[5],
        zIndex: 3,
        display: "grid",
        gridTemplateColumns: "auto 1fr",
        alignItems: "center",
        columnGap: space[3],
        rowGap: space[2],
        paddingBlock: space[3],
        paddingInline: space[4],
        opacity: { default: 1, "@starting-style": 0 },
        transitionProperty: "opacity",
        transitionDuration: motion.durationShort,
        transitionTimingFunction: motion.easingStandard,
    },
});

/** Render what can follow the strokes typed of a longer shortcut, after Vim's which-key. */
export function ShortcutHint(): JSX.Element {
    // forget the strokes once no other follows in time
    const actions = useActions();
    const locale = useLocale();
    const { clock } = useEnvironment();
    const { typed, next: following } = actions.sequence;
    createEffect(typed, (strokes) => {
        // wait for the next stroke
        if (strokes === undefined) {
            return undefined;
        }
        const timer = clock.setTimeout(() => actions.sequence.cancel(), STROKE_TIME);

        return () => clock.clearTimeout(timer);
    });

    // list the strokes that follow, with what each runs
    const next = () => {
        const strokes = typed() ?? "";
        const count = Shortcut.strokes(strokes).length;

        return following().flatMap((binding) => {
            // take the binding's key that goes on from the strokes typed
            const action = actions.find(binding.action);
            const key = Keybinding.on(binding, actions.keyboard()).find((each) =>
                each.startsWith(`${strokes} `),
            );
            const keys = Shortcut.strokes(key ?? "")
                .slice(count)
                .join(" ");

            return action === undefined || key === undefined
                ? []
                : [{ keys, title: actions.sentence(action, null, locale(), binding.input) }];
        });
    };

    return (
        <Show when={next().length > 0}>
            <div
                role="status"
                data-slot="shortcut-hint"
                {...style.attrs(text.sm, surface.overlay, styles.hint)}
            >
                <For each={next()}>
                    {(row) => (
                        <>
                            <KbdShortcut keys={row.keys} />
                            <span>{row.title}</span>
                        </>
                    )}
                </For>
            </div>
        </Show>
    );
}
