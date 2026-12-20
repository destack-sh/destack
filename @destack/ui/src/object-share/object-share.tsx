import { anyone, Contact, LinkSecret } from "@destack/access";
import { argument, type Message, t } from "@destack/locale";
import * as style from "@destack/style";
import { color, space, weight } from "@destack/theme/tokens.stylex";
import { text } from "@destack/theme/text";
import {
    type Choice,
    invitation,
    type ObjectRow,
    type ObjectType,
    relationship,
    Shareable,
} from "@destack/object";
import { Digest, JsonValue, schema } from "@destack/schema";
import { ObjectReference, Subject } from "@destack/sync";
import {
    ActionRegistry,
    createMemo,
    createSignal,
    For,
    type JSX,
    Show,
    useActionContext,
    useActions,
    useClient,
    useEnvironment,
    useLocale,
    useMount,
    usePrincipals,
    useQuery,
    useSubjects,
} from "@destack/view";
import { LINK_PARAMETER, ObjectPath } from "@destack/view/declare";
import { writeClipboard } from "@destack/view/primitives/clipboard";
import {
    Avatar,
    AvatarFallback,
    ObjectAvatar,
    ObjectTitle,
    useObjectAppearance,
} from "../avatar/index.ts";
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
import {
    Item,
    ItemActions,
    ItemContent,
    ItemDescription,
    ItemGroup,
    ItemMedia,
    ItemTitle,
} from "../item/index.ts";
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

/** The roles a share menu offers, highest first, without owner. */
const ROLES = [
    "editor",
    "commenter",
    "viewer",
] as const satisfies readonly (typeof Shareable.roles)[number][];

/** A role a share menu offers. */
type Role = (typeof ROLES)[number];

/** The role a person added or invited gets, changed on their row after. */
const DEFAULT_ROLE: Role = "editor";

/** What each principal type besides a person is called in a list of people. */
const KINDS: Readonly<Record<string, Message>> = {
    agent: t.context("label")`Agent`,
};

/** The role each permission reaches for a principal without a relationship, highest first. */
const PERMISSION_ROLES = [
    ["manage", "owner"],
    ["write", "editor"],
    ["comment", "commenter"],
    ["read", "viewer"],
] as const;

/** The principal type of a contact, such as an email address. */
const CONTACT_TYPE = "contact";

/** The principal type of an app, listed apart from people. */
const APP_TYPE = "installation";

/** The order of each role in the list of people, owners first. */
const RANKS: { readonly [Name in (typeof Shareable.roles)[number]]: number } = {
    owner: 0,
    editor: 1,
    commenter: 2,
    viewer: 3,
};

/** A relationship through a role. */
const RoleRelationship = schema.object({
    /** The relationship. */
    id: schema.string().min(1),
    /** The subject, subject set or wildcard. */
    subject: Subject,
    /** The role relation, owner included. */
    relation: schema.enum(Shareable.roles),
    /** The digest of the secret a link presents, null for a subject. */
    linkSecret: Digest.nullable(),
});

/** A relationship through a role. */
type RoleRelationship = schema.Infer<typeof RoleRelationship>;

/** The properties of an object's share menu. */
export interface ObjectShareProperties {
    /** The object's type, shareable through roles. */
    readonly object: ObjectType;
    /** The object. */
    readonly row: ObjectRow;
}

/** Render a shareable object's Share button. */
export function ObjectShareButton(properties: ObjectShareProperties): JSX.Element {
    const locale = useLocale();

    return (
        <Show when={properties.object.roles !== undefined}>
            <Popover>
                <PopoverTrigger
                    render={(attributes) => <Button {...attributes} variant="ghost" size="sm" />}
                >
                    <Icon icon="user-plus" />
                    {locale().render(t.context("action")`Share`)}
                </PopoverTrigger>
                <ObjectShare object={properties.object} row={properties.row} />
            </Popover>
        </Show>
    );
}

