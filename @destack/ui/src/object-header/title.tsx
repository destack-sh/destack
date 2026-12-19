import {
    type Field,
    LocalTextBuffer,
    type ObjectRow,
    type ObjectType,
    TextSchema,
} from "@destack/object";
import { type JsonValue, present, schema } from "@destack/schema";
import {
    ActionRegistry,
    createEffect,
    type JSX,
    onSettled,
    Show,
    untrack,
    useActions,
    useAppearance,
    useEnvironment,
    useLocale,
} from "@destack/view";
import * as style from "@destack/style";
import { isFocusFree } from "@destack/view/primitives/focus";
import { color } from "@destack/theme/tokens.stylex";
import { TextEditor, TextEditorContent } from "../text-editor/index.ts";

/** The styles of an object's title. */
const styles = style.create({
    // gray a title that reads untitled, as an empty value's placeholder is
    untitled: {
        color: color.mutedForeground,
    },

    // write the title in its heading's type
    content: {
        fontFamily: "inherit",
        fontSize: "inherit",
        fontWeight: "inherit",
        lineHeight: "inherit",
        letterSpacing: "inherit",
    },
});

/** The properties of an object's title input. */
export interface ObjectTitleInputProperties {
    /** The object's type, whose presentation says which field titles it. */
    readonly object: ObjectType;
    /** The object. */
    readonly row: ObjectRow;
    /** Whether it takes the focus once shown, unless a field has it, as a new page's title does. */
    readonly autofocus?: boolean;
    /** Whether people only read it, as a preview shows it. */
    readonly readonly?: boolean;
}

/** The text field titling an object, by name. */
interface TitleField {
    /** The field's name. */
    readonly name: string;
    /** The field. */
    readonly field: Field;
}

/** Render an object's title, edited in place when a field titles it, untitled while empty. */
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
    const shown = () => appearance(properties.row);

    // read it only where asked, or while the object's phase refuses changes
    const { clock } = useEnvironment();
    const isEditable = () =>
        properties.readonly !== true && !object.lifecycle.isLocked(properties.row, clock.now());

    // show a read-only, derived or referenced title, grayed while untitled
    return (
        <Show
            when={isEditable() ? titled : undefined}
            fallback={
                <span {...style.attrs(shown().isUntitled && styles.untitled)}>{shown().title}</span>
            }
        >
            {(found) => (
                <TitleEditor
                    object={object}
                    row={properties.row}
                    titled={found()}
                    isAutofocus={untrack(() => properties.autofocus === true)}
                />
            )}
        </Show>
    );
}

/** Edit an object's title in place, as one line of the page's editor group. */
function TitleEditor(properties: {
    /** The object's type. */
    readonly object: ObjectType;
    /** The object. */
    readonly row: ObjectRow;
    /** The text field titling it. */
    readonly titled: TitleField;
    /** Whether it takes the focus once shown, unless a field has it. */
    readonly isAutofocus: boolean;
}): JSX.Element {
    // read the object's type and its title field, which stay for the editor's lifetime
    const { object, titled, isAutofocus } = untrack(() => ({ ...properties }));
    const appearance = useAppearance(object);

    // write the field through its action where the title is, and report a failed write
    const actions = useActions();
    let element: HTMLElement | undefined;
    const write = (name: string, value: JsonValue): void => {
        const setter = object.setter(name);
        actions
            .run(setter, element ?? null, { [name]: value })
            .catch((error: unknown) =>
                actions.fail(ActionRegistry.change(setter, { [name]: value }, null), error),
            );
    };

    // read the title shown while the field is empty
    const shown = () => appearance(properties.row);
    const locale = useLocale();

    // edit the title as one line of the page's editor group
    const { name } = titled;
    const { label, required, isDefault } = titled.field;
    const stored = () => schema.string().nullish().parse(properties.row[name]) ?? "";
    const text = new LocalTextBuffer(TextSchema.of());
    const draft = () => text.read().read().text();
    untrack(() => text.replace(stored()));
    const isEditing = () => {
        return element?.contains(element.ownerDocument.activeElement) === true;
    };

    // follow the stored title while the person is not editing it
    createEffect(stored, (value) => {
        if (!isEditing() && draft() !== value) {
            text.replace(value);
        }
    });

    // write the draft as the focus leaves
    const commit = () => {
        const value = draft().trim();

        // put back a required title left empty
        if (value === "" && required && !isDefault) {
            text.replace(stored());
        }
        // write a changed title, null for an empty optional one
        else if (value !== stored()) {
            write(name, !required && value === "" ? null : value);
        }
    };

    // take the focus once shown, unless a field has it
    onSettled(() => {
        const content = element?.querySelector<HTMLElement>("[contenteditable]");
        if (isAutofocus && content !== undefined && content !== null && isFocusFree(content)) {
            content.focus();
        }
    });

    return (
        <div
            ref={(wrapper) => (element = wrapper)}
            data-slot="object-title"
            onFocusOut={commit}
            onKeyDown={leave}
        >
            <TextEditor text={text} kinds={[]} marks={[]}>
                <TextEditorContent
                    aria-label={locale().capitalize(
                        locale().render(present(label, `field ${name}`)),
                    )}
                    placeholder={shown().title}
                    autofocus={isAutofocus}
                    xstyle={styles.content}
                />
            </TextEditor>
        </div>
    );
}

/** Leave a title on Enter or Escape, keeping what the person typed. */
function leave(event: KeyboardEvent & { readonly currentTarget: HTMLElement }): void {
    // leave only from inside the title
    const content = event.currentTarget.querySelector<HTMLElement>("[contenteditable]");
    const isInside = event.currentTarget.contains(event.currentTarget.ownerDocument.activeElement);
    if ((event.key === "Enter" || event.key === "Escape") && isInside) {
        event.preventDefault();
        content?.blur();
    }
}
