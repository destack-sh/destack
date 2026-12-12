import { t } from "@destack/locale";
import { type ActionValue, Choice } from "@destack/object";
import { type JsonValue, schema } from "@destack/schema";
import * as style from "@destack/style";
import { space } from "@destack/theme/tokens.stylex";
import { createSignal, For, type JSX, Match, Show, Switch, useLocale } from "@destack/view";
import { Button } from "../button/index.ts";
import { Icon } from "../icon/index.ts";
import { TagField, TagFieldInput, TagFieldList } from "../tag-field/index.ts";
import { ChoicesInput } from "./input.tsx";
import { ValueInput, type ValueInputProperties } from "./value-field.tsx";

/** The styles of a list's input. */
const styles = style.create({
    rows: {
        display: "flex",
        flexDirection: "column",
        alignItems: "flex-start",
        gap: space[2],
    },
    row: {
        display: "flex",
        alignItems: "center",
        gap: space[2],
    },
});

/** The properties of a list's input: its value's input, and what each item takes. */
export type ListInputProperties = ValueInputProperties & {
    /** What each item takes. */
    readonly item: ActionValue;
};

/** Render a list: tags for texts, toggles for choices, else a row of each item's input. */
export function ListInput(properties: ListInputProperties): JSX.Element {
    // read the items it has, none before the first
    const locale = useLocale();
    const items = (): readonly JsonValue[] =>
        schema.array(schema.json()).safeParse(properties.value).data ?? [];
    const choices = (): readonly Choice[] =>
        properties.choices ??
        (properties.item.kind === "choice"
            ? properties.item.choices.map((each) => Choice.of(each, locale))
            : []);

    return (
        <Switch fallback={<RowsInput {...properties} items={items()} />}>
            {/* Tags, for texts */}
            <Match when={properties.item.kind === "text"}>
                <TagField
                    aria-label={properties["aria-label"]}
                    value={items().filter((each) => typeof each === "string")}
                    onValueChange={(value) => properties.onValueChange([...value])}
                >
                    <TagFieldList />
                    <TagFieldInput
                        aria-label={properties["aria-label"]}
                        disabled={properties.disabled}
                    />
                </TagField>
            </Match>

            {/* Toggles, for choices */}
            <Match when={choices().length > 0}>
                <ChoicesInput {...properties} choices={choices()} />
            </Match>
        </Switch>
    );
}

/** Render a row of each item's input, a button that takes it out, and one that adds an item. */
function RowsInput(
    properties: ListInputProperties & {
        /** The items it has. */
        readonly items: readonly JsonValue[];
    },
): JSX.Element {
    // replace, remove or add an item, a new one once its input gives a value
    const locale = useLocale();
    const [isAdding, setAdding] = createSignal(false);
    const replace = (index: number, value: JsonValue | undefined): void =>
        properties.onValueChange(
            value === undefined
                ? properties.items.toSpliced(index, 1)
                : properties.items.with(index, value),
        );
    const add = (value: JsonValue | undefined): void => {
        if (value !== undefined) {
            setAdding(false);
            properties.onValueChange([...properties.items, value]);
        }
    };
    const item = (value: JsonValue | undefined, change: (value: JsonValue | undefined) => void) => (
        <ValueInput
            type={properties.item}
            value={value}
            onValueChange={change}
            aria-label={properties["aria-label"]}
            disabled={properties.disabled}
            required
        />
    );

    return (
        <div {...style.attrs(styles.rows)}>
            {/* Each item, with the button that takes it out */}
            <For each={properties.items.map((value, index) => ({ value, index }))}>
                {(entry) => (
                    <div {...style.attrs(styles.row)}>
                        {item(entry.value, (value) => replace(entry.index, value))}
                        <Button
                            variant="ghost"
                            size="sm"
                            isIconOnly
                            aria-label={locale.render(t.context("action")`Remove`)}
                            disabled={properties.disabled === true}
                            onClick={() => replace(entry.index, undefined)}
                        >
                            <Icon icon="x" />
                        </Button>
                    </div>
                )}
            </For>

            {/* The item being added, then the button that adds one */}
            <Show when={isAdding()}>
                <div {...style.attrs(styles.row)}>{item(undefined, add)}</div>
            </Show>
            <Button
                variant="outline"
                size="sm"
                disabled={properties.disabled === true || isAdding()}
                onClick={() => setAdding(true)}
            >
                <Icon icon="plus" />
                {locale.render(t.context("action")`Add`)}
            </Button>
        </div>
    );
}
