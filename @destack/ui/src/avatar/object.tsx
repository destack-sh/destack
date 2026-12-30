import { principal } from "@destack/access";
import { argument, t } from "@destack/locale";
import { ObjectAppearance, PresentableField } from "@destack/object";
import * as style from "@destack/style";
import { ObjectReference, Subject } from "@destack/sync";
import { color, space, weight } from "@destack/theme/tokens.stylex";
import {
    type JSX,
    Boundary,
    Loading,
    ObjectLookupContext,
    omit,
    Show,
    useContext,
    useLocale,
    useObject,
    useObjectAppearance,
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

/** The styles of an object's avatar and title. */
const styles = style.create({
    none: {
        color: color.mutedForeground,
    },
    automatic: {
        color: color.mutedForeground,
    },
    // gray an object's title that reads untitled, as an empty value's placeholder is
    untitled: {
        color: color.mutedForeground,
    },
    // show the address beside the name
    address: {
        marginInlineStart: space[2],
        fontWeight: weight.regular,
        color: color.mutedForeground,
    },
});

/** The properties of an object's avatar. */
export interface ObjectAvatarProperties {
    /** The object, null for none, such as nobody a task is assigned to. */
    readonly reference: ObjectReference | null;
    /** The name a contact's source gives. */
    readonly name?: string | undefined;
    /** How large it shows. */
    readonly size?: AvatarSize | undefined;
    /** Its shape, round by default. */
    readonly shape?: AvatarShape | undefined;
    /** Its identifier, such as for the label of a button around it. */
    readonly id?: string | undefined;
    /** The role of an avatar without a title beside it, which then says its object's title. */
    readonly role?: "img" | undefined;
    /** The styles a caller adds, such as filling a tile. */
    readonly xstyle?: style.Styles;
}

/**
 * Render an object as its icon, else the initials of its title, a dashed outline for none.
 *
 * Assistive technology skips it without a role, as a title beside it says who it is.
 */
export function ObjectAvatar(properties: ObjectAvatarProperties): JSX.Element {
    const locale = useLocale();

    return (
        <Show
            when={properties.reference}
            fallback={<Icon icon="circle-user-dashed" size="1.5em" xstyle={styles.none} />}
        >
            {(reference) => (
                <Boundary
                    ungranted="ask"
                    fallback={() => (
                        <Avatar
                            aria-hidden="true"
                            size={properties.size}
                            shape={properties.shape}
                            xstyle={properties.xstyle}
                        >
                            <AvatarFallback>
                                <ObjectIcon
                                    reference={reference()}
                                    appearance={ObjectAppearance.absent("failed", locale())}
                                />
                            </AvatarFallback>
                        </Avatar>
                    )}
                >
                    <Loading
                        fallback={
                            <Avatar
                                aria-hidden="true"
                                size={properties.size}
                                shape={properties.shape}
                                xstyle={properties.xstyle}
                            />
                        }
                    >
                        <Found
                            reference={reference()}
                            name={properties.name}
                            size={properties.size}
                            shape={properties.shape}
                            id={properties.id}
                            role={properties.role}
                            xstyle={properties.xstyle}
                        />
                    </Loading>
                </Boundary>
            )}
        </Show>
    );
}

/** The title of what a space makes by itself, such as a scheduled backup. */
const AUTOMATIC = t.context("label")`Automatic`;

/** Render who an object is from as an avatar, a space by the icon of what it makes by itself. */
export function BylineAvatar(properties: ObjectAvatarProperties): JSX.Element {
    return (
        <Show when={isSpace(properties.reference)} fallback={<ObjectAvatar {...properties} />}>
            <Avatar aria-hidden="true" size={properties.size} xstyle={properties.xstyle}>
                <AvatarFallback>
                    <Icon icon="timer" />
                </AvatarFallback>
            </Avatar>
        </Show>
    );
}

/** Render who an object is from by the title, a space as automatic. */
export function BylineTitle(properties: ObjectTitleProperties): JSX.Element {
    const locale = useLocale();

    return (
        <Show when={isSpace(properties.reference)} fallback={<ObjectTitle {...properties} />}>
            <span {...style.attrs(styles.automatic)}>{locale().render(AUTOMATIC)}</span>
        </Show>
    );
}

/** Report whether an object is a space. */
function isSpace(reference: ObjectReference | null | undefined): boolean {
    return reference !== null && reference !== undefined && principal.space.is(reference);
}

/** The properties of a subject's avatar. */
export interface SubjectAvatarProperties {
    /** The subject: one principal, or everyone in a group or an account. */
    readonly subject: Subject;
    /** How large it shows. */
    readonly size?: AvatarSize | undefined;
}

/** Render a subject as its object, but everyone in an account as people. */
export function SubjectAvatar(properties: SubjectAvatarProperties): JSX.Element {
    return (
        <Show
            when={isEveryone(properties.subject)}
            fallback={
                <ObjectAvatar
                    reference={Subject.object(properties.subject)}
                    size={properties.size}
                />
            }
        >
            <Avatar aria-hidden="true" size={properties.size}>
                <AvatarFallback>
                    <Icon icon="users" />
                </AvatarFallback>
            </Avatar>
        </Show>
    );
}

/** Read a subject's title as its object's, or as everyone in an account. */
export function useSubjectTitle(subject: () => Subject): () => string | undefined {
    // follow the title of the object
    const locale = useLocale();
    const appearance = useObjectAppearance(() => Subject.object(subject()));

    return () => {
        const title = appearance()?.title;

        return title !== undefined && isEveryone(subject())
            ? locale().render(t.context("label")`Everyone in ${argument("account")}`, {
                  account: title,
              })
            : title;
    };
}

/** Render a subject's title, such as of a member of a space. */
export function SubjectTitle(properties: { readonly subject: Subject }): JSX.Element {
    const title = useSubjectTitle(() => properties.subject);

    return (
        <Show
            when={isEveryone(properties.subject)}
            fallback={<ObjectTitle reference={Subject.object(properties.subject)} />}
        >
            {title()}
        </Show>
    );
}

/** Report whether a subject is everyone in an account. */
function isEveryone(subject: Subject): boolean {
    return subject.relation !== undefined && !principal.group.is(Subject.object(subject));
}

/** The properties of an object's title. */
export interface ObjectTitleProperties {
    /** The object. */
    readonly reference: ObjectReference;
    /** The name a contact's source gives. */
    readonly name?: string | undefined;
}

/** Render an object's title as its type presents it, such as a comment's author. */
export function ObjectTitle(properties: ObjectTitleProperties): JSX.Element {
    const locale = useLocale();

    return (
        <Boundary
            ungranted="ask"
            fallback={() => (
                <span data-slot="object-title">
                    {ObjectAppearance.absent("failed", locale()).title}
                </span>
            )}
        >
            <Loading fallback={null}>
                <Titled reference={properties.reference} name={properties.name} />
            </Loading>
        </Boundary>
    );
}

/** Render an object as its type presents it now: its image or glyph, else its initials. */
function Found(properties: {
    /** The object. */
    readonly reference: ObjectReference;
    /** The name a contact's source gives. */
    readonly name: string | undefined;
    /** How large it shows. */
    readonly size: AvatarSize | undefined;
    /** Its shape. */
    readonly shape: AvatarShape | undefined;
    /** Its identifier. */
    readonly id: string | undefined;
    /** The role of an avatar without a title beside it. */
    readonly role: "img" | undefined;
    /** The styles a caller adds. */
    readonly xstyle: style.Styles | undefined;
}): JSX.Element {
    // follow how the object appears
    const appearance = useObjectAppearance(
        () => properties.reference,
        () => properties.name,
    );

    // say its title where none stands beside it
    const label = () => (properties.role === undefined ? undefined : appearance()?.title);

    // draw its icon without its color, which the disc has
    const glyph = () => {
        const shown = appearance();

        return shown === undefined ? undefined : omit(shown, "color", "isPortrait");
    };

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
            when={appearance()?.icon !== undefined && image() === undefined}
            fallback={
                <Avatar
                    id={properties.id}
                    role="img"
                    aria-label={label()}
                    aria-hidden={label() === undefined ? "true" : undefined}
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
            {/* Icon in the label color, on a disc in the object's */}
            <Avatar
                id={properties.id}
                role="img"
                aria-label={label()}
                aria-hidden={label() === undefined ? "true" : undefined}
                size={properties.size}
                shape={properties.shape}
                color={appearance()?.color}
                xstyle={properties.xstyle}
            >
                <AvatarFallback>
                    <ObjectIcon reference={properties.reference} appearance={glyph()} />
                </AvatarFallback>
            </Avatar>
        </Show>
    );
}

/** Render an object's title as its type presents it now, nothing where it is unread. */
function Titled(properties: {
    /** The object. */
    readonly reference: ObjectReference;
    /** The name a contact's source gives. */
    readonly name: string | undefined;
}): JSX.Element {
    const appearance = useObjectAppearance(
        () => properties.reference,
        () => properties.name,
    );
    const address = () =>
        principal.contact.is(properties.reference) ? appearance()?.description : undefined;

    return (
        <span
            data-slot="object-title"
            {...style.attrs(appearance()?.isUntitled === true && styles.untitled)}
        >
            {appearance()?.title}

            {/* Address of a named contact */}
            <Show when={address()}>
                {(value) => <span {...style.attrs(styles.address)}>{value()}</span>}
            </Show>
        </span>
    );
}
