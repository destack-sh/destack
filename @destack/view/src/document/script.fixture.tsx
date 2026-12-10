import type { JSX } from "@solidjs/web";
import { HydrationScript } from "./script.tsx";

/** The hydration scripts, as a document's head renders them. */
export function Head(): JSX.Element {
    return <HydrationScript />;
}

/** An email form whose submit reports itself. */
export function EmailForm(properties: { readonly onSubmit: () => void }): JSX.Element {
    return (
        <form
            onSubmit={(event) => {
                // report the submit instead of posting the form
                event.preventDefault();
                properties.onSubmit();
            }}
        >
            <input name="email" />
            <button type="submit">Continue</button>
        </form>
    );
}
