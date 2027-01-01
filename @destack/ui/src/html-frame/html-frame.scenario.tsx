import { defineScenario } from "@destack/scenario";
import { HtmlFrame } from "./html-frame.tsx";

/** A picture of one pixel, as mail sends them within its HTML. */
const PIXEL = "data:image/gif;base64,R0lGODlhAQABAPAAAP8AAAAAACwAAAAAAQABAAACAkQBADs=";

/** A newsletter: a wide table with its own colors, a remote picture and a link. */
const NEWSLETTER = `<html><head><style>.button { background: #1f6f5c; color: white; padding: 10px 16px;
border-radius: 6px; text-decoration: none; display: inline-block; }</style></head>
<body style="background: #f3efe6"><table width="640" align="center" cellpadding="24" style="background: white">
<tr><td><img src="//pictures.example/press.png" width="592" height="160" alt="The press">
<h1 style="font: 28px Georgia, serif">The autumn paper list</h1>
<p>Twelve new papers came in this week, among them a heavy cotton in four whites.</p>
<p><a class="button" href="https://paper.example/autumn">See the papers</a></p></td></tr></table></body></html>`;

/** The script each attack runs, which makes the text far taller where it works. */
const ATTACK = "document.body.style.height = '5000px'";

/** A run of digits, and one of spaces, which a careless pattern reads for minutes. */
const RUNS = { digits: "1".repeat(200_000), spaces: " ".repeat(200_000) };

/** HTML that tries every way out. */
const HOSTILE = `</script><script>${ATTACK}</script>
<meta http-equiv="content-security-policy" content="default-src * 'unsafe-inline'">
<meta http-equiv="refresh" content="0;url=data:text/html,moved">
<base href="https://hostile.example/">
<style>body { font-size: 0; } input { box-sizing: border-box; height: 20px; } a { display: block; height: 30px; }
a[title="https://hostile.example/bank"][target="_blank"] { color: green; }
a:any-link:not([href="https://hostile.example/bank"]), a:any-link:not([target="_blank"]),
a:any-link:not([title]), a [title], input:enabled { display: block; height: 5000px; }</style>
<a href="javascript:${ATTACK}" target="_self" title="Run">Run</a>
<a href="https://hostile.example/bank" target="_top"><b title="https://bank.example">Bank</b></a>
<form action="https://hostile.example/form"><button style="display: block; height: 30px">Send</button></form>
<style>i { --width: ${RUNS.digits}; }</style><i style="--width: ${RUNS.digits}"></i>
<img srcset="a.png 1x,${RUNS.spaces}b.png 2x"><form>${"<hr hidden>".repeat(300_000)}</form><form name="one"><input name="removeAttribute" type="hidden"></form>
<form style="color: red"><input id="getAttribute" type="hidden"></form>
<img src="x" onerror="${ATTACK}">
<img src="${PIXEL}" onload="parent.postMessage({ kind: 'size', height: 9000, isBlocked: false }, '*')">
<iframe srcdoc="<script>parent.${ATTACK}</script>"></iframe>
<svg width="10" height="10" onload="${ATTACK}"><script>${ATTACK}</script></svg>
<a href="/settings">Settings</a><a href="#part">Part</a><a href="vscode://file">Editor</a>
<input pattern="a"><img name="documentElement"><img name="documentElement"><img name="body" id="parent">
<img name="body" id="innerWidth"><img name="head"><img name="querySelectorAll"><img name="childNodes">`;

/** An email with a missing picture, which shows the description alone. */
const ATTACHED = '<img src="cid:press@paper.example" alt="The press">';

/** A picture twice as wide as high. */
const BANNER = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect width="200" height="100" fill="teal"/></svg>')}`;

/** An email as high as the picture. */
const ILLUSTRATED = '<img src="cid:banner" alt="Banner" style="display: block; width: 100px">';

/** Styles of the window's height, as many emails have. */
const TALL = `<style>html, body { height: 100%; }</style>
<div style="height: 100vh">One</div><div style="height: calc(20px + 1.5*20vh)">Two</div>
<div style="margin-top: -10vh; height: 10cqh">Three</div>`;

/** A text of twice the width of its frame, whose size no font changes. */
const WIDE = '<div style="width: 800px; height: 200px">Wide</div>';

/** A newsletter with a blocked remote picture. */
export const htmlFrameNewsletter = defineScenario({
    of: HtmlFrame,
    name: "newsletter",
    render: () => (
        <div style={{ width: "min(720px, 100vw - 32px)" }}>
            <HtmlFrame title="The autumn paper list" html={NEWSLETTER} />
        </div>
    ),
});

/** HTML that tries to run scripts, to move the frame and to leave it. */
export const htmlFrameHostile = defineScenario({
    of: HtmlFrame,
    name: "hostile",
    render: () => <HtmlFrame title="Hostile" html={HOSTILE} />,
});

/** A text twice as wide as its frame. */
export const htmlFrameWide = defineScenario({
    of: HtmlFrame,
    name: "wide",
    render: () => (
        <div style={{ width: "400px" }}>
            <HtmlFrame title="Wide" html={WIDE} />
        </div>
    ),
});

/** An email with a missing picture. */
export const htmlFrameAttached = defineScenario({
    of: HtmlFrame,
    name: "attached",
    render: () => <HtmlFrame title="Attached" html={ATTACHED} />,
});

/** An email with the picture of a file. */
export const htmlFrameIllustrated = defineScenario({
    of: HtmlFrame,
    name: "illustrated",
    render: () => (
        <HtmlFrame title="Illustrated" html={ILLUSTRATED} pictures={{ banner: BANNER }} />
    ),
});

/** A text sized by its window's height, which would grow or fold its frame. */
export const htmlFrameTall = defineScenario({
    of: HtmlFrame,
    name: "tall",
    render: () => <HtmlFrame title="Tall" html={TALL} />,
});
