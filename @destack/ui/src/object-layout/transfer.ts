import { argument, t } from "@destack/locale";
import {
    ObjectAppearance,
    type ObjectRow,
    type ObjectType,
    Place,
    Transfer,
} from "@destack/object";
import { type JsonObject, present } from "@destack/schema";
import type { ObjectReference } from "@destack/sync";
import {
    type Accessor,
    createEffect,
    createSignal,
    untrack,
    useActions,
    useLocale,
    useMount,
} from "@destack/view";
import {
    acceptsTransfer,
    attachTo,
    createFrom,
    linkTo,
    sendTo,
    useShell,
} from "@destack/view/frame";
import { Drawing } from "@destack/view/media";
import { makeEventListener } from "@destack/view/primitives/event-listener";
import { isEditableTarget } from "@destack/view/primitives/keyboard";
import { DragItem, FILES_TYPE, LINK_TYPE } from "../drag/item.ts";

/** A row a mouse drags out of a list. */
const DRAGGABLE_ROW = "[draggable=true][data-item]";

/** What shows one object in each layout, such as a list's row or a calendar's event. */
const ITEM = [
    "[data-item]",
    "[data-event]",
    "[data-anchor]",
    "[data-slot=gallery-item]",
    "[data-slot=timeline-row]",
].join(", ");

/** What opens a gallery's item, which covers the picture and gives the object to actions. */
const GALLERY_OPEN = "[data-slot=gallery-open]";

/** The attribute of the row a drop lands on. */
const DROP_ATTRIBUTE = "data-drop-over";

/** An object shown, and its element. */
interface ObjectRowElement {
    /** The object's identifier. */
    readonly id: string;
    /** The element. */
    readonly element: Element;
}

/** The objects that rows show, and the selection of them. */
export interface ObjectLayoutTransferOptions<Row extends ObjectRow> {
    /** The objects' type. */
    readonly object: ObjectType;
    /** The objects by identifier. */
    readonly rows: Accessor<ReadonlyMap<string, Row>>;
    /** The identifiers of the selected objects. */
    readonly selected: Accessor<readonly string[]>;
    /** Read an object's reference. */
    readonly reference: (id: string) => ObjectReference;
}

/** Where objects dropped between rows land, such as in a board's column. */
export interface ObjectLayoutDrop {
    /** What the drag brings. */
    readonly items: readonly DragItem[];
    /** The values an object has there, such as the column's status. */
    readonly values: JsonObject;
    /** The element shown around. */
    readonly element: Element | null;
    /** Move the type's own objects there, by the type's movement by default. */
    readonly onMove?: (moved: readonly ObjectReference[]) => void;
}

/**
 * Take objects dropped between rows, none where the type's own do not move and others create none.
 *
 * The type's own objects of an open space move by the type's movement, or as the drop says.
 */
export function useObjectLayoutDrop(
    object: ObjectType,
    isMoving: boolean = object.movement() !== undefined,
): ((drop: ObjectLayoutDrop) => void) | undefined {
    // take links where a shell knows the objects
    const shell = useShell();
    const actions = useActions();
    const mount = useMount();
    const create = acceptsTransfer(object, ["object"]) ? object.creation() : undefined;
    const movement = object.movement();
    if (shell === null || (create === undefined && !isMoving)) {
        return undefined;
    }

    return ({ items, values, element, onMove }) => {
        // tell the type's own objects of an open space from others
        const source = { getData: (type: string) => DragItem.text(items, type) };
        const transfer = Transfer.read(source, (address) => shell.object(address));
        const clients = mount().clients();
        const { own = [], others = [] } = Object.groupBy(transfer.objects, (each) =>
            isMoving && object.isTypeOf(each.object) && clients.has(each.object.scope)
                ? "own"
                : "others",
        );
        const moved = own.map((each) => each.object);

        // move the type's own there
        if (moved.length > 0 && onMove !== undefined) {
            onMove(moved);
        } else if (moved.length > 0 && movement !== undefined) {
            actions.start(movement, element, { ...movement.pick(values), ...movement.on(moved) });
        }

        // create one object there from the others
        if (others.length > 0 && create !== undefined) {
            actions.start(createFrom, element, {
                creation: create.reference,
                transfer: { ...transfer, objects: others },
                values,
            });
        }
    };
}

