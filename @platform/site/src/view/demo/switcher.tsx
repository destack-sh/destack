import type { IconName } from "@destack/icon";
import { t } from "@destack/locale";
import { present } from "@destack/schema";
import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { state } from "@destack/theme/state";
import { color, motion, space, swatch, weight } from "@destack/theme/tokens.stylex";
import { Button } from "@destack/ui/button";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuMedia,
    DropdownMenuRadioGroup,
    DropdownMenuRadioItem,
    DropdownMenuTrigger,
} from "@destack/ui/dropdown-menu";
import { Icon } from "@destack/ui/icon";
import { Scroll, scrollFade } from "@destack/ui/position";
import { ToggleGroup, ToggleGroupItem } from "@destack/ui/toggle-group";
import {
    createEffect,
    createSignal,
    For,
    onSettled,
    useEnvironment,
    useLocale,
} from "@destack/view";
import { createMediaQuery } from "@destack/view/primitives/media";
import { measure } from "../layout/measure.stylex";
import { useDemo } from "./demo";
import { FIRST_SCENE, type Form, FORMS, isSameShot, type Scene, SCENES } from "./scene";

/** The windows too narrow for a second window beside, where the space itself is the phone. */
export const NARROW_QUERY = "(width < 64rem)";

/** Draw what the demo shows on one line: the scenes, then the forms. */
export function SceneSwitcher() {
    // open the scene and the form the page's address ends with
    const demo = useDemo();
    const locale = useLocale();
    const { navigation } = useEnvironment();
    const play = ({ shot, tour, words }: Scene) => {
        demo().play(shot);
        demo().travel(tour);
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
                (scene.tour.length > 0
                    ? scene.tour === demo().tour()
                    : demo().tour().length === 0 && isSameShot(scene.shot, demo().shot())) &&
                (scene.form === null || scene.form === demo().form()),
        );
    const link = (scene: Scene | undefined, picked: Form) => {
        const { name, form: own } = scene ?? FIRST_SCENE;
        const suffix = picked === (own ?? "browser") ? "" : `/${picked}`;
        navigation.navigate(`#${name}${suffix}`, { history: "replace" });
    };

    // fade the sides with more scenes past them
    const [scenes, setScenes] = createSignal<HTMLElement>();
    createEffect(scenes, (element) => (element === undefined ? undefined : Scroll.follow(element)));

    // keep the scene shown in the middle where the scenes scroll
    createEffect(
        () => [scenes(), shown()] as const,
        ([element, scene]) => {
            const tab = element?.querySelector<HTMLElement>(`[data-scene="${scene?.name ?? ""}"]`);
            if (element !== undefined && tab !== null && tab !== undefined) {
                element.scrollTo({
                    left: tab.offsetLeft - (element.clientWidth - tab.offsetWidth) / 2,
                    behavior: "smooth",
                });
            }
        },
    );

    // show a narrow window's own app as the phone
    const isNarrow = createMediaQuery(NARROW_QUERY);
    const form = () => {
        const own = demo().form();

        return isNarrow() && isWide(own) ? "phone" : own;
    };
    const change = (name: string | undefined) => {
        // show the form picked, and keep it in the page's address
        const picked = FORMS.find((each) => each.name === name);
        if (picked !== undefined) {
            demo().setForm(picked.name);
            link(shown(), picked.name);
        }
    };

    return (
        <div {...style.attrs(styles.line)}>
            {/* Scenes */}
            <nav
                ref={setScenes}
                aria-label={locale().render(t.context("label")`Scenes`)}
                {...style.attrs(styles.scenes, scrollFade.sides)}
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
                                const next = scene.form ?? (isForced ? "browser" : demo().form());
                                demo().setForm(next);
                                play(scene);
                                link(scene, next);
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
                onValueChange={(name) => change(name ?? undefined)}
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
                                isWide(name) && styles.wide,
                            ]}
                        >
                            <Icon icon={icon} size={18} />
                        </ToggleGroupItem>
                    )}
                </For>
            </ToggleGroup>

            {/* Forms of a phone, under the one shown */}
            <DropdownMenu>
                <DropdownMenuTrigger
                    render={(attributes) => (
                        <Button
                            {...attributes}
                            variant="ghost"
                            aria-label={locale().render(t.context("label")`Shown in`)}
                            xstyle={styles.menu}
                        />
                    )}
                >
                    <Icon icon={iconOf(form())} size={18} />
                    <Icon icon="chevron-down" size={12} />
                </DropdownMenuTrigger>
                <DropdownMenuContent>
                    <DropdownMenuRadioGroup value={form()} onValueChange={change}>
                        <For each={FORMS.filter(({ name }) => !isWide(name))}>
                            {({ name, icon, title }) => (
                                <DropdownMenuRadioItem value={name}>
                                    <DropdownMenuMedia>
                                        <Icon icon={icon} />
                                    </DropdownMenuMedia>
                                    {locale().render(title)}
                                </DropdownMenuRadioItem>
                            )}
                        </For>
                    </DropdownMenuRadioGroup>
                </DropdownMenuContent>
            </DropdownMenu>
        </div>
    );
}

/** Read the icon of a form. */
function iconOf(form: Form): IconName {
    return present(
        FORMS.find(({ name }) => name === form),
        `form ${form}`,
    ).icon;
}

/** Report whether a form needs a window wider than a phone or a tablet. */
function isWide(form: Form): boolean {
    return form === "browser" || form === "desktop" || form === "apps";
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
        // run to the edge of a phone, and stop on a scene
        marginInlineStart: { default: 0, [media.maxMd]: `calc(-1 * ${measure.inset})` },
        minInlineSize: 0,
        overflowX: "auto",
        paddingInlineEnd: space[1],
        paddingInlineStart: { default: space[1], [media.maxMd]: measure.inset },
        position: "relative",
        scrollbarWidth: "none",
        scrollSnapType: "x proximity",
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
        scrollSnapAlign: "center",
        transitionDuration: motion.durationShort,
        transitionProperty: "box-shadow",
        transitionTimingFunction: motion.easingStandard,
        whiteSpace: "nowrap",
    },
    // underline what is shown, as the title underlines its first word
    open: { boxShadow: `inset 0 -2px 0 ${swatch.accentSolid}` },
    forms: {
        backgroundColor: "transparent",
        display: { default: "flex", [media.maxMd]: "none" },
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
    // stand in for the forms on a phone
    menu: {
        backgroundColor: "transparent",
        blockSize: "1.75rem",
        color: "inherit",
        display: { default: "none", [media.maxMd]: "inline-flex" },
        flexShrink: 0,
        gap: space[1],
        marginInlineStart: "auto",
        paddingInline: space[1],
    },
    wide: { display: { default: "inline-flex", [media.maxLg]: "none" } },
});
