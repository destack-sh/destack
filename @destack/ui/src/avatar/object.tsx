import { Moment } from "@destack/db";
import userCircleDashedIcon from "@destack/icon/phosphor/user-circle-dashed";
import { Choice } from "@destack/object";
import * as style from "@destack/style";
import type { ObjectReference } from "@destack/sync";
import { color } from "@destack/theme/tokens.stylex";
import {
    type JSX,
    Loading,
    Show,
    untrack,
    useEnvironment,
    useLocale,
    useObject,
} from "@destack/view";
import { Avatar, AvatarFallback, type AvatarSize } from "./avatar.tsx";
import { Icon } from "../icon/index.ts";

/** The styles of an object's avatar: the outline for none. */
const styles = style.create({
    none: {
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

/** Render an object as the initials of its title on its color, a dashed outline for none. */
export function ObjectAvatar(properties: ObjectAvatarProperties): JSX.Element {
    return (
        <Show
            when={properties.reference}
            fallback={<Icon icon={userCircleDashedIcon} size="1.5em" xstyle={styles.none} />}
        >
            {(reference) => (
                <Loading fallback={<Avatar size={properties.size} />}>
                    <Found reference={reference()} size={properties.size} />
                </Loading>
            )}
        </Show>
    );
}

/** Render an object as its type presents it now, without initials where it is unread. */
function Found(properties: {
    /** The object. */
    readonly reference: ObjectReference;
    /** How large it shows. */
    readonly size: AvatarSize | undefined;
}): JSX.Element {
    // follow the object by its reference alone, as a subject's relation is no part of it
    const locale = useLocale();
    const environment = useEnvironment();
    const { packageId, type, scope, id } = untrack(() => properties.reference);
    const reference = { packageId, type, scope, id };
    const found = useObject(() => reference);

    // read its title and color as its type presents it
    const choice = () => {
        const object = found();

        return object === undefined
            ? undefined
            : Choice.object(object.type, reference, object.row, Moment.of(environment), locale);
    };

    return (
        <Avatar size={properties.size} color={choice()?.color}>
            <AvatarFallback>{Avatar.initials(choice()?.title ?? "")}</AvatarFallback>
        </Avatar>
    );
}
