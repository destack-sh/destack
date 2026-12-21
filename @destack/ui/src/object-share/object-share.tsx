import { anyone, Contact, type PredefinedRole, Role } from "@destack/access";
import { argument, type Message, t } from "@destack/locale";
import * as style from "@destack/style";
import { color, space, weight } from "@destack/theme/tokens.stylex";
import { text } from "@destack/theme/text";
import {
    type Choice,
    ChoiceValue,
    type ObjectRow,
    type ObjectType,
    relationship,
    Shareable,
    type ShareableType,
} from "@destack/object";
import { JsonValue, present, schema } from "@destack/schema";
import { ObjectReference, Subject } from "@destack/sync";
import {
    createMemo,
    createSignal,
    For,
    type JSX,
    Show,
    useActionContext,
    useActions,
    useClient,
    useLocale,
    useMount,
    useObjectAppearance,
    usePrincipals,
    useQuery,
    useSubjects,
} from "@destack/view";
import { LINK_PARAMETER, ObjectPath } from "@destack/view/declare";
import { writeClipboard } from "@destack/view/primitives/clipboard";
import { Avatar, AvatarFallback, ObjectAvatar } from "../avatar/index.ts";
import { Button } from "../button/index.ts";
import { Cluster } from "../cluster/index.ts";
import { ChoiceIcon } from "../choice-icon/index.ts";
import {
    Combobox,
    ComboboxContent,
    ComboboxCreate,
    ComboboxEmpty,
    ComboboxInput,
    ComboboxItem,
} from "../combobox/index.ts";
import { Item, ItemActions, ItemContent, ItemGroup, ItemMedia, ItemTitle } from "../item/index.ts";
import {
    Popover,
    PopoverContent,
    PopoverHeader,
    PopoverTitle,
    PopoverTrigger,
} from "../popover/index.ts";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuRadioGroup,
    DropdownMenuRadioItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "../dropdown-menu/index.ts";
import { Icon } from "../icon/index.ts";
import { Stack } from "../stack/index.ts";
import { useToast } from "../toast/index.ts";

/** The styles of a share menu. */
const styles = style.create({
    // title a group of rows as quietly as the inspector does
    heading: {
        margin: 0,
        color: color.mutedForeground,
        fontWeight: weight.medium,
    },
    // line the rows' media up with the headings, their hover reaching the menu's edge
    rows: {
        marginInline: `calc(-1 * ${space[4]})`,
    },
    // read the access choice as the row's title, with its menu's chevron
    access: {
        display: "inline-flex",
        alignItems: "center",
        gap: space[1],
        padding: 0,
        borderWidth: 0,
        backgroundColor: "transparent",
        font: "inherit",
        fontWeight: weight.medium,
        color: "inherit",
        cursor: "pointer",
    },
    // name a principal's kind beside its title, quietly
    kind: {
        marginInlineStart: space[2],
        color: color.mutedForeground,
        fontWeight: weight.regular,
    },
    // read a row's role menu or action as quietly as a fixed role
    quiet: {
        color: color.mutedForeground,
        fontWeight: weight.regular,
    },
    // line a fixed role up with the menus beside it
    role: {
        paddingInline: space.controlSm,
        color: color.mutedForeground,
        whiteSpace: "nowrap",
    },
});

/** The roles in the list of people, owners first. */
const RANKED = [Role.OWNER, Role.EDITOR, Role.COMMENTER, Role.VIEWER] as const;

/** A predefined role, by identifier. */
type RoleId = (typeof RANKED)[number];

/** The roles a share menu offers, highest first, without owner. */
const ROLES = [Role.EDITOR, Role.COMMENTER, Role.VIEWER] as const;

/** The title of each predefined role. */
const ROLE_TITLES: { readonly [Name in PredefinedRole["name"]]: Message } = {
    owner: t.context("label")`Owner`,
    editor: t.context("label")`Can edit`,
    commenter: t.context("label")`Can comment`,
    viewer: t.context("label")`Can view`,
};

/** What each principal type besides a person is called in a list of people. */
const KINDS: Readonly<Record<string, Message>> = {
    agent: t.context("label")`Agent`,
};

/** The role each permission reaches for a principal without a relationship, highest first. */
const PERMISSION_ROLES = [
    ["manage", Role.OWNER],
    ["write", Role.EDITOR],
    ["comment", Role.COMMENTER],
    ["read", Role.VIEWER],
] as const;

