import type { IconDrawing } from "@destack/icon";
import circleHalf from "@destack/icon/phosphor/circle-half";
import moon from "@destack/icon/phosphor/moon";
import palette from "@destack/icon/phosphor/palette";
import sun from "@destack/icon/phosphor/sun";
import { present, schema } from "@destack/schema";
import * as style from "@destack/style";
import { DEFAULT_DISPLAY, type Theme, TYPEFACES, Typeface } from "@destack/theme";
import { THEMES } from "@destack/theme/declare";
import { color, radius, stroke, swatch } from "@destack/theme/tokens.stylex";
import { Button } from "@destack/ui/button";
import { Icon } from "@destack/ui/icon";
import { Popover, PopoverContent, PopoverTrigger } from "@destack/ui/popover";
import { Sky } from "@destack/ui/sky";
import { ToggleGroup, ToggleGroupItem } from "@destack/ui/toggle-group";
import { createSignal, onSettled, useEnvironment } from "@destack/view";
import { typeScale } from "./type.stylex";

/** The browser storage key of the visitor's look. */
const LOOK_KEY = "destack-look";

/** The browser storage key of the look's root variables, set before the page paints. */
const VARIABLES_KEY = "destack-look-variables";

/** The appearance a visitor picks: the sky's daylight over Zurich, light or dark. */
const Appearance = schema.enum(["auto", "light", "dark"]);
/** The appearance a visitor picks. */
type Appearance = schema.Infer<typeof Appearance>;

/** The site's look: a theme in an appearance, set in a typeface. */
const Look = schema.object({
    /** The name of one of Destack's themes. */
    theme: schema.string(),
    /** The appearance. */
    appearance: Appearance,
    /** The interface typeface, or null for the theme's. */
    typeface: Typeface.nullable(),
});
/** The site's look. */
type Look = schema.Infer<typeof Look>;

/** The look before a visitor picks one: Destack's theme, following the sky, in its own type. */
const DEFAULT_LOOK: Look = { theme: "destack", appearance: "auto", typeface: null };

/** Each appearance with its icon, in the order the menu shows them. */
const APPEARANCES: readonly (readonly [appearance: Appearance, icon: IconDrawing])[] = [
    ["auto", circleHalf],
    ["light", sun],
    ["dark", moon],
];

/** The typefaces the menu offers, each under the name it shows. */
const TYPEFACE_NAMES: readonly (readonly [typeface: Typeface | null, name: string])[] = [
    [null, "theme's"],
    ["plex", "Plex"],
    ["inter", "Inter"],
    ["geist", "Geist"],
    ["atkinson", "Atkinson"],
    ["newsreader", "Newsreader"],
    ["system", "system"],
];

/** The toggle value of the theme's own typeface. */
const THEME_TYPEFACE = "theme";

/** Restore the visitor's look on the root before the page paints. */
export const LOOK_SCRIPT = `try{const r=document.documentElement,s=localStorage,l=JSON.parse(s.getItem(${JSON.stringify(LOOK_KEY)})??"{}");if(l.appearance==="light"||l.appearance==="dark"){delete r.dataset.skyScheme;r.style.colorScheme=l.appearance}const v=s.getItem(${JSON.stringify(VARIABLES_KEY)});if(v)for(const[k,x]of Object.entries(JSON.parse(v)))r.style.setProperty(k,x)}catch{}`;

