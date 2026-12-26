import { schema } from "@destack/schema";

/** The tallest frame in CSS pixels, some fifty screens. */
const MAX_HEIGHT = 50_000;

/** The smallest scale of a wide text, which shows a newsletter of 700px whole on a phone. */
const MIN_SCALE = 0.5;

/** The elements that load, move or script a document, removed from foreign HTML. */
const ACTIVE = [
    "script",
    "meta",
    "base",
    "link",
    "iframe",
    "frame",
    "object",
    "embed",
    "animate",
    "set",
].join(",");

/** The protocols a link may have: the web, a mailbox and a telephone. */
const PROTOCOLS = ["https:", "http:", "mailto:", "tel:"];

/** What a frame of foreign HTML tells its page. */
export const HtmlReport = schema.discriminatedUnion("kind", [
    schema.object({
        /** The text has another size, or held back a picture. */
        kind: schema.literal("size"),
        /** The height of the text in CSS pixels. */
        height: schema.number().int().min(0).max(MAX_HEIGHT),
        /** Whether the frame held back a remote picture. */
        isHeld: schema.boolean(),
    }),
    schema.object({
        /** The person clicked without selecting text, so the page takes the keyboard back. */
        kind: schema.literal("release"),
    }),
]);

/** What a frame of foreign HTML tells its page. */
export type HtmlReport = schema.Infer<typeof HtmlReport>;

