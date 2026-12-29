import type { SignInCode } from "@destack/account/authentication";
import { argument, t } from "@destack/locale";
import { Email, EmailCode, EmailLink, EmailText, EmailTitle } from "@destack/ui/email";
import { useLocale } from "@destack/view/locale";
import type { JSX } from "@destack/view/solid";

/** Render the email with a sign-in code, and a link that enters it. */
export function SignInEmail(properties: Pick<SignInCode, "code" | "link">): JSX.Element {
    const locale = useLocale();
    const subject = t`${argument("code")} is your code for Destack`;

    return (
        <Email
            subject={locale().render(subject, { code: properties.code })}
            preview={locale().render(t`The code works for 5 minutes.`)}
        >
            {/* Code */}
            <EmailTitle>{locale().render(t.context("title")`Sign in to Destack`)}</EmailTitle>
            <EmailCode>{properties.code}</EmailCode>

            {/* Link */}
            <EmailText tone="muted">
                <EmailLink href={properties.link}>
                    {locale().render(t`Sign in on this device`)}
                </EmailLink>
            </EmailText>

            {/* Expiry */}
            <EmailText tone="muted">{locale().render(t`The code works for 5 minutes.`)}</EmailText>
            <EmailText tone="muted">{locale().render(t`Not you? Ignore this email.`)}</EmailText>
        </Email>
    );
}
