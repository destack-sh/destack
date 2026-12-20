import { type ObjectAppearance, PresentableField } from "@destack/object";
import * as style from "@destack/style";
import { ObjectReference } from "@destack/sync";
import { color } from "@destack/theme/tokens.stylex";
import {
    type Accessor,
    createMemo,
    type JSX,
    Loading,
    ObjectLookupContext,
    Show,
    useActionContext,
    useContext,
    useLocale,
    useObject,
} from "@destack/view";
import {
    Avatar,
    AvatarFallback,
    AvatarImage,
    type AvatarShape,
    type AvatarSize,
} from "./avatar.tsx";
import { ObjectIcon } from "../choice-icon/index.ts";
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
    /** Its shape, round by default. */
    readonly shape?: AvatarShape | undefined;
    /** The styles a caller adds, such as filling a tile. */
    readonly xstyle?: style.Styles;
}

/** Render an object as its icon, else the initials of its title, a dashed outline for none. */
export function ObjectAvatar(properties: ObjectAvatarProperties): JSX.Element {
    return (
        <Show
            when={properties.reference}
            fallback={<Icon icon="circle-user-dashed" size="1.5em" xstyle={styles.none} />}
        >
            {(reference) => (
                <Loading
                    fallback={
                        <Avatar
                            size={properties.size}
                            shape={properties.shape}
                            xstyle={properties.xstyle}
                        />
                    }
                >
                    <Found
                        reference={reference()}
                        size={properties.size}
                        shape={properties.shape}
                        xstyle={properties.xstyle}
                    />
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

/** Render an object as its type presents it now: its image or glyph, else its initials. */
function Found(properties: {
    /** The object. */
    readonly reference: ObjectReference;
    /** How large it shows. */
    readonly size: AvatarSize | undefined;
    /** Its shape. */
    readonly shape: AvatarShape | undefined;
    /** The styles a caller adds. */
    readonly xstyle: style.Styles | undefined;
}): JSX.Element {
    // follow how the object appears
    const appearance = useObjectAppearance(() => properties.reference);

    // follow the object whose icon is a file
    const lookup = useContext(ObjectLookupContext);
    const image = () => {
        const icon = appearance()?.icon;

        return icon !== undefined && "file" in icon ? icon.file : undefined;
    };
    const object = useObject(() => (image() === undefined ? undefined : properties.reference));

    // address the image below the store of the object's type
    const source = () => {
        const [row, file] = [object(), image()];

        return row === undefined || file === undefined || lookup === null
            ? undefined
            : lookup.address(row, PresentableField.icon, file);
    };

    return (
        <Show
            when={appearance()?.icon !== undefined && image() === undefined && appearance()}
            fallback={
                <Avatar
                    size={properties.size}
                    shape={properties.shape}
                    color={appearance()?.color}
                    xstyle={properties.xstyle}
                >
                    <Show when={source()}>
                        {(address) => <AvatarImage src={address()} alt="" />}
                    </Show>
                    <AvatarFallback>
                        {Avatar.initials(appearance()?.title ?? "", properties.size ?? "default")}
                    </AvatarFallback>
                </Avatar>
            }
        >
            {(iconed) => (
                <Avatar
                    size={properties.size}
                    shape={properties.shape}
                    color={iconed().color}
                    xstyle={properties.xstyle}
                >
                    <AvatarFallback>
                        <ObjectIcon reference={properties.reference} appearance={iconed()} />
                    </AvatarFallback>
                </Avatar>
            )}
        </Show>
    );
}

/** Render an object's title as its type presents it now, nothing where it is unread. */
function Titled(properties: {
    /** The object. */
    readonly reference: ObjectReference;
}): JSX.Element {
    const appearance = useObjectAppearance(() => properties.reference);

    return (
        <span
            data-slot="object-title"
            {...style.attrs(appearance()?.isUntitled === true && styles.untitled)}
        >
            {appearance()?.title}
        </span>
    );
}

/** Follow how an object appears through its type or the object titling it, none while unread. */
export function useObjectAppearance(
    given: Accessor<ObjectReference>,
): Accessor<ObjectAppearance | undefined> {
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

    // read how it appears as its type presents it, or as the object titling it does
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
            return titled.type.appearance(titled.row, context(), locale());
        }
        // the object itself
        else if (object.type.titledBy === undefined) {
            return object.type.appearance(object.row, context(), locale());
        }
        // none while the object titling it loads
        else {
            return undefined;
        }
    };
}
