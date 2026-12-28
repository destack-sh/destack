import {
    Letterhead,
    type LetterheadOptions,
    MAIL_FONTS,
    MAIL_PALETTE,
    type MailContent,
} from "@destack/email/letterhead";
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
    useContext,
} from "@destack/view/solid";

/** The colors of an email by day, which its styles write inline. */
const { light } = MAIL_PALETTE;

/** What an email is shown with in a page. */
export interface EmailShowOptions {
    /** Who it is from. */
    readonly sender: LetterheadOptions;
    /** The language of the person who reads it. */
    readonly localization: Localization;
}

/** One rendering of an email, which its parts read. */
class EmailRendering {
    /** What the parts write. */
    readonly format: "html" | "text";
    /** The language of the person who reads it. */
    readonly localization: Localization;
    /** The subject and the preview, once `Email` rendered. */
    #heading: Pick<MailContent, "subject" | "preview"> | undefined;

    /** Start a rendering. */
    constructor(format: "html" | "text", localization: Localization) {
        this.format = format;
        this.localization = localization;
    }

    /** The subject and the preview, refusing a component that rendered no `Email`. */
    get heading(): Pick<MailContent, "subject" | "preview"> {
        if (this.#heading === undefined) {
            throw new TypeError("the component renders no Email");
        }

        return this.#heading;
    }

    /** Set the subject and the preview, refusing an `Email` inside another. */
    setHeading(heading: Pick<MailContent, "subject" | "preview">): void {
        if (this.#heading !== undefined) {
            throw new TypeError("the component renders more than one Email");
        }
        this.#heading = heading;
    }

    /** Render a component with this rendering around it. */
    provide(component: () => JSX.Element): JSX.Element {
        return (
            <LocaleContext value={() => this.localization}>
                <RenderingContext value={this}>{component()}</RenderingContext>
            </LocaleContext>
        );
    }

    /** Write a component as HTML that no browser hydrates. */
    markup(component: () => JSX.Element): string {
        return renderToString(() => <NoHydration>{this.provide(component)}</NoHydration>);
    }

    /** Write a component as text. */
    plain(component: () => JSX.Element): string {
        return createRoot((dispose) => {
            const parts = children(() => this.provide(component)).toArray();
            dispose();

            return parts.map(textOf).join("");
        });
    }
}

/** The rendering around a part. */
const RenderingContext = createContext<EmailRendering>();

/** The properties of a part that shows a text. */
export interface EmailTextProperties {
    /** The text. */
    readonly children: JSX.Element;
}

/** Render what one email says, by its parts. */
export function Email(properties: {
    /** The subject. */
    readonly subject: string;
    /** The line a list of emails shows after the subject. */
    readonly preview?: string;
    /** The parts. */
    readonly children: JSX.Element;
}): JSX.Element {
    // tell the rendering what stands above the parts
    const { subject, preview } = properties;
    useContext(RenderingContext).setHeading({
        subject,
        ...(preview === undefined ? {} : { preview }),
    });

    return properties.children;
}

/** Write what a component's email says, in the language of the person who reads it. */
Email.write = (component: () => JSX.Element, localization: Localization): MailContent => {
    // render the parts as rows and as text
    const rows = new EmailRendering("html", localization);
    const html = rows.markup(component);
    const plain = new EmailRendering("text", localization).plain(component);

    return { ...rows.heading, html, text: plain.trim(), locale: localization.tag };
};

/** Show a component's email in a page, on the letterhead of a sender. */
Email.show = (
    component: () => JSX.Element,
    { sender, localization }: EmailShowOptions,
): JSX.Element => {
    // write the letterhead around an empty card
    const empty = { subject: "", html: "", text: "", locale: localization.tag };
    const { html } = new Letterhead(sender).wrap(empty);

    // put the parts into the card, between the header and the footer
    const rendering = new EmailRendering("html", localization);
    const parts = children(() => rendering.provide(component)).toArray();
    const fill = (page: HTMLElement) => {
        const rows = parts.filter((part) => part instanceof Node);
        page.querySelectorAll(".card > tbody")
            .item(1)
            .append(...rows);
    };

    return <div ref={fill} innerHTML={html} />;
};

/** Read a text a part wrote, empty for a part that renders nothing, refusing an element. */
function textOf(written: ResolvedElement): string {
    // write nothing for a condition that is not met
    if (written === undefined || written === null || typeof written === "boolean") {
        return "";
    }
    // refuse anything but a text
    else if (typeof written !== "string" && typeof written !== "number") {
        throw new TypeError("the text of an email is written by its parts, not by elements");
    }

    return String(written);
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

/** Render the title of the email. */
export function EmailTitle(properties: EmailTextProperties): JSX.Element {
    const { format } = useContext(RenderingContext);

    return (
        <EmailRow padding={[32, 10]}>
            {format === "text" ? (
                properties.children
            ) : (
                <h1
                    class="text title"
                    style={text(`500 34px/1.12 ${MAIL_FONTS.serif}`, light.text)}
                >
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
                            ? text(`400 15px/1.5 ${MAIL_FONTS.sans}`, light.muted)
                            : text(`400 16px/1.5 ${MAIL_FONTS.sans}`, light.text)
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
                    style={{
                        ...text(`600 52px/1 ${MAIL_FONTS.mono}`, light.text),
                        "letter-spacing": ".06em",
                    }}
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

/** Style a text in a font and a color. */
function text(font: string, color: string): Readonly<Record<string, string>> {
    return { margin: "0", font, color };
}
