import {
    COMMENTER_ROLE,
    EDITOR_ROLE,
    OWNER_ROLE,
    type RolePermission,
    VIEWER_ROLE,
} from "@destack/access";
import { type Localization, type Message, t } from "@destack/locale";
import { AccessPresentation, AccessLevel, type ObjectType } from "@destack/object";
import type { IconName } from "@destack/icon";
import * as style from "@destack/style";
import { ObjectTypeReference } from "@destack/sync";
import { color, size, space } from "@destack/theme/tokens.stylex";
import { text } from "@destack/theme/text";
import {
    createSignal,
    createUniqueId,
    For,
    type JSX,
    Loading,
    Show,
    useLocale,
} from "@destack/view";
import { Button } from "../button/index.ts";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuMedia,
    DropdownMenuRadioGroup,
    DropdownMenuRadioItem,
    DropdownMenuTrigger,
} from "../dropdown-menu/index.ts";
import { Icon } from "../icon/index.ts";
import {
    Item,
    ItemActions,
    ItemButton,
    ItemContent,
    ItemDescription,
    ItemMedia,
    ItemTitle,
} from "../item/index.ts";
import { Skeleton } from "../skeleton/index.ts";
import { Switch } from "../switch/index.ts";
import { Hint } from "../tooltip/index.ts";
import { TypeAccess } from "./access.ts";

/** The icon of each level, that of the predefined role giving it. */
const LEVEL_ICONS: Readonly<Record<AccessLevel | "none" | "custom", IconName>> = {
    none: "ban",
    viewer: VIEWER_ROLE.icon.icon,
    commenter: COMMENTER_ROLE.icon.icon,
    editor: EDITOR_ROLE.icon.icon,
    manager: OWNER_ROLE.icon.icon,
    custom: "sliders-horizontal",
};

/** What each standard permission lets people do, in the order shown. */
const PERMISSION_TITLES = new Map<string, Message>([
    ["read", t.context("label")`View`],
    ["comment", t.context("label")`Comment`],
    ["create", t.context("label")`Create`],
    ["write", t.context("label")`Edit`],
    ["delete", t.context("label")`Delete`],
    ["share", t.context("label")`Share`],
    ["manage", t.context("label")`Manage access`],
]);

/** The icon of each action somebody may do alone. */
const ACTION_ICONS: Readonly<Record<string, IconName>> = {
    create: "plus",
    delete: "trash-2",
    share: "user-plus",
    manage: OWNER_ROLE.icon.icon,
    use: "check",
    connect: "cable",
    run: "play",
    open: "app-window",
    apply: "refresh-cw",
    publish: "upload",
    record: "video",
    receive: "download",
};

/** The styles of a permission list. */
const styles = style.create({
    // indent each level by the media and gap of the row above
    nested: (depth: number) => ({
        paddingInlineStart: `calc(${space[4]} + ${String(depth)} * (${size[1]} + ${space[2]}))`,
    }),
    // set icons in the width of the avatars of other rows
    media: { width: size[1] },
    level: {
        display: "flex",
        alignItems: "center",
        gap: space[2],
        color: color.mutedForeground,
    },
    // set a fixed level where the menu of another starts and ends
    inset: { paddingInline: space.controlSm },
    quiet: { color: color.mutedForeground },
    // stand in for a level's icon and word
    waiting: { width: size[4], height: space[4] },
    mark: { display: "inline-flex", alignItems: "center", gap: space[1] },
});

/** Object types whose permissions a list shows together, such as those of a package. */
export interface PermissionGroup {
    /** The package of the types, null where other types of it are left out. */
    readonly packageId: RolePermission["packageId"];
    /** The title. */
    readonly title: string;
    /** The icon. */
    readonly icon: IconName;
    /** The object types, pending while they are read, null where they cannot be read. */
    readonly types: readonly ObjectType[] | null;
}

/** The properties of a permission list. */
export interface PermissionListProperties {
    /** The groups, in order. */
    readonly groups: readonly PermissionGroup[];
    /** The permissions given. */
    readonly value: readonly RolePermission[];
    /** Give other permissions, absent for a list no one changes. */
    readonly onValueChange?: (value: readonly RolePermission[]) => void;
}