/** The principal type of an app. */
const APP_TYPE = "installation";

/** A role a subject has on the object. */
const Share = schema.object({
    /** The relationship. */
    id: schema.string().min(1),
    /** The subject, subject set or wildcard. */
    subject: Subject,
    /** The predefined role, owner included. */
    role: schema.enum(RANKED),
});

/** A role a subject has on the object. */
type Share = schema.Infer<typeof Share>;

/** The properties of an object's share menu. */
export interface ObjectShareProperties {
    /** The object's type. */
    readonly object: ObjectType;
    /** The object. */
    readonly row: ObjectRow;
}

/** Render a shareable object's Share button. */
export function ObjectShareButton(properties: ObjectShareProperties): JSX.Element {
    const locale = useLocale();

    return (
        <Show when={Shareable.is(properties.object) ? properties.object : undefined} keyed>
            {(object) => (
                <Popover>
                    <PopoverTrigger
                        render={(attributes) => (
                            <Button {...attributes} variant="ghost" size="sm" />
                        )}
                    >
                        <Icon icon="user-plus" />
                        {locale().render(t.context("action")`Share`)}
                    </PopoverTrigger>
                    <ObjectShare object={object} row={properties.row} />
                </Popover>
            )}
        </Show>
    );
}

/** Render an object's share menu. */
function ObjectShare(properties: {
    /** The object's type. */
    readonly object: ShareableType;
    /** The object. */
    readonly row: ObjectRow;
}): JSX.Element {
    // follow the object's relationships through roles
    const locale = useLocale();
    const actions = useActions();
    const client = useClient({ relationship, shared: properties.object });
    const reference = () => properties.object.reference(properties.row.scope, properties.row.id);
    const rows = useQuery(() =>
        client.relationship.findMany({ where: { objectKey: ObjectReference.key(reference()) } }),
    );
    const isEditable = useQuery(() =>
        client.relationship.check({
            object: reference(),
            permission: present(
                properties.object.policy.definition.grantedBy,
                `the sharing permission of ${properties.object.name}`,
            ),
        }),
    );
    const isManager = useQuery(() =>
        client.relationship.check({ object: reference(), permission: "manage" }),
    );

    // offer the roles up to the person's own, highest first
    const isWriter = useQuery(() =>
        client.relationship.check({ object: reference(), permission: "write" }),
    );
    const isCommenter = useQuery(() =>
        client.relationship.check({ object: reference(), permission: "comment" }),
    );
    const offered = () =>
        ROLES.filter((role) =>
            role === Role.EDITOR ? isWriter() : role === Role.COMMENTER ? isCommenter() : true,
        );
    const highest = () => present(offered()[0], "the highest role the person may give");
    const shares = createMemo(() =>
        rows().flatMap(({ id, subject, roleId, relation }) => {
            // read a share role, or the owner relation of the object's owner field
            const role = relation === "owner" ? Role.OWNER : Role.predefined(roleId)?.id;

            return role === undefined ? [] : [Share.parse({ id, subject, role })];
        }),
    );
    const people = () =>
        shares()
            .filter((each) => !Subject.isWildcard(each.subject))
            .toSorted((one, other) => RANKED.indexOf(one.role) - RANKED.indexOf(other.role));
    const link = () => shares().find((each) => Subject.isWildcard(each.subject));

    // follow who holds each permission, through the object or the scopes around it
    const holders = Object.fromEntries(
        PERMISSION_ROLES.map(([permission]) => [
            permission,
            useSubjects(reference, () => permission),
        ]),
    );
    const access = createMemo(() => {
        // skip the principals a relationship lists
        const listed = new Set(people().map((each) => Subject.key(each.subject)));
        const seen = new Set<string>();
        const entries: { subject: ObjectReference; role: RoleId }[] = [];

        // give each principal the highest role its permissions reach
        for (const [permission, role] of PERMISSION_ROLES) {
            for (const subject of holders[permission]?.() ?? []) {
                const key = Subject.key(subject);
                if (!listed.has(key) && !seen.has(key) && !Subject.isWildcard(subject)) {
                    seen.add(key);
                    entries.push({ subject, role });
                }
            }
        }

        return entries;
    });

    // address the object at the shell's origin, else the page's
    const mount = useMount();
    const address = () => {
        const origin = mount().host?.origin ?? document.location.origin;

        return new URL(ObjectPath.of(reference()), origin);
    };

    // offer the principals without access
    const principals = createMemo(usePrincipals());
    const choices = () => {
        const keys = new Set(people().map((each) => Subject.key(each.subject)));

        return principals().filter((choice) => !keys.has(Subject.key(Subject.parse(choice.value))));
    };

    // grant a chosen principal the default role at once
    const [anchor, setAnchor] = createSignal<HTMLElement | null>(null, { ownedWrite: true });
    const start = (method: string, given: Readonly<Record<string, unknown>>) => {
        const action = properties.object.action(method);
        actions.start(
            action,
            anchor(),
            JsonValue.object({ ...action.on([reference()]), ...given }),
        );
    };
    const [chosenKey, setChosenKey] = createSignal<string | undefined>(undefined, {
        ownedWrite: true,
    });
    const add = (key: string | null | undefined) => {
        const chosen = choices().find((choice) => choiceKey(choice) === key);
        if (chosen !== undefined) {
            start("grant", {
                role: highest(),
                subject: Subject.parse(chosen.value),
            });
        }
        setChosenKey(undefined);
    };

    // copy an address, telling the person
    const toaster = useToast();
    const copy = async (url: URL) => {
        await writeClipboard(url.href);
        toaster.info(locale().render(t.context("title")`Link copied`), {});
    };

    // copy the address with the link's secret
    const copySecret = async (current: Share) => {
        // read the secret
        const shared = await client.shared.link({
            scope: properties.row.scope,
            id: properties.row.id,
            relationshipId: current.id,
        });

        // copy the address with it
        const url = address();
        url.searchParams.set(LINK_PARAMETER, shared.secret);
        await copy(url);
    };

    // copy the link
    const copyLink = () => {
        const current = isEditable() ? link() : undefined;
        const copied = current === undefined ? copy(address()) : copySecret(current);
        copied.catch((error: unknown) => {
            toaster.error(locale().render(t.context("title")`Could not copy the link`), {});
            reportError(error);
        });
    };

    // share by a link with a new secret
    const share = (role: RoleId) => {
        start("grant", {
            role,
            subject: anyone.reference("*", "*"),
            isLink: true,
        });
    };

    // grant a typed email
    const addEmail = (typed: string) => {
        // refuse text that is no email
        const email = schema.email().safeParse(typed.trim());
        if (!email.success) {
            toaster.info(locale().render(t.context("title")`Enter a person or an email`), {});
            return;
        }

        // grant the default role
        const subject = Contact.subject(Contact.email(email.data));
        start("grant", { role: highest(), subject });
    };

    // read who the person is, to mark their own row
    const context = useActionContext();
    const isYou = (subject: Subject) => {
        const person = context().subject;

        return person !== undefined && Subject.key(subject) === Subject.key(person);
    };

    // change a role
    const change = (current: Share, next: RoleId) => {
        start("grant", { role: next, subject: current.subject });
    };

    // limit access to the people listed here, or take it from above again
    const inheritance = () => properties.object.fields?.["inheritance"];
    const inherit = (value: string) => {
        start("update", { revision: properties.row["revision"], inheritance: value });
    };

    return (
        <PopoverContent align="end" width="wide" ref={setAnchor}>
            {/* Title and link */}
            <PopoverHeader>
                <Cluster justify="between" align="center">
                    <PopoverTitle>{locale().render(t.context("title")`Share`)}</PopoverTitle>
                    <Button variant="ghost" size="sm" onClick={copyLink}>
                        <Icon icon="link" />
                        {locale().render(t.context("action")`Copy link`)}
                    </Button>
                </Cluster>
            </PopoverHeader>

            <Stack space="4">
                {/* Invite, for a manager */}
                <Show when={isEditable()}>
                    <Combobox value={chosenKey()} onValueChange={add} onCreate={addEmail}>
                        <ComboboxInput
                            aria-label={locale().render(t.context("label")`Person`)}
                            placeholder={locale().render(
                                t.context("label")`Add people, agents or an email`,
                            )}
                        />
                        <ComboboxContent>
                            <ComboboxEmpty>
                                {locale().render(t.context("title")`No people to add`)}
                            </ComboboxEmpty>
                            <ComboboxCreate>
                                {(typed) =>
                                    locale().render(
                                        t.context("action")`Share with ${argument("email")}`,
                                        { email: typed },
                                    )
                                }
                            </ComboboxCreate>
                            <For each={choices()}>
                                {(choice) => (
                                    <ComboboxItem
                                        value={choiceKey(choice)}
                                        textValue={choice.title}
                                    >
                                        <ChoiceIcon choice={choice} />
                                        {choice.title}
                                    </ComboboxItem>
                                )}
                            </For>
                        </ComboboxContent>
                    </Combobox>
                </Show>

                {/* Who has access */}
                <Stack space="1">
                    <h3 {...style.attrs(text.sm, styles.heading)}>
                        {locale().render(t.context("title")`Who has access`)}
                    </h3>
                    <div {...style.attrs(styles.rows)}>
                        <ItemGroup>
                            <For each={access().filter((each) => !isAppSubject(each.subject))}>
                                {(each) => (
                                    <ObjectShareSubject
                                        subject={each.subject}
                                        role={each.role}
                                        isYou={isYou(each.subject)}
                                    />
                                )}
                            </For>
                            <For each={people().filter((each) => !isAppSubject(each.subject))}>
                                {(each) => (
                                    <ObjectShareSubject
                                        subject={each.subject}
                                        role={each.role}
                                        isYou={isYou(each.subject)}
                                        isEditable={isEditable() && each.role !== Role.OWNER}
                                        roles={offered()}
                                        onRoleChange={(next) => change(each, next)}
                                        onRemove={() =>
                                            start("revoke", { relationshipId: each.id })
                                        }
                                    />
                                )}
                            </For>
                        </ItemGroup>
                    </div>
                </Stack>

                {/* Limited access, where the object can stop taking access from above */}
                <Show when={inheritance()}>
                    {(field) => (
                        <Stack space="1">
                            <h3 {...style.attrs(text.sm, styles.heading)}>
                                {locale().render(t.context("title")`Inherited access`)}
                            </h3>
                            <div {...style.attrs(styles.rows)}>
                                <ObjectShareInheritance
                                    choices={(field().choices ?? []).map((choice) =>
                                        field().choice(choice.value, locale()),
                                    )}
                                    current={field().choice(
                                        ChoiceValue.parse(properties.row["inheritance"]),
                                        locale(),
                                    )}
                                    isEditable={isManager()}
                                    onChange={inherit}
                                />
                            </div>
                        </Stack>
                    )}
                </Show>

                {/* General access, where the type lets anyone in */}
                <Show when={properties.object.roles?.isPublic === true}>
                    <Stack space="1">
                        <h3 {...style.attrs(text.sm, styles.heading)}>
                            {locale().render(t.context("title")`General access`)}
                        </h3>
                        <div {...style.attrs(styles.rows)}>
                            <ObjectShareLink
                                link={link()}
                                isEditable={isEditable()}
                                roles={offered()}
                                onShare={share}
                                onRoleChange={(next) => {
                                    const current = link();
                                    if (current !== undefined) {
                                        change(current, next);
                                    }
                                }}
                                onRemove={() => {
                                    const current = link();
                                    if (current !== undefined) {
                                        start("revoke", { relationshipId: current.id });
                                    }
                                }}
                                onReset={() => {
                                    const current = link();
                                    if (current !== undefined) {
                                        share(current.role);
                                    }
                                }}
                            />
                        </div>
                    </Stack>
                </Show>
            </Stack>
        </PopoverContent>
    );
}

