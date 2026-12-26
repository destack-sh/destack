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
for (const element of parsed.querySelectorAll(${JSON.stringify(ACTIVE)})) {
    element.remove();
}

// open each link in a new tab, and show its address
for (const link of parsed.querySelectorAll("a, area")) {
    link.setAttribute("target", "_blank");
    link.setAttribute("rel", "noopener noreferrer");
    const address = link.getAttribute("href") ?? link.getAttribute("xlink:href");
    if (address !== null) {
        link.setAttribute("title", address);
    }
}

// hold back remote pictures, leaving those of its styles to the policy
let isHeld = false;
if (IS_HELD) {
    for (const picture of parsed.querySelectorAll("img, source, video, input, image, [background]")) {
        for (const name of ["src", "srcset", "poster", "background", "href", "xlink:href"]) {
            const address = picture.getAttribute(name);
            if (address !== null && !/^(?:data|cid):/iu.test(address.trim())) {
                picture.removeAttribute(name);
                isHeld = true;
            }
        }
    }
}

// report the height, and whether a picture was held back
let height = 0;
const measure = () => Math.ceil(document.documentElement.getBoundingClientRect().height);
const report = () => {
    // wait until the page gives the frame its width
    if (innerWidth === 0) {
        return;
    }
    height = measure();
    parent.postMessage({ kind: "size", height: Math.min(height, ${String(MAX_HEIGHT)}), isHeld }, "*");
};
addEventListener("securitypolicyviolation", ({ effectiveDirective }) => {
    if (effectiveDirective === "img-src" && !isHeld) {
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
document.head.append(...parsed.head.querySelectorAll("style"));
document.body.replaceWith(parsed.body);

// scale a wide text down to the frame
let width = 0;
const fit = () => {
    width = innerWidth;
    document.body.style.zoom = "1";
    const scale = width / document.documentElement.scrollWidth;
    document.body.style.zoom = String(Math.max(Math.min(scale, 1), ${String(MIN_SCALE)}));
};

// follow a new width, but only note what a new height makes: a text as tall as its window grows forever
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
}).observe(document.documentElement);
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
        `<meta http-equiv="content-security-policy" content="${policy}">`,
        '<meta name="referrer" content="no-referrer">',
        "<style>:root { color-scheme: light; height: auto; font: 14px/1.5 system-ui, sans-serif; ",
        "overflow-wrap: break-word; } body { margin: 0; }</style>",
        `<body><script type="module" nonce="${nonce}">`,
        `const TEXT = ${text}; const IS_HELD = ${String(isHeld)};${SCRIPT}</script>`,
    ].join("");
}
