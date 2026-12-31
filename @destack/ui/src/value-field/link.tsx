import { Email, Phone, Url } from "@destack/schema";
import type { JSX } from "@destack/view";
import { ValueType } from "@destack/object";
import { PlainText } from "./plain.tsx";
import type { InputProperties } from "./input.tsx";

/** The kinds of text that draw as links: a web address, an email address, a phone number. */
export type LinkKind = "url" | "email" | "phone";

/** How each kind of link is typed and checked. */
const LINKS = {
    url: { type: "url", inputmode: "url", placeholder: "https://", schema: Url },
    email: { type: "email", inputmode: "email", placeholder: "name@example.com", schema: Email },
    phone: { type: "tel", inputmode: "tel", placeholder: "+1 555 010 0199", schema: Phone },
} as const;

/** The properties of a link's input: its kind besides the input's own. */
export interface LinkInputProperties extends InputProperties<string | undefined> {
    /** The kind of link. */
    readonly kind: LinkKind;
}

/** Render the input of a link, giving it once it parses as its kind and none once cleared. */
export function LinkInput(properties: LinkInputProperties): JSX.Element {
    const link = () => LINKS[properties.kind];

    return (
        <PlainText
            icon={ValueType.icon({ kind: properties.kind })}
            type={link().type}
            inputmode={link().inputmode}
            placeholder={link().placeholder}
            aria-label={properties["aria-label"]}
            aria-describedby={properties["aria-describedby"]}
            disabled={properties.disabled}
            readonly={properties.readonly}
            value={typeof properties.value === "string" ? properties.value : ""}
            onInput={(event) => {
                // send a valid link, or none for an empty field
                const text = event.currentTarget.value.trim();
                const parsed = link().schema.safeParse(text).data;
                if (text.length === 0 || parsed !== undefined) {
                    properties.onValueChange(parsed);
                }
            }}
        />
    );
}

/** Read the address a link opens: the web address, or a mailto or tel address. */
export function linkHref(kind: LinkKind, text: string): string {
    // open a web address as it is
    if (kind === "url") {
        return text;
    }
    // write an email address under mailto
    else if (kind === "email") {
        return `mailto:${text}`;
    }
    // dial a phone number's digits and leading plus under tel
    else {
        return `tel:${text.replaceAll(/[^0-9+]/gu, "")}`;
    }
}
