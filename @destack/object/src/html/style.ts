/** A declaration of a style. */
export interface Declaration {
    /** The property. */
    readonly name: string;
    /** The value, without the mark of importance. */
    readonly value: string;
    /** Whether the declaration wins over those without a mark. */
    readonly isImportant: boolean;
}

/** The longest declaration of a style, as long as the longest address that every browser opens. */
const DECLARATION_LENGTH = 2000;

/** The style properties that stay, which all leave an element in place. */
const PROPERTIES =
    /^(?:background(?:-(?:color|image|position|repeat|size))?|border(?:-[a-z-]+)?|box-shadow|box-sizing|clear|color|direction|display|float|font(?:-[a-z-]+)?|(?:max-|min-)?(?:height|width)|letter-spacing|line-height|list-style(?:-type)?|margin(?:-[a-z]+)?|opacity|overflow(?:-wrap)?|padding(?:-[a-z]+)?|table-layout|text-(?:align|decoration(?:-[a-z]+)?|indent|overflow|transform)|vertical-align|white-space|word-(?:break|spacing|wrap))$/u;

/** The characters of a style's value. */
const VALUE = /^[\p{L}\p{N}\s#%.,"'()+/!_-]*$/u;

/** The functions of a style's value. */
const FUNCTION = /([\w-]*)\(/gu;

/** The functions that stay. */
const FUNCTIONS: ReadonlySet<string> = new Set([
    "hsl",
    "hsla",
    "linear-gradient",
    "radial-gradient",
    "rgb",
    "rgba",
]);

/** The address of a picture in a style. */
const PICTURE = /url\(\s*(["']?)([^"')]*)\1\s*\)/giu;

/** The address of a picture of the web, as written by this package. */
const WEB_PICTURE = /url\('https:[^')]*'\)/gu;

/** A length below zero, which moves an element over another. */
const NEGATIVE = /-\s*[\d.]/u;

/** The mark of an important declaration. */
const IMPORTANT = /\s*!\s*important\s*$/iu;

/** Read the declarations of a style that leave an element in place. */
export function styleOf(style: string): readonly Declaration[] {
    // leave out what is too long
    const found: Declaration[] = [];
    const declarations = style.split(";").filter(({ length }) => length <= DECLARATION_LENGTH);
    for (const declaration of declarations) {
        // split the property from the value
        const colon = declaration.indexOf(":");
        const name = declaration.slice(0, colon).trim().toLowerCase();
        const written = declaration.slice(colon + 1).trim();
        const value = written.replace(IMPORTANT, "");

        // write the pictures of the web, and leave the others to the check of the functions
        const clean = value.replaceAll(PICTURE, (url, _quote, address: string) => {
            const picture = pictureOf(address.trim());

            return picture === undefined
                ? url
                : `url('${picture.replaceAll("'", "%27").replaceAll(")", "%29")}')`;
        });
        const rest = clean.replaceAll(WEB_PICTURE, "");
        const functions = [...rest.matchAll(FUNCTION)].map(([, each = ""]) => each.toLowerCase());

        // add one that stays as a whole
        const isKnown = colon !== -1 && value !== "" && PROPERTIES.test(name) && VALUE.test(rest);
        const isPlaced = name.startsWith("background") || !NEGATIVE.test(rest);
        if (isKnown && isPlaced && functions.every((each) => FUNCTIONS.has(each))) {
            found.push({ name, value: clean, isImportant: value !== written });
        }
    }

    return found;
}

/** Write the declarations of an element, each property once and the strongest last. */
export function writeStyle(declarations: readonly Declaration[]): string {
    const values = new Map<string, string>();
    for (const isImportant of [false, true]) {
        for (const each of declarations.filter((one) => one.isImportant === isImportant)) {
            // move a property to the end, after a changed shorthand
            values.delete(each.name);
            values.set(each.name, each.value);
        }
    }

    return [...values].map(([name, value]) => `${name}: ${value}`).join("; ");
}

/** Read the address of a picture of the web, always by HTTPS. */
export function pictureOf(address: string): string | undefined {
    // refuse other protocols
    const url = URL.parse(address.replace(/^\/\//u, "https://"));
    if (url === null || (url.protocol !== "https:" && url.protocol !== "http:")) {
        return undefined;
    }
    url.protocol = "https:";

    return url.href;
}
