import type { Network } from "@destack/environment";
import { PREVIEW_TYPES } from "@destack/object";
import { color } from "@destack/theme/tokens.stylex";

/** The longest side of a preview in pixels: a 320 pixel wide card at twice the density. */
const PREVIEW_SIDE = 640;

/** The scale of an exported picture: two image pixels per CSS pixel. */
const EXPORT_SCALE = 2;

/** The quality a preview encodes at, the browsers' default for WebP and JPEG. */
const PREVIEW_QUALITY = 0.8;

/** The size a preview draws at, in CSS pixels. */
export interface PreviewSize {
    /** The width. */
    readonly width: number;
    /** The height. */
    readonly height: number;
}

/** Change an element's copy before it draws. */
export type PreviewAdapt = (copy: HTMLElement) => void;

/** The namespace of the SVG image a preview draws. */
const SVG_NAMESPACE = "http://www.w3.org/2000/svg";

/** The namespace of the element the SVG image holds. */
const XHTML_NAMESPACE = "http://www.w3.org/1999/xhtml";

/** The inherited properties an element reads from its page, which its copy needs set. */
const INHERITED = [
    "color",
    "font-family",
    "font-size",
    "font-weight",
    "font-style",
    "line-height",
    "letter-spacing",
    "color-scheme",
] as const;

