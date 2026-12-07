import type { PageSource } from "../content/source";
import { SourceActions } from "../reader/source";

/** Offer the page's Markdown and text sources to copy and open. */
export default function Source(properties: { readonly source: PageSource }) {
    return <SourceActions source={properties.source} />;
}