/** Render the rows of an item group: a level for each group, opening to its types. */
export function PermissionList(properties: PermissionListProperties): JSX.Element {
    return (
        <>
            <For each={properties.groups} keyed={(group) => group.packageId ?? group.title}>
                {(group) => (
                    <Loading fallback={<PlainRow {...group()} level={<LevelSkeleton />} />}>
                        <Show
                            when={group().types}
                            fallback={<PlainRow {...group()} level={<LevelMissing />} />}
                        >
                            {(types) => (
                                <PermissionTypes
                                    group={group()}
                                    types={types()}
                                    value={properties.value}
                                    onValueChange={properties.onValueChange}
                                />
                            )}
                        </Show>
                    </Loading>
                )}
            </For>
        </>
    );
}

/** Render the level of a group whose types are read, opening to its types. */
function PermissionTypes(properties: {
    /** The group. */
    readonly group: Pick<PermissionGroup, "packageId" | "title" | "icon">;
    /** Its types. */
    readonly types: readonly ObjectType[];
    /** The permissions given. */
    readonly value: readonly RolePermission[];
    /** Give other permissions. */
    readonly onValueChange: PermissionListProperties["onValueChange"];
}): JSX.Element {
    const locale = useLocale();
    const access = () =>
        new TypeAccess(properties.types, properties.group.packageId, properties.value);

    return (
        <Show when={properties.types.length > 0}>
            <PermissionRow
                title={properties.group.title}
                icon={properties.group.icon}
                access={access()}
                onValueChange={properties.onValueChange}
            >
                <For
                    each={properties.types}
                    keyed={(type) => ObjectTypeReference.key(type.typeReference)}
                >
                    {(type) => (
                        <PermissionRow
                            title={titleOf(type(), locale())}
                            icon={type().declared.icon ?? "shapes"}
                            access={access()}
                            type={type()}
                            onValueChange={properties.onValueChange}
                        >
                            <For each={permissionsOf(type())}>
                                {(name) => (
                                    <PermissionSwitch
                                        access={access()}
                                        type={type()}
                                        name={name}
                                        onValueChange={properties.onValueChange}
                                    />
                                )}
                            </For>
                        </PermissionRow>
                    )}
                </For>
            </PermissionRow>
        </Show>
    );
}

/** Render a group without its types, with what stands in the place of its level. */
function PlainRow(properties: {
    /** The title. */
    readonly title: string;
    /** The icon. */
    readonly icon: IconName;
    /** What stands in the place of the level. */
    readonly level: JSX.Element;
}): JSX.Element {
    return (
        <Item size="xs" xstyle={styles.nested(0)}>
            <ItemMedia xstyle={styles.media}>
                <Icon icon={properties.icon} />
            </ItemMedia>
            <ItemContent>
                <ItemTitle>{properties.title}</ItemTitle>
            </ItemContent>
            <ItemActions>
                <span {...style.attrs(styles.inset)}>{properties.level}</span>
            </ItemActions>
        </Item>
    );
}

/** Render the place of a level while it is read. */
function LevelSkeleton(): JSX.Element {
    return <Skeleton aria-hidden="true" xstyle={styles.waiting} />;
}

/** Render that a level cannot be read. */
function LevelMissing(): JSX.Element {
    const locale = useLocale();

    return (
        <span {...style.attrs(text.sm, styles.level)}>
            {locale().render(t.context("label")`Not available`)}
        </span>
    );
}

/** Render the level a role gives everywhere, custom where the groups differ. */
export function PermissionLevel(
    properties: Pick<PermissionListProperties, "groups" | "value">,
): JSX.Element {
    const level = () => {
        // read a role with every permission without the types
        if (TypeAccess.isEverything(properties.value)) {
            return "manager" as const;
        }

        // read every group, and state no level while one is missing
        const types = properties.groups.map((group) => group.types);
        const known = types.filter((each) => each !== null);

        return known.length < types.length
            ? undefined
            : new TypeAccess(known.flat(), null, properties.value).level();
    };

    return (
        <Loading fallback={<LevelSkeleton />}>
            <Show when={level()} fallback={<LevelMissing />}>
                {(known) => <LevelText level={known()} />}
            </Show>
        </Loading>
    );
}

