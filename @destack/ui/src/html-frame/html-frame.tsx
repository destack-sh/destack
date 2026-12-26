import { t } from "@destack/locale";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color, radius, space } from "@destack/theme/tokens.stylex";
import {
    createMemo,
    createSignal,
    type JSX,
    onSettled,
    Show,
    useEnvironment,
    useLocale,
} from "@destack/view";
import { releaseFocus } from "@destack/view/primitives/focus";
import { Button } from "../button/index.ts";
import { HtmlReport, writeDocument } from "./document.ts";

/** The random bytes of a nonce, the 128 bits CSP asks for. */
const NONCE_BYTES = 16;

/** The styles of a frame and its notice. */
const styles = style.create({
    // stand on white in both themes, as foreign HTML sets its own dark text
    frame: {
        display: "block",
        inlineSize: "100%",
        borderWidth: 0,
        borderRadius: radius[2],
        backgroundColor: "white",
        colorScheme: "light",
    },
    height: (height: number) => ({ blockSize: `${String(height)}px` }),
    notice: {
        display: "flex",
        alignItems: "center",
        gap: space[2],
        paddingBlockEnd: space[2],
        color: color.mutedForeground,
    },
});

/**
 * Render HTML from strangers, such as an email's, in a frame without any access to the page.
 *
 * None of its scripts, forms or frames work, and its links open in a new tab.
 * Remote pictures load once the person asks, as they tell the sender who reads.
 */
export function HtmlFrame(properties: {
    /** The HTML as it came. */
    readonly html: string;
    /** The accessible name of the frame, such as an email's subject. */
    readonly title: string;
}): JSX.Element {
    // hold remote pictures of each text until asked
    const { random } = useEnvironment();
    const locale = useLocale();
    const [asked, setAsked] = createSignal<string>();
    const isHeld = () => asked() !== properties.html;
    const source = createMemo(() =>
        writeDocument(properties.html, isHeld(), random.bytes(NONCE_BYTES).toHex()),
    );

    // take the reports of this frame alone
    const [report, setReport] = createSignal({ height: 0, isHeld: false });
    let frame: HTMLIFrameElement | undefined;
    const receive = (event: MessageEvent) => {
        if (event.source !== null && event.source === frame?.contentWindow) {
            const parsed = HtmlReport.safeParse(event.data);
            if (parsed.data?.kind === "size") {
                setReport(parsed.data);
            }
            // take the keyboard back for the page's shortcuts
            else if (parsed.data?.kind === "release") {
                frame.blur();
            }
        }
    };
    onSettled(() => {
        window.addEventListener("message", receive);

        return () => window.removeEventListener("message", receive);
    });

    return (
        <div data-slot="html-frame">
            {/* Notice of pictures held back */}
            <Show when={isHeld() && report().isHeld}>
                <div {...style.attrs([text.sm, styles.notice])}>
                    <span>{locale().render(t`Pictures are not loaded.`)}</span>
                    <Button variant="ghost" size="sm" onClick={() => setAsked(properties.html)}>
                        {locale().render(t.context("action")`Show pictures`)}
                    </Button>
                </div>
            </Show>

            {/* Text on an origin of its own */}
            <iframe
                ref={[(element: HTMLIFrameElement) => (frame = element), releaseFocus()]}
                title={properties.title}
                srcdoc={source()}
                sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
                {...style.attrs([styles.frame, styles.height(report().height)])}
            />
        </div>
    );
}
