import type { Mail } from "@destack/email/transport";
import type { Localization } from "@destack/locale";
import { LocaleContext } from "@destack/view/locale";
import {
    children,
    createContext,
    createRoot,
    type JSX,
    NoHydration,
    renderToString,
    type ResolvedElement,
    Show,
    useContext,
} from "@destack/view/solid";
import { EMAIL_PALETTE, type EmailColors } from "./palette.ts";

/** The font stack of text, ending in fonts every system has. */
const SANS =
    "'IBM Plex Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

/** The font stack of titles. */
const SERIF = "Fraunces,Georgia,'Times New Roman',serif";

/** The font stack of codes. */
const MONO = "'IBM Plex Mono',ui-monospace,Menlo,Consolas,monospace";

/** Where each color of the sky stands, from the zenith to the horizon. */
const SKY_STOPS = ["0%", "55%", "84%", "100%"] as const;

/** The attributes of a table that only lays out, which mail programs read for its spacing. */
const LAYOUT = { role: "presentation", cellpadding: "0", cellspacing: "0" } as const;

/** The attribute that centers a table, as Outlook on Windows reads no style for it. */
const CENTER = { align: "center" } as const;

/** The colors of an email by day, which its styles write inline. */
const { light, dark } = EMAIL_PALETTE;

/** The rules of phones and of dark mail programs, for the classes the parts have. */
const RULES = [
    "@media (max-width:480px){",
    ".frame{padding:20px 12px 36px!important}",
    ".row{padding-left:22px!important;padding-right:22px!important}",
    ".title{font-size:29px!important}",
    ".code{font-size:44px!important}",
    "}",
    "@media (prefers-color-scheme:dark){",
    `.ground{background-color:${dark.sky[3]}!important}`,
    `.sky{background-color:${dark.sky[1]}!important;background-image:${gradient(dark)}!important}`,
    `.card{background:${dark.card}!important;border-color:${dark.line}!important}`,
    `.text{color:${dark.text}!important}`,
    `.muted{color:${dark.muted}!important}`,
    `.line{border-color:${dark.line}!important}`,
    "}",
].join("");

/** Who an email is from, which gives it its header and its footer. */
export interface EmailSender {
    /** The title. */
    readonly title: string;
    /** The public address of the icon, a picture of at least 84 pixels a side. */
    readonly icon: URL;
    /** The page of the sender. */
    readonly page: URL;
}

/** What an email is rendered for. */
export interface EmailOptions {
    /** Who it is from. */
    readonly sender: EmailSender;
    /** The language of the person who reads it. */
    readonly localization: Localization;
}

/** One rendering of an email, which its parts read. */
class EmailRendering {
    /** What the parts write. */
    readonly format: "html" | "text";
    /** Who the email is from. */
    readonly sender: EmailSender;
    /** The language of the person who reads it. */
    readonly localization: Localization;
    /** The subject, once `Email` rendered. */
    #subject: string | undefined;

    /** Start a rendering. */
    constructor(format: "html" | "text", { sender, localization }: EmailOptions) {
        this.format = format;
        this.sender = sender;
        this.localization = localization;
    }

    /** The subject, refusing a component that rendered no `Email`. */
    get subject(): string {
        if (this.#subject === undefined) {
            throw new TypeError("the component renders no Email");
        }

        return this.#subject;
    }

    /** Set the subject, refusing an `Email` inside another. */
    setSubject(subject: string): void {
        if (this.#subject !== undefined) {
            throw new TypeError("the component renders more than one Email");
        }
        this.#subject = subject;
    }

    /** Render a component with this rendering around it. */
    provide(component: () => JSX.Element): JSX.Element {
        return (
            <LocaleContext value={() => this.localization}>
                <RenderingContext value={this}>{component()}</RenderingContext>
            </LocaleContext>
        );
    }
}

/** The rendering around a part. */
const RenderingContext = createContext<EmailRendering>();

/** The properties of a part that shows a text. */
export interface EmailTextProperties {
    /** The text. */
    readonly children: JSX.Element;
}

/** Render one email: its parts on a card before the sky, between its sender's header and footer. */
export function Email(properties: {
    /** The subject. */
    readonly subject: string;
    /** The line a list of emails shows after the subject. */
    readonly preview?: string;
    /** The parts. */
    readonly children: JSX.Element;
}): JSX.Element {
    const rendering = useContext(RenderingContext);
    rendering.setSubject(properties.subject);

    return rendering.format === "text" ? (
        <>
            <EmailHeader />
            {properties.children}
            <EmailFooter />
        </>
    ) : (
        <EmailBody preview={properties.preview}>
            <EmailHeader />
            {properties.children}
            <EmailFooter />
        </EmailBody>
    );
}

