import { HostAddress } from "@destack/environment";
import { MailError } from "../error/index.ts";

/** The elements the parts write, each with the elements it takes and whether it takes text. */
const ELEMENTS: ReadonlyMap<string, { readonly takes: readonly string[]; readonly isText?: true }> =
    new Map([
        ["table", { takes: ["tbody"] }],
        ["tbody", { takes: ["tr"] }],
        ["tr", { takes: ["td"] }],
        ["td", { takes: ["table", "h1", "p", "a", "span", "img"], isText: true }],
        ["h1", { takes: ["a", "span"], isText: true }],
        ["p", { takes: ["a", "span"], isText: true }],
        ["a", { takes: ["span", "img"], isText: true }],
        ["span", { takes: ["a", "span"], isText: true }],
        ["img", { takes: [] }],
    ]);

/** The classes the rules of phones and of dark mail programs read. */
const CLASSES = new Set(["row", "title", "code", "text", "muted", "line"]);

/** The styles that lay a part out inside its own box. */
const STYLES = new Set([
    "background-color",
    "border",
    "border-bottom",
    "border-collapse",
    "border-radius",
    "border-top",
    "color",
    "display",
    "font",
    "letter-spacing",
    "margin",
    "max-width",
    "padding",
    "text-align",
    "text-decoration",
    "width",
]);

/** The value of a style: words, numbers, colors and quoted fonts, without a function. */
const STYLE_VALUE = /^[\w #%.,'/-]+$/u;

/** A negative length, which moves a part out of its box. */
const NEGATIVE = /(?:^|[ ,/])-[.\d]/u;

/** A width or height, in pixels or percent. */
const LENGTH = /^\d{1,4}%?$/u;

/** One tag, or the text up to the next one. */
const TOKEN = /<(\/?)([a-z][a-z0-9]*)((?: [a-z]+(?:="[^"<>]*")?)*)>|([^<]+)/guy;

/** One attribute of a tag. */
const ATTRIBUTE = / ([a-z]+)(?:="([^"<>]*)")?/gu;

/** Report whether an attribute has a value the parts write. */
function isAttribute(element: string, name: string, value: string): boolean {
    if (name === "class") {
        return value.split(" ").every((each) => CLASSES.has(each));
    } else if (name === "style") {
        return value === "" || value.split(";").every(isStyle);
    } else if (name === "width" || name === "height") {
        return LENGTH.test(value);
    } else if (name === "align") {
        return value === "center";
    }

    // lead and load over HTTPS, or from this computer
    if ((element === "a" && name === "href") || (element === "img" && name === "src")) {
        return isSecure(value);
    } else if (element === "img") {
        return name === "alt";
    } else if (element === "table") {
        return (
            (name === "role" && value === "presentation") ||
            ((name === "cellpadding" || name === "cellspacing") && value === "0")
        );
    } else {
        return false;
    }
}

/** Report whether a style lays a part out inside its own box. */
function isStyle(declaration: string): boolean {
    const [name = "", value = "", ...rest] = declaration.split(":");

    return (
        rest.length === 0 && STYLES.has(name) && STYLE_VALUE.test(value) && !NEGATIVE.test(value)
    );
}

/** Report whether an escaped address is an HTTPS or a loopback one, without credentials. */
function isSecure(value: string): boolean {
    // refuse text that is no address, and one with credentials
    const url = URL.parse(value.replaceAll("&amp;", "&"));
    if (url === null || url.username !== "" || url.password !== "") {
        return false;
    }

    return (
        url.protocol === "https:" ||
        (url.protocol === "http:" && HostAddress.isLoopbackName(url.hostname))
    );
}

/** The rows of an email's card. */
export const MailMarkup = {
    /** Escape a text for HTML and for quoted attributes. */
    escape(text: string): string {
        return text
            .replaceAll("&", "&amp;")
            .replaceAll("<", "&lt;")
            .replaceAll(">", "&gt;")
            .replaceAll('"', "&quot;");
    },

    /** Refuse markup that no part writes, by the first thing it finds. */
    require(markup: string): void {
        // read each tag and text in order, up to the first one no part writes
        const open: string[] = [];
        let end = 0;
        for (const [token, slash, element, attributes = "", text] of markup.matchAll(TOKEN)) {
            const parent = open.at(-1);
            const inside = parent === undefined ? undefined : ELEMENTS.get(parent);
            end += token.length;

            // take text where its element does
            if (text !== undefined || element === undefined) {
                if (inside?.isText !== true) {
                    throw MailError.of(
                        "MARKUP_INVALID",
                        "email markup is invalid: text stands outside a cell",
                    );
                }
            }
            // close the element opened last
            else if (slash === "/") {
                if (parent !== element || attributes !== "") {
                    throw MailError.of(
                        "MARKUP_INVALID",
                        `email markup is invalid: '</${element}>' closes no element`,
                    );
                }
                open.pop();
            }
            // open an element where its parent takes it, the rows of the card first
            else {
                if (!(inside?.takes ?? ["tr"]).includes(element)) {
                    throw MailError.of(
                        "MARKUP_INVALID",
                        `email markup is invalid: '<${element}>' stands in '${parent ?? "card"}'`,
                    );
                }
                requireAttributes(element, attributes);
                if (element !== "img") {
                    open.push(element);
                }
            }
        }

        // require tags up to the end
        if (end < markup.length) {
            throw MailError.of(
                "MARKUP_INVALID",
                `email markup is invalid: no part writes the tag at character ${end}`,
            );
        }

        // close every element
        const last = open.at(-1);
        if (last !== undefined) {
            throw MailError.of("MARKUP_INVALID", `email markup is invalid: '<${last}>' stays open`);
        }
    },
};

/** Refuse a tag with an attribute twice, or with one that no part writes. */
function requireAttributes(element: string, attributes: string): void {
    const seen = new Set<string>();
    for (const [, name = "", value = ""] of attributes.matchAll(ATTRIBUTE)) {
        if (seen.has(name) || !isAttribute(element, name, value)) {
            throw MailError.of(
                "MARKUP_INVALID",
                `email markup is invalid: '<${element}>' has '${name}="${value}"'`,
            );
        }
        seen.add(name);
    }
}
