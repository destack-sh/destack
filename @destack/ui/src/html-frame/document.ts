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

/** A clear picture of one pixel, in the place of one that is missing. */
const CLEAR = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

/** The protocols a link may have: the web, a mailbox and a telephone. */
const PROTOCOLS = ["https:", "http:", "mailto:", "tel:"];

/** What a frame of foreign HTML tells its page. */
export const HtmlReport = schema.discriminatedUnion("kind", [
    schema.object({
        /** The text has another size, or a picture was blocked. */
        kind: schema.literal("size"),
        /** The height of the text in CSS pixels. */
        height: schema.number().int().min(0).max(MAX_HEIGHT),
        /** Whether the frame blocked a remote picture. */
        isBlocked: schema.boolean(),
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

// replace a form by the content of the form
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

// read the Content-ID of a picture of the email's files
const contentOf = (address) => /^\\s*cid:(.*?)\\s*$/iu.exec(address ?? "")?.[1] ?? "";

// show inline pictures, list those of the email's files, and block remote ones until asked
const attached = new Map();
let isBlocked = false;
for (const picture of root.querySelectorAll("img, source, video, input, image, [background]")) {
    for (const name of ["src", "srcset", "poster", "background", "href", "xlink:href"]) {
        const given = picture.getAttribute(name);
        const address = complete(given) ?? "data:";
        const content = contentOf(given);
        const isRemote = /^https?:/iu.test(address);
        if (content !== "") {
            attached.set(content, [...(attached.get(content) ?? []), { picture, name }]);
        }
        if (isRemote ? IS_BLOCKED : !/^data:/iu.test(address)) {
            picture.removeAttribute(name);
            isBlocked ||= isRemote;
        } else if (picture.hasAttribute(name)) {
            picture.setAttribute(name, address);
        }
    }
}

// leave the place of a missing picture empty
for (const picture of root.querySelectorAll("img")) {
    const clear = () => {
        picture.removeAttribute("srcset");
        picture.setAttribute("src", ${JSON.stringify(CLEAR)});
    };
    picture.addEventListener("error", clear, { once: true });
    if (!picture.hasAttribute("src") && !picture.hasAttribute("srcset")) {
        clear();
    }
}

// report the height, and whether a picture was blocked
let height = 0;
const page = document.documentElement;
const measure = () => Math.ceil(page.getBoundingClientRect().height);
const report = () => {
    // wait until the page gives the frame its width
    if (innerWidth === 0) {
        return;
    }
    height = measure();
    parent.postMessage({ kind: "size", height: Math.min(height, ${String(MAX_HEIGHT)}), isBlocked }, "*");
};
addEventListener("securitypolicyviolation", ({ effectiveDirective, blockedURI }) => {
    if (effectiveDirective === "img-src" && !isBlocked && !blockedURI.startsWith("cid")) {
        isBlocked = true;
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

// show the pictures that the page sends
addEventListener("message", ({ source, data }) => {
    if (source !== parent) {
        return;
    }
    for (const [content, address] of Object.entries(data)) {
        for (const { picture, name } of attached.get(content) ?? []) {
            picture.setAttribute(name, address);
        }
        attached.delete(content);
    }
});

// fit the text again once a picture has a size
document.addEventListener("load", () => {
    fit();
    report();
}, { capture: true });
new ResizeObserver(() => {
    if (measure() !== height) {
        report();
    }
}).observe(page);
`;

/** The pictures of an email's files as `data:` addresses, by Content-ID. */
export type HtmlPictures = Readonly<Record<string, string>>;

/** Write the document that shows foreign HTML, its policy and script before the text. */
export function writeDocument(html: string, isBlocked: boolean, nonce: string): string {
    // allow the one script, styles and pictures: remote ones only when asked for
    const policy = [
        "default-src 'none'",
        `script-src 'nonce-${nonce}'`,
        "style-src 'unsafe-inline'",
        `img-src data:${isBlocked ? "" : " https:"}`,
        "base-uri 'none'",
        "form-action 'none'",
        "upgrade-insecure-requests",
    ].join("; ");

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
        `const TEXT = ${JSON.stringify(html).replaceAll("<", String.raw`\u003c`)}; `,
        `const IS_BLOCKED = ${String(isBlocked)};${SCRIPT}</script>`,
    ].join("");
}
