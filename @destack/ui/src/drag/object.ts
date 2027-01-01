import { ObjectAppearance, Place, Transfer } from "@destack/object";
import type { ObjectReference } from "@destack/sync";
import {
    createSignal,
    flush,
    isTextField,
    untrack,
    useActions,
    useLocale,
    useObjects,
} from "@destack/view";
import { ObjectPath } from "@destack/view/declare";
import { useShell } from "@destack/view/frame";
import { makeEventListener } from "@destack/view/primitives/event-listener";
import { createMediaQuery } from "@destack/view/primitives/media";
import { TOUCH } from "../interaction/index.ts";
import { DragItem, LINK_TYPE } from "./item.ts";

/** What a mouse drags: a link, or an element of an object. */
const SOURCE = "[draggable=true], a[href]:not([draggable=false])";

/** Read the attributes of an element that a mouse drags as the objects of its place. */
export function useObjectDraggable(): { readonly draggable: "true" | "false" } {
    // leave a finger to scrolling and swiping
    const isTouch = createMediaQuery(TOUCH);

    return {
        get draggable() {
            return isTouch() ? "false" : "true";
        },
    };
}

/** Write the objects of what a mouse drags in the view as links, which other views take. */
export function useObjectDrag(): void {
    // link the objects where a shell opens them
    const shell = useShell();
    const actions = useActions();
    const locale = useLocale();
    if (shell === null) {
        return;
    }

    // read what is pressed ahead of the drag, as a drag starts at once
    const [pressed, setPressed] = createSignal<readonly ObjectReference[]>([], {
        ownedWrite: true,
    });
    const { loaded } = useObjects(pressed);
    let field: Element | null = null;
    const press = ({ target }: PointerEvent): void => {
        // remember the field the person edits
        const isInView = target instanceof Element && shell.root.contains(target);
        const focused = document.activeElement;
        const isEdited = isInView && isTextField(focused) && focused?.contains(target) === true;
        field = isEdited ? focused : null;

        // read the objects
        const source = isInView ? target.closest(SOURCE) : null;
        setPressed(source === null ? [] : objectsAt(actions.places(source), source));
    };
    makeEventListener(document, "pointerdown", press, { capture: true });

    // write the objects ahead of the draggable that the drag lifts
    const drag = (event: DragEvent): void => {
        // leave marked text, and what is no object
        const { clientX, clientY, dataTransfer, target } = event;
        if (!(target instanceof Element) || !shell.root.contains(target) || dataTransfer === null) {
            return;
        }
        const objects = target.matches(SOURCE) ? objectsAt(actions.places(target), target) : [];
        if (objects.length === 0) {
            return;
        }

        // leave the drag to marking text in the field the person edits
        if (field !== null) {
            event.preventDefault();

            return;
        }

        // title each object, by the address until the object is read
        flush();
        const read = new Map(untrack(loaded).map((each) => [each.row.id, each]));
        const titled = objects.map((object) => {
            const found = read.get(object.id);
            const title =
                found === undefined
                    ? shell.address(object)
                    : ObjectAppearance.title(found.type, found.row, untrack(locale));

            return { object, title };
        });

        // write the objects as links, with the addresses as the platform lists links
        dataTransfer.clearData();
        Transfer.write({ objects: titled, content: {}, name: null }, dataTransfer, (each) =>
            shell.address(each),
        );
        const addresses = objects.map((object) => shell.address(object));
        dataTransfer.setData(LINK_TYPE, addresses.join("\r\n"));
        dataTransfer.effectAllowed = "all";

        // tell the types ahead of the drop, as the platform shows only formats until then
        for (const object of objects) {
            dataTransfer.setData(DragItem.format(object), object.type);
        }

        // show the element itself, as the browser shows a link's address
        const { left, top } = target.getBoundingClientRect();
        dataTransfer.setDragImage(target, clientX - left, clientY - top);
    };
    makeEventListener(document, "dragstart", drag, { capture: true });
}

/** List the objects at an element: the one shown there, with those selected beside that one. */
function objectsAt(places: readonly Place[], element: Element): readonly ObjectReference[] {
    // read the object shown there
    const shown = ObjectPath.from(element.getAttribute(ObjectPath.attribute) ?? "");
    const own = shown ?? Place.one(places);

    // take the selection where the object is a part of the selection
    const selection = Place.selection(places);
    const isSelected = own === undefined || selection.some(({ id }) => id === own.id);

    return isSelected ? selection : [own];
}
