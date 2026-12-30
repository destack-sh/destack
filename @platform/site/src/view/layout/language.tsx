import type { IconName } from "@destack/icon";
import { t } from "@destack/locale";
import { Button } from "@destack/ui/button";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuMedia,
    DropdownMenuTrigger,
} from "@destack/ui/dropdown-menu";
import { Icon } from "@destack/ui/icon";
import { For, useEnvironment, useLocale } from "@destack/view";

/** The browser storage key of the language the visitor picked. */
const LANGUAGE_KEY = "destack-language";

/** A language of the site: its tag, its own name, its flag and the path of its pages. */
type Language = {
    /** The locale tag. */
    readonly tag: string;
    /** The name in the language itself. */
    readonly name: string;
    /** The flag. */
    readonly flag: IconName;
    /** The path its pages are below. */
    readonly path: string;
};

/** English, the language the site is written in. */
const ENGLISH: Language = { tag: "en", name: "English", flag: "flag/gb", path: "/" };

/** The languages of the site. */
export const LANGUAGES: readonly Language[] = [
    ENGLISH,
    { tag: "de", name: "Deutsch", flag: "flag/de", path: "/de/" },
    { tag: "es", name: "Español", flag: "flag/es", path: "/es/" },
    { tag: "fr", name: "Français", flag: "flag/fr", path: "/fr/" },
    { tag: "it", name: "Italiano", flag: "flag/it", path: "/it/" },
    { tag: "nl", name: "Nederlands", flag: "flag/nl", path: "/nl/" },
    { tag: "pt", name: "Português", flag: "flag/br", path: "/pt/" },
];

/** Send a visitor of the home page to the language picked, else the browser's first known one. */
export const LANGUAGE_SCRIPT = `try{if(location.pathname==="/"){const p=${JSON.stringify(Object.fromEntries(LANGUAGES.map(({ tag, path }) => [tag, path])))};const l=[localStorage.getItem(${JSON.stringify(LANGUAGE_KEY)}),...navigator.languages.map(x=>x.slice(0,2))].find(x=>x in p);if(l&&p[l]!=="/")location.replace(p[l]+location.search+location.hash)}}catch{}`;

/** Pick the site's language from a menu under the flag of the one shown. */
export function LanguagePicker() {
    // read the language shown
    const locale = useLocale();
    const environment = useEnvironment();
    const shown = () => LANGUAGES.find(({ tag }) => tag === locale().tag) ?? ENGLISH;

    // keep the language picked, and open the same page in it
    const pick = (language: Language) => {
        // keep it for the next visit
        const { navigation, storage } = environment;
        storage.local.setItem(LANGUAGE_KEY, language.tag);

        // replace the language in the page's path
        const url = new URL(navigation.currentEntry.url);
        const current = shown().path;
        const path = url.pathname.startsWith(current)
            ? url.pathname.slice(current.length)
            : url.pathname.slice(1);
        navigation.navigate(`${language.path}${path}${url.hash}`);
    };

    return (
        <DropdownMenu>
            <DropdownMenuTrigger
                render={(attributes) => (
                    <Button
                        {...attributes}
                        isIconOnly
                        variant="ghost"
                        aria-label={locale().render(t.context("label")`Language`)}
                    />
                )}
            >
                <Icon icon={shown().flag} />
            </DropdownMenuTrigger>
            <DropdownMenuContent>
                <For each={LANGUAGES}>
                    {(language) => (
                        <DropdownMenuItem lang={language.tag} onSelect={() => pick(language)}>
                            <DropdownMenuMedia>
                                <Icon icon={language.flag} />
                            </DropdownMenuMedia>
                            {language.name}
                        </DropdownMenuItem>
                    )}
                </For>
            </DropdownMenuContent>
        </DropdownMenu>
    );
}
