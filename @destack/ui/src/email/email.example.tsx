import type { JSX } from "@destack/view";
import type { LetterheadOptions } from "@destack/email/letterhead";
import { Email, EmailCode, EmailLink, EmailText, EmailTitle } from "./email.tsx";

/** The platform, with an icon of one colored pixel. */
export const EXAMPLE_SENDER: LetterheadOptions = {
    title: "Example",
    icon: new URL("data:image/gif;base64,R0lGODlhAQABAIAAAMhlOwAAACwAAAAAAQABAAACAkQBADs="),
    footer: { kind: "page", url: new URL("https://example.test/") },
};

/** A space, which writes to people outside it. */
export const EXAMPLE_SPACE: LetterheadOptions = {
    title: "Weber Bikes",
    footer: { kind: "stop", url: new URL("https://example.test/stop?token=1") },
};

/** An email with a code, which greets a person. */
export function Greeting(properties: {
    /** The person's name. */
    readonly name: string;
}): JSX.Element {
    return (
        <Email subject={`Hello ${properties.name}`} preview="Your code is here.">
            <EmailTitle>{properties.name}</EmailTitle>
            <EmailText>Enter this code.</EmailText>
            <EmailCode>482915</EmailCode>
            <EmailText tone="muted">
                <EmailLink href={new URL("https://example.test/?a=1&b=2")}>
                    Continue on this device
                </EmailLink>
            </EmailText>
        </Email>
    );
}
