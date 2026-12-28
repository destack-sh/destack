import { SOURCE_LOCALIZATION } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { EXAMPLE_SENDER, Greeting } from "./email.example.tsx";
import { Email } from "./email.tsx";

/** An email with a title, a text, a code and a link. */
export const emailGreeting = defineScenario({
    of: Email,
    name: "greeting",
    render: () =>
        Email.show(() => <Greeting name="Welcome, Ada" />, {
            sender: EXAMPLE_SENDER,
            localization: SOURCE_LOCALIZATION,
        }),
});
