import { Letterhead, type LetterheadOptions } from "@destack/email/letterhead";
import type { Localization } from "@destack/locale";
import { children, type JSX } from "@destack/view/solid";
import { EmailRendering } from "./email.tsx";

/** What an email is shown with in a page. */
export interface EmailShowOptions {
    /** The letterhead around the email. */
    readonly sender: LetterheadOptions;
    /** The language the email is written in. */
    readonly localization: Localization;
}

/** Show a component's email in a page, on the letterhead of a sender. */
export function showEmail(
    component: () => JSX.Element,
    { sender, localization }: EmailShowOptions,
): JSX.Element {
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
}
