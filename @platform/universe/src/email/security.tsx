import type { SecurityNotice } from "@destack/account/authentication";
import { type Message, t } from "@destack/locale";
import { Email, EmailLink, EmailText, EmailTitle } from "@destack/ui/email";
import { useLocale } from "@destack/view/locale";
import { type JSX, Show } from "@destack/view/solid";

/** The title of each change. */
const TITLES: Readonly<Record<SecurityNotice["kind"], Message>> = {
    "passkey-added": t.context("title")`Passkey added`,
    "passkey-removed": t.context("title")`Passkey removed`,
    "authenticator-added": t.context("title")`Authenticator app added`,
    "authenticator-removed": t.context("title")`Authenticator app removed`,
    "recovery-codes-renewed": t.context("title")`New recovery codes`,
    "recovery-code-used": t.context("title")`Recovery code used`,
};

/** Render the email about a change to how a person signs in. */
export function SecurityEmail(
    properties: Pick<SecurityNotice, "kind" | "title" | "link">,
): JSX.Element {
    const locale = useLocale();
    const title = () => locale().render(TITLES[properties.kind]);

    return (
        <Email subject={title()}>
            {/* Change */}
            <EmailTitle>{title()}</EmailTitle>
            <Show when={properties.title}>{(factor) => <EmailText>{factor()}</EmailText>}</Show>

            {/* Link */}
            <EmailText tone="muted">
                <EmailLink href={properties.link}>
                    {locale().render(t.context("label")`Not you?`)}
                </EmailLink>
            </EmailText>
        </Email>
    );
}
