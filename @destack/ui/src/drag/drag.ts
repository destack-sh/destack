import { present } from "@destack/schema";
import type { Environment } from "@destack/environment";
import { type Direction, type Localization, type Message, t } from "@destack/locale";
import {
    type Accessor,
    createEffect,
    createMemo,
    createSignal,
    createUniqueId,
    flush,
    isTextField,
    onCleanup,
    type Setter,
} from "@destack/view";
import type { Transition } from "@destack/view/motion";
import { Move, type PointerType, requestMenu } from "../interaction/index.ts";
import { REST_DISTANCE } from "../interaction/interaction.ts";
import { mergeProperties } from "../render/index.ts";
import { Scroll } from "../position/index.ts";
import { inDocumentOrder } from "../collection/index.ts";
import type { DragItem } from "./item.ts";
import { NativeDrag } from "./native.ts";

/** The controls an item is made of, which lift it: a tab, or a control marked as its face. */
const FACES = "[role=tab], [data-drag-face]";

/** The milliseconds a finger rests on an item before it lifts, as iOS and Android wait. */
const LIFT_DELAY = 500;

/** The elements inside a lifted element that a press acts on instead: controls, links, fields. */
const INTERACTIVE =
    "button, a[href], input, select, textarea, label, summary, [contenteditable], [role=button], [role=menuitem], [role=checkbox], [role=switch], [role=link]";

/** What a drag does to its item. */
export type DragKind = "move" | "resize-start" | "resize-end" | "create" | "link";

/** A keyboard step along the flow of the text, in CSS's logical directions. */
export type DragStep = "block-start" | "block-end" | "inline-start" | "inline-end";

/** Where an item lands. */
export type DragTarget =
    | {
          /** A place in a list. */
          readonly kind: "list";
          /** The droppable. */
          readonly droppable: string;
          /** The place among the list's other items. */
          readonly index: number;
          /** The depth it lands at, where the list nests. */
          readonly depth?: number;
      }
    | {
          /** A cell of a grid. */
          readonly kind: "cell";
          /** The droppable. */
          readonly droppable: string;
          /** The cell's key, such as a date. */
          readonly key: string;
          /** The resource it lands on, such as a person's column. */
          readonly resource?: string;
      }
    | {
          /** A time on an axis. */
          readonly kind: "time";
          /** The droppable. */
          readonly droppable: string;
          /** The time, in milliseconds since the epoch. */
          readonly at: number;
          /** The resource it lands on, such as a person's row or column. */
          readonly resource?: string;
      }
    | {
          /** An edge of an item, which a link starts or ends at. */
          readonly kind: "edge";
          /** The droppable. */
          readonly droppable: string;
          /** The item's key. */
          readonly key: string;
          /** Which edge: the item's start or its end. */
          readonly edge: "start" | "end";
      }
    | {
          /** An item, which the dragged one lands onto. */
          readonly kind: "item";
          /** The droppable. */
          readonly droppable: string;
          /** The item's key. */
          readonly key: string;
      }
    | {
          /** A side of a place, or its middle. */
          readonly kind: "side";
          /** The droppable. */
          readonly droppable: string;
          /** The side. */
          readonly side: "start" | "end" | "top" | "bottom" | "middle";
      }
    | {
          /** Outside the page, where a drag of the platform's comes from and others may land. */
          readonly kind: "outside";
          /** The droppable, or the manager's own id for the platform's drags. */
          readonly droppable: string;
      };

/** The verbs of drag targets. */
export const DragTarget = {
    /** Report whether two targets are the same place. */
    isSame(left: DragTarget, right: DragTarget): boolean {
        // compare the droppable, then the place within it
        if (left.droppable !== right.droppable) {
            return false;
        } else if (left.kind === "list") {
            return (
                right.kind === "list" && left.index === right.index && left.depth === right.depth
            );
        } else if (left.kind === "cell") {
            return (
                right.kind === "cell" && left.key === right.key && left.resource === right.resource
            );
        } else if (left.kind === "item") {
            return right.kind === "item" && left.key === right.key;
        } else if (left.kind === "edge") {
            return right.kind === "edge" && left.key === right.key && left.edge === right.edge;
        } else if (left.kind === "side") {
            return right.kind === "side" && left.side === right.side;
        } else if (left.kind === "outside") {
            return right.kind === "outside";
        }
        // compare a time and its row
        else {
            return (
                right.kind === "time" && left.at === right.at && left.resource === right.resource
            );
        }
    },
};

/** A place an announcement describes. */
export type DragPlace =
    | {
          /** A position in a list. */
          readonly kind: "position";
          /** The position, from one. */
          readonly position: number;
          /** The number of positions. */
          readonly count: number;
          /** The list's name. */
          readonly list: string;
      }
    | {
          /** A labeled place. */
          readonly kind: "label";
          /** The label, such as Tuesday 14 May, 10:30. */
          readonly label: string;
      };

/** What draws the picture at the pointer: the page, or the browser in the browser's own drag. */
export type DragPicture = "page" | "browser";

