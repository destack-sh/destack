import { defineScenario } from "@destack/scenario";
import { HtmlFrame } from "./html-frame.tsx";

/** A picture of one pixel, as mail sends them within its HTML. */
const PIXEL = "data:image/gif;base64,R0lGODlhAQABAPAAAP8AAAAAACwAAAAAAQABAAACAkQBADs=";

/** A newsletter: a wide table with its own colors, a remote picture and a link. */
const NEWSLETTER = `<html><head><style>.button { background: #1f6f5c; color: white; padding: 10px 16px;
border-radius: 6px; text-decoration: none; display: inline-block; }</style></head>
<body style="background: #f3efe6"><table width="640" align="center" cellpadding="24" style="background: white">
<tr><td><img src="https://pictures.example/press.png" width="592" height="160" alt="The press">
<h1 style="font: 28px Georgia, serif">The autumn paper list</h1>
<p>Twelve new papers came in this week, among them a heavy cotton in four whites.</p>
<p><a class="button" href="https://paper.example/autumn">See the papers</a></p></td></tr></table></body></html>`;

/** The script each attack runs, which makes the text far taller where it works. */
const ATTACK = "document.body.style.height = '5000px'";

/** HTML that tries every way out. */
const HOSTILE = `</script><script>${ATTACK}</script>
<meta http-equiv="content-security-policy" content="default-src * 'unsafe-inline'">
<meta http-equiv="refresh" content="0;url=data:text/html,moved">
<base href="https://hostile.example/">
<style>a[title="https://hostile.example/bank"][target="_blank"] { color: green; }
a { display: block; height: 30px; } a:not([target="_blank"]), a:not([title]) { height: 5000px; }</style>
<a href="javascript:${ATTACK}" target="_self">Run</a>
<a href="https://hostile.example/bank" target="_top">https://bank.example</a>
<form action="https://hostile.example/form"><button style="display: block; height: 30px">Send</button></form>
<img src="x" onerror="${ATTACK}">
<img src="${PIXEL}" onload="parent.postMessage({ kind: 'size', height: 9000, isHeld: false }, '*')">
<iframe srcdoc="<script>parent.${ATTACK}</script>"></iframe>
<svg width="10" height="10" onload="${ATTACK}"><script>${ATTACK}</script></svg>`;

/** A newsletter that holds back its remote picture. */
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

/** A text as tall as its window and a line, which would grow its frame without end. */
export const htmlFrameTall = defineScenario({
    of: HtmlFrame,
    name: "tall",
    render: () => (
        <HtmlFrame title="Tall" html={'<div style="height: 100vh">One</div><p>Two</p>'} />
    ),
});