/** Render whether an object takes access from above, or only from the people listed on it. */
function ObjectShareInheritance(properties: {
    /** The choices of the object's inheritance field. */
    readonly choices: readonly Choice[];
    /** The current choice. */
    readonly current: Choice;
    /** Whether the person may limit the object. */
    readonly isEditable: boolean;
    /** Choose where the object takes access from. */
    readonly onChange: (value: string) => void;
}): JSX.Element {
    const locale = useLocale();

    return (
        <Item size="xs">
            <ItemMedia>
                <Avatar size="sm">
                    <AvatarFallback>
                        <ChoiceIcon choice={properties.current} />
                    </AvatarFallback>
                </Avatar>
            </ItemMedia>
            <ItemContent>
                {/* Choice */}
                <Show
                    when={properties.isEditable}
                    fallback={<ItemTitle>{properties.current.title}</ItemTitle>}
                >
                    <ItemTitle>
                        <DropdownMenu>
                            <DropdownMenuTrigger
                                render={(attributes) => (
                                    <button {...attributes} {...style.attrs(styles.access)} />
                                )}
                            >
                                {properties.current.title}
                                <Icon icon="chevron-down" />
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="start">
                                <DropdownMenuRadioGroup
                                    aria-label={locale().render(
                                        t.context("label")`Inherited access`,
                                    )}
                                    value={schema.string().parse(properties.current.value)}
                                    onValueChange={(value) => {
                                        // change only a new choice
                                        if (value !== properties.current.value) {
                                            properties.onChange(value);
                                        }
                                    }}
                                >
                                    <For each={properties.choices}>
                                        {(choice) => (
                                            <DropdownMenuRadioItem
                                                value={schema.string().parse(choice.value)}
                                            >
                                                <ChoiceIcon choice={choice} />
                                                {choice.title}
                                            </DropdownMenuRadioItem>
                                        )}
                                    </For>
                                </DropdownMenuRadioGroup>
                            </DropdownMenuContent>
                        </DropdownMenu>
                    </ItemTitle>
                </Show>
            </ItemContent>
        </Item>
    );
}