/** What a drop does to the dragged item, after the platform's dropEffect: move or copy it. */
export type DragEffect = "move" | "copy";

/** A drag under way. */
export interface DragOperation {
    /** The dragged item. */
    readonly item: string;
    /** The draggable that lifted it. */
    readonly draggable: string;
    /** The kind of item, such as an event or a card, which droppables of other views tell apart. */
    readonly type: string;
    /** What the drag does to it. */
    readonly kind: DragKind;
    /** Whether a drop moves the item or copies it, a copy while Alt is down. */
    readonly effect: DragEffect;
    /** What moves it: a mouse, a pen, a finger or the keyboard. */
    readonly pointer: PointerType;
    /** What draws the picture of the item. */
    readonly picture: DragPicture;
    /** Where the item stood. */
    readonly from: DragTarget;
    /** Where the drag took the item: under the pointer as it began, else where the item stood. */
    readonly grab: DragTarget;
    /** Where it lands, absent outside every droppable. */
    readonly target: DragTarget | undefined;
    /** The horizontal distance a pointer moved it, zero on the keyboard. */
    readonly offsetX: number;
    /** The vertical distance a pointer moved it, zero on the keyboard. */
    readonly offsetY: number;
    /** What it brings from outside once it drops, nothing of an item of the page. */
    readonly items: readonly DragItem[];
}

/** What a drag takes. */
export interface DragSource {
    /** The id, unique in its manager. */
    readonly id: string;
    /** The item it drags. */
    readonly item: string;
    /** The kind of item. */
    readonly type: string;
    /** What a drag does to it. */
    readonly kind: DragKind;
    /** The name announcements call it by. */
    readonly label: () => string;
    /** The element that takes the focus back after a keyboard drag, none from outside. */
    readonly element: () => HTMLElement | undefined;
    /** Read where the item stands. */
    readonly home: () => DragTarget;
}

/** The options of a draggable. */
export interface DraggableOptions {
    /** The draggable's id, unique in its manager. */
    readonly id: string;
    /** The item it drags, its id unless several draggables drag one item. */
    readonly item?: string;
    /** The kind of item. */
    readonly type: string;
    /** What a drag does to it. */
    readonly kind: DragKind;
    /** The name announcements call it by. */
    readonly label: () => string;
    /** The element that takes the focus back after a keyboard drag. */
    readonly element: () => HTMLElement | undefined;
    /** Read where the item stands. */
    readonly home: () => DragTarget;
    /** Report whether the item stays where it is, which leaves it unlifted and plain. */
    readonly isDisabled?: () => boolean;
    /** Report whether a press lifts it, every one outside its controls by default. */
    readonly canLift?: (event: PointerEvent) => boolean;
}

/** The options of a droppable. */
export interface DroppableOptions {
    /** The droppable's id. */
    readonly id: string;
    /** The droppables a keyboard step crosses between. */
    readonly group: string;
    /** The axis its own steps follow. */
    readonly axis: "block" | "inline" | "both";
    /** The element, whose bounds take the pointer. */
    readonly element: () => HTMLElement | undefined;
    /** Where it takes the pointer: in its element by default, or outside the page. */
    readonly area?: "element" | "outside";
    /** Report whether an item may land here by a kind of drag. */
    readonly accepts: (source: DragSource, kind: DragKind) => boolean;
    /** Read the layout once as a drag lifts or scrolls. */
    readonly measure: (operation: DragOperation) => void;
    /** Find where a point lands. */
    readonly targetAt: (x: number, y: number, operation: DragOperation) => DragTarget | undefined;
    /** Step a target along the droppable's axis. */
    readonly step: (target: DragTarget, step: DragStep) => DragTarget | undefined;
    /** Enter from a neighbouring droppable's target. */
    readonly enter: (from: DragTarget) => DragTarget;
    /** Describe a target for announcements. */
    readonly describe: (target: DragTarget, operation: DragOperation) => DragPlace;
    /** Handle a drop on one of its targets other than where the item stood, settled once shown. */
    readonly drop: (operation: DragOperation & { readonly target: DragTarget }) => unknown;
    /** Read how high it floats over the others, zero by default. */
    readonly height?: () => number;
    /** Read the element that scrolls its items, its element's scrolling ancestor when absent. */
    readonly scroller?: () => HTMLElement | undefined;
    /** Bring a target into view as a keyboard drag steps there or cancels back to it. */
    readonly reveal?: (target: DragTarget, item: string) => void;
    /** Run its drops and the drags they end as view transitions, at once when absent. */
    readonly transition?: Transition;
}

/** An item a person drags. */
export class Draggable implements DragSource {
    /** The draggable's id, unique in its manager. */
    readonly id: string;
    /** The item it drags. */
    readonly item: string;
    /** The kind of item. */
    readonly type: string;
    /** What a drag does to it. */
    readonly kind: DragKind;
    /** The name announcements call it by. */
    readonly label: () => string;
    /** The element that takes the focus back after a keyboard drag. */
    readonly element: () => HTMLElement | undefined;
    /** Read where the item stands. */
    readonly home: () => DragTarget;
    /** The manager that follows its drags. */
    readonly #manager: DragManager;
    /** Report whether the item stays where it is. */
    readonly #isDisabled: (() => boolean) | undefined;
    /** The move that lifts it: a mouse or pen past the distance, a finger resting still. */
    readonly #move: Move;
    /** Whether the finger is still where it pressed. */
    #isResting = false;