/** Render a component's email for a person: its subject, its HTML and its text. */
Email.render = (
    component: () => JSX.Element,
    options: EmailOptions,
): Required<Pick<Mail, "subject" | "text" | "html">> => {
    // write the page, whose markup no browser hydrates
    const page = new EmailRendering("html", options);
    const html = renderToString(() => <NoHydration>{page.provide(component)}</NoHydration>);

    // write the text of the same parts
    const plain = new EmailRendering("text", options);
    const body = createRoot((dispose) => {
        const parts = children(() => plain.provide(component)).toArray();
        dispose();

        return parts.map(textOf).join("");
    });

    return { subject: page.subject, text: body.trim(), html: document(html, options.localization) };
};

/** Show a component's email in a page, as a mail program does. */
Email.show = (component: () => JSX.Element, options: EmailOptions): JSX.Element => (
    <>
        <style>{RULES}</style>
        {new EmailRendering("html", options).provide(component)}
    </>
);

/** Read a text a part wrote, refusing an element. */
function textOf(written: ResolvedElement): string {
    if (typeof written !== "string" && typeof written !== "number") {
        throw new TypeError("the text of an email is written by its parts, not by elements");
    }

    return String(written);
}

/** Write the document around an email's body. */
function document(body: string, { tag, direction }: Localization): string {
    return [
        `<!doctype html><html lang="${tag}" dir="${direction}"><head>`,
        '<meta charset="utf-8">',
        '<meta name="viewport" content="width=device-width">',
        '<meta name="color-scheme" content="light dark">',
        '<meta name="supported-color-schemes" content="light dark">',
        `<style>${RULES}</style></head>`,
        `<body class="ground" style="margin:0;padding:0;background-color:${light.sky[3]}">`,
        `${body}</body></html>`,
    ].join("");
}

/** Render the body of an email: the sky, and the card on it. */
function EmailBody(properties: {
    /** The line a list of emails shows after the subject. */
    readonly preview: string | undefined;
    /** The rows of the card. */
    readonly children: JSX.Element;
}): JSX.Element {
    return (
        <>
            {/* Preview */}
            <Show when={properties.preview}>
                <div style={{ display: "none", "max-height": "0", overflow: "hidden" }}>
                    {properties.preview}
                </div>
            </Show>

            {/* Sky */}
            <EmailTable
                width="100%"
                class="sky"
                color={light.sky[1]}
                style={{ "background-image": gradient(light) }}
            >
                <tr>
                    <td {...CENTER} class="frame" style={{ padding: "48px 20px 72px" }}>
                        {/* Card */}
                        <EmailTable
                            width="580"
                            class="card"
                            color={light.card}
                            style={{
                                width: "100%",
                                "max-width": "580px",
                                "text-align": "start",
                                border: `1px solid ${light.line}`,
                                "border-radius": "10px",
                                "border-collapse": "separate",
                            }}
                        >
                            {properties.children}
                        </EmailTable>
                    </td>
                </tr>
            </EmailTable>
        </>
    );
}

/** Render a table that lays out its rows, as Outlook on Windows reads no other layout. */
function EmailTable(properties: {
    /** The rows. */
    readonly children: JSX.Element;
    /** The width, in pixels or percent, that of its content when absent. */
    readonly width?: string;
    /** The class the rules of dark mail programs read. */
    readonly class?: string;
    /** The background color. */
    readonly color?: string;
    /** The further inline styles. */
    readonly style?: Readonly<Record<string, string>>;
}): JSX.Element {
    return (
        <table
            {...LAYOUT}
            {...{ width: properties.width }}
            class={properties.class}
            style={{ "background-color": properties.color, ...properties.style }}
        >
            <tbody>{properties.children}</tbody>
        </table>
    );
}

/** Render a row of the card, which a part of one's own starts from. */
export function EmailRow(
    properties: EmailTextProperties & {
        /** The room above and below, in pixels. */
        readonly padding?: readonly [top: number, bottom: number];
    },
): JSX.Element {
    const { format } = useContext(RenderingContext);
    const padding = () => properties.padding ?? [12, 12];

    return format === "text" ? (
        <>
            {properties.children}
            {"\n\n"}
        </>
    ) : (
        <tr>
            <td class="row" style={{ padding: `${padding()[0]}px 44px ${padding()[1]}px` }}>
                {properties.children}
            </td>
        </tr>
    );
}

