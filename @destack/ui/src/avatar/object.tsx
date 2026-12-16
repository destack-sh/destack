import { Choice } from "@destack/object";
import * as style from "@destack/style";
import { ObjectReference } from "@destack/sync";
import { color } from "@destack/theme/tokens.stylex";
import {
    type Accessor,
    createMemo,
    type JSX,
    Loading,
    Show,
    useActionContext,
    useLocale,
    useObject,
} from "@destack/view";
import { Avatar, AvatarFallback, type AvatarSize } from "./avatar.tsx";
import { ChoiceIcon } from "../choice-icon/index.ts";
import { Icon } from "../icon/index.ts";

/** The styles of an object's avatar: the outline for none. */
const styles = style.create({
    none: {
        color: color.mutedForeground,
    },
    // gray an object's title that reads untitled, as an empty value's placeholder is
    untitled: {
        color: color.mutedForeground,
    },
});

/** The properties of an object's avatar. */
export interface ObjectAvatarProperties {
    /** The object, null for none, such as nobody a task is assigned to. */
    readonly reference: ObjectReference | null;
    /** How large it shows. */
    readonly size?: AvatarSize | undefined;
}

/** Render an object as its icon, else the initials of its title, a dashed outline for none. */
export function ObjectAvatar(properties: ObjectAvatarProperties): JSX.Element {
    return (
        <Show
            when={properties.reference}
            fallback={<Icon icon="circle-user-dashed" size="1.5em" xstyle={styles.none} />}
        >
            {(reference) => (
                <Loading fallback={<Avatar size={properties.size} />}>
                    <Found reference={reference()} size={properties.size} />
                </Loading>
            )}
        </Show>
    );
}

/** The properties of an object's title. */
export interface ObjectTitleProperties {
    /** The object. */
    readonly reference: ObjectReference;
}

/** Render an object's title as its type presents it, such as a comment's author. */
export function ObjectTitle(properties: ObjectTitleProperties): JSX.Element {
    return (
        <Loading>
            <Titled reference={properties.reference} />
        </Loading>
    );
}

/** Render an object as its type presents it now: its icon, else its initials, none while unread. */
function Found(properties: {
    /** The object. */
    readonly reference: ObjectReference;
    /** How large it shows. */
    readonly size: AvatarSize | undefined;
}): JSX.Element {
    const choice = useChoice(() => properties.reference);

    return (
        <Show
            when={choice()?.icon === undefined ? undefined : choice()}
            fallback={
                <Avatar size={properties.size} color={choice()?.color}>
                    <AvatarFallback>
                        {Avatar.initials(choice()?.title ?? "", properties.size ?? "default")}
                    </AvatarFallback>
                </Avatar>
            }
        >
            {(iconed) => <ChoiceIcon choice={iconed()} />}
        </Show>
    );
}

/** Render an object's title as its type presents it now, nothing where it is unread. */
function Titled(properties: {
    /** The object. */
    readonly reference: ObjectReference;
}): JSX.Element {
    const choice = useChoice(() => properties.reference);

    return (
        <span
            data-slot="object-title"
            {...style.attrs(choice()?.isUntitled === true && styles.untitled)}
        >
            {choice()?.title}
        </span>
    );
}

/** Follow how an object's type presents it now: its title, icon and color, absent while unread. */
export function useChoice(given: Accessor<ObjectReference>): Accessor<Choice | undefined> {
    // follow the object by its reference alone, as a subject's relation is no part of it
    const locale = useLocale();
    const context = useActionContext();
    const reference = createMemo(
        () => {
            const { packageId, type, scope, id } = given();

            return { packageId, type, scope, id };
        },
        { equals: (one, other) => ObjectReference.isSame(one, other) },
    );
    const found = useObject(reference);

    // follow the object that titles it, such as a tagging's tag
    const titling = useObject(() => {
        const object = found();
        const field = object?.type.titledBy;

        return object === undefined || field === undefined
            ? undefined
            : ObjectReference.parse(object.row[field]);
    });

    // read its title and color as its type presents it, or as the object titling it is
    return () => {
        // read the object and the one titling it, none before either loads
        const object = found();
        const titled = titling();

        // none while the object loads
        if (object === undefined) {
            return undefined;
        }
        // the object titling it
        else if (titled !== undefined) {
            return Choice.object(titled.type, reference(), titled.row, context(), locale());
        }
        // the object itself
        else if (object.type.titledBy === undefined) {
            return Choice.object(object.type, reference(), object.row, context(), locale());
        }
        // none while the object titling it loads
        else {
            return undefined;
        }
    };
}