    /** Create a draggable and add it to a manager until its owner goes. */
    constructor(options: DraggableOptions, manager: DragManager) {
        // copy the options
        this.id = options.id;
        this.item = options.item ?? options.id;
        this.type = options.type;
        this.kind = options.kind;
        this.label = options.label;
        this.element = options.element;
        this.home = options.home;
        this.#isDisabled = options.isDisabled;
        this.#manager = manager;
        manager.addDraggable(this);

        // lift it by one move for its life, however often its attributes are read
        this.#move = new Move(
            {
                delay: LIFT_DELAY,
                keys: [],
                isDisabled: () => this.isDisabled(),
                canStart: (event) =>
                    !isOnControl(event) &&
                    options.canLift?.(event) !== false &&
                    !(this.kind === "move" && isBrowserDrag(event)),
                onMoveStart: (event) => {
                    this.#isResting = event.pointerType === "touch" && this.kind === "move";
                    manager.lift(this.id, this.kind, event.pointerType);
                },
                onMove: (event) => {
                    this.#isResting &&= Math.hypot(event.offsetX, event.offsetY) <= REST_DISTANCE;
                    manager.follow(
                        event.clientX,
                        event.clientY,
                        event.offsetX,
                        event.offsetY,
                        event.altKey ? "copy" : "move",
                    );
                },
                onMoveEnd: (event) => {
                    // cancel the drag
                    if (event.isCancelled) {
                        manager.cancel();
                    }
                    // open the menu of what the finger pressed
                    else if (this.#isResting) {
                        manager.cancel();
                        const { clientX, clientY } = event;
                        const pressed = present(event.pressed, "what the finger pressed");
                        requestMenu(pressed, { clientX, clientY, buttons: 1 });
                    }
                    // drop the item
                    else {
                        manager.drop(event.altKey ? "copy" : "move");
                    }
                },
            },
            manager.environment.clock,
        );
    }

    /** Read whether the item is dragged. */
    isDragging(): boolean {
        return this.#manager.isDragging(this.item);
    }

    /** Report whether the item stays where it is. */
    isDisabled(): boolean {
        return this.#isDisabled?.() === true;
    }

    /** Read the handlers that lift it by pointer alone, the keys left to its element. */
    pointerAttributes() {
        const taking = { onDragStart: (event: DragEvent) => this.#take(event) };

        return mergeProperties(this.#move.attributes(), taking);
    }

    /** Lift the item with a drag of the browser that starts in the item's element. */
    #take(event: DragEvent): void {
        if (this.kind === "move" && !event.defaultPrevented && !this.isDisabled()) {
            this.#manager.lift(this.id, this.kind, "mouse", "browser");
        }
    }

    /** Read the handlers and state the element that lifts it spreads. */
    attributes(lifts: readonly string[]) {
        // lift, drop, cancel and step on the keys
        const manager = this.#manager;
        const keys = {
            onKeyDown: (event: KeyboardEvent) => this.#key(event, lifts),
            onBlur: () =>
                manager.current()?.pointer === "keyboard" ? manager.cancel() : undefined,
        };

        // describe the element and mark it while dragged
        const isDragging = () => this.isDragging();
        const isDisabled = () => this.isDisabled();
        const state = {
            get role(): "button" | undefined {
                return isDisabled() ? undefined : "button";
            },
            get "aria-roledescription"(): string | undefined {
                return isDisabled()
                    ? undefined
                    : manager.locale().render(t.context("title")`draggable`);
            },
            get "aria-describedby"(): string | undefined {
                return isDisabled() ? undefined : manager.instructionsId;
            },
            get "data-dragging"(): "" | undefined {
                return isDragging() ? "" : undefined;
            },
        };

        return mergeProperties(mergeProperties(state, keys), this.pointerAttributes());
    }

    /** Lift, drop, cancel or step a keyboard drag on a key pressed on the element. */
    #key(event: KeyboardEvent, lifts: readonly string[]): void {
        // leave the keys of a field in the item, and those on a disabled item between drags
        const manager = this.#manager;
        const isIdle = manager.current() === undefined;
        if (isIdle && (this.isDisabled() || isTextField(event.target))) {
            return;
        }

        // lift on a lifting key
        if (isIdle && lifts.includes(event.key)) {
            event.preventDefault();
            manager.lift(this.id, this.kind, "keyboard");
        }
        // else hand the key to the drag in progress
        else {
            manager.key(event);
        }
    }
}