/** Render who may open an object without being listed: only people with access, or anyone. */
function ObjectShareLink(properties: {
    /** The relationship granting anyone with the link, if any. */
    readonly link: Share | undefined;
    /** Whether the person may change access. */
    readonly isEditable: boolean;
    /** The roles the person may give, highest first. */
    readonly roles: readonly RoleId[];
    /** Share through a link with a role. */
    readonly onShare: (role: RoleId) => void;
    /** Change the link's role. */
    readonly onRoleChange: (role: RoleId) => void;
    /** Stop sharing through the link. */
    readonly onRemove: () => void;
    /** Reset the link. */
    readonly onReset: () => void;
}): JSX.Element {
    // title who may open the object
    const locale = useLocale();
    const isOn = () => properties.link !== undefined;
    const title = () =>
        isOn()
            ? locale().render(t.context("option")`Anyone with the link`)
            : locale().render(t.context("option")`Only people with access`);

    return (
        <Item size="xs">
            <ItemMedia>
                <Avatar size="sm">
                    <AvatarFallback>
                        <Icon icon={isOn() ? "globe" : "lock"} />
                    </AvatarFallback>
                </Avatar>
            </ItemMedia>
            <ItemContent>
                {/* Who */}
                <Show when={properties.isEditable} fallback={<ItemTitle>{title()}</ItemTitle>}>
                    <ItemTitle>
                        <DropdownMenu>
                            <DropdownMenuTrigger
                                render={(attributes) => (
                                    <button {...attributes} {...style.attrs(styles.access)} />
                                )}
                            >
                                {title()}
                                <Icon icon="chevron-down" />
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="start">
                                <DropdownMenuRadioGroup
                                    aria-label={locale().render(t.context("label")`General access`)}
                                    value={isOn() ? "link" : "people"}
                                    onValueChange={(value) => {
                                        // share through a link, as a viewer first
                                        if (value === "link" && !isOn()) {
                                            properties.onShare(Role.VIEWER);
                                        }
                                        // keep the object to people with access
                                        else if (value === "people" && isOn()) {
                                            properties.onRemove();
                                        }
                                    }}
                                >
                                    <DropdownMenuRadioItem value="people">
                                        <Icon icon="lock" />
                                        {locale().render(
                                            t.context("option")`Only people with access`,
                                        )}
                                    </DropdownMenuRadioItem>
                                    <DropdownMenuRadioItem value="link">
                                        <Icon icon="globe" />
                                        {locale().render(t.context("option")`Anyone with the link`)}
                                    </DropdownMenuRadioItem>
                                </DropdownMenuRadioGroup>
                            </DropdownMenuContent>
                        </DropdownMenu>
                    </ItemTitle>
                </Show>
            </ItemContent>

            {/* Role */}
            <Show when={properties.link}>
                {(current) => (
                    <ItemActions>
                        <RoleMenu
                            role={current().role}
                            isEditable={properties.isEditable}
                            roles={properties.roles}
                            onRoleChange={properties.onRoleChange}
                            onRemove={undefined}
                            onReset={properties.onReset}
                        />
                    </ItemActions>
                )}
            </Show>
        </Item>
    );
}