/** The script of a frame: it places the text and reports its height. */
const SCRIPT = `
// parse the text apart from the document, where nothing of it loads or runs
const parsed = new DOMParser().parseFromString(TEXT, "text/html");

// read its root by the prototype, as an element's name hides the properties of its document
const root = Reflect.get(Document.prototype, "documentElement", parsed);

// put what a form holds in its place, as its fields hide the methods of the form
for (const form of root.querySelectorAll("form")) {
    const range = new Range();
    range.selectNodeContents(form);
    Reflect.apply(Element.prototype.replaceWith, form, [range.extractContents()]);
}

// remove what loads, moves or scripts a document
for (const element of root.querySelectorAll(${JSON.stringify(ACTIVE)})) {
    element.remove();
}

// take the names away, which hide the properties of the document, but not a picture map's
for (const named of root.querySelectorAll("[name]:not(map)")) {
    named.removeAttribute("name");
}

// size nothing by the window's height, which follows the text's: a hundredth of it is a pixel
const HEIGHTS =
    /(?<=[\\s:(,*/+][-+]?)(\\d+(?:\\.\\d+)?|\\.\\d+)(?:[sld]?v|cq)(?:h|b|min|max)\\b/giu;
for (const styled of root.querySelectorAll("style")) {
    styled.textContent = styled.textContent.replaceAll(HEIGHTS, "$1px");
}
for (const styled of root.querySelectorAll("[style]")) {
    styled.setAttribute("style", styled.getAttribute("style").replaceAll(HEIGHTS, "$1px"));
}

// complete the addresses that leave out their protocol, those of a picture's sizes too
const complete = (address) => address?.trim().replaceAll(/(?<=^|\\s)\\/\\//gu, "https://");

// open each link to the web, a mailbox or a telephone in a new tab, and take the others away
for (const link of root.querySelectorAll("a, area, math[href], math [href]")) {
    link.setAttribute("target", "_blank");
    link.setAttribute("rel", "noopener noreferrer");
    link.removeAttribute("title");
    for (const name of ["xlink:href", "href"]) {
        const address = URL.parse(complete(link.getAttribute(name)));
        if (address !== null && ${JSON.stringify(PROTOCOLS)}.includes(address.protocol)) {
            link.setAttribute(name, address.href);
            link.setAttribute("title", address.href);
        } else {
            link.removeAttribute(name);
        }
    }

    // show the link's address alone, not a title within it
    for (const titled of link.querySelectorAll("[title]")) {
        titled.removeAttribute("title");
    }
    for (const title of link.querySelectorAll("title")) {
        title.remove();
    }
}

// disable the fields, whose content a style could tell by the picture it loads
for (const control of root.querySelectorAll("input, textarea, select, button")) {
    control.setAttribute("disabled", "");
}

// show inline pictures, hold back remote ones, and leave out others, such as the email's own files
let isHeld = false;
for (const picture of root.querySelectorAll("img, source, video, input, image, [background]")) {
    for (const name of ["src", "srcset", "poster", "background", "href", "xlink:href"]) {
        const address = complete(picture.getAttribute(name)) ?? "data:";
        const isRemote = /^https?:/iu.test(address);
        if (isRemote ? IS_HELD : !/^data:/iu.test(address)) {
            picture.removeAttribute(name);
            isHeld ||= isRemote;
        } else if (isRemote) {
            picture.setAttribute(name, address);
        }
    }
}

// report the height, and whether a picture was held back
let height = 0;
const page = document.documentElement;
const measure = () => Math.ceil(page.getBoundingClientRect().height);
const report = () => {
    // wait until the page gives the frame its width
    if (innerWidth === 0) {
        return;
    }
    height = measure();
    parent.postMessage({ kind: "size", height: Math.min(height, ${String(MAX_HEIGHT)}), isHeld }, "*");
};
addEventListener("securitypolicyviolation", ({ effectiveDirective, blockedURI }) => {
    if (effectiveDirective === "img-src" && !isHeld && !blockedURI.startsWith("cid")) {
        isHeld = true;
        report();
    }
});

// give the keyboard back after a click, leaving it for a selection to copy
addEventListener("click", () => {
    if (getSelection().isCollapsed) {
        parent.postMessage({ kind: "release" }, "*");
    }
});

// place the styles and the text
const body = root.lastElementChild;
document.head.append(...root.querySelectorAll("head style"));
document.body.replaceWith(body);

// scale a wide text down to the frame
let width = 0;
const fit = () => {
    width = innerWidth;
    body.style.zoom = "1";
    const scale = width / page.scrollWidth;
    body.style.zoom = String(Math.max(Math.min(scale, 1), ${String(MIN_SCALE)}));
};

// follow a new width, but only note what a new height makes: a style by the window's height could grow forever
addEventListener("resize", () => {
    if (innerWidth === width) {
        height = measure();
    } else {
        fit();
        report();
    }
});
fit();
new ResizeObserver(() => {
    if (measure() !== height) {
        report();
    }
}).observe(page);
`;

/** Write the document that shows foreign HTML, its policy and script before the text. */
export function writeDocument(html: string, isHeld: boolean, nonce: string): string {
    // allow the one script, styles and pictures: remote ones only when asked for
    const policy = [
        "default-src 'none'",
        `script-src 'nonce-${nonce}'`,
        "style-src 'unsafe-inline'",
        `img-src data:${isHeld ? "" : " https:"}`,
        "base-uri 'none'",
        "form-action 'none'",
        "upgrade-insecure-requests",
    ].join("; ");

    // write the text as a string without a tag, so it ends no element of the document
    const text = JSON.stringify(html).replaceAll("<", String.raw`\u003c`);

    return [
        "<!doctype html>",
        // resolve no relative address, which would lead into the page's own site
        '<base href="about:blank">',
        `<meta http-equiv="content-security-policy" content="${policy}">`,
        '<meta name="referrer" content="no-referrer">',
        '<meta http-equiv="x-dns-prefetch-control" content="off">',
        "<style>:root { color-scheme: light; height: auto !important; font: 14px/1.5 system-ui, sans-serif; ",
        "overflow-wrap: break-word; } body { margin: 0; }</style>",
        `<body><script type="module" nonce="${nonce}">`,
        `const TEXT = ${text}; const IS_HELD = ${String(isHeld)};${SCRIPT}</script>`,
    ].join("");
}