/** A place items land in. */
export class Droppable {
    /** The droppable's id. */
    readonly id: string;
    /** The droppables a keyboard step crosses between. */
    readonly group: string;
    /** The axis its own steps follow. */
    readonly axis: "block" | "inline" | "both";
    /** The element, whose bounds take the pointer. */
    readonly element: DroppableOptions["element"];
    /** Where it takes the pointer. */
    readonly area: "element" | "outside";
    /** Report whether an item may land here by a kind of drag. */
    readonly accepts: DroppableOptions["accepts"];
    /** Read the layout once as a drag lifts or scrolls. */
    readonly measure: DroppableOptions["measure"];
    /** Find where a point lands. */
    readonly targetAt: DroppableOptions["targetAt"];
    /** Step a target along the droppable's axis. */
    readonly step: DroppableOptions["step"];
    /** Enter from a neighbouring droppable's target. */
    readonly enter: DroppableOptions["enter"];
    /** Describe a target for announcements. */
    readonly describe: DroppableOptions["describe"];
    /** Handle a drop on one of its targets. */
    readonly drop: DroppableOptions["drop"];
    /** Read how high it floats over the others. */
    readonly height: () => number;
    /** Read the element that scrolls its items, none for its element's scrolling ancestor. */
    readonly scroller: DroppableOptions["scroller"];
    /** Bring a target into view, none where every target shows. */
    readonly reveal: DroppableOptions["reveal"];
    /** Run its drops and the drags they end as view transitions, none to run them at once. */
    readonly transition: DroppableOptions["transition"];

    /** Create a droppable and add it to a manager until its owner goes. */
    constructor(options: DroppableOptions, manager: DragManager) {
        // copy the options
        this.id = options.id;
        this.group = options.group;
        this.axis = options.axis;
        this.element = options.element;
        this.area = options.area ?? "element";
        this.accepts = options.accepts;
        this.measure = options.measure;
        this.targetAt = options.targetAt;
        this.step = options.step;
        this.enter = options.enter;
        this.describe = options.describe;
        this.drop = options.drop;
        this.height = options.height ?? (() => 0);
        this.scroller = options.scroller;
        this.reveal = options.reveal;
        this.transition = options.transition;
        manager.addDroppable(this);
    }
}

/** A droppable's measured bounds and the scroller around it. */
interface Measured {
    /** The droppable. */
    readonly droppable: Droppable;
    /** Its bounds as the drag lifted or last scrolled. */
    readonly bounds: DOMRect;
    /** The nearest scrolling element around it. */
    readonly scroller: HTMLElement | undefined;
}

/** The drags of one view. */
export class DragManager {
    /** The id of the instructions every draggable points to. */
    readonly instructionsId: string;
    /** The drag under way. */
    readonly operation: Accessor<DragOperation | undefined>;
    /** The item the drag takes, which changes once per lift, not once per move. */
    readonly #item: Accessor<string | undefined>;
    /** The last announcement. */
    readonly announcement: Accessor<string>;
    /** The draggables by id. */
    readonly #draggables = new Map<string, DragSource>();
    /** The id of what comes from outside the page. */
    readonly #outside: string;
    /** The droppables by id. */
    readonly #droppables = new Map<string, Droppable>();
    /** The reader's locale. */
    readonly locale: Accessor<Localization>;
    /** The clock a finger's lift waits on and the display autoscroll steps with. */
    readonly environment: Environment<"display">;
    /** Replace the drag. */
    readonly #setOperation: Setter<DragOperation | undefined>;
    /** Replace the announcement. */
    readonly #setAnnouncement: Setter<string>;
    /** The drag as the last step left it, ahead of the signal's next flush. */
    #current: DragOperation | undefined = undefined;
    /** The accepting droppables measured as the drag lifted. */
    #measured: readonly Measured[] = [];
    /** The last pointer position. */
    #pointer: { readonly x: number; readonly y: number } | undefined = undefined;
    /** The wait for autoscroll's next frame. */
    #frame: AbortController | undefined = undefined;
    /** The listener that aims a pointer drag again as anything under it scrolls. */
    #scrolling: AbortController | undefined = undefined;
    /** The wait for the frame a scroll aims the drag again in, once the views under it render. */
    #aiming: AbortController | undefined = undefined;

