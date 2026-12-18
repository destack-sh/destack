import { LocalTextBuffer, type ObjectRow, type ObjectType, TextSchema } from "@destack/object";
import { type JsonValue, present, schema } from "@destack/schema";
import {
    ActionRegistry,
    createEffect,
    type JSX,
    onSettled,
    untrack,
    useActions,
    useAppearance,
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

    // show a derived or referenced title, grayed while untitled
    if (titled === undefined) {
        return <span {...style.attrs(shown().isUntitled && styles.untitled)}>{shown().title}</span>;
    }

    // edit the stored title as one line, the page's other editors before and after it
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
        // write a changed one, an optional one cleared to none
        else if (value !== stored()) {
            write(name, !required && value === "" ? null : value);
        }
    };

    // leave the title on Enter or Escape
    const press = (event: KeyboardEvent & { readonly currentTarget: HTMLElement }) => {
        const content = event.currentTarget.querySelector<HTMLElement>("[contenteditable]");
        const isInside = event.currentTarget.contains(
            event.currentTarget.ownerDocument.activeElement,
        );

        // leave on Enter
        if (event.key === "Enter" && isInside) {
            event.preventDefault();
            content?.blur();
        }
        // put the title back and leave on Escape
        else if (event.key === "Escape" && isInside) {
            text.replace(stored());
            content?.blur();
        }
    };

    // take the focus once shown when asked
    const isAutofocused = untrack(() => properties.autofocus === true);
    onSettled(() => {
        const content = element?.querySelector<HTMLElement>("[contenteditable]");
        if (isAutofocused && content !== undefined && content !== null && isFocusFree(content)) {
            content.focus();
        }
    });

    return (
        <div
            ref={(wrapper) => (element = wrapper)}
            data-slot="object-title"
            onFocusOut={commit}
            onKeyDown={press}
        >
            <TextEditor text={text} kinds={[]} marks={[]}>
                <TextEditorContent
                    aria-label={locale().capitalize(
                        locale().render(present(label, `field ${name}`)),
                    )}
                    placeholder={shown().title}
                    autofocus={isAutofocused}
                    xstyle={styles.content}
                />
            </TextEditor>
        </div>
    );
}
