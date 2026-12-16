import { type ObjectRow, Place, term } from "@destack/object";
import { present } from "@destack/schema";
import { For, type JSX, place, useLocale } from "@destack/view";
import {
    ObjectProperties,
    ObjectPropertiesTitle,
    ObjectPropertiesValues,
    ObjectProperty,
} from "../object-properties/index.ts";
import { ObjectText } from "../object-header/index.ts";
import { PageDescription } from "../page/index.ts";

/** The fields a term's properties show, in order. */
const PROPERTIES = ["status", "aliases", "matches"] as const;

/** The properties of a term's definition. */
export interface ObjectTermDefinitionProperties {
    /** The term the object is. */
    readonly term: ObjectRow;
}

/** The properties of a term's properties. */
export interface ObjectTermPropertiesProperties {
    /** The term the object is. */
    readonly term: ObjectRow;
}

/** Render a term's definition as the lead under the title of the object it is. */
export function ObjectTermDefinition(properties: ObjectTermDefinitionProperties): JSX.Element {
    const locale = useLocale();

    return (
        <PageDescription>
            <ObjectText
                object={term}
                scope={properties.term.scope}
                id={properties.term.id}
                field="definition"
                placeholder={locale().render(
                    present(term.label("definition"), "the definition's label"),
                )}
            />
        </PageDescription>
    );
}

/** Render a term's properties as a group, each set on the term. */
export function ObjectTermProperties(properties: ObjectTermPropertiesProperties): JSX.Element {
    // set each field on the term, beside the properties of the object it is
    const locale = useLocale();
    const current = place(() =>
        Place.current(term.reference(properties.term.scope, properties.term.id)),
    );

    return (
        <ObjectProperties ref={current}>
            <ObjectPropertiesTitle>
                {locale().capitalize(locale().render(term.declared.title, { count: 1 }))}
            </ObjectPropertiesTitle>
            <ObjectPropertiesValues>
                <For each={PROPERTIES}>
                    {(name) => (
                        <ObjectProperty object={term} rows={[properties.term]} name={name} />
                    )}
                </For>
            </ObjectPropertiesValues>
        </ObjectProperties>
    );
}