    /** Create the drags of a view. */
    constructor(locale: Accessor<Localization>, environment: Environment<"display">) {
        // start with nothing dragged and nothing announced
        const [operation, setOperation] = createSignal<DragOperation | undefined>(undefined, {
            ownedWrite: true,
        });
        const [announcement, setAnnouncement] = createSignal("", { ownedWrite: true });
        this.instructionsId = createUniqueId();
        this.#outside = createUniqueId();
        this.operation = operation;
        this.#item = createMemo(() => operation()?.item);
        this.announcement = announcement;
        this.locale = locale;
        this.environment = environment;
        this.#setOperation = setOperation;
        this.#setAnnouncement = setAnnouncement;

        // stop scrolling once the manager goes
        onCleanup(() => this.#stopScroll());

        // take the platform's drags over the page
        createEffect(
            () => undefined,
            () => new NativeDrag(this).listen(document),
        );
    }

    /** Add a draggable until its owner goes. */
    addDraggable(draggable: Draggable): void {
        // replace one under the same id as a list mounts its new items before the old ones go
        this.#draggables.set(draggable.id, draggable);
        onCleanup(() => {
            if (this.#draggables.get(draggable.id) === draggable) {
                this.#draggables.delete(draggable.id);
            }
        });
    }

    /** Add a droppable until its owner goes. */
    addDroppable(droppable: Droppable): void {
        // replace one under the same id as a list mounts its new items before the old ones go
        this.#droppables.set(droppable.id, droppable);
        onCleanup(() => {
            if (this.#droppables.get(droppable.id) === droppable) {
                this.#droppables.delete(droppable.id);
            }
        });
    }

    /** Read the drag as its last step left it, ahead of the signal's next flush. */
    current(): DragOperation | undefined {
        return this.#current;
    }

    /** Read the id of the dragged item, none between drags, once per drag. */
    item(): string | undefined {
        return this.#item();
    }

    /** Read whether an item is dragged. */
    isDragging(item: string): boolean {
        return this.#item() === item;
    }

    /** Read where the pointer is, undefined without a pointer's drag. */
    pointer(): { readonly x: number; readonly y: number } | undefined {
        return this.#pointer;
    }

    /** Read the target the drag aims at inside a droppable. */
    targetIn(droppable: string): DragTarget | undefined {
        const target = this.operation()?.target;

        return target?.droppable === droppable ? target : undefined;
    }

    /** Lift a draggable where it stands. */
    lift(id: string, kind: DragKind, pointer: PointerType, picture: DragPicture = "page"): void {
        // refuse an unknown draggable, and leave a lift during another drag alone
        const draggable = this.#draggables.get(id);
        if (draggable === undefined) {
            throw new RangeError(`drag lift of unknown draggable '${id}'`);
        } else if (this.#current !== undefined) {
            return;
        }

        // start where it stands
        const element = present(draggable.element(), `the lifted draggable '${id}'`);
        this.#start(draggable, kind, pointer, picture, element.ownerDocument);
    }

    /** Take a drag of a type that enters a page from outside, where a droppable does. */
    enter(type: string, page: Document): boolean {
        // leave it during another drag, and where nothing takes it
        const home: DragTarget = { kind: "outside", droppable: this.#outside };
        const source: DragSource = {
            id: this.#outside,
            item: this.#outside,
            type,
            kind: "move",
            label: () => this.locale().render(t`the dragged item`),
            element: () => undefined,
            home: () => home,
        };
        const isTaken = [...this.#droppables.values()].some((each) => each.accepts(source, "move"));
        if (this.#current !== undefined || !isTaken) {
            return false;
        }

        // follow it as any other
        this.#draggables.set(source.id, source);
        this.#start(source, "move", "mouse", "browser", page);

        return true;
    }

    /** Start a drag, measuring every droppable that takes it. */
    #start(
        source: DragSource,
        kind: DragKind,
        pointer: PointerType,
        picture: DragPicture,
        page: Document,
    ): void {
        // start where it stands
        const from = source.home();
        const operation = {
            item: source.item,
            draggable: source.id,
            type: source.type,
            kind,
            effect: "move" as const,
            pointer,
            picture,
            from,
            grab: from,
            target: from.kind === "outside" ? undefined : from,
            offsetX: 0,
            offsetY: 0,
            items: [],
        };
        this.#set(operation);
        this.#measure(source, operation);
        if (from.kind !== "outside") {
            this.#announce("lift", operation);
        }

        // aim a pointer drag again whenever a scroller under it moves, by wheel or by autoscroll
        if (pointer !== "keyboard") {
            const scrolling = new AbortController();
            this.#scrolling = scrolling;
            page.addEventListener("scroll", () => this.#aimNextFrame(), {
                capture: true,
                passive: true,
                signal: scrolling.signal,
            });
        }
    }

    /** Follow a pointer to the target under it and scroll near a scroller's edge. */
    follow(x: number, y: number, offsetX: number, offsetY: number, effect: DragEffect): void {
        // aim at the innermost droppable under the pointer
        const operation = this.#current;
        if (operation === undefined || operation.pointer === "keyboard") {
            return;
        }
        const next = { ...operation, offsetX, offsetY, effect };
        const under = this.#measured.find((each) => isOver(each, x, y));
        const target = under?.droppable.targetAt(x, y, next);

        // take the target at the press, before any travel, as where the drag took the item
        const [pressX, pressY] = [x - offsetX, y - offsetY];
        const pressed = this.#measured.find((each) => isOver(each, pressX, pressY));
        const isFirst = operation.offsetX === 0 && operation.offsetY === 0;
        const still = { ...next, offsetX: 0, offsetY: 0 };
        const grab =
            (isFirst ? pressed?.droppable.targetAt(pressX, pressY, still) : undefined) ??
            operation.grab;
        const moved = { ...next, grab, target };
        this.#set(moved);

        // announce each new target the pointer reaches
        const last = operation.target;
        if (target !== undefined && (last === undefined || !DragTarget.isSame(target, last))) {
            this.#announce("move", moved);
        }

        // scroll while the pointer rests near an edge
        this.#pointer = { x, y };
        this.#scroll();
    }

    /** Report whether an element is in a droppable that accepts the drag. */
    accepts(element: Element): boolean {
        return this.#measured.some(
            ({ droppable }) => droppable.element()?.contains(element) === true,
        );
    }

