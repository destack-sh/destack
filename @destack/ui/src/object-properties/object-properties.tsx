import type { Message } from "@destack/locale";
import type { ObjectType } from "@destack/object";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color, radius, space, weight } from "@destack/theme/tokens.stylex";
import { createUniqueId, For, type JSX, useLocale } from "@destack/view";
import { ActionSelect } from "../action/index.ts";

/** The styles of an object's properties. */
const styles = style.create({
    group: {
        display: "flex",
        flexDirection: "column",
        gap: space[2],
    },
    heading: {
        margin: 0,
        color: color.mutedForeground,
        fontWeight: weight.medium,
    },
    values: {
        display: "flex",
        flexDirection: "column",
        alignItems: "flex-start",
        gap: space[1],
    },
    // a small control drawn as a pill, as dense property lists draw a value
    value: {
        maxWidth: "100%",
        paddingInlineStart: space[2],
        paddingInlineEnd: space[3],
        borderRadius: radius.full,
        fontWeight: weight.medium,
    },
});

/** One property a list shows: the field it sets, and what it shows while empty. */
export interface ObjectProperty {
    /** The field's name. */
    readonly name: string;
    /** What it shows while empty, such as "Set status". */
    readonly placeholder: Message;
}

/** The properties of an object's properties. */
export interface ObjectPropertiesProperties {
    /** The type whose fields it sets, on the object its place gives. */
    readonly object: ObjectType;
    /** The group's heading, such as "Properties". */
    readonly title: Message | string;
    /** The fields, in order. */
    readonly fields: readonly ObjectProperty[];
    /** More values after them, such as tags. */
    readonly children?: JSX.Element;
}

/** Render a group of an object's fields, each as the value its select shows and sets. */
export function ObjectProperties(properties: ObjectPropertiesProperties): JSX.Element {
    const locale = useLocale();
    const id = createUniqueId();

    return (
        <section
            data-slot="object-properties"
            aria-labelledby={id}
            {...style.attrs(text.sm, styles.group)}
        >
            <h3 id={id} {...style.attrs(styles.heading)}>
                {locale.render(properties.title)}
            </h3>
            <div {...style.attrs(styles.values)}>
                <For each={properties.fields}>
                    {({ name, placeholder }) => (
                        <ActionSelect
                            size="sm"
                            action={properties.object.setter(name)}
                            placeholder={locale.render(placeholder)}
                            icon={properties.object.fields[name]?.icon}
                            xstyle={styles.value}
                        />
                    )}
                </For>
                {properties.children}
            </div>
        </section>
    );
}
