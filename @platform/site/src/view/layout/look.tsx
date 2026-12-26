import { present, schema } from "@destack/schema";
import * as style from "@destack/style";
import { DEFAULT_DISPLAY, type Theme } from "@destack/theme";
import { THEMES } from "@destack/theme/declare";
import { color, radius, stroke, swatch } from "@destack/theme/tokens.stylex";
import { Button } from "@destack/ui/button";
import { Icon } from "@destack/ui/icon";
import { Popover, PopoverContent, PopoverTrigger } from "@destack/ui/popover";
import { ToggleGroup, ToggleGroupItem } from "@destack/ui/toggle-group";
import { createSignal, onSettled, useEnvironment } from "@destack/view";
import { typeScale } from "./type.stylex";
import { surfaces } from "@destack/theme/surface.stylex";

/** The browser storage key of the visitor's look. */
const LOOK_KEY = "destack-look";

/** The browser storage key of the look's root variables, set before the page paints. */
const VARIABLES_KEY = "destack-look-variables";

/** The colors a theme's tile draws its border, its lines and its pill in. */
const TILE_COLORS: ReadonlySet<string> = new Set([
    color.border,
    color.foreground,
    swatch.accentSolid,
]);

/** The site's look: a theme, in the scheme the sky shows. */
const Look = schema.object({
    /** The name of one of Destack's themes. */
    theme: schema.string(),
});
/** The site's look. */
type Look = schema.Infer<typeof Look>;

/** The look before a visitor picks one: Destack's theme. */
const DEFAULT_LOOK: Look = { theme: "destack" };

/** Restore the visitor's look on the root before the page paints. */
export const LOOK_SCRIPT = `try{const r=document.documentElement,s=localStorage,v=s.getItem(${JSON.stringify(VARIABLES_KEY)});if(v)for(const[k,x]of Object.entries(JSON.parse(v)))r.style.setProperty(k,x)}catch{}`;

/** Pick the site's theme, each previewed while pointed at, in the scheme the sky shows. */
export function LookMenu() {
    // hold the look picked, the stored one once the page runs
    const environment = useEnvironment();
    const [look, setLook] = createSignal<Look>(DEFAULT_LOOK);
    onSettled(() => {
        const stored = environment.storage.local.getItem(LOOK_KEY);
        const parsed: unknown = stored === null ? DEFAULT_LOOK : JSON.parse(stored);
        setLook(Look.parse(parsed));
    });

    // paint the root in a look's theme variables
    const paint = (shown: Look) => {
        const root = document.documentElement;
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
        environment.storage.local.setItem(LOOK_KEY, JSON.stringify(next));
        environment.storage.local.setItem(VARIABLES_KEY, JSON.stringify(variablesOf(next)));
        setLook(next);
    };

    return (
        <>
            {/* theme */}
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
                    <Icon icon="palette" xstyle={styles.icon} />
                </PopoverTrigger>
                <PopoverContent side="bottom" align="start" xstyle={styles.themes}>
                    {/* themes, each a tile in its own ground, text and accent */}
                    <ToggleGroup
                        aria-label="theme"
                        value={look().theme}
                        disallowEmptySelection
                        onValueChange={(theme) => pick({ theme })}
                        onPointerLeave={restore}
                        xstyle={styles.grid}
                    >
                        {THEMES.map((theme) => (
                            <ToggleGroupItem
                                value={theme.name}
                                xstyle={styles.theme}
                                onPointerEnter={() => preview({ theme: theme.name })}
                            >
                                <span {...style.attributes([styles.tile], tileVariablesOf(theme))}>
                                    <span {...style.attrs(styles.line)} />
                                    <span {...style.attrs(styles.line, styles.short)} />
                                    <span {...style.attrs(styles.pill)} />
                                </span>
                                <span {...style.attrs(styles.name)}>{theme.name}</span>
                            </ToggleGroupItem>
                        ))}
                    </ToggleGroup>
                </PopoverContent>
            </Popover>
        </>
    );
}

/** Return a look's root variables, leaving the scheme to the sky. */
function variablesOf(look: Look): Record<string, string> {
    // read the theme's variables
    const variables = themeOf(look.theme).variables(DEFAULT_DISPLAY);

    return Object.fromEntries(
        Object.entries(variables).filter(([name]) => name !== "color-scheme"),
    );
}

/** Return the variables a theme's tile draws in. */
function tileVariablesOf(theme: Theme): Record<string, string> {
    return Object.fromEntries(
        Object.entries(theme.variables(DEFAULT_DISPLAY)).filter(([name]) =>
            TILE_COLORS.has(`var(${name})`),
        ),
    );
}

/** Return one of Destack's themes by its name. */
function themeOf(name: string): Theme {
    return present(
        THEMES.find((theme) => theme.name === name),
        `theme ${name}`,
    );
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
    themes: {
        padding: "0.75rem",
        width: "22rem",
    },
    grid: {
        display: "grid",
        gap: "0.25rem",
        gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
    },
    theme: {
        alignItems: "center",
        display: "grid",
        gap: "0.375rem",
        height: "auto",
        justifyItems: "stretch",
        paddingBlock: "0.5rem",
        paddingInline: "0.25rem",
        width: "100%",
    },
    tile: {
        backgroundColor: surfaces.ground,
        borderColor: color.border,
        borderRadius: radius["3"],
        borderStyle: "solid",
        borderWidth: stroke.border,
        boxSizing: "border-box",
        display: "grid",
        gap: "3px",
        height: "2.5rem",
        justifySelf: "center",
        padding: "0.4375rem",
        width: "3.5rem",
        alignContent: "start",
    },
    line: {
        backgroundColor: color.foreground,
        borderRadius: "999px",
        height: "3px",
        opacity: 0.8,
        width: "80%",
    },
    short: {
        opacity: 0.4,
        width: "55%",
    },
    pill: {
        backgroundColor: swatch.accentSolid,
        borderRadius: "999px",
        height: "6px",
        marginBlockStart: "3px",
        width: "45%",
    },
    name: {
        color: color.foreground,
        fontSize: typeScale.label,
        textAlign: "center",
    },
});