    /** Aim the drag at no target. */
    leave(): void {
        if (this.#current?.target !== undefined) {
            this.#pointer = undefined;
            this.#set({ ...this.#current, target: undefined });
        }
    }

    /** Step a keyboard drag by an arrow key. */
    step(key: string): boolean {
        // read the arrow as a step along the text's flow
        const operation = this.#current;
        const step = stepOf(key, this.locale().direction);
        if (
            operation?.pointer !== "keyboard" ||
            step === undefined ||
            operation.target === undefined
        ) {
            return false;
        }

        // step within the droppable, or cross to its neighbour across its axis
        const target = operation.target;
        const droppable = this.#droppables.get(target.droppable);
        const inside = droppable?.step(target, step);
        const next =
            inside ?? (droppable === undefined ? undefined : this.#cross(droppable, target, step));
        if (next === undefined) {
            return false;
        }
        const moved = { ...operation, target: next };
        this.#set(moved);
        this.#droppables.get(next.droppable)?.reveal?.(next, operation.item);
        this.#announce("move", moved);

        return true;
    }

    /** Take a key of a drag in progress: drop, cancel with Escape, or step with an arrow. */
    key(event: KeyboardEvent): boolean {
        // leave every key alone while nothing is dragged
        if (this.#current === undefined) {
            return false;
        }
        // drop on Space or Enter, copying with Alt
        else if (event.key === " " || event.key === "Enter") {
            this.drop(event.altKey ? "copy" : "move");
        }
        // cancel on Escape
        else if (event.key === "Escape") {
            this.cancel();
        }
        // step on the arrow keys, leaving any other key alone
        else if (!this.step(event.key)) {
            return false;
        }
        event.preventDefault();

        return true;
    }

    /** Drop the dragged item, moving it or copying it, with what it brings from outside. */
    drop(effect: DragEffect, items: readonly DragItem[] = []): void {
        // announce where the item landed
        const current = this.#current;
        if (current === undefined) {
            return;
        }
        const operation = { ...current, effect, items };
        this.#set(operation);
        this.#announce(operation.target === undefined ? "cancel" : "drop", operation);

        // read the droppable a drop at another target goes to
        const target = operation.target;
        const isMoved = target !== undefined && !DragTarget.isSame(target, operation.from);
        const droppable = isMoved ? this.#droppables.get(target.droppable) : undefined;
        if (isMoved && droppable === undefined) {
            throw new TypeError(`drag target's droppable '${target.droppable}' is gone`);
        }

        // hand on the drop and end the drag in one change, as HTML's drop precedes dragend
        const change = async (): Promise<void> => {
            // end the drag even when the drop fails, then wait for the drop to show
            let dropped: unknown;
            try {
                dropped =
                    droppable === undefined || target === undefined
                        ? undefined
                        : droppable.drop({ ...operation, target });
            } finally {
                this.#end();
            }
            await dropped;

            // render the owner's move, then give the focus back to the moved item
            if (operation.pointer === "keyboard") {
                flush();
                this.#draggables.get(operation.draggable)?.element()?.focus();
            }
        };
        this.#run(droppable ?? this.#droppables.get(operation.from.droppable), change);
    }

    /** Put the dragged item back where it stood. */
    cancel(): void {
        const operation = this.#current;
        if (operation !== undefined) {
            // bring a keyboard drag's item back into view at its place
            if (operation.pointer === "keyboard") {
                this.#droppables
                    .get(operation.from.droppable)
                    ?.reveal?.(operation.from, operation.item);
            }
            if (operation.from.kind !== "outside") {
                this.#announce("cancel", operation);
            }

            // end the drag, its preview going back where the item stood
            this.#run(this.#droppables.get(operation.from.droppable), () => this.#end());
        }
    }

    /** Run a drop's change as a transition of a droppable, at once for one without. */
    #run(droppable: Droppable | undefined, change: () => unknown): void {
        // hand it to the droppable's transition
        const transition = droppable?.transition;
        if (transition !== undefined) {
            transition(change);
            return;
        }

        // run it now, reporting a failure the change settles with
        Promise.resolve(change()).catch(reportError);
    }

    /** Find the target one droppable over across a droppable's axis. */
    #cross(droppable: Droppable, target: DragTarget, step: DragStep): DragTarget | undefined {
        // cross only on steps across the droppable's own axis
        const isBlockStep = step === "block-start" || step === "block-end";
        if (droppable.axis === "both" || (droppable.axis === "block") === isBlockStep) {
            return undefined;
        }

        // enter the neighbour in document order within the group
        const operation = this.#current;
        const draggable =
            operation === undefined ? undefined : this.#draggables.get(operation.draggable);
        const siblings = inDocumentOrder(
            [...this.#droppables.values()].filter(
                (each) =>
                    each.group === droppable.group &&
                    operation !== undefined &&
                    draggable !== undefined &&
                    each.accepts(draggable, operation.kind),
            ),
            (each) => each.element(),
        );
        const offset = step === "block-end" || step === "inline-end" ? 1 : -1;
        const neighbour = siblings[siblings.indexOf(droppable) + offset];

