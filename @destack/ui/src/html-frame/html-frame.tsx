import { t } from "@destack/locale";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color, radius, space } from "@destack/theme/tokens.stylex";
import {
    createEffect,
    createMemo,
    createSignal,
    type JSX,
    onSettled,
    Show,
    useEnvironment,
    useLocale,
} from "@destack/view";
import { Button } from "../button/index.ts";
import { type HtmlPictures, HtmlReport, writeDocument } from "./document.ts";

/** The random bytes of a nonce, the 128 bits CSP asks for. */
const NONCE_BYTES = 16;

/** The styles of a frame and its notice. */
const styles = style.create({
    // stand on white in the dark theme, as foreign HTML sets its own dark text
    sheet: {
        overflow: "clip",
        borderRadius: radius[2],
        backgroundColor: "light-dark(transparent, white)",
    },
    frame: {
        display: "block",
        inlineSize: "100%",
        borderWidth: 0,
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
    /** The pictures of the email's files, none by default. */
    readonly pictures?: HtmlPictures;
    /** The accessible name of the frame, such as an email's subject. */
    readonly title: string;
}): JSX.Element {
    // block the remote pictures of each text until asked
    const { random } = useEnvironment();
    const locale = useLocale();
    const [asked, setAsked] = createSignal<string>();
    const isBlocked = () => asked() !== properties.html;
    const source = createMemo(() =>
        writeDocument(properties.html, isBlocked(), random.bytes(NONCE_BYTES).toHex()),
    );

    // take the reports of this frame alone
    const [report, setReport] = createSignal({ height: 0, isBlocked: false });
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

    // send the pictures, and all of the pictures again to a new document
    const send = (pictures: HtmlPictures) => frame?.contentWindow?.postMessage(pictures, "*");
    createEffect(() => properties.pictures ?? {}, send);

    return (
        <div data-slot="html-frame">
            {/* Notice of blocked pictures */}
            <Show when={isBlocked() && report().isBlocked}>
                <div {...style.attrs([text.sm, styles.notice])}>
                    <Button variant="outline" size="sm" onClick={() => setAsked(properties.html)}>
                        {locale().render(t.context("action")`Show pictures`)}
                    </Button>
                </div>
            </Show>

            {/* Text on an origin of its own */}
            <div {...style.attrs(styles.sheet)}>
                <iframe
                    ref={(element: HTMLIFrameElement) => (frame = element)}
                    title={properties.title}
                    srcdoc={source()}
                    onLoad={() => send(properties.pictures ?? {})}
                    sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
                    {...style.attrs([styles.frame, styles.height(report().height)])}
                />
            </div>
        </div>
    );
}