/** Pick the site's look: its theme, day or night, and typeface, each previewed while pointed at. */
export function LookMenu() {
    // hold the look picked, the stored one once the page runs
    const environment = useEnvironment();
    const [look, setLook] = createSignal<Look>(DEFAULT_LOOK);
    onSettled(() => {
        const stored = environment.storage.getItem(LOOK_KEY);
        const parsed: unknown = stored === null ? DEFAULT_LOOK : JSON.parse(stored);
        setLook(Look.parse(parsed));
    });

    // paint the root in a look: its scheme, then its theme's variables
    const paint = (shown: Look) => {
        // follow the sky, starting at its scheme now
        const root = document.documentElement;
        if (shown.appearance === "auto") {
            root.dataset["skyScheme"] = "";
            root.style.colorScheme = Sky.zurich.scheme(environment.clock.now());
        }
        // hold light or dark
        else {
            delete root.dataset["skyScheme"];
            root.style.colorScheme = shown.appearance;
        }

        // set the variables
        for (const [name, value] of Object.entries(variablesOf(shown))) {
            root.style.setProperty(name, value);
        }
    };

    // preview a change while it is pointed at, then go back to the look picked
    const preview = (change: Partial<Look>) => paint({ ...look(), ...change });
    const restore = () => paint(look());

    // pick a change, and keep it for the next page
    const pick = (change: Partial<Look>) => {
        // paint the page in it
        const next = { ...look(), ...change };
        paint(next);

        // store the look and its variables
        environment.storage.setItem(LOOK_KEY, JSON.stringify(next));
        environment.storage.setItem(VARIABLES_KEY, JSON.stringify(variablesOf(next)));
        setLook(next);
    };

    return (
        <>
            {/* day or night */}
            <Popover>
                <PopoverTrigger
                    render={(attributes) => (
                        <Button
                            {...attributes}
                            variant="ghost"
                            isIconOnly
                            xstyle={styles.trigger}
                        />
                    )}
                    aria-label="Appearance"
                    title="Appearance"
                >
                    <Icon icon={iconOf(look().appearance)} xstyle={styles.icon} />
                </PopoverTrigger>
                <PopoverContent side="bottom" align="start" xstyle={styles.menu}>
                    <div {...style.attrs(styles.stack)}>
                        <span {...style.attrs(styles.label)}>appearance</span>
                        <ToggleGroup
                            variant="segmented"
                            value={look().appearance}
                            disallowEmptySelection
                            onValueChange={(value) => pick({ appearance: appearanceOf(value) })}
                            onPointerLeave={restore}
                        >
                            {APPEARANCES.map(([appearance, icon]) => (
                                <ToggleGroupItem
                                    value={appearance}
                                    xstyle={styles.segment}
                                    onPointerEnter={() => preview({ appearance })}
                                >
                                    <Icon icon={icon} />
                                    {appearance}
                                </ToggleGroupItem>
                            ))}
                        </ToggleGroup>
                    </div>
                </PopoverContent>
            </Popover>

            {/* theme and font */}
            <Popover>
                <PopoverTrigger
                    render={(attributes) => (
                        <Button
                            {...attributes}
                            variant="ghost"
                            isIconOnly
                            xstyle={styles.trigger}
                        />
                    )}
                    aria-label="Theme"
                    title="Theme"
                >
                    <Icon icon={palette} xstyle={styles.icon} />
                </PopoverTrigger>
                <PopoverContent side="bottom" align="start" xstyle={styles.menu}>
                    <div {...style.attrs(styles.stack)}>
                        {/* themes, each a swatch of its ground and accent */}
                        <span {...style.attrs(styles.label)}>theme</span>
                        <ToggleGroup
                            value={look().theme}
                            disallowEmptySelection
                            onValueChange={(theme) => pick({ theme })}
                            onPointerLeave={restore}
                            size="sm"
                            xstyle={styles.grid}
                        >
                            {THEMES.map((theme) => (
                                <ToggleGroupItem
                                    value={theme.name}
                                    xstyle={styles.option}
                                    onPointerEnter={() => preview({ theme: theme.name })}
                                >
                                    <span
                                        {...style.attributes(
                                            [styles.swatch],
                                            variablesOf({ ...look(), theme: theme.name }),
                                        )}
                                    >
                                        <span {...style.attrs(styles.accent)} />
                                    </span>
                                    {theme.name}
                                </ToggleGroupItem>
                            ))}
                        </ToggleGroup>

                        {/* typefaces, each set in itself */}
                        <span {...style.attrs(styles.label)}>font</span>
                        <ToggleGroup
                            value={look().typeface ?? THEME_TYPEFACE}
                            disallowEmptySelection
                            onValueChange={(value) => pick({ typeface: typefaceOf(value) })}
                            onPointerLeave={restore}
                            size="sm"
                            xstyle={styles.grid}
                        >
                            {TYPEFACE_NAMES.map(([typeface, name]) => (
                                <ToggleGroupItem
                                    value={typeface ?? THEME_TYPEFACE}
                                    xstyle={styles.option}
                                    onPointerEnter={() => preview({ typeface })}
                                >
                                    <span
                                        {...style.attributes(
                                            [],
                                            typeface === null
                                                ? {}
                                                : { "font-family": TYPEFACES[typeface] },
                                        )}
                                    >
                                        {name}
                                    </span>
                                </ToggleGroupItem>
                            ))}
                        </ToggleGroup>
                    </div>
                </PopoverContent>
            </Popover>
        </>
    );
}

/** Return a look's root variables, leaving the scheme to its appearance. */
function variablesOf(look: Look): Record<string, string> {
    // read the theme's variables in the look's typeface
    const variables = themeOf(look.theme).variables({
        ...DEFAULT_DISPLAY,
        typeface: look.typeface,
    });

    return Object.fromEntries(
        Object.entries(variables).filter(([name]) => name !== "color-scheme"),
    );
}

/** Return one of Destack's themes by its name. */
function themeOf(name: string): Theme {
    return present(
        THEMES.find((theme) => theme.name === name),
        `theme ${name}`,
    );
}

/** Return the icon of an appearance. */
function iconOf(appearance: Appearance): IconDrawing {
    return present(
        APPEARANCES.find(([each]) => each === appearance),
        `appearance ${appearance}`,
    )[1];
}

/** Read an appearance from a toggle's value. */
function appearanceOf(value: string): Appearance {
    return present(
        APPEARANCES.find(([each]) => each === value),
        `appearance ${value}`,
    )[0];
}

/** Read a typeface from a toggle's value, null for the theme's own. */
function typefaceOf(value: string): Typeface | null {
    return present(
        TYPEFACE_NAMES.find(([typeface]) => (typeface ?? THEME_TYPEFACE) === value),
        `typeface ${value}`,
    )[0];
}

/** The look menu styles. */
const styles = style.create({
    trigger: {
        color: color.foreground,
    },
    icon: {
        height: "20px",
        width: "20px",
    },
    menu: {
        width: "18rem",
    },
    stack: {
        display: "grid",
        gap: "0.5rem",
    },
    label: {
        color: color.mutedForeground,
        fontSize: typeScale.label,
        marginBlockStart: "0.25rem",
    },
    segment: {
        flexGrow: 1,
    },
    grid: {
        display: "grid",
        gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
    },
    option: {
        justifyContent: "flex-start",
    },
    swatch: {
        alignItems: "end",
        backgroundColor: color.background,
        borderColor: color.border,
        borderRadius: radius["2"],
        borderStyle: "solid",
        borderWidth: stroke.border,
        boxSizing: "border-box",
        display: "flex",
        flexShrink: 0,
        height: "1.125rem",
        justifyContent: "end",
        padding: "2px",
        width: "1.125rem",
    },
    accent: {
        backgroundColor: swatch.accentSolid,
        borderRadius: "999px",
        height: "0.4375rem",
        width: "0.4375rem",
    },
});