        return neighbour?.enter(target);
    }

    /** Measure the droppables that take what is dragged. */
    #measure(source: DragSource, operation: DragOperation): void {
        // read each accepting droppable's layout and bounds once
        const accepting = [...this.#droppables.values()].filter((each) =>
            each.accepts(source, operation.kind),
        );
        const measured = accepting.flatMap((droppable) => {
            const element = droppable.element();
            droppable.measure(operation);

            return element === undefined
                ? []
                : [
                      {
                          droppable,
                          bounds: element.getBoundingClientRect(),
                          scroller: droppable.scroller?.() ?? Scroll.parentOf(element),
                      },
                  ];
        });

        // order those over the others first, then nested ones, by how deep they are
        const depths = new Map(
            measured.map(({ droppable }) => [droppable, depthOf(droppable.element())]),
        );
        this.#measured = measured.toSorted(
            ({ droppable: left }, { droppable: right }) =>
                right.height() - left.height() ||
                (depths.get(right) ?? 0) - (depths.get(left) ?? 0),
        );
    }

    /** Scroll the scroller under the pointer while it rests near an edge. */
    #scroll(): void {
        // scroll a pointer drag only, once per frame
        const operation = this.#current;
        const pointer = this.#pointer;
        if (
            operation === undefined ||
            operation.pointer === "keyboard" ||
            pointer === undefined ||
            this.#frame !== undefined
        ) {
            return;
        }

        // find, along each axis, the nearest scroller under the pointer near its edge that way
        const under = this.#measured.find(
            (each) =>
                each.scroller !== undefined &&
                each.droppable.area === "element" &&
                contains(each.bounds, pointer.x, pointer.y),
        );
        let [deltaX, deltaY] = [0, 0];
        let [scrollerX, scrollerY]: (HTMLElement | undefined)[] = [undefined, undefined];
        for (
            let each = under?.scroller;
            each !== undefined && (scrollerX === undefined || scrollerY === undefined);
            each = each.parentElement === null ? undefined : Scroll.parentOf(each.parentElement)
        ) {
            // read how far into the scroller's edges the pointer reaches on the axes it scrolls
            const bounds = each.getBoundingClientRect();
            const { overflowX, overflowY } = getComputedStyle(each);
            const x = Scroll.isScrolling(overflowX)
                ? roomFor(
                      Scroll.edgeSpeed(pointer.x, bounds.left, bounds.right),
                      each.scrollLeft,
                      each.scrollWidth - each.clientWidth,
                  )
                : 0;
            const y = Scroll.isScrolling(overflowY)
                ? roomFor(
                      Scroll.edgeSpeed(pointer.y, bounds.top, bounds.bottom),
                      each.scrollTop,
                      each.scrollHeight - each.clientHeight,
                  )
                : 0;

            // take the scroller for each axis it moves along first
            if (scrollerX === undefined && x !== 0) {
                [scrollerX, deltaX] = [each, x];
            }
            if (scrollerY === undefined && y !== 0) {
                [scrollerY, deltaY] = [each, y];
            }
        }
        if (scrollerX === undefined && scrollerY === undefined) {
            return;
        }

        // scroll on the next frame unless the drag ends first
        const frame = new AbortController();
        this.#frame = frame;
        const step = () => {
            // scroll each axis's scroller by its edge's speed, whose scroll aims the drag again
            this.#frame = undefined;
            scrollerX?.scrollBy(deltaX, 0);
            scrollerY?.scrollBy(0, deltaY);
        };

        // wait for the frame
        void this.environment.display.frame(frame.signal).then(step, (error: unknown) => {
            if (!frame.signal.aborted) {
                throw error;
            }
        });
    }

    /** Aim the drag again on the next frame, once per frame, after the scrolled views render. */
    #aimNextFrame(): void {
        // wait for one frame at a time
        if (this.#aiming !== undefined) {
            return;
        }
        const aiming = new AbortController();
        this.#aiming = aiming;

        // aim once the frame comes, unless the drag ends first
        void this.environment.display.frame(aiming.signal).then(
            () => {
                this.#aiming = undefined;
                this.#aim();
            },
            (error: unknown) => {
                if (!aiming.signal.aborted) {
                    throw error;
                }
            },
        );
    }

    /** Measure the droppables again and aim from the latest pointer, as they scrolled under it. */
    #aim(): void {
        // aim a drag the pointer leads, with its draggable still added
        const current = this.#current;
        const draggable =
            current === undefined ? undefined : this.#draggables.get(current.draggable);
        const latest = this.#pointer;
        if (draggable !== undefined && current !== undefined && latest !== undefined) {
            this.#measure(draggable, current);
            this.follow(latest.x, latest.y, current.offsetX, current.offsetY, current.effect);
        }
    }

    /** End the drag and its scrolling. */
    #end(): void {
        // clear the drag, its measures, its scrolling and its listener
        this.#set(undefined);
        this.#draggables.delete(this.#outside);
        this.#measured = [];
        this.#pointer = undefined;
        this.#stopScroll();
        this.#scrolling?.abort();
        this.#scrolling = undefined;
        this.#aiming?.abort();
        this.#aiming = undefined;
    }

    /** Stop a pending autoscroll frame. */
    #stopScroll(): void {
        this.#frame?.abort();
        this.#frame = undefined;
    }

    /** Replace the drag. */
    #set(operation: DragOperation | undefined): void {
        this.#current = operation;
        this.#setOperation(operation);
    }

    /** Write the live region's announcement of a drag's step in the reader's language. */
    #announce(step: "lift" | "move" | "drop" | "cancel", operation: DragOperation): void {
        // read the item's name and where it stands
        const item = this.#draggables.get(operation.draggable)?.label() ?? operation.item;
        const target = step === "cancel" ? operation.from : operation.target;
        const droppable = target === undefined ? undefined : this.#droppables.get(target.droppable);
        const place = target === undefined ? undefined : droppable?.describe(target, operation);
        this.#setAnnouncement(this.locale().render(announcementOf(step, item, place)));
    }
}

