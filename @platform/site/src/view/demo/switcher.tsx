import { t } from "@destack/locale";
import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { state } from "@destack/theme/state";
import { swatches } from "@destack/theme/swatch";
import { color, motion, radius, space, weight } from "@destack/theme/tokens.stylex";
import { Icon } from "@destack/ui/icon";
import {
    createEffect,
    createSignal,
    For,
    onSettled,
    Show,
    untrack,
    useEnvironment,
    useLocale,
} from "@destack/view";
import { useDemo } from "./demo";
import { CHAPTERS, type Scene, SCENES } from "./scene";

/** Draw the story as one bar: its chapters as tabs, then the scene shown between two arrows. */
export function SceneSwitcher() {
    // open the scene the page's address ends with
    const demo = useDemo();
    const locale = useLocale();
    const { navigation } = useEnvironment();
    onSettled(() => {
        const { hash } = new URL(navigation.currentEntry.url);
        const linked = SCENES.find(({ name }) => `#${name}` === hash);
        if (linked !== undefined) {
            demo().play(linked);
        }
    });

    // play a scene and link to it
    const play = (scene: Scene | undefined) => {
        if (scene !== undefined) {
            demo().play(scene);
            navigation.navigate(`#${scene.name}`, { history: "replace" });
        }
    };

    // keep the chapter of the last scene open while the reader looks around
    const [last, setLast] = createSignal(
        untrack(() => demo().scene() ?? SCENES[0]),
        { ownedWrite: true },
    );
    createEffect(
        () => demo().scene(),
        (scene) => {
            if (scene !== undefined) {
                setLast(scene);
            }
        },
    );
    const isOpen = (scenes: readonly Scene[]) => scenes.some((scene) => scene === last());

    // step to the scene before or after the last one
    const step = (by: 1 | -1) => {
        const shown = last();

        return shown === undefined ? undefined : SCENES[SCENES.indexOf(shown) + by];
    };

    return (
        <nav aria-label={locale().render(t.context("label")`Scenes`)} {...style.attrs(styles.line)}>
            {/* Chapters */}
            <div {...style.attrs(styles.chapters)}>
                <For each={CHAPTERS}>
                    {({ title, scenes }) => (
                        <button
                            type="button"
                            aria-current={isOpen(scenes) ? "true" : undefined}
                            onClick={() => play(scenes[0])}
                            {...style.attrs(
                                state.focus,
                                styles.chapter,
                                isOpen(scenes) && styles.open,
                            )}
                        >
                            {locale().render(title)}
                        </button>
                    )}
                </For>
            </div>

            {/* Scene shown, between the ones before and after */}
            <div {...style.attrs(styles.stepper)}>
                <button
                    type="button"
                    aria-label={locale().render(t.context("action")`Previous scene`)}
                    disabled={step(-1) === undefined}
                    onClick={() => play(step(-1))}
                    {...style.attrs(state.focus, styles.step)}
                >
                    <Icon icon="chevron-left" size={18} />
                </button>
                <Show when={last()}>
                    {(scene) => (
                        <span {...style.attrs(styles.scene)}>
                            <span {...style.attrs(styles.icon(swatches[scene().hue].mark))}>
                                <Icon icon={scene().icon} size={18} />
                            </span>
                            {locale().render(scene().title)}
                        </span>
                    )}
                </Show>
                <button
                    type="button"
                    aria-label={locale().render(t.context("action")`Next scene`)}
                    disabled={step(1) === undefined}
                    onClick={() => play(step(1))}
                    {...style.attrs(state.focus, styles.step)}
                >
                    <Icon icon="chevron-right" size={18} />
                </button>
            </div>
        </nav>
    );
}

/** The styles of the switcher. */
const styles = style.create({
    // stand over the demo as one bar of its width
    line: {
        alignItems: "stretch",
        backgroundColor: color.background,
        blockSize: "2.75rem",
        borderRadius: radius[5],
        boxSizing: "border-box",
        display: "flex",
        gap: space[1],
        inlineSize: "100%",
        padding: space[1],
    },
    chapters: { display: "flex", flexGrow: 1, gap: space[1], minInlineSize: 0 },
    chapter: {
        backgroundColor: {
            default: "transparent",
            ":hover": { default: null, [media.hover]: color.muted },
        },
        borderRadius: radius[4],
        borderWidth: 0,
        color: color.foreground,
        cursor: "pointer",
        flexGrow: 1,
        fontFamily: "inherit",
        fontSize: { default: "0.9375rem", [media.maxMd]: "0.8125rem" },
        fontWeight: weight.semibold,
        paddingInline: { default: space[3], [media.maxMd]: space[1] },
        transitionDuration: motion.durationMedium,
        transitionProperty: "background-color, color",
        transitionTimingFunction: motion.easingStandard,
        whiteSpace: "nowrap",
    },
    open: { backgroundColor: color.foreground, color: color.background },
    // leave stepping to the comments on a phone
    stepper: {
        alignItems: "center",
        borderInlineStartColor: color.border,
        borderInlineStartStyle: "solid",
        borderInlineStartWidth: "1px",
        display: { default: "flex", [media.maxMd]: "none" },
        marginInlineStart: space[1],
        paddingInlineStart: space[2],
    },
    step: {
        alignItems: "center",
        backgroundColor: {
            default: "transparent",
            ":hover": { default: null, [media.hover]: color.muted },
        },
        blockSize: "100%",
        borderRadius: radius[4],
        borderWidth: 0,
        color: color.foreground,
        cursor: { default: "pointer", ":disabled": "default" },
        display: "inline-flex",
        opacity: { default: 1, ":disabled": 0.3 },
        paddingInline: space[2],
    },
    // keep one width for every title, so the arrows stay in place
    scene: {
        alignItems: "center",
        display: "inline-flex",
        fontSize: "0.9375rem",
        fontWeight: weight.medium,
        gap: space[2],
        inlineSize: "9.5rem",
        justifyContent: "center",
        whiteSpace: "nowrap",
    },
    icon: (hue: string) => ({ color: hue, display: "inline-flex" }),
});