/** Copy and drag the selected objects out of rows, and place what a person drops or pastes. */
export function useObjectLayoutTransfer<Row extends ObjectRow>(
    options: ObjectLayoutTransferOptions<Row>,
): void {
    // read the options, and what the page runs
    const shell = useShell();
    const actions = useActions();
    const locale = useLocale();
    const { object, rows, selected, reference } = options;

    // read the objects with their titles
    const titleOf = (id: string): string =>
        ObjectAppearance.title(object, present(rows().get(id), `the object '${id}'`), locale());
    const transferOf = (ids: readonly string[]): Transfer => ({
        objects: ids.map((id) => ({ object: reference(id), title: titleOf(id) })),
        content: {},
        name: null,
    });

    // find the object shown around an element, a repeat's by the object the repeat is of
    const rowAt = (target: EventTarget | null): ObjectRowElement | undefined => {
        // find the element
        const item = target instanceof Element ? target.closest<HTMLElement>(ITEM) : null;
        if (item === null) {
            return undefined;
        }
        const element = item.querySelector<HTMLElement>(GALLERY_OPEN) ?? item;

        // read its key, else what the element gives to actions
        const objects = untrack(rows);
        const { dataset } = item;
        const key = dataset["item"] ?? dataset["event"] ?? dataset["anchor"] ?? dataset["key"];
        const id =
            key !== undefined && objects.has(key) ? key : Place.one(actions.places(element))?.id;

        return id !== undefined && objects.has(id) ? { id, element } : undefined;
    };

    // copy the selected objects, leaving marked text and fields to the browser
    const isInView = (target: EventTarget | null): boolean =>
        shell === null ||
        (target === document.body
            ? untrack(shell.lifecycle) === "active"
            : target instanceof Node && shell.root.contains(target));
    const copy = (event: ClipboardEvent): void => {
        // read what is selected, else the object the person is on
        const isText =
            isEditableTarget(event.target) || document.getSelection()?.isCollapsed === false;
        const current = rowAt(event.target);
        const selection = untrack(selected);
        const ids = selection.length > 0 || current === undefined ? selection : [current.id];
        if (event.defaultPrevented || isText || ids.length === 0 || !isInView(event.target)) {
            return;
        }

        // write the objects as links where a shell opens them
        if (shell !== null && event.clipboardData !== null) {
            const transfer = untrack(() => transferOf(ids));
            Transfer.write(transfer, event.clipboardData, (each) => shell.address(each));
            event.preventDefault();
            offer(transfer, event.target).catch(reportError);
        }
    };
    makeEventListener(document, "copy", copy);

    // tell what was copied, and offer to send it
    const offer = async (transfer: Transfer, target: EventTarget | null): Promise<void> => {
        const outcome = await shell?.toast({
            id: "object.copied",
            type: "default",
            icon: "copy",
            title: {
                ...t`${argument("objects")} copied`,
                values: { objects: object.amount(transfer.objects.length) },
            },
            description: null,
            button: sendTo.title,
            isLasting: false,
        });
        if (outcome === "pressed") {
            await shell?.send(transfer, target instanceof Element ? target : null);
        }
    };

    // drag a row out of the list, with the others selected beside it
    let isOwn = false;
    const drag = (event: DragEvent): void => {
        // find the row under the pointer
        const isRow =
            event.target instanceof Element && event.target.closest(DRAGGABLE_ROW) !== null;
        const row = isRow ? rowAt(event.target) : undefined;
        if (shell === null || event.dataTransfer === null || row === undefined) {
            return;
        }

        // write the objects as links, with their addresses as the platform lists links
        isOwn = true;
        const { id } = row;
        const ids = untrack(selected);
        const transfer = untrack(() => transferOf(ids.includes(id) ? ids : [id]));
        Transfer.write(transfer, event.dataTransfer, (each) => shell.address(each));
        const addresses = transfer.objects.map((each) => shell.address(each.object));
        event.dataTransfer.setData(LINK_TYPE, addresses.join("\r\n"));
        event.dataTransfer.effectAllowed = "copyLink";
    };
    makeEventListener(document, "dragstart", drag);
    makeEventListener(document, "dragend", () => void (isOwn = false));

    // link the objects to a row's object, and attach each file to the object
    const placeOn = async (id: string, links: Transfer, files: readonly File[]): Promise<void> => {
        // leave the object itself out
        const host = reference(id);
        const objects = links.objects.filter((each) => each.object.id !== id);
        if (objects.length > 0) {
            await actions.run(linkTo, null, { host, transfer: { ...links, objects } });
        }

        // attach the files at once, reporting each that fails
        const outcomes = await Promise.allSettled(
            files.map(async (file) => {
                const transfer = await Transfer.ofFile(await Drawing.convert(file));
                await actions.run(attachTo, null, { host, transfer });
            }),
        );
        const failures = outcomes.filter((outcome) => outcome.status === "rejected");
        failures.forEach(({ reason }) => reportError(reason));

        // tell where they went
        if (objects.length > 0 || failures.length < files.length) {
            const message =
                objects.length > 0
                    ? t`Linked to ${argument("object")}`
                    : t`Attached to ${argument("object")}`;
            await shell?.toast({
                id: "object.placed",
                type: "default",
                icon: objects.length > 0 ? "link" : "paperclip",
                title: { ...message, values: { object: untrack(() => titleOf(id)) } },
                description: null,
                button: null,
                isLasting: false,
            });
        }
    };
    const place = (event: Event, { id }: ObjectRowElement, data: DataTransfer): void => {
        // read the objects, else the files the type accepts
        const files = acceptsTransfer(object, [FILES_TYPE]) ? [...data.files] : [];
        const links = Transfer.read(data, (address) => shell?.object(address));
        const isLinked = links.objects.length > 0 && acceptsTransfer(object, ["object"]);
        if (isLinked || files.length > 0) {
            event.preventDefault();
            const objects = isLinked ? links.objects : [];
            placeOn(id, { ...links, objects }, isLinked ? [] : files).catch(reportError);
        }
    };

    // mark the row a drag from elsewhere is over
    const [over, setOver] = createSignal<Element | undefined>(undefined, { ownedWrite: true });
    createEffect(over, (row) => {
        row?.setAttribute(DROP_ATTRIBUTE, "");

        return () => row?.removeAttribute(DROP_ATTRIBUTE);
    });
    const follow = (event: DragEvent): void => {
        // accept files and links, as the platform tells no more before the drop
        const types = event.dataTransfer?.types ?? [];
        const isAccepted = types.includes(FILES_TYPE)
            ? acceptsTransfer(object, [FILES_TYPE])
            : types.includes(LINK_TYPE) && acceptsTransfer(object, ["object"]);
        const row = isOwn || !isAccepted ? undefined : rowAt(event.target);
        setOver(() => row?.element);
        if (row !== undefined && event.dataTransfer !== null) {
            event.preventDefault();
            event.dataTransfer.dropEffect = types.includes(FILES_TYPE) ? "copy" : "link";
        }
    };
    makeEventListener(document, "dragover", follow);
    makeEventListener(document, "dragleave", (event: DragEvent) => {
        // leave the row as the drag leaves the page
        if (event.relatedTarget === null) {
            setOver(undefined);
        }
    });
    const drop = (event: DragEvent): void => {
        // place what lands on a row
        const row = isOwn ? undefined : rowAt(event.target);
        setOver(undefined);
        if (row !== undefined && !event.defaultPrevented && event.dataTransfer !== null) {
            place(event, row, event.dataTransfer);
        }
    };
    makeEventListener(document, "drop", drop, { capture: true });

    // place what a person pastes on the focused row
    const paste = (event: ClipboardEvent): void => {
        const row = isEditableTarget(event.target) ? undefined : rowAt(event.target);
        if (row !== undefined && !event.defaultPrevented && event.clipboardData !== null) {
            place(event, row, event.clipboardData);
        }
    };
    makeEventListener(document, "paste", paste, { capture: true });
}