/** Render an object's share menu. */
export function ObjectShare(properties: ObjectShareProperties): JSX.Element {
    // follow the object's relationships through roles
    const locale = useLocale();
    const actions = useActions();
    const client = useClient({ relationship, invitation });
    const reference = () => properties.object.reference(properties.row.scope, properties.row.id);
    const rows = useQuery(() =>
        client.relationship.findMany({ where: { objectKey: ObjectReference.key(reference()) } }),
    );
    const isManaged = useQuery(() =>
        client.relationship.check({ object: reference(), permission: "manage" }),
    );
    const roleRows = createMemo(() =>
        rows()
            .filter((row) => row.relation !== null && Shareable.isRole(row.relation))
            .map(({ id, subject, relation, linkSecret }) =>
                RoleRelationship.parse({ id, subject, relation, linkSecret }),
            ),
    );
    const relationships = () =>
        roleRows()
            .filter((each) => each.subject.id !== "*")
            .toSorted((one, other) => RANKS[one.relation] - RANKS[other.relation]);
    const link = () => roleRows().find((each) => each.subject.id === "*");

    // follow who holds each permission, through the object or the scopes around it
    const holders = Object.fromEntries(
        PERMISSION_ROLES.map(([permission]) => [
            permission,
            useSubjects(reference, () => permission),
        ]),
    );
    const access = createMemo(() => {
        // skip the principals a relationship lists
        const listed = new Set(relationships().map((each) => Subject.key(each.subject)));
        const seen = new Set<string>();
        const entries: { subject: ObjectReference; role: (typeof Shareable.roles)[number] }[] = [];

        // give each principal the highest role its permissions reach
        for (const [permission, role] of PERMISSION_ROLES) {
            for (const subject of holders[permission]?.() ?? []) {
                const key = Subject.key(subject);
                if (!listed.has(key) && !seen.has(key) && subject.id !== "*") {
                    seen.add(key);
                    entries.push({ subject, role });
                }
            }
        }

        return entries;
    });
    const apps = () => access().filter((each) => isAppSubject(each.subject));

    // follow the object's pending invitations
    const invitations = useQuery(() => {
        const { packageId, type, scope, id } = reference();

        return client.invitation.findMany({
            where: { status: "pending", object: { packageId, type, scope, id } },
        });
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
        const keys = new Set(relationships().map((each) => Subject.key(each.subject)));

        return principals().filter((choice) => !keys.has(Subject.key(Subject.parse(choice.value))));
    };

    // grant a chosen principal the default role at once
    const [anchor, setAnchor] = createSignal<HTMLElement | null>(null, { ownedWrite: true });
    const values = (given: Readonly<Record<string, unknown>>) =>
        JsonValue.object({ target: reference(), ...given });
    const start = (method: string, given: Readonly<Record<string, unknown>>) => {
        actions.start(properties.object.action(method), anchor(), values(given));
    };
    const [chosenKey, setChosenKey] = createSignal<string | undefined>(undefined, {
        ownedWrite: true,
    });
    const add = (key: string | null | undefined) => {
        const chosen = choices().find((choice) => choiceKey(choice) === key);
        if (chosen !== undefined) {
            start("grant", { relation: DEFAULT_ROLE, subject: Subject.parse(chosen.value) });
        }
        setChosenKey(undefined);
    };

    // copy an address, telling the person
    const toaster = useToast();
    const copy = async (url: URL) => {
        await writeClipboard(url.href);
        toaster.info(locale().render(t.context("title")`Link copied`), {});
    };

    // share through a new link secret, copying its address
    const environment = useEnvironment();
    const [secret, setSecret] = createSignal<string | undefined>(undefined, { ownedWrite: true });
    const share = async (relation: (typeof Shareable.roles)[number]) => {
        // grant anyone holding the secret the role
        const created = await LinkSecret.create(environment);
        const subject = anyone.reference("*", "*");
        const given = values({ relation, subject, linkSecret: created.digest });
        await actions.run(properties.object.action("grant"), anchor(), given);

        // revoke the link it replaces, then copy the new one
        const replaced = link();
        if (replaced !== undefined) {
            start("revoke", { relationshipId: replaced.id });
        }
        setSecret(created.secret);
        const url = address();
        url.searchParams.set(LINK_PARAMETER, created.secret);
        await copy(url);
    };

    // copy the link with its secret, else a new link where the secret is gone
    const copyLink = () => {
        const current = link();
        const known = secret();
        // copy the plain address without a link
        if (current === undefined) {
            copy(address()).catch(reportError);
        }
        // copy the link this menu made
        else if (known !== undefined) {
            const url = address();
            url.searchParams.set(LINK_PARAMETER, known);
            copy(url).catch(reportError);
        }
        // replace a link whose secret only its digest keeps
        else {
            share(current.relation).catch(reportError);
        }
    };

    // invite someone by email, who joins on accepting
    const inviteEmail = (typed: string) => {
        // refuse text that is no email
        const email = schema.email().safeParse(typed.trim());
        if (!email.success) {
            toaster.info(locale().render(t.context("title")`Enter a person or an email`), {});
            return;
        }

        // offer the default role
        const subject = Contact.subject(Contact.email(email.data));
        start("invite", { relation: DEFAULT_ROLE, subject });
    };

    // withdraw a pending invitation
    const withdraw = (pending: { readonly scope: string; readonly id: string }) => {
        const target = invitation.reference(pending.scope, pending.id);
        actions.start(invitation.action("delete"), anchor(), JsonValue.object({ target }));
    };

    // read who the person is, to mark their own row
    const context = useActionContext();
    const isYou = (subject: Subject) => {
        const person = context().subject;

        return person !== undefined && Subject.key(subject) === Subject.key(person);
    };

    // grant the new role with the same link secret, then revoke the old
    const change = (current: RoleRelationship, next: Role) => {
        // grant the new role to the same subject, through the same link
        const grant = properties.object.action("grant");
        const sameLink = current.linkSecret === null ? {} : { linkSecret: current.linkSecret };
        const given = values({ relation: next, subject: current.subject, ...sameLink });
        void actions
            .run(grant, anchor(), given)
            .then(() => start("revoke", { relationshipId: current.id }))
            .catch((error: unknown) =>
                actions.fail(ActionRegistry.change(grant, given, null), error),
            );
    };

    return (
        <PopoverContent align="end" width="wide" ref={setAnchor}>
            {/* Title and link */}
            <PopoverHeader>
                <Cluster justify="between" align="center">
                    <PopoverTitle>{locale().render(t.context("title")`Share`)}</PopoverTitle>
                    <Button variant="ghost" size="sm" onClick={copyLink}>
                        <Icon icon="link" />
                        {link() !== undefined && secret() === undefined
                            ? locale().render(t.context("action")`Copy new link`)
                            : locale().render(t.context("action")`Copy link`)}
                    </Button>
                </Cluster>
            </PopoverHeader>

            <Stack space="4">
                {/* Invite, for a manager */}
                <Show when={isManaged()}>
                    <Combobox value={chosenKey()} onValueChange={add} onCreate={inviteEmail}>
                        <ComboboxInput
                            aria-label={locale().render(t.context("label")`Person`)}
                            placeholder={locale().render(
                                t.context("label")`Add people, agents or an email…`,
                            )}
                        />
                        <ComboboxContent>
                            <ComboboxEmpty>
                                {locale().render(t.context("title")`No people to add.`)}
                            </ComboboxEmpty>
                            <ComboboxCreate>
                                {(typed) =>
                                    locale().render(
                                        t.context("action")`Invite '${argument("email")}'`,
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

                {/* People with access */}
                <Stack space="1">
                    <h3 {...style.attrs(text.sm, styles.heading)}>
                        {locale().render(t.context("title")`People with access`)}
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
                            <For
                                each={relationships().filter((each) => !isAppSubject(each.subject))}
                            >
                                {(each) => (
                                    <ObjectShareSubject
                                        subject={each.subject}
                                        role={each.relation}
                                        isYou={isYou(each.subject)}
                                        isManaged={isManaged() && each.relation !== "owner"}
                                        onRoleChange={(next) => change(each, next)}
                                        onRemove={() =>
                                            start("revoke", { relationshipId: each.id })
                                        }
                                    />
                                )}
                            </For>
                            <For each={invitations()}>
                                {(each) => (
                                    <ObjectShareInvitation
                                        subject={each.subject}
                                        relation={each.relation}
                                        onWithdraw={isManaged() ? () => withdraw(each) : undefined}
                                    />
                                )}
                            </For>
                        </ItemGroup>
                    </div>
                </Stack>

                {/* Apps with access */}
                <Show when={apps().length > 0}>
                    <Stack space="1">
                        <h3 {...style.attrs(text.sm, styles.heading)}>
                            {locale().render(t.context("title")`Apps`)}
                        </h3>
                        <div {...style.attrs(styles.rows)}>
                            <ItemGroup>
                                <For each={apps()}>
                                    {(each) => (
                                        <ObjectShareSubject
                                            subject={each.subject}
                                            role={each.role}
                                            isYou={false}
                                        />
                                    )}
                                </For>
                            </ItemGroup>
                        </div>
                    </Stack>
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
                                isManaged={isManaged()}
                                onShare={(relation) => void share(relation).catch(reportError)}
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
                                        setSecret(undefined);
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

/** Render who may open an object without being listed: only people with access, or anyone. */
function ObjectShareLink(properties: {
    /** The relationship granting anyone with the link, if any. */
    readonly link: RoleRelationship | undefined;
    /** Whether the person may change access. */
    readonly isManaged: boolean;
    /** Share through a link with a role. */
    readonly onShare: (role: Role) => void;
    /** Change the link's role. */
    readonly onRoleChange: (role: Role) => void;
    /** Stop sharing through the link. */
    readonly onRemove: () => void;
}): JSX.Element {
    // title who may open the object, and what they may do
    const locale = useLocale();
    const isOn = () => properties.link !== undefined;
    const title = () =>
        isOn()
            ? locale().render(t.context("option")`Anyone with the link`)
            : locale().render(t.context("option")`Only people with access`);
    const description = () =>
        isOn()
            ? locale().render(t`Anyone with the link can open it.`)
            : locale().render(t`Only the people above can open it.`);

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
                <Show when={properties.isManaged} fallback={<ItemTitle>{title()}</ItemTitle>}>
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
                                            properties.onShare("viewer");
                                        }
                                        // keep the object to people with access
                                        else if (value === "people" && isOn()) {
                                            properties.onRemove();
                                        }
                                    }}
                                >
                                    <DropdownMenuRadioItem value="people">
                                        {locale().render(
                                            t.context("option")`Only people with access`,
                                        )}
                                    </DropdownMenuRadioItem>
                                    <DropdownMenuRadioItem value="link">
                                        {locale().render(t.context("option")`Anyone with the link`)}
                                    </DropdownMenuRadioItem>
                                </DropdownMenuRadioGroup>
                            </DropdownMenuContent>
                        </DropdownMenu>
                    </ItemTitle>
                </Show>
                <ItemDescription>{description()}</ItemDescription>
            </ItemContent>

            {/* Role */}
            <Show when={properties.link}>
                {(current) => (
                    <ItemActions>
                        <RoleMenu
                            role={current().relation}
                            isManaged={properties.isManaged}
                            onRoleChange={properties.onRoleChange}
                            onRemove={undefined}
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
    readonly role: (typeof Shareable.roles)[number];
    /** Whether the subject is the person reading the menu. */
    readonly isYou: boolean;
    /** Whether the person may change and remove this access. */
    readonly isManaged?: boolean;
    /** Change the subject's role. */
    readonly onRoleChange?: (role: Role) => void;
    /** Remove the subject's access. */
    readonly onRemove?: () => void;
}): JSX.Element {
    // read the subject's title and what kind of principal it is
    const locale = useLocale();
    const reference = () => ObjectReference.parse(properties.subject);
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
                    isManaged={properties.isManaged === true}
                    onRoleChange={(next) => properties.onRoleChange?.(next)}
                    onRemove={properties.onRemove}
                />
            </ItemActions>
        </Item>
    );
}

/** Render a pending invitation: the invitee, its role, and a way to withdraw it. */
function ObjectShareInvitation(properties: {
    /** The invited principal or contact. */
    readonly subject: Subject;
    /** The relation the invitation offers, absent for a bound role. */
    readonly relation: string | null | undefined;
    /** Withdraw the invitation, absent for a person who cannot. */
    readonly onWithdraw: (() => void) | undefined;
}): JSX.Element {
    // read the invitee as an address, else as the principal it is
    const locale = useLocale();
    const isContact = () => properties.subject.type === CONTACT_TYPE;
    const role = () => {
        const { relation } = properties;

        return relation !== null && relation !== undefined && Shareable.isRole(relation)
            ? locale().render(Shareable.titles[relation])
            : undefined;
    };

    return (
        <Item size="xs">
            <ItemMedia>
                <Show
                    when={!isContact()}
                    fallback={
                        <Avatar size="sm">
                            <AvatarFallback>
                                <Icon icon="mail" />
                            </AvatarFallback>
                        </Avatar>
                    }
                >
                    <ObjectAvatar reference={ObjectReference.parse(properties.subject)} size="sm" />
                </Show>
            </ItemMedia>
            <ItemContent>
                <ItemTitle>
                    <Show
                        when={!isContact()}
                        fallback={Contact.read(properties.subject.id).address}
                    >
                        <ObjectTitle reference={ObjectReference.parse(properties.subject)} />
                    </Show>
                </ItemTitle>
                <ItemDescription>
                    {role() === undefined
                        ? locale().render(t.context("label")`Invited`)
                        : locale().render(t.context("label")`Invited · ${argument("role")}`, {
                              role: role() ?? "",
                          })}
                </ItemDescription>
            </ItemContent>

            {/* Withdraw */}
            <Show when={properties.onWithdraw}>
                {(withdraw) => (
                    <ItemActions>
                        <Button
                            variant="ghost"
                            size="sm"
                            xstyle={[text.sm, styles.quiet]}
                            onClick={() => withdraw()()}
                        >
                            {locale().render(t.context("action")`Withdraw`)}
                        </Button>
                    </ItemActions>
                )}
            </Show>
        </Item>
    );
}

/** Render a role, as a menu of the roles below owner for a manager. */
function RoleMenu(properties: {
    /** The role held. */
    readonly role: (typeof Shareable.roles)[number];
    /** Whether the person may change it. */
    readonly isManaged: boolean;
    /** Change the role. */
    readonly onRoleChange: (role: Role) => void;
    /** Remove the access, none where it is removed elsewhere. */
    readonly onRemove: (() => void) | undefined;
}): JSX.Element {
    const locale = useLocale();

    return (
        <Show
            when={properties.isManaged}
            fallback={
                <span {...style.attrs(text.sm, styles.role)}>
                    {locale().render(Shareable.titles[properties.role])}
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
                    {locale().render(Shareable.titles[properties.role])}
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
                        <For each={ROLES}>
                            {(each) => (
                                <DropdownMenuRadioItem value={each}>
                                    {locale().render(Shareable.titles[each])}
                                </DropdownMenuRadioItem>
                            )}
                        </For>
                    </DropdownMenuRadioGroup>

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

/** Report whether a subject is an app, listed apart from people. */
function isAppSubject(subject: Subject): boolean {
    return subject.type === APP_TYPE;
}
