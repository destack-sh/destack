import type { JSX } from "@solidjs/web";
import { createSignal } from "../solid/reactive.ts";
import { HydrationScript } from "./script.tsx";

/** The hydration scripts, as a document's head renders them. */
export function Head(): JSX.Element {
    return <HydrationScript />;
}

/** An email form whose submit reports the email it read. */
export function EmailForm(properties: { readonly onSubmit: (email: string) => void }): JSX.Element {
    const [email, setEmail] = createSignal("");

    return (
        <form
            onSubmit={(event) => {
                // report the submit instead of posting the form
                event.preventDefault();
                properties.onSubmit(email());
            }}
        >
            <input
                name="email"
                value={email()}
                onInput={(event) => setEmail(event.currentTarget.value)}
            />
            <button type="submit">Continue</button>
        </form>
    );
}
