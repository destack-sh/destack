import * as style from "@destack/style";
import type { JSX } from "@solidjs/web";
import {
    AppearanceScript,
    destackFonts,
    Font,
    HydrationScript,
    Viewport,
} from "../document/index.ts";
import { useLocale } from "../page/locale.ts";
import { IconSpriteDocument } from "../page/sprite.ts";
import { useDisplay, useTheme } from "../page/theme.ts";

/** What a view's default page shell renders: the page. */
export interface ViewDocumentProperties {
    /** The page. */
    readonly children?: JSX.Element;
}

/** Render a view's page shell in the page's theme, display and language, hydrating the page. */
export function ViewDocument(properties: ViewDocumentProperties): JSX.Element {
    // style the root by the theme in the display, in the page's language
    const theme = useTheme();
    const display = useDisplay();
    const locale = useLocale();
    const root = () => style.attributes([], theme().variables(display()));

    return (
        <html lang={locale().tag} {...root()}>
            <head>
                <meta charset="utf-8" />
                <Viewport colorScheme="light dark" />
                <AppearanceScript />
                {destackFonts.map((font) => (
                    <Font font={font} />
                ))}
                <HydrationScript />
            </head>
            <body>
                {/* Page */}
                {properties.children}

                {/* Sprite, after the page so the page's hydration claims only the nodes before it */}
                <svg {...IconSpriteDocument.ATTRIBUTES} />
            </body>
        </html>
    );
}