/** Render the icon and the title of the sender. */
function EmailHeader(): JSX.Element {
    const { format, sender } = useContext(RenderingContext);

    return (
        <EmailRow padding={[36, 0]}>
            {format === "text" ? (
                sender.title
            ) : (
                <EmailTable>
                    <tr>
                        {/* Icon */}
                        <td style={{ padding: "0 10px 0 0" }}>
                            <img
                                src={sender.icon.href}
                                width="28"
                                height="28"
                                alt=""
                                style={{ display: "block", border: "0" }}
                            />
                        </td>

                        {/* Title */}
                        <td class="text" style={text(`600 15px/20px ${SANS}`, light.text)}>
                            {sender.title}
                        </td>
                    </tr>
                </EmailTable>
            )}
        </EmailRow>
    );
}

/** Render the title of the email. */
export function EmailTitle(properties: EmailTextProperties): JSX.Element {
    const { format } = useContext(RenderingContext);

    return (
        <EmailRow padding={[32, 10]}>
            {format === "text" ? (
                properties.children
            ) : (
                <h1 class="text title" style={text(`500 34px/1.12 ${SERIF}`, light.text)}>
                    {properties.children}
                </h1>
            )}
        </EmailRow>
    );
}

/** Render a paragraph, muted when it only explains. */
export function EmailText(
    properties: EmailTextProperties & {
        /** How strong it reads. */
        readonly tone?: "default" | "muted";
    },
): JSX.Element {
    const { format } = useContext(RenderingContext);
    const isMuted = () => properties.tone === "muted";

    return (
        <EmailRow padding={[0, 12]}>
            {format === "text" ? (
                properties.children
            ) : (
                <p
                    class={isMuted() ? "muted" : "text"}
                    style={
                        isMuted()
                            ? text(`400 15px/1.5 ${SANS}`, light.muted)
                            : text(`400 16px/1.5 ${SANS}`, light.text)
                    }
                >
                    {properties.children}
                </p>
            )}
        </EmailRow>
    );
}

/** Render a code to type or copy, on a line of its own. */
export function EmailCode(properties: {
    /** The code. */
    readonly children: string;
}): JSX.Element {
    const { format } = useContext(RenderingContext);

    return (
        <EmailRow padding={[18, 22]}>
            {format === "text" ? (
                properties.children
            ) : (
                <p
                    class="text code"
                    style={{ ...text(`600 52px/1 ${MONO}`, light.text), "letter-spacing": ".06em" }}
                >
                    {properties.children}
                </p>
            )}
        </EmailRow>
    );
}

/** Render a link, its address behind it in plain text. */
export function EmailLink(
    properties: EmailTextProperties & {
        /** Where it leads. */
        readonly href: URL;
    },
): JSX.Element {
    const { format } = useContext(RenderingContext);

    return format === "text" ? (
        <>
            {properties.children}
            {` (${properties.href.href})`}
        </>
    ) : (
        <a href={properties.href.href} style={{ color: "inherit", "text-decoration": "underline" }}>
            {properties.children}
        </a>
    );
}

/** Render the page of the sender, below a line. */
function EmailFooter(): JSX.Element {
    const { format, sender } = useContext(RenderingContext);

    return (
        <EmailRow padding={[24, 28]}>
            {format === "text" ? (
                `--\n${sender.page.href}`
            ) : (
                <EmailTable width="100%">
                    <tr>
                        <td
                            class="line muted"
                            style={{
                                "border-top": `1px solid ${light.line}`,
                                ...text(`400 13px/20px ${SANS}`, light.muted),
                                padding: "18px 0 0",
                            }}
                        >
                            <EmailLink href={sender.page}>{sender.page.host}</EmailLink>
                        </td>
                    </tr>
                </EmailTable>
            )}
        </EmailRow>
    );
}

/** Style a text in a font and a color. */
function text(font: string, color: string): Readonly<Record<string, string>> {
    return { margin: "0", font, color };
}

/** Draw the sky of an appearance, from the zenith to the horizon. */
function gradient({ sky }: EmailColors): string {
    const stops = sky.map((color, index) => `${color} ${SKY_STOPS[index]}`);

    return `linear-gradient(180deg,${stops.join(",")})`;
}
