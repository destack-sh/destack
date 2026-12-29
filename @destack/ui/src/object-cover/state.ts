import type { TimedOccurrence } from "@destack/object";
import type { PlainDate } from "@destack/schema";
import { Hue, type SwatchName } from "@destack/style";
import { ObjectReference } from "@destack/sync";
import {
    type Accessor,
    createMemo,
    type LookupObject,
    useEnvironment,
    useLocale,
    useObject,
    useObjectAppearance,
    useObjectStoreDescription,
} from "@destack/view";
import { isTelling } from "../object-item/index.ts";

/** The colors an object draws in. */
export interface ObjectColors {
    /** The object's own, such as its status's, else its ground's. */
    readonly own: Accessor<SwatchName>;
    /** The color of what it belongs to: its own if chosen, else its parent's or app's. */
    readonly ground: Accessor<SwatchName>;
}

/** Follow the colors of an object, by its type where neither it, its parent nor its app has one. */
export function useObjectColors(reference: Accessor<ObjectReference>): ObjectColors {
    // follow the object
    const own = useObjectAppearance(reference);
    const found = useObject(reference);

    // follow its parent, else the first object its card refers to, such as a task's project
    const near = createMemo(
        () => {
            // stay with the object until it is read
            const object = found();
            if (object === undefined) {
                return reference();
            }

            // read the first reference with a value
            const { type, row } = object;
            const name = type.card.find(
                (each) => type.fields[each]?.type === "reference" && isTelling(type, row, each),
            );
            const related = name === undefined ? undefined : type.value(row, name);

            return (
                type.parentReference(row) ??
                (related === undefined ? reference() : ObjectReference.parse(related))
            );
        },
        { equals: (one, other) => ObjectReference.isSame(one, other) },
    );
    const shared = useObjectAppearance(near);
    const neighbor = useObject(near);
    const nearby = () => (isChosen(neighbor()) ? shared()?.color : undefined);

    // read its app's own from the package
    const description = useObjectStoreDescription();
    const app = createMemo(async () => {
        // find the package among those the store serves
        const served = description();
        const { packageId } = reference();
        const serving = served.packages.filter((each) => each.packageId === packageId);
        const packages = await Promise.all(serving.map((each) => served.package(each)));

        return packages.find((each) => each !== undefined)?.color;
    });

    // take the first color chosen, else one by its type
    const ground = () =>
        (isChosen(found()) ? own()?.color : undefined) ??
        nearby() ??
        app() ??
        Hue.of(reference().type);

    return { own: () => own()?.color ?? ground(), ground };
}

/** Report whether people choose an object's color, where others show its state's. */
function isChosen(object: LookupObject | undefined): boolean {
    const declared = object?.type.presentation.color;

    return declared !== undefined && "field" in declared;
}

/** Follow when an object takes place in the person's time zone, by default first, if ever. */
export function useObjectOccurrence(
    object: Accessor<LookupObject>,
    date: Accessor<PlainDate | undefined> = () => undefined,
): Accessor<TimedOccurrence | undefined> {
    // read the date in the person's time zone
    const locale = useLocale();
    const { clock } = useEnvironment();

    return () => {
        // take the date given, else the first
        const { type, row } = object();
        const moment = { now: clock.now(), timeZone: locale().timeZone };
        const shown = date() ?? type.timed?.start(row, moment);

        return shown === undefined ? undefined : type.timed?.on(row, shown, moment);
    };
}
