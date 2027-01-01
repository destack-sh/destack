import { expect, test } from "@destack/test";
import { flush } from "@destack/view";
import { render } from "@destack/view/test";
import { HtmlFrame } from "./index.ts";

/** The part of a frame's policy on pictures. */
const PICTURES = /img-src [^;]*/u;

test("take only reports of the frame, in its shape and range", () => {
    // draw a text in its frame
    const { container } = render(() => <HtmlFrame title="Terms" html="<p>Terms</p>" />);
    flush();
    const frame = container.querySelector("iframe");
    const heights = [
        { source: frame?.contentWindow, data: { kind: "size", height: 120, isBlocked: false } },
        { source: window, data: { kind: "size", height: 500, isBlocked: false } },
        { source: null, data: { kind: "size", height: 500, isBlocked: false } },
        { source: frame?.contentWindow, data: { kind: "size", height: 50_001, isBlocked: false } },
        { source: frame?.contentWindow, data: { kind: "size", height: -1, isBlocked: false } },
        {
            source: frame?.contentWindow,
            data: { kind: "size", height: Number.POSITIVE_INFINITY, isBlocked: false },
        },
        { source: frame?.contentWindow, data: { kind: "size", height: "500", isBlocked: false } },
        { source: frame?.contentWindow, data: "500" },
        { source: frame?.contentWindow, data: { kind: "size", height: 200, isBlocked: false } },
    ].map(({ source, data }) => {
        window.dispatchEvent(new MessageEvent("message", { source: source ?? null, data }));
        flush();

        return frame?.style.cssText;
    });

    // follow the first and the last report alone
    expect(heights.map((each) => each?.match(/\d+px/u)?.[0])).toEqual([
        ...Array.from({ length: 8 }, () => "120px"),
        "200px",
    ]);
});

test("load remote pictures once asked, with a new nonce", () => {
    // report a blocked picture
    const { container } = render(() => (
        <HtmlFrame title="News" html={'<img src="https://pictures.example/press.png">'} />
    ));
    flush();
    const frame = container.querySelector("iframe");
    const blocked = frame?.srcdoc ?? "";
    window.dispatchEvent(
        new MessageEvent("message", {
            source: frame?.contentWindow ?? null,
            data: { kind: "size", height: 20, isBlocked: true },
        }),
    );
    flush();

    // ask for the pictures
    container.querySelector("button")?.click();
    flush();
    const shown = frame?.srcdoc ?? "";
    const nonces = [blocked, shown].map((each) => /'nonce-([0-9a-f]{32})'/u.exec(each)?.[1]);

    expect({
        pictures: [blocked, shown].map((each) => PICTURES.exec(each)?.[0]),
        nonces: new Set(nonces).size,
        button: container.querySelector("button"),
        sandbox: frame?.getAttribute("sandbox"),
    }).toEqual({
        pictures: ["img-src data:", "img-src data: https:"],
        nonces: 2,
        button: null,
        sandbox: "allow-scripts allow-popups allow-popups-to-escape-sandbox",
    });
});

test("write a text that ends no element of its document", () => {
    const { container } = render(() => (
        <HtmlFrame title="Hostile" html={"</script><script>alert(1)</script>"} />
    ));
    flush();
    const written = container.querySelector("iframe")?.srcdoc ?? "";

    expect(written.match(/<\/?script/gu)).toEqual(["<script", "</script"]);
});
