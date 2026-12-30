import { present } from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import {
    createContext,
    createDeferred,
    createMemo,
    createProjection,
    createSignal,
    handle,
    type JSX,
    type Setter,
    Show,
    untrack,
    useContext,
    useObject,
} from "@destack/view";
import { renameItem } from "../action/action.ts";
import { ObjectRowTitle, type ObjectRowProperties } from "../avatar/index.ts";
import { ObjectTitleInput } from "./title.tsx";
import { useWritable } from "./writable.ts";

/** The editor of a list's items, which edits one title in place. */
export class ObjectItemEditor {
    /** The `ref` of the list's element, whose items it edits. */
    readonly reference: (list: HTMLElement) => void;
    /** The item being edited, by its object's key. */
    readonly #editing: Readonly<Record<string, boolean>>;
    /** Replace the item being edited. */
    readonly #setEditing: Setter<string | undefined>;
    /** Find the object of the item an element is in. */
    readonly #rowAt: (element: Element) => ObjectRowProperties | undefined;
    /** Report whether the person may edit the item they are on. */
    readonly #isWritable: () => boolean;

    /** Edit the items whose objects a list finds by an element in them. */
    constructor(rowAt: (element: Element) => ObjectRowProperties | undefined) {
        // mark the edited item alone, so a change reruns only two items
        this.#rowAt = rowAt;
        const [editing, setEditing] = createSignal<string | undefined>();
        this.#setEditing = setEditing;
        this.#editing = createProjection<Record<string, boolean>>((draft) => {
            const key = editing();
            for (const name of Object.keys(draft)) {
                delete draft[name];
            }
            if (key !== undefined) {
                draft[key] = true;
            }
        }, {});

        // follow the item the person is on, and the object that titles it
        const [current, setCurrent] = createSignal<ObjectRowProperties | undefined>();
        const reference = createMemo(
            () => {
                const row = current();

                return row?.object.titleReference(row.row);
            },
            { equals: isSameReference },
        );
        const other = useObject(reference);
        const titled = (): ObjectRowProperties | undefined => {
            const found = other();

            return reference() === undefined
                ? current()
                : found && { object: found.type, row: found.row };
        };

        // read whether they may write its title, as for the item before until it is known
        const isTitleWritable = useWritable(() => {
            const place = titled();
            const field = place?.object.rename?.call?.field;

            return place === undefined || field === undefined ? undefined : { ...place, field };
        });
        this.#isWritable = createDeferred(() => current() === undefined || isTitleWritable(), {
            loadingValue: true,
        });

        // edit the item by the action
        const renaming = handle(renameItem, {
            isEnabled: (element) =>
                element !== null && rowAt(element) !== undefined && this.#isWritable(),
            run: ({ element }) => this.start(present(element, "the item it renames")),
        });
        this.reference = (list) => {
            renaming(list);
            for (const type of ["focusin", "pointerdown"]) {
                list.addEventListener(type, ({ target }) => {
                    setCurrent(target instanceof Element ? rowAt(target) : undefined);
                });
            }
        };
    }

    /** Edit the item an element is in, where the person may. */
    start(element: Element): void {
        const row = this.#rowAt(element);
        if (row !== undefined && untrack(this.#isWritable)) {
            this.#setEditing(keyOf(row));
        }
    }

    /** End the edit of an object's item, and leave one of another alone. */
    end(row: ObjectRowProperties): void {
        const key = keyOf(row);
        this.#setEditing((editing) => (editing === key ? undefined : editing));
    }

    /** Report whether the title of an object's item is being edited. */
    isEditing(row: ObjectRowProperties): boolean {
        return this.#editing[keyOf(row)] === true;
    }
}

/** The editor of the list around, null in a list without one. */
export const ObjectItemEditorContext = createContext<ObjectItemEditor | null>(null);

/** Render an item's title, edited in place while the editor around edits it. */
export function ObjectItemTitle(properties: ObjectRowProperties): JSX.Element {
    const editor = useContext(ObjectItemEditorContext);

    return (
        <Show
            when={editor?.isEditing(properties) === true ? editor : undefined}
            fallback={<ObjectRowTitle object={properties.object} row={properties.row} />}
        >
            {(shown) => (
                <ObjectTitleInput
                    object={properties.object}
                    row={properties.row}
                    onEnd={() => shown().end(properties)}
                />
            )}
        </Show>
    );
}

/** Report whether two rows show the title of the same object. */
function isSameReference(
    first: ObjectReference | undefined,
    second: ObjectReference | undefined,
): boolean {
    return first === undefined || second === undefined
        ? first === second
        : ObjectReference.isSame(first, second);
}

/** Read the key of a row's object. */
function keyOf({ object, row }: ObjectRowProperties): string {
    return ObjectReference.key(object.reference(row.scope, row.id));
}
