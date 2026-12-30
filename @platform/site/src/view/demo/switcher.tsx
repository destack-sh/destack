import { t } from "@destack/locale";
import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { state } from "@destack/theme/state";
import { color, motion, space, swatch, weight } from "@destack/theme/tokens.stylex";
import { Button } from "@destack/ui/button";
import { Icon } from "@destack/ui/icon";
import { Popover, PopoverContent, PopoverTrigger } from "@destack/ui/popover";
import { ToggleGroup, ToggleGroupItem } from "@destack/ui/toggle-group";
import { createEffect, For, onSettled, useEnvironment, useLocale } from "@destack/view";
import { createMediaQuery } from "@destack/view/primitives/media";
import { LookPicker } from "../layout/look";
import { useDemo } from "./demo";
import { FIRST_SCENE, FORMS, isSameShot, type Scene, SCENES } from "./scene";

/** The windows too narrow for a second window beside, where the space itself is the phone. */
const NARROW_QUERY = "(width < 64rem)";

/** Draw what the demo shows on one line: the scenes, then the forms and the themes. */
export function SceneSwitcher() {
    // open the scene and the form the page's address ends with
    const demo = useDemo();
    const locale = useLocale();
    const { navigation } = useEnvironment();
    const play = ({ shot, words }: Scene) => {
        demo().play(shot);
        if (words !== null) {
            demo().find(locale().render(words));
        }
    };
    onSettled(() => {
        const [name, linkedForm] = new URL(navigation.currentEntry.url).hash.slice(1).split("/");
        const linked = SCENES.find((scene) => scene.name === name);
        if (linked !== undefined) {
            play(linked);
            demo().setForm(
                FORMS.find((each) => each.name === linkedForm)?.name ?? linked.form ?? "browser",
            );
        }
    });

    // find the scene shown, none once the reader looks around
    const shown = () =>
        SCENES.find(
            (scene) =>
                isSameShot(scene.shot, demo().shot()) &&
                (scene.form === null || scene.form === demo().form()),
        );
    const link = (scene: Scene | undefined) => {
        const { name, form: own } = scene ?? FIRST_SCENE;
        const suffix = demo().form() === (own ?? "browser") ? "" : `/${demo().form()}`;
        navigation.navigate(`#${name}${suffix}`, { history: "replace" });
    };

    // keep the scene shown in sight where the scenes scroll
    let scenes: HTMLElement | undefined;
    createEffect(shown, (scene) => {
        const tab = scenes?.querySelector<HTMLElement>(`[data-scene="${scene?.name ?? ""}"]`);
        if (scenes !== undefined && tab !== null && tab !== undefined) {
            scenes.scrollTo({
                left: tab.offsetLeft - (scenes.clientWidth - tab.offsetWidth) / 2,
                behavior: "smooth",
            });
        }
    });

    // show a narrow window's own app as the phone
    const isNarrow = createMediaQuery(NARROW_QUERY);
    const form = () => {
        const own = demo().form();

        return isNarrow() && (own === "browser" || own === "desktop") ? "phone" : own;
    };

    return (
        <div {...style.attrs(styles.line)}>
            {/* Scenes */}
            <nav
                ref={(element) => {
                    scenes = element;
                }}
                aria-label={locale().render(t.context("label")`Scenes`)}
                {...style.attrs(styles.scenes)}
            >
                <For each={SCENES}>
                    {(scene) => (
                        <button
                            type="button"
                            data-scene={scene.name}
                            aria-current={shown() === scene ? "true" : undefined}
                            onClick={() => {
                                // open the form the scene needs, and leave the one the last needed
                                const isForced = shown()?.form === demo().form();
                                demo().setForm(
                                    scene.form ?? (isForced ? "browser" : demo().form()),
                                );
                                play(scene);
                                link(scene);
                            }}
                            {...style.attrs(
                                state.focus,
                                styles.scene,
                                shown() === scene && styles.open,
                            )}
                        >
                            {locale().render(scene.title)}
                        </button>
                    )}
                </For>
            </nav>

            {/* Forms */}
            <ToggleGroup
                aria-label={locale().render(t.context("label")`Shown in`)}
                value={form()}
                disallowEmptySelection
                onValueChange={(name) => {
                    const picked = FORMS.find((each) => each.name === name);
                    if (picked !== undefined) {
                        demo().setForm(picked.name);
                        link(shown());
                    }
                }}
                xstyle={styles.forms}
            >
                <For each={FORMS}>
                    {({ name, icon, title }) => (
                        <ToggleGroupItem
                            value={name}
                            isIconOnly
                            aria-label={locale().render(title)}
                            xstyle={[
                                styles.form,
                                form() === name && styles.open,
                                (name === "browser" || name === "desktop") && styles.wide,
                            ]}
                        >
                            <Icon icon={icon} size={18} />
                        </ToggleGroupItem>
                    )}
                </For>
            </ToggleGroup>

            {/* Themes */}
            <Popover>
                <PopoverTrigger
                    render={(attributes) => (
                        <Button
                            {...attributes}
                            isIconOnly
                            variant="ghost"
                            aria-label={locale().render(t.context("title")`Theme`)}
                            xstyle={styles.form}
                        >
                            <Icon icon="palette" size={18} />
                        </Button>
                    )}
                />
                <PopoverContent align="end" width="wide">
                    <LookPicker />
                </PopoverContent>
            </Popover>
        </div>
    );
}

/** The styles of the switcher. */
const styles = style.create({
    // stand on the sky, centered under the title
    line: {
        alignItems: "center",
        blockSize: "1.75rem",
        color: color.foreground,
        display: "flex",
        gap: space[1],
        inlineSize: "100%",
        justifyContent: "center",
    },
    // scroll the scenes that do not fit
    scenes: {
        blockSize: "100%",
        display: "flex",
        flexShrink: 1,
        gap: {
            default: "clamp(0.5rem, 1.1vw, 1rem)",
            [media.maxLg]: "clamp(0.625rem, 1.6rem - 2vw, 1rem)",
        },
        minInlineSize: 0,
        overflowX: "auto",
        paddingInline: space[1],
        position: "relative",
        scrollbarWidth: "none",
    },
    scene: {
        backgroundColor: "transparent",
        borderWidth: 0,
        boxShadow: {
            default: "none",
            ":hover": { default: null, [media.hover]: `inset 0 -2px 0 ${color.mutedForeground}` },
        },
        color: "inherit",
        cursor: "pointer",
        flexShrink: 0,
        fontFamily: "inherit",
        fontSize: {
            default: "clamp(0.75rem, 1.05vw, 0.9375rem)",
            [media.maxLg]: "clamp(0.875rem, 1.03rem - 0.3vw, 0.9375rem)",
        },
        fontWeight: weight.medium,
        paddingInline: 0,
        transitionDuration: motion.durationShort,
        transitionProperty: "box-shadow",
        transitionTimingFunction: motion.easingStandard,
        whiteSpace: "nowrap",
    },
    // underline what is shown, as the title underlines its first word
    open: { boxShadow: `inset 0 -2px 0 ${swatch.accentSolid}` },
    forms: {
        backgroundColor: "transparent",
        display: "flex",
        flexShrink: 0,
        gap: space[1],
        marginInlineStart: { default: space[6], [media.maxLg]: "auto" },
        padding: 0,
    },
    form: {
        backgroundColor: "transparent",
        blockSize: "1.75rem",
        borderRadius: 0,
        color: "inherit",
        flexShrink: 0,
        inlineSize: "2rem",
    },
    wide: { display: { default: "inline-flex", [media.maxLg]: "none" } },
});
