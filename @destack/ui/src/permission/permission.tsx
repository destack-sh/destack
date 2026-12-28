import {
    COMMENTER_ROLE,
    EDITOR_ROLE,
    OWNER_ROLE,
    PRESENT,
    type RolePermission,
    VIEWER_ROLE,
} from "@destack/access";
import { type Localization, type Message, t } from "@destack/locale";
import { type ObjectType, TEXT_READ } from "@destack/object";
import type { IconName } from "@destack/icon";
import * as style from "@destack/style";
import { ObjectTypeReference } from "@destack/sync";
import { color, size, space } from "@destack/theme/tokens.stylex";
import { text } from "@destack/theme/text";
import { createSignal, createUniqueId, For, type JSX, Show, useLocale } from "@destack/view";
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
    ItemGroup,
    ItemMedia,
    ItemTitle,
} from "../item/index.ts";
import { Popover, PopoverContent, PopoverTrigger } from "../popover/index.ts";
import { Switch } from "../switch/index.ts";
import { tableControl } from "../table/index.ts";
import { AppAccess, type Level } from "./access.ts";

/** What each level lets people do. */
const LEVEL_TITLES: Readonly<Record<Level | "none" | "custom", Message>> = {
    none: t.context("label")`No access`,
    viewer: t.context("label")`Can view`,
    commenter: t.context("label")`Can comment`,
    editor: t.context("label")`Can edit`,
    manager: t.context("label")`Full access`,
    custom: t.context("label")`Custom`,
};

/** The icon of each level, that of the predefined role giving it. */
const LEVEL_ICONS: Readonly<Record<Level | "none" | "custom", IconName>> = {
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

/** The permissions that come with viewing. */
const VIEW_PERMISSIONS: ReadonlySet<string> = new Set([PRESENT, TEXT_READ, "list"]);

/** The styles of a permission list. */
const styles = style.create({
    // indent each level by the media and gap of the row above
    nested: (depth: number) => ({
        paddingInlineStart: `calc(${space[4]} + ${String(depth)} * (${size[1]} + ${space[2]}))`,
    }),
    // line the rows up with the popup's own inset
    popup: { marginInline: `calc(-1 * ${space[4]})`, marginBlock: `calc(-1 * ${space[2]})` },
    // set icons in the width of the avatars of other rows
    media: { width: size[1] },
    // set a fixed level where the menu of another starts and ends
    fixed: {
        display: "flex",
        alignItems: "center",
        gap: space[2],
        paddingInline: space.controlSm,
        color: color.mutedForeground,
    },
    quiet: { color: color.mutedForeground },
});

/** An app whose permissions a list shows. */
export interface PermissionApp {
    /** The app's package, null for types that share theirs with others the list leaves out. */
    readonly packageId: RolePermission["packageId"];
    /** The app's title. */
    readonly title: string;
    /** The app's icon. */
    readonly icon: IconName;
    /** The app's object types. */
    readonly types: readonly ObjectType[];
}

/** The properties of a permission list. */
export interface PermissionListProperties {
    /** The apps, in order. */
    readonly apps: readonly PermissionApp[];
    /** The permissions given. */
    readonly value: readonly RolePermission[];
    /** Give other permissions, absent for a list no one changes. */
    readonly onValueChange?: (value: readonly RolePermission[]) => void;
}

/** Render the rows of an item group: a level for each app, opening to its types. */
export function PermissionList(properties: PermissionListProperties): JSX.Element {
    const locale = useLocale();

    return (
        <>
            <For each={properties.apps} keyed={(app) => app.packageId ?? app.title}>
                {(app) => {
                    const access = () =>
                        new AppAccess(app().types, app().packageId, properties.value);

                    return (
                        <PermissionRow
                            title={app().title}
                            icon={app().icon}
                            access={access()}
                            onValueChange={properties.onValueChange}
                        >
                            <For
                                each={app().types}
                                keyed={(type) => ObjectTypeReference.key(type.typeReference)}
                            >
                                {(type) => (
                                    <PermissionRow
                                        title={titleOf(type(), locale())}
                                        icon={type().declared.icon ?? "box"}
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
                    );
                }}
            </For>
        </>
    );
}

/** Render what a role gives in one line, a level for each app, opening the list to change it. */
export function PermissionButton(properties: PermissionListProperties): JSX.Element {
    // write one level the role has everywhere, else that of each app it reaches
    const locale = useLocale();
    const levels = () =>
        properties.apps.map(({ title, types, packageId }) => ({
            title,
            level: new AppAccess(types, packageId, properties.value).level(),
        }));
    const everywhere = () =>
        new AppAccess(
            properties.apps.flatMap(({ types }) => types),
            null,
            properties.value,
        ).level();
    const line = () =>
        levels()
            .filter(({ level }) => level !== "none")
            .map(({ title, level }) => `${title}: ${locale().render(LEVEL_TITLES[level])}`)
            .join(" · ");

    return (
        <Popover>
            <PopoverTrigger
                render={(attributes) => (
                    <Button
                        {...attributes}
                        variant="ghost"
                        size="sm"
                        xstyle={[tableControl.cell, everywhere() === "none" && styles.quiet]}
                    />
                )}
            >
                <Icon icon={LEVEL_ICONS[everywhere()]} />
                {everywhere() === "custom" ? line() : locale().render(LEVEL_TITLES[everywhere()])}
            </PopoverTrigger>
            <PopoverContent align="start" width="wide">
                <ItemGroup xstyle={styles.popup}>
                    <PermissionList {...properties} />
                </ItemGroup>
            </PopoverContent>
        </Popover>
    );
}

/** Render the level of an app or a type, opening to the rows inside it. */
function PermissionRow(properties: {
    /** What the app or the type is called. */
    readonly title: string;
    /** Its icon. */
    readonly icon: IconName;
    /** What the role gives on the app. */
    readonly access: AppAccess;
    /** The type, absent for the app. */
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

/** Render the level of an app or a type, as a menu where it can change. */
function LevelMenu(properties: {
    /** What the app or the type is called. */
    readonly title: string;
    /** What the role gives on the app. */
    readonly access: AppAccess;
    /** The type, absent for the app. */
    readonly type?: ObjectType | undefined;
    /** Give other permissions, absent where they are fixed. */
    readonly onValueChange?: PermissionListProperties["onValueChange"];
}): JSX.Element {
    // offer no access, then every level that differs
    const locale = useLocale();
    const level = () => properties.access.level(properties.type);
    const title = () => locale().render(LEVEL_TITLES[level()]);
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
                <span {...style.attrs(text.sm, styles.fixed)}>
                    <Icon icon={LEVEL_ICONS[level()]} />
                    {title()}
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
                                    {locale().render(LEVEL_TITLES[each])}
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
    /** What the role gives on the app. */
    readonly access: AppAccess;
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
    const own = type.grantable.filter((name) => !VIEW_PERMISSIONS.has(name));
    const standard = [...PERMISSION_TITLES.keys()].filter((name) => own.includes(name));

    return [...standard, ...own.filter((name) => !PERMISSION_TITLES.has(name))];
}

/** Title a type by its objects, such as "Pages". */
function titleOf(type: ObjectType, locale: Localization): string {
    return locale.capitalize(locale.render(type.declared.title, { count: 0 }));
}
