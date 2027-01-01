import type { Clock, Network } from "@destack/environment";
import { COVER_TYPES } from "@destack/object";
import { color } from "@destack/theme/tokens.stylex";

/** The longest side of a cover in pixels: a 480 pixel wide card at twice the density. */
const COVER_SIDE = 960;

/** The scale of an exported picture: two image pixels per CSS pixel. */
const EXPORT_SCALE = 2;

/** The parts of an element that still load. */
const BUSY = "[aria-busy=true]";

/** The parts of an element that failed. */
const FAILED = "[role=alert]";

/** How long a drawing waits for its parts to load, far above a page's first load. */
const LOAD_TIMEOUT = 10_000;

/** The quality a cover encodes at, the browsers' default for WebP and JPEG. */
const COVER_QUALITY = 0.8;

/** The media type of a PNG, which every clipboard takes. */
const PNG_TYPE = "image/png";

/** The size a picture draws at, in CSS pixels. */
export interface DrawingSize {
    /** The width. */
    readonly width: number;
    /** The height. */
    readonly height: number;
}

/** Change an element's copy before it draws. */
export type DrawingAdapt = (copy: HTMLElement) => void;

/** The namespace of the SVG image a picture draws. */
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

/** A color scheme a picture draws in. */
export type DrawingScheme = "light" | "dark";

/** A picture of an element, drawn as the person sees it and stored as an object's cover. */
export const Drawing = {
    /** Draw an element as an opaque WebP or JPEG image, its longest side `COVER_SIDE` pixels. */
    async capture(element: HTMLElement, scheme: DrawingScheme, network: Network): Promise<Blob> {
        // paint it with its longest side the cover's
        const { width, height } = element.getBoundingClientRect();
        const canvas = await Drawing.paint(
            element,
            scheme,
            COVER_SIDE / Math.max(width, height),
            network,
        );

        // encode it as WebP, else as JPEG on Safari
        const [webp, jpeg] = COVER_TYPES;
        const blob = await canvas.convertToBlob({ type: webp, quality: COVER_QUALITY });

        return blob.type === webp
            ? blob
            : await canvas.convertToBlob({ type: jpeg, quality: COVER_QUALITY });
    },

    /** Read a file at an address as a data address. */
    async data(address: string, network: Network): Promise<string> {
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
    },

    /** Wait for an element's parts, fonts and two frames, answering whether all came. */
    async isPainted(element: HTMLElement, clock: Clock): Promise<boolean> {
        // wait again for parts that start to load meanwhile
        do {
            if (!(await isLoaded(element, clock))) {
                return false;
            }

            // wait for two frames, which a hidden page does not paint
            await document.fonts.ready;
            if (document.visibilityState === "visible") {
                await new Promise(requestAnimationFrame);
                await new Promise(requestAnimationFrame);
            }
        } while (isBusy(element));

        return element.querySelector(FAILED) === null;
    },

    /** Draw an element as a PNG at twice its size, or at a size its adapted copy has. */
    async png(
        element: HTMLElement,
        scheme: DrawingScheme,
        network: Network,
        adapt: DrawingAdapt = keep,
        size: DrawingSize = element.getBoundingClientRect(),
    ): Promise<Blob> {
        const canvas = await Drawing.paint(element, scheme, EXPORT_SCALE, network, adapt, size);

        return await canvas.convertToBlob({ type: PNG_TYPE });
    },

    /** Draw a picture's file as a PNG, the same file where the browser cannot read the picture. */
    async convert(file: File): Promise<File> {
        // leave other files, and a PNG as it is
        if (!file.type.startsWith("image/") || file.type === PNG_TYPE) {
            return file;
        }

        // read the picture upright
        const picture = await createImageBitmap(file).catch(() => undefined);
        if (picture === undefined) {
            return file;
        }

        // draw the picture
        const canvas = new OffscreenCanvas(picture.width, picture.height);
        canvas.getContext("2d")?.drawImage(picture, 0, 0);
        picture.close();
        const drawn = await canvas.convertToBlob({ type: PNG_TYPE });

        return new File([drawn], file.name, { type: drawn.type });
    },

    /** Paint an element onto a canvas at a scale. */
    async paint(
        element: HTMLElement,
        scheme: DrawingScheme,
        scale: number,
        network: Network,
        adapt: DrawingAdapt = keep,
        size: DrawingSize = element.getBoundingClientRect(),
    ): Promise<OffscreenCanvas> {
        // refuse an element without a size
        const { width, height } = size;
        if (width === 0 || height === 0) {
            throw new TypeError("cannot capture an element without a size");
        }

        // draw the element as an SVG image, with the page's styles and its own variables
        const svg = await Drawing.svg(element, scheme, width, height, network, adapt);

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
    schemeOf(element: Element): DrawingScheme {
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
        scheme: DrawingScheme,
        width: number,
        height: number,
        network: Network,
        adapt: DrawingAdapt = keep,
    ): Promise<string> {
        // copy and adapt the element, its images as data
        const copy = element.cloneNode(true);
        if (!(copy instanceof HTMLElement)) {
            throw new TypeError("cannot capture an element: its copy is no element");
        }
        adapt(copy);
        await Promise.all(
            [...copy.querySelectorAll("img")].map(async (image) => {
                image.src = await Drawing.data(image.src, network);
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

/** Wait until nothing in an element loads, answering whether all of it came within the limit. */
async function isLoaded(element: HTMLElement, clock: Clock): Promise<boolean> {
    // look again on each change, as each part shows once it has loaded
    const isWhole = () => element.querySelector(FAILED) === null;
    const settled = Promise.withResolvers<boolean>();
    const observer = new MutationObserver(() => {
        if (!isBusy(element)) {
            settled.resolve(isWhole());
        }
    });
    observer.observe(element, { attributes: true, childList: true, subtree: true });
    const limit = clock.setTimeout(() => settled.resolve(false), LOAD_TIMEOUT);
    if (!isBusy(element)) {
        settled.resolve(isWhole());
    }

    // stop looking once settled
    try {
        return await settled.promise;
    } finally {
        observer.disconnect();
        clock.clearTimeout(limit);
    }
}

/** Report whether an element or a part of it still loads. */
function isBusy(element: HTMLElement): boolean {
    return element.matches(BUSY) || element.querySelector(BUSY) !== null;
}

/** Write the custom and inherited properties an element reads in a scheme, as a style. */
function variablesOf(element: HTMLElement, scheme: DrawingScheme): string {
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
                .map(async (each) => [each, await Drawing.data(each, network)] as const),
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

/** Leave the copy of an element as it is. */
function keep(): void {}