/** Render one subject with access: who they are, and their role. */
function ObjectShareSubject(properties: {
    /** The principal, or a group's members. */
    readonly subject: Subject;
    /** The role it holds. */
    readonly role: RoleId;
    /** Whether the subject is the person reading the menu. */
    readonly isYou: boolean;
    /** Whether the person may change and remove this access. */
    readonly isEditable?: boolean;
    /** The roles the person may give, highest first. */
    readonly roles?: readonly RoleId[];
    /** Change the subject's role. */
    readonly onRoleChange?: (role: RoleId) => void;
    /** Remove the subject's access. */
    readonly onRemove?: () => void;
}): JSX.Element {
    // read the subject's title and what kind of principal it is
    const locale = useLocale();
    const reference = () => Subject.object(properties.subject);
    const appearance = useObjectAppearance(reference);
    const title = () => {
        const name = appearance()?.title ?? "";

        return properties.isYou
            ? locale().render(t.context("label")`${argument("name")} (you)`, { name })
            : name;
    };
    const kind = () => {
        const { type, relation } = properties.subject;
        const label = KINDS[type];
        // name a group's members
        if (relation !== undefined) {
            return locale().render(t.context("label")`Group`);
        }
        // name an agent
        else if (label !== undefined) {
            return locale().render(label);
        }
        // name a person by nothing more
        else {
            return undefined;
        }
    };

    return (
        <Item size="xs">
            <ItemMedia>
                <ObjectAvatar reference={reference()} size="sm" />
            </ItemMedia>
            <ItemContent>
                <ItemTitle>
                    {title()}
                    <Show when={kind()}>
                        {(shown) => <span {...style.attrs(styles.kind)}>{shown()}</span>}
                    </Show>
                </ItemTitle>
            </ItemContent>

            {/* Role */}
            <ItemActions>
                <RoleMenu
                    role={properties.role}
                    isEditable={properties.isEditable === true}
                    roles={properties.roles ?? []}
                    onRoleChange={(next) => properties.onRoleChange?.(next)}
                    onRemove={properties.onRemove}
                />
            </ItemActions>
        </Item>
    );
}