/** Render what somebody may do with one kind of thing as a row of an item group. */
export function PermissionItem(properties: {
    /** The access. */
    readonly access: AccessPresentation;
}): JSX.Element {
    // write what asks first, the limits and the end below the title
    const locale = useLocale();
    const notes = () => AccessPresentation.notes(properties.access, locale()).join(" · ");

    return (
        <Item size="xs">
            <ItemMedia xstyle={styles.media}>
                <Icon icon={properties.access.icon ?? "shapes"} />
            </ItemMedia>
            <ItemContent>
                <ItemTitle>{AccessPresentation.things(properties.access, locale())}</ItemTitle>
                <Show when={notes()}>{(line) => <ItemDescription>{line()}</ItemDescription>}</Show>
            </ItemContent>
            <Show when={properties.access.actions.length > 0}>
                <ItemActions>
                    <ActionText access={properties.access} />
                </ItemActions>
            </Show>
        </Item>
    );
}

/** Render what somebody may do with one kind of thing as its icon and the thing. */
export function AccessMark(properties: {
    /** The access. */
    readonly access: AccessPresentation;
}): JSX.Element {
    // write the actions into the hint of the icon
    const locale = useLocale();
    const things = () => AccessPresentation.things(properties.access, locale());
    const icon = () => {
        const level = AccessLevel.of(properties.access.actions);

        return level === undefined ? iconOf(properties.access) : LEVEL_ICONS[level];
    };
    const actions = () => {
        const notes = AccessPresentation.notes(properties.access, locale());

        return [AccessPresentation.actions(properties.access, locale()), ...notes].join(" · ");
    };

    return (
        <Hint text={actions()}>
            {(hint) => (
                <span
                    {...hint}
                    role="img"
                    tabindex="0"
                    aria-label={`${things()}: ${actions()}`}
                    {...style.attrs(styles.mark)}
                >
                    <Icon icon={icon()} />
                    {things()}
                </span>
            )}
        </Hint>
    );
}

/** Render the level some actions give, else the actions themselves. */
function ActionText(properties: { readonly access: AccessPresentation }): JSX.Element {
    // find the level that gives the same
    const locale = useLocale();
    const level = () => AccessLevel.of(properties.access.actions);

    return (
        <Show
            when={level()}
            fallback={
                <span {...style.attrs(text.sm, styles.level)}>
                    <Icon icon={iconOf(properties.access)} />
                    {AccessPresentation.actions(properties.access, locale())}
                </span>
            }
        >
            {(known) => <LevelText level={known()} />}
        </Show>
    );
}

/** Read the icon of a single action, the one of a custom level for others. */
function iconOf({ actions }: AccessPresentation): IconName {
    const [only, ...others] = actions;
    const known = only === undefined ? undefined : ACTION_ICONS[only];

    return others.length > 0 || known === undefined ? LEVEL_ICONS.custom : known;
}

/** Render the level of a group or a type, opening to the rows inside it. */
function PermissionRow(properties: {
    /** What the group or the type is called. */
    readonly title: string;
    /** Its icon. */
    readonly icon: IconName;
    /** What the role gives on the group. */
    readonly access: TypeAccess;
    /** The type, absent for the group. */
    readonly type?: ObjectType;
    /** Give other permissions. */
    readonly onValueChange: PermissionListProperties["onValueChange"];
    /** The rows inside it. */
    readonly children: JSX.Element;
}): JSX.Element {
    // open the row to what is inside it
    const [isOpen, setOpen] = createSignal(false, { ownedWrite: true });

    return (
        <>
            <Item size="xs" xstyle={styles.nested(properties.type === undefined ? 0 : 1)}>
                <ItemMedia xstyle={styles.media}>
                    <Icon icon={properties.icon} />
                </ItemMedia>
                <ItemContent>
                    <ItemTitle>
                        <ItemButton
                            aria-expanded={isOpen() ? "true" : "false"}
                            onClick={() => setOpen((open) => !open)}
                        >
                            {properties.title}
                        </ItemButton>
                        <Icon
                            icon={isOpen() ? "chevron-down" : "chevron-right"}
                            xstyle={styles.quiet}
                        />
                    </ItemTitle>
                </ItemContent>
                <ItemActions>
                    <LevelMenu
                        title={properties.title}
                        access={properties.access}
                        type={properties.type}
                        onValueChange={properties.onValueChange}
                    />
                </ItemActions>
            </Item>
            <Show when={isOpen()}>{properties.children}</Show>
        </>
    );
}

/** Render the icon and the title of a level. */
function LevelText(properties: { readonly level: AccessLevel | "none" | "custom" }): JSX.Element {
    const locale = useLocale();

    return (
        <span {...style.attrs(text.sm, styles.level)}>
            <Icon icon={LEVEL_ICONS[properties.level]} />
            {locale().render(AccessLevel.titles[properties.level])}
        </span>
    );
}

