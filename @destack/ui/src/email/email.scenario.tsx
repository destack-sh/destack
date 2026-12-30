import { SOURCE_LOCALIZATION } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { EXAMPLE_SENDER, EXAMPLE_SPACE, Greeting } from "./email.example.tsx";
import { Email } from "./email.tsx";
import { showEmail } from "./show.tsx";

/** An email with a title, a text, a code and a link. */
export const emailGreeting = defineScenario({
    of: Email,
    name: "greeting",
    render: () =>
        showEmail(() => <Greeting name="Welcome, Ada" />, {
            sender: EXAMPLE_SENDER,
            localization: SOURCE_LOCALIZATION,
        }),
});

/** An email of a space, with the link that stops its emails. */
export const emailSpace = defineScenario({
    of: Email,
    name: "space",
    render: () =>
        showEmail(() => <Greeting name="Welcome, Ada" />, {
            sender: EXAMPLE_SPACE,
            localization: SOURCE_LOCALIZATION,
        }),
});
