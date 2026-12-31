import { t } from "@destack/locale";
import { present, schema } from "@destack/schema";
import * as style from "@destack/style";
import { DEFAULT_DISPLAY, type Theme, ThemeDefinition } from "@destack/theme";
import { THEMES } from "@destack/theme/declare";
import { color } from "@destack/theme/tokens.stylex";
import { Button } from "@destack/ui/button";
import { Icon } from "@destack/ui/icon";
import { Popover, PopoverContent, PopoverTrigger } from "@destack/ui/popover";
import { ThemeInput } from "@destack/ui/value-field/theme";
import { createSignal, onSettled, useEnvironment, useLocale } from "@destack/view";

/** The browser storage key of the visitor's look. */
const LOOK_KEY = "destack-look";

/** The browser storage key of the look's root variables, set before the page paints. */
const VARIABLES_KEY = "destack-look-variables";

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

/** Open the themes from a button of the top bar. */
export function LookMenu() {
    const locale = useLocale();

    return (
        <Popover>
            <PopoverTrigger
                render={(attributes) => (
                    <Button
                        {...attributes}
                        isIconOnly
                        variant="ghost"
                        aria-label={locale().render(t.context("title")`Theme`)}
                        xstyle={styles.trigger}
                    />
                )}
            >
                <Icon icon="palette" size={20} />
            </PopoverTrigger>
            <PopoverContent align="end" width="wide">
                <LookPicker />
            </PopoverContent>
        </Popover>
    );
}

/** Pick the site's theme, each previewed while pointed at, in the scheme the sky shows. */
export function LookPicker() {
    // hold the look picked, the stored one once the page runs
    const environment = useEnvironment();
    const locale = useLocale();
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

    // read the name of a card, Destack's own for none
    const nameOf = (value: unknown): string =>
        ThemeDefinition.safeParse(value).data?.name ?? DEFAULT_LOOK.theme;

    return (
        <ThemeInput
            aria-label={locale().render(t.context("title")`Theme`)}
            type={{ kind: "json", schema: {} }}
            mixed={false}
            disabled={false}
            value={themeOf(look().theme).definition}
            onValueChange={(value) => pick({ theme: nameOf(value) })}
            onHighlightChange={(value) =>
                value === undefined ? restore() : preview({ theme: nameOf(value) })
            }
        />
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

/** Return one of Destack's themes by its name. */
function themeOf(name: string): Theme {
    return present(
        THEMES.find((theme) => theme.definition.name === name),
        `theme ${name}`,
    );
}

/** The styles of the button. */
const styles = style.create({
    trigger: { color: color.foreground },
});