/** A `url()` in a style sheet, its address in the first group. */
const STYLE_URL = /url\((["']?)([^"')]+)\1\)/gu;

/** A color scheme a preview draws in. */
export type PreviewScheme = "light" | "dark";

/** A picture of an element, drawn as the person sees it and stored as an object's preview. */
export const Preview = {
    /** Draw an element as an opaque WebP or JPEG image, its longest side `PREVIEW_SIDE` pixels. */
    async capture(element: HTMLElement, scheme: PreviewScheme, network: Network): Promise<Blob> {
        // paint it with its longest side the preview's
        const { width, height } = element.getBoundingClientRect();
        const canvas = await Preview.paint(
            element,
            scheme,
            PREVIEW_SIDE / Math.max(width, height),
            network,
        );

        // encode it as WebP, else as JPEG on Safari
        const [webp, jpeg] = PREVIEW_TYPES;
        const blob = await canvas.convertToBlob({ type: webp, quality: PREVIEW_QUALITY });

        return blob.type === webp
            ? blob
            : await canvas.convertToBlob({ type: jpeg, quality: PREVIEW_QUALITY });
    },

    /** Draw an element as a PNG at twice its size, or at a size its adapted copy has. */
    async png(
        element: HTMLElement,
        scheme: PreviewScheme,
        network: Network,
        adapt: PreviewAdapt = keep,
        size: PreviewSize = element.getBoundingClientRect(),
    ): Promise<Blob> {
        const canvas = await Preview.paint(element, scheme, EXPORT_SCALE, network, adapt, size);

        return await canvas.convertToBlob({ type: "image/png" });
    },

    /** Paint an element onto a canvas at a scale. */
    async paint(
        element: HTMLElement,
        scheme: PreviewScheme,
        scale: number,
        network: Network,
        adapt: PreviewAdapt = keep,
        size: PreviewSize = element.getBoundingClientRect(),
    ): Promise<OffscreenCanvas> {
        // refuse an element without a size
        const { width, height } = size;
        if (width === 0 || height === 0) {
            throw new TypeError("cannot capture an element without a size");
        }

        // draw the element as an SVG image, with the page's styles and its own variables
        const svg = await Preview.svg(element, scheme, width, height, network, adapt);

        // read the SVG from a data address, which leaves the canvas readable
        const image = new Image();
        image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
        await image.decode();

        // paint it onto a canvas at the scale
        const canvas = new OffscreenCanvas(Math.round(width * scale), Math.round(height * scale));
        const context = canvas.getContext("2d");
        if (context === null) {
            throw new TypeError("cannot capture an element: the canvas gives no 2d context");
        }
        context.drawImage(image, 0, 0, canvas.width, canvas.height);

        return canvas;
    },

    /** Read the scheme an element draws in, by its color-scheme, the device's for both. */
    schemeOf(element: Element): PreviewScheme {
        // read the schemes it allows, and the device's
        const schemes = getComputedStyle(element).colorScheme.split(" ");
        const isLight = schemes.includes("light");
        const isDark = schemes.includes("dark");
        const prefersDark = element.ownerDocument.defaultView?.matchMedia(
            "(prefers-color-scheme: dark)",
        ).matches;

        return isDark && (!isLight || prefersDark === true) ? "dark" : "light";
    },

    /** Write an element as an SVG document of its size, its styles and files inlined. */
    async svg(
        element: HTMLElement,
        scheme: PreviewScheme,
        width: number,
        height: number,
        network: Network,
        adapt: PreviewAdapt = keep,
    ): Promise<string> {
        // copy and adapt the element, its images as data
        const copy = element.cloneNode(true);
        if (!(copy instanceof HTMLElement)) {
            throw new TypeError("cannot capture an element: its copy is no element");
        }
        adapt(copy);
        await Promise.all(
            [...copy.querySelectorAll("img")].map(async (image) => {
                image.src = await dataOf(image.src, network);
            }),
        );
        const holder = document.createElementNS(XHTML_NAMESPACE, "div");
        holder.setAttribute(
            "style",
            `display: grid; width: ${String(width)}px; height: ${String(height)}px; background: ${color.background}; ${variablesOf(element, scheme)}`,
        );
        holder.append(copy);

        // add the drawings its icons refer to, which the page has in one sprite
        const names = [...copy.querySelectorAll("use")].flatMap((use) => {
            const name = use.getAttribute("href");

            return name?.startsWith("#") === true ? [name.slice(1)] : [];
        });
        const drawings = [...new Set(names)].flatMap(
            (name) => element.ownerDocument.getElementById(name)?.cloneNode(true) ?? [],
        );
        const sprite = document.createElementNS(SVG_NAMESPACE, "svg");
        sprite.setAttribute("style", "display: none");
        sprite.append(...drawings);
        holder.append(sprite);

        // add the page's rules, their fonts and images as data
        const style = document.createElementNS(XHTML_NAMESPACE, "style");
        style.textContent = await rulesOf(element, network);
        holder.prepend(style);

        // set them in a foreign object the size of the element
        const root = document.createElementNS(SVG_NAMESPACE, "svg");
        root.setAttribute("width", String(width));
        root.setAttribute("height", String(height));
        const foreign = document.createElementNS(SVG_NAMESPACE, "foreignObject");
        foreign.setAttribute("width", "100%");
        foreign.setAttribute("height", "100%");
        foreign.append(holder);
        root.append(foreign);

        return new XMLSerializer().serializeToString(root);
    },
};

/** Write the custom and inherited properties an element reads in a scheme, as a style. */
function variablesOf(element: HTMLElement, scheme: PreviewScheme): string {
    // set every ancestor to the scheme, in one task, so the page never paints it
    const ancestors: HTMLElement[] = [];
    for (let each = element.parentElement; each !== null; each = each.parentElement) {
        ancestors.push(each);
    }
    const previous = ancestors.map((each) => ({
        each,
        value: each.style.getPropertyValue("color-scheme"),
        priority: each.style.getPropertyPriority("color-scheme"),
    }));
    for (const each of ancestors) {
        each.style.setProperty("color-scheme", scheme, "important");
    }

    // read the properties, then put the ancestors back
    try {
        const computed = getComputedStyle(element.parentElement ?? element);
        const names = [...[...computed].filter((name) => name.startsWith("--")), ...INHERITED];

        return names.map((name) => `${name}: ${computed.getPropertyValue(name)};`).join(" ");
    } finally {
        for (const { each, value, priority } of previous) {
            each.style.setProperty("color-scheme", value, priority);
        }
    }
}

/** Read the rules of an element's page, its fonts' faces only, their addresses as data. */
async function rulesOf(element: HTMLElement, network: Network): Promise<string> {
    // NOTE #Performance: each capture copies every rule of the page, where the element reads few

    // read the families the element and its descendants draw text in
    const document = element.ownerDocument;
    const families = new Set(
        [element, ...element.querySelectorAll("*")].map((each) => familyOf(getComputedStyle(each))),
    );

    // read the rules of each sheet, faces of other families left out
    const text = [...document.styleSheets]
        .map((sheet) => {
            const base = sheet.href ?? document.baseURI;
            const rules = [...sheet.cssRules]
                .filter(
                    (rule) =>
                        !(rule instanceof CSSFontFaceRule) || families.has(familyOf(rule.style)),
                )
                .map((rule) => rule.cssText)
                .join("\n");

            // resolve their addresses against the sheet's own
            return rules.replaceAll(
                STYLE_URL,
                (_match, _quote: string, address: string) =>
                    `url("${address.startsWith("data:") ? address : new URL(address, base).href}")`,
            );
        })
        .join("\n");

    // replace each address with its data, once each
    const addresses = [...new Set([...text.matchAll(STYLE_URL)].map((match) => match[2] ?? ""))];
    const data = new Map(
        await Promise.all(
            addresses
                .filter((each) => each !== "" && !each.startsWith("data:"))
                .map(async (each) => [each, await dataOf(each, network)] as const),
        ),
    );

    return text.replaceAll(STYLE_URL, (match, _quote: string, address: string) => {
        const inlined = data.get(address);

        return inlined === undefined ? match : `url("${inlined}")`;
    });
}

/** Read the first family a style names, unquoted. */
function familyOf(style: Pick<CSSStyleDeclaration, "getPropertyValue">): string {
    const [first = ""] = style.getPropertyValue("font-family").split(",");

    return first.trim().replaceAll(/^["']|["']$/gu, "");
}

/** Read a file at an address as a data address. */
async function dataOf(address: string, network: Network): Promise<string> {
    // fetch the file, refusing one the page cannot read
    const response = await network.fetch(new Request(address));
    if (!response.ok) {
        throw new TypeError(
            `cannot capture '${address}': it answered '${String(response.status)}'`,
        );
    }
    const blob = await response.blob();

    // write its bytes as base64
    const bytes = new Uint8Array(await blob.arrayBuffer());

    return `data:${blob.type};base64,${bytes.toBase64()}`;
}

/** Leave the copy of an element as it is. */
function keep(): void {}