/** Render a role, as a menu of the roles below owner for a manager. */
function RoleMenu(properties: {
    /** The role held. */
    readonly role: RoleId;
    /** Whether the person may change it. */
    readonly isEditable: boolean;
    /** The roles the person may give, highest first. */
    readonly roles: readonly RoleId[];
    /** Change the role. */
    readonly onRoleChange: (role: RoleId) => void;
    /** Remove the access, none where it is removed elsewhere. */
    readonly onRemove: (() => void) | undefined;
    /** Reset the link. */
    readonly onReset?: () => void;
}): JSX.Element {
    const locale = useLocale();

    return (
        <Show
            when={properties.isEditable}
            fallback={
                <span {...style.attrs(text.sm, styles.role)}>
                    {locale().render(titleOf(properties.role))}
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
                            xstyle={[text.sm, styles.quiet]}
                        />
                    )}
                >
                    {locale().render(titleOf(properties.role))}
                    <Icon icon="chevron-down" />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                    {/* Roles */}
                    <DropdownMenuRadioGroup
                        aria-label={locale().render(t.context("label")`Role`)}
                        value={properties.role}
                        onValueChange={(value) =>
                            properties.onRoleChange(schema.enum(ROLES).parse(value))
                        }
                    >
                        <For each={properties.roles}>
                            {(each) => (
                                <DropdownMenuRadioItem value={each}>
                                    {locale().render(titleOf(each))}
                                </DropdownMenuRadioItem>
                            )}
                        </For>
                    </DropdownMenuRadioGroup>

                    {/* Reset */}
                    <Show when={properties.onReset}>
                        {(reset) => (
                            <>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem onSelect={reset()}>
                                    {locale().render(t.context("action")`Reset link`)}
                                </DropdownMenuItem>
                            </>
                        )}
                    </Show>

                    {/* Removal */}
                    <Show when={properties.onRemove}>
                        {(remove) => (
                            <>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem variant="destructive" onSelect={remove()}>
                                    {locale().render(t.context("action")`Remove access`)}
                                </DropdownMenuItem>
                            </>
                        )}
                    </Show>
                </DropdownMenuContent>
            </DropdownMenu>
        </Show>
    );
}

/** Read the key of a principal a choice offers. */
function choiceKey(choice: Choice): string {
    return Subject.key(Subject.parse(choice.value));
}

/** Report whether a subject is an app. */
function isAppSubject(subject: Subject): boolean {
    return subject.type === APP_TYPE;
}

/** Read a predefined role's title, such as "Can edit". */
function titleOf(id: RoleId): Message {
    return ROLE_TITLES[present(Role.predefined(id), `the predefined role '${id}'`).name];
}
