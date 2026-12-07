import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { Link } from "./link.tsx";

/** A link in a line of text, as an account page offers signing up instead. */
export const linkLine = defineScenario({
    of: Link,
    name: "line",
    description: t`A link in a line of text, as an account page offers signing up instead.`,
    layout: "padded",
    render: () => (
        <p>
            New here? <Link href="#sign-up">Create an account</Link>
        </p>
    ),
});
