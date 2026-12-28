import type { JSX } from "@destack/view";
import { Email, EmailCode, EmailLink, type EmailSender, EmailText, EmailTitle } from "./email.tsx";

/** A sender with an icon of one colored pixel. */
export const EXAMPLE_SENDER: EmailSender = {
    title: "Example",
    icon: new URL("data:image/gif;base64,R0lGODlhAQABAIAAAMhlOwAAACwAAAAAAQABAAACAkQBADs="),
    page: new URL("https://example.test/"),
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
