import { expect, test } from "@destack/test";
import { MAIL_PALETTE } from "@destack/email/letterhead";
import { Color } from "@destack/style";
import { destackTheme } from "@destack/theme/declare";

test("take the colors of the theme", () => {
    const colors = (["light", "dark"] as const).map((scheme) => {
        const card = destackTheme.sample("background", scheme);
        const line = Color.parse(destackTheme.sample("border", scheme));

        return {
            card,
            text: destackTheme.sample("foreground", scheme),
            muted: destackTheme.sample("mutedForeground", scheme),
            solid: destackTheme.sample("solid", scheme),
            solidText: destackTheme.sample("label", scheme),
            line: line.composite(Color.parse(card)).toString("hex"),
        };
    });

    expect(colors).toEqual(
        [MAIL_PALETTE.light, MAIL_PALETTE.dark].map(
            ({ card, text, muted, solid, solidText, line }) => ({
                card,
                text,
                muted,
                solid,
                solidText,
                line,
            }),
        ),
    );
});
