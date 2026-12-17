import type { ObjectRow, ObjectType } from "@destack/object";
import { t } from "@destack/locale";
import { type JsonValue, present, schema } from "@destack/schema";
import {
    ActionRegistry,
    createSignal,
    type JSX,
    untrack,
    useActions,
    useAppearance,
    useLocale,
} from "@destack/view";
import * as style from "@destack/style";
import { color } from "@destack/theme/tokens.stylex";
import { Editable, EditableInput, EditablePreview } from "../editable/index.ts";

/** The styles of an object's title. */
const styles = style.create({
    // gray a title that reads untitled, as an empty value's placeholder is
    untitled: {
        color: color.mutedForeground,
    },
});

/** The properties of an object's title input. */
export interface ObjectTitleInputProperties {
    /** The object's type, whose presentation says which field titles it. */
    readonly object: ObjectType;
    /** The object. */
    readonly row: ObjectRow;
    /** The element that takes the focus as Enter keeps the title, the title by default. */
    readonly finalFocus?: () => HTMLElement | undefined;
}

/** Render an object's title, set in place when a field titles it, untitled while empty. */
export function ObjectTitleInput(properties: ObjectTitleInputProperties): JSX.Element {
    // read the text field titling it, which stays for the title's lifetime, none for a reference
    const object = untrack(() => properties.object);
    const { title } = object.presentation;
    const field = title === undefined ? undefined : present(object.fields[title], `field ${title}`);
    const titled =
        title === undefined || field === undefined || field.isObjectReference
            ? undefined
            : { name: title, field };
    const appearance = useAppearance(object);

    // write the field through its action where the title is, and report a failed write
    const actions = useActions();
    const [element, setElement] = createSignal<HTMLElement | undefined>(undefined, {
        ownedWrite: true,
    });
    const write = async (name: string, value: JsonValue): Promise<void> => {
        const setter = object.setter(name);
        await actions
            .run(setter, element() ?? null, { [name]: value })
            .catch((error: unknown) =>
                actions.fail(ActionRegistry.change(setter, { [name]: value }, null), error),
            );
    };

    // read the title shown while the field is empty
    const locale = useLocale();
    const shown = () => appearance(properties.row);
    const text = (name: string): string => schema.string().parse(properties.row[name]);

    // render the title as it reads, and as it is changed under its name
    const content = () => (
        <>
            <EditablePreview />
            <EditableInput aria-label={locale().render(t.context("label")`Title`)} />
        </>
    );

    // show a derived or referenced title, grayed while untitled
    if (titled === undefined) {
        return <span {...style.attrs(shown().isUntitled && styles.untitled)}>{shown().title}</span>;
    }
    // clear an optional field to none
    else if (!titled.field.required) {
        return (
            <Editable
                ref={setElement}
                finalFocus={() => properties.finalFocus?.()}
                placeholder={shown().title}
                value={schema.string().nullish().parse(properties.row[titled.name]) ?? ""}
                onValueCommitted={(value) => write(titled.name, value === "" ? null : value)}
            >
                {content()}
            </Editable>
        );
    }
    // clear a defaulted field to empty text, and edit it at once while empty
    else if (titled.field.isDefault) {
        return (
            <Editable
                ref={setElement}
                finalFocus={() => properties.finalFocus?.()}
                defaultEdit={untrack(() => text(titled.name)) === ""}
                placeholder={shown().title}
                value={text(titled.name)}
                onValueCommitted={(value) => write(titled.name, value)}
            >
                {content()}
            </Editable>
        );
    }
    // put back a required field left empty
    else {
        return (
            <Editable
                ref={setElement}
                finalFocus={() => properties.finalFocus?.()}
                required
                placeholder={shown().title}
                value={text(titled.name)}
                onValueCommitted={(value) => write(titled.name, value)}
            >
                {content()}
            </Editable>
        );
    }
}