/** Write the announcement of a drag's step at a place, or over no place outside every droppable. */
function announcementOf(
    step: "lift" | "move" | "drop" | "cancel",
    item: string,
    place: DragPlace | undefined,
): Message {
    // announce a position in a list
    if (place?.kind === "position") {
        const { position, count, list } = place;
        if (step === "lift") {
            return t`Picked up ${item}, position ${position} of ${count} in ${list}.`;
        } else if (step === "move") {
            return t`${item} moved to position ${position} of ${count} in ${list}.`;
        } else if (step === "drop") {
            return t`${item} dropped at position ${position} of ${count} in ${list}.`;
        }

        return t`Move canceled. ${item} is back at position ${position} of ${count} in ${list}.`;
    }
    // announce a labeled place
    else if (place?.kind === "label") {
        const { label } = place;
        if (step === "lift") {
            return t`Picked up ${item}, ${label}.`;
        } else if (step === "move") {
            return t`${item} moved to ${label}.`;
        } else if (step === "drop") {
            return t`${item} dropped at ${label}.`;
        }

        return t`Move canceled. ${item} is back at ${label}.`;
    }

    // announce no place while the item is outside every droppable
    return t`${item} is not over a drop target.`;
}

/** Read an arrow key as a step along the text's flow, left and right mirrored in right-to-left. */
function stepOf(key: string, direction: Direction): DragStep | undefined {
    // read up and down along the block axis
    if (key === "ArrowUp") {
        return "block-start";
    } else if (key === "ArrowDown") {
        return "block-end";
    }
    // read left and right along the inline axis, by the text's direction
    else if (key === "ArrowLeft") {
        return direction === "rtl" ? "inline-end" : "inline-start";
    } else if (key === "ArrowRight") {
        return direction === "rtl" ? "inline-start" : "inline-end";
    }

    return undefined;
}

/** Count the elements around an element. */
function depthOf(element: Element | undefined): number {
    // walk up to the document
    let depth = 0;
    for (let each = element?.parentElement ?? null; each !== null; each = each.parentElement) {
        depth += 1;
    }

    return depth;
}

/** Report whether a point is where a droppable takes it. */
function isOver({ droppable, bounds }: Measured, x: number, y: number): boolean {
    // look past the page's own sides
    const view = droppable.element()?.ownerDocument.defaultView;
    if (droppable.area === "outside" && view !== undefined && view !== null) {
        return x < 0 || y < 0 || x > view.innerWidth || y > view.innerHeight;
    }

    return contains(bounds, x, y);
}

/** Report whether a point lies within bounds. */
function contains(bounds: DOMRect, x: number, y: number): boolean {
    return x >= bounds.left && x <= bounds.right && y >= bounds.top && y <= bounds.bottom;
}

/** Read a scroll speed where the scroller has room that way, none at its end. */
function roomFor(speed: number, offset: number, end: number): number {
    return (speed > 0 && Math.abs(offset) >= end) || (speed < 0 && offset <= 0) ? 0 : speed;
}

/** Report whether the browser drags what a mouse or a pen presses. */
function isBrowserDrag({ currentTarget, pointerType, target }: PointerEvent): boolean {
    const source = target instanceof Element ? target.closest("[draggable=true]") : null;

    return (
        pointerType !== "touch" && currentTarget instanceof Node && currentTarget.contains(source)
    );
}

/** Report whether a press lands on a control inside the pressed element, which acts instead. */
function isOnControl(event: PointerEvent): boolean {
    const control = event.target instanceof Element ? event.target.closest(INTERACTIVE) : null;

    return (
        control !== null &&
        control !== event.currentTarget &&
        // lift an item by the control it is made of
        !control.matches(FACES) &&
        event.currentTarget instanceof Node &&
        event.currentTarget.contains(control)
    );
}
