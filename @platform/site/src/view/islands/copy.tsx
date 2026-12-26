import { CopyButton } from "@destack/ui/copy-button";

/** Copy a text, such as a code listing's source. */
export default function Copy(properties: { readonly value: string }) {
    return <CopyButton size="sm" value={properties.value} />;
}
