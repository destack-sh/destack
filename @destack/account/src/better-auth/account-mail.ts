import { html } from "./markup.ts";

/** An email an account receives: its subject, plain text and HTML. */
export type MailContent = {
    /** The subject. */
    readonly subject: string;
    /** The plain text body. */
    readonly text: string;
    /** The HTML body. */
    readonly html: string;
};

/** The emails an account receives. */
export const AccountMail = {
    /** Compose the email with a sign-in code, and a link entering it on the page it opens. */
    signIn(otp: string, link: URL): MailContent {
        return {
            subject: `Your Destack code is ${otp}`,
            text: `Your Destack sign-in code is ${otp}.\n\nOr continue with this link:\n\n${link.href}\n\nIf you did not ask to sign in, ignore this email.`,
            html: html`<p>Your Destack sign-in code is <strong>${otp}</strong>.</p>
                <p>Or <a href="${link.href}">continue with this link</a>.</p>
                <p>If you did not ask to sign in, ignore this email.</p>`.text,
        };
    },
};
