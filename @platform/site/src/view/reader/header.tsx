import { color } from "@destack/theme/tokens.stylex";
import * as style from "@destack/style";
import { type JSX, Show } from "@destack/view";
import { typography } from "../layout/type";

/** Render a page title, its optional description, and any metadata below it. */
export function PageHeader(properties: {
    /** The page title. */
    title: string;
    /** The page kind; articles leave more room below their opening. */
    variant: "article" | "chapter";
    /** The optional lead below the title. */
    description?: string | undefined;
    /** The optional metadata row. */
    children?: JSX.Element;
}) {
    return (
        <header {...style.attrs(styles.header, properties.variant === "article" && styles.article)}>
            <h1 {...style.attrs(typography.display, styles.title)}>{properties.title}</h1>
            <Show when={properties.description}>
                <p {...style.attrs(typography.lead, styles.description)}>
                    {properties.description}
                </p>
            </Show>
            {properties.children}
        </header>
    );
}

/** The page header styles. */
const styles = style.create({
    header: {
        display: "grid",
        gap: "1rem",
        paddingBottom: "1.5rem",
        paddingTop: "2.5rem",
    },
    article: {
        marginBottom: "1rem",
    },
    title: {
        color: color.foreground,
        margin: 0,
        overflowWrap: "anywhere",
        textWrap: "balance",
    },
    description: {
        color: color.mutedForeground,
        margin: 0,
        maxWidth: "38rem",
    },
});