/** Render the level of a group or a type, as a menu where it can change. */
function LevelMenu(properties: {
    /** What the group or the type is called. */
    readonly title: string;
    /** What the role gives on the group. */
    readonly access: TypeAccess;
    /** The type, absent for the group. */
    readonly type?: ObjectType | undefined;
    /** Give other permissions, absent where they are fixed. */
    readonly onValueChange?: PermissionListProperties["onValueChange"];
}): JSX.Element {
    // offer no access, then every level that differs
    const locale = useLocale();
    const level = () => properties.access.level(properties.type);
    const title = () => locale().render(AccessLevel.titles[level()]);
    const choices = () => ["none" as const, ...properties.access.levels(properties.type)];
    const choose = (value: string) => {
        const next = choices().find((each) => each === value);
        if (next !== undefined) {
            properties.onValueChange?.(properties.access.withLevel(next, properties.type));
        }
    };

    return (
        <Show
            when={properties.onValueChange !== undefined}
            fallback={
                <span {...style.attrs(styles.inset)}>
                    <LevelText level={level()} />
                </span>
            }
        >
            <DropdownMenu>
                <DropdownMenuTrigger
                    render={(attributes) => (
                        <Button
                            {...attributes}
                            variant="ghost"
                            size="sm"
                            aria-label={`${properties.title}: ${title()}`}
                            xstyle={level() === "none" && styles.quiet}
                        />
                    )}
                >
                    <Icon icon={LEVEL_ICONS[level()]} />
                    {title()}
                    <Icon icon="chevron-down" />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                    <DropdownMenuRadioGroup
                        aria-label={properties.title}
                        value={level()}
                        onValueChange={choose}
                    >
                        <For each={choices()}>
                            {(each) => (
                                <DropdownMenuRadioItem value={each}>
                                    <DropdownMenuMedia>
                                        <Icon icon={LEVEL_ICONS[each]} />
                                    </DropdownMenuMedia>
                                    {locale().render(AccessLevel.titles[each])}
                                </DropdownMenuRadioItem>
                            )}
                        </For>
                    </DropdownMenuRadioGroup>
                </DropdownMenuContent>
            </DropdownMenu>
        </Show>
    );
}

/** Render one permission of a type as a switch, fixed where another includes it. */
function PermissionSwitch(properties: {
    /** What the role gives on the group. */
    readonly access: TypeAccess;
    /** The type. */
    readonly type: ObjectType;
    /** The permission. */
    readonly name: string;
    /** Give other permissions. */
    readonly onValueChange: PermissionListProperties["onValueChange"];
}): JSX.Element {
    // title it by its verb
    const locale = useLocale();
    const id = createUniqueId();
    const title = () => {
        const standard = PERMISSION_TITLES.get(properties.name);

        return standard === undefined
            ? locale().capitalize(properties.name.replaceAll("-", " "))
            : locale().render(standard);
    };
    const give = (isGiven: boolean) => {
        const { access, type, name } = properties;
        properties.onValueChange?.(access.withPermission(type, name, isGiven));
    };

    return (
        <Item size="xs" xstyle={styles.nested(2)}>
            <ItemContent>
                <ItemTitle id={id}>{title()}</ItemTitle>
                <Show when={properties.access.isOnApproval(properties.type, properties.name)}>
                    <ItemDescription>
                        {locale().render(t.context("label")`After approval`)}
                    </ItemDescription>
                </Show>
            </ItemContent>
            <ItemActions>
                <Switch
                    aria-labelledby={id}
                    size="sm"
                    checked={properties.access.has(properties.type, properties.name)}
                    disabled={
                        properties.onValueChange === undefined ||
                        properties.access.isIncluded(properties.type, properties.name)
                    }
                    onCheckedChange={give}
                />
            </ItemActions>
        </Item>
    );
}

/** List the permissions people choose on a type, the standard ones first. */
function permissionsOf(type: ObjectType): readonly string[] {
    const own = type.grantable.filter((name) => !AccessLevel.viewing.has(name));
    const standard = [...PERMISSION_TITLES.keys()].filter((name) => own.includes(name));

    return [...standard, ...own.filter((name) => !PERMISSION_TITLES.has(name))];
}

/** Title a type by its objects, such as "Pages". */
function titleOf(type: ObjectType, locale: Localization): string {
    return locale.capitalize(locale.render(type.declared.title, { count: 0 }));
}
