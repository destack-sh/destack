import { defineScenario } from "@destack/scenario";
import { PlainText } from "./plain-text.tsx";

/** An answer with a link, above the message it quotes. */
export const plainTextReply = defineScenario({
    of: PlainText,
    name: "reply",
    render: () => (
        <PlainText
            text={[
                "Then 300, please.\nThe drawing is at https://example.org/badge.",
                "",
                "> Print run: 200 or 300?",
                "> From 300 pieces on, the price drops by a third.",
            ].join("\n")}
        />
    ),
});
