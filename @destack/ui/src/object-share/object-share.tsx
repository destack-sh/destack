import { principal, anyone, Contact, type RoleName, Role } from "@destack/access";
import { AsyncBoundary } from "../boundary/index.ts";
import { argument, type Message, t } from "@destack/locale";
import * as style from "@destack/style";
import { color, size, space, stroke, weight } from "@destack/theme/tokens.stylex";
import { text } from "@destack/theme/text";
import {
    Action,
    type Choice,
    ChoiceValue,
    type ObjectRow,
    type ObjectType,
    relationship,
    role,
    Shareable,
} from "@destack/object";
import { JsonValue, present, schema } from "@destack/schema";
import { type ObjectReference, Scope, Subject } from "@destack/sync";
import {
    Loading,
    createMemo,
    createSignal,
    For,
    type JSX,
    onCleanup,
    QueryStatus,
    Repeat,
    Show,
    untrack,
    useActionContext,
    useActions,
    useClient,
    useContext,
    useLocale,
    useLookup,
    useMount,
    useObjectAppearance,
    usePrincipals,
    useQuery,
    useSubjects,
} from "@destack/view";
import { LINK_PARAMETER, ObjectPath } from "@destack/view/declare";
import { writeClipboard } from "@destack/view/primitives/clipboard";
import { Avatar, AvatarFallback, SubjectAvatar, useSubjectTitle } from "../avatar/index.ts";
import { Button } from "../button/index.ts";
import { OverlayContext } from "../layer/index.ts";
import { Skeleton } from "../skeleton/index.ts";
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
import { ObjectRequests, ObjectViewOnly } from "../object-request/index.ts";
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
    DropdownMenuMedia,
    DropdownMenuRadioGroup,
    DropdownMenuRadioItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "../dropdown-menu/index.ts";
import type { IconName } from "@destack/icon";
import { Icon } from "../icon/index.ts";
import { SectionEmpty } from "../section/index.ts";
import { Stack } from "../stack/index.ts";
import { useToast } from "../toast/index.ts";

/** The styles of a share menu. */
const styles = style.create({
    // lay the answers over the rows that stood for them
    reserved: {
        position: "relative",
    },
    // scroll more answers than rows, with room for the focus ring and the rows' hover
    answers: {
        position: "absolute",
        insetBlock: `calc(-1 * ${space[1]})`,
        insetInline: `calc(-1 * (${space[4]} + ${stroke.border}))`,
        paddingBlock: space[1],
        paddingInline: `calc(${space[4]} + ${stroke.border})`,
        overflowY: "auto",
    },
    // leave the size of the rows to an answered menu
    hidden: {
        visibility: "hidden",
    },
    // stand for the field, a heading, a picture and a line of text
    waiting: {
        transitionDelay: "0s",
    },
    field: {
        blockSize: size[2],
    },
    title: {
        inlineSize: "30%",
        blockSize: space[3],
    },
    picture: {
        inlineSize: size[1],
        blockSize: size[1],
        borderRadius: "50%",
    },
    line: {
        inlineSize: "50%",
        blockSize: space[3],
    },
    // title a group of rows as quietly as the inspector does
    heading: {
        margin: 0,
        color: color.mutedForeground,
        fontWeight: weight.medium,
    },
    hint: {
        margin: 0,
        color: color.mutedForeground,
    },
    // line the rows' media up with the headings, their hover reaching the menu's edge
    rows: {
        marginInline: `calc(-1 * (${space[4]} + ${stroke.border}))`,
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
    // fade the picture of someone whose access ended
    ended: {
        opacity: 0.5,
    },
    // end a role's menu on the edge the search field ends on
    choice: {
        marginInlineEnd: `calc(-1 * ${space.controlSm})`,
    },
    role: {
        display: "flex",
        alignItems: "center",
        gap: space[2],
        color: color.mutedForeground,
        whiteSpace: "nowrap",
    },
});

/** How many people the rows stand for while the answers are missing: a small group. */
const PEOPLE = 3;

/** The predefined roles in the list of people, owners first. */
const PREDEFINED = [Role.OWNER, Role.EDITOR, Role.COMMENTER, Role.VIEWER];

/** The identifiers of the predefined roles, owners first. */
const RANKED: readonly RoleId[] = PREDEFINED.map((each) => each.id);

/** The identifier of a role. */
const RoleId = schema.identifier("role");

/** The identifier of a role. */
type RoleId = schema.Infer<typeof RoleId>;

/** The title of each predefined role. */
const ROLE_TITLES: { readonly [Name in RoleName]: Message } = {
    Owner: t.context("label")`Owner`,
    Editor: t.context("label")`Can edit`,
    Commenter: t.context("label")`Can comment`,
    Viewer: t.context("label")`Can view`,
};

/** Report whether typed text is an email address. */
function isEmail(typed: string): boolean {
    return schema.email().safeParse(typed).success;
}

/** Read the icon of a role, a shield for one people define. */
function iconOf(roleId: RoleId): IconName {
    return Role.predefined(roleId)?.icon.icon ?? "shield";
}

/** What each principal type besides a person is called in a list of people. */
const KINDS: Readonly<Record<string, Message>> = {
    agent: t.context("label")`Agent`,
    group: t.context("label")`Group`,
};

/** The role each permission reaches for a principal without a relationship, highest first. */
const PERMISSION_ROLES = [
    ["manage", Role.OWNER.id],
    ["write", Role.EDITOR.id],
    ["comment", Role.COMMENTER.id],
    ["read", Role.VIEWER.id],
] as const;

/** A role a subject has on the object. */
const Share = schema.object({
    /** The relationship. */
    id: schema.string().min(1),
    /** The scope the relationship lives in. */
    scope: schema.string().min(1),
    /** The subject, subject set or wildcard. */
    subject: Subject,
    /** The role, owner included. */
    role: RoleId,
    /** Whether it counts only while its person belongs to the object's scope. */
    isMemberOnly: schema.boolean(),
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

/** Render a shareable object's Share button, beside a label for a person who only views it. */
export function ObjectShareButton(properties: ObjectShareProperties): JSX.Element {
    // label it for a signed-in person where roles decide who edits it
    const locale = useLocale();
    const mount = useMount();
    const isAsked = () =>
        Shareable.of(properties.object.declared) !== undefined &&
        principal.user.is(mount().context.user);

    // load the menu once the person points at the button or focuses it, and leave it on the page
    const [isNear, setNear] = createSignal(false);
    const load = () => void setNear(true);

    // reserve the size of a menu that opens without its answers until it closes
    const [isWaiting, setWaiting] = createSignal(false, { ownedWrite: true });
    const [isReserved, setReserved] = createSignal(false);

    return (
        <Show when={Shareable.is(properties.object)}>
            <Show when={isAsked()}>
                {/* Wait and fail apart from the header around it */}
                <AsyncBoundary fallback={null} ungranted="show">
                    <ObjectViewer object={properties.object} row={properties.row} />
                </AsyncBoundary>
            </Show>
            <Popover>
                <PopoverTrigger
                    render={(attributes) => (
                        <Button
                            {...attributes}
                            data-action={Action.nameOf(properties.object, "relationship.create")}
                            variant="ghost"
                            size="sm"
                            onPointerEnter={load}
                            onPointerDown={load}
                            onFocus={load}
                        />
                    )}
                >
                    <Icon icon="user-plus" />
                    {locale().render(t.context("action")`Share`)}
                </PopoverTrigger>
                <PopoverContent
                    align="end"
                    width="wide"
                    mounted={isNear() ? "always" : "open"}
                    onToggle={({ newState }) =>
                        setReserved(newState === "open" && untrack(isWaiting))
                    }
                >
                    <PopoverHeader>
                        <PopoverTitle>{locale().render(t.context("title")`Share`)}</PopoverTitle>
                    </PopoverHeader>
                    <ObjectAccess
                        object={properties.object}
                        row={properties.row}
                        isReserved={isReserved()}
                        onWaiting={setWaiting}
                    />
                </PopoverContent>
            </Popover>
        </Show>
    );
}

/** Render the label of a person who may not edit an object, nothing for an editor. */
function ObjectViewer(properties: ObjectShareProperties): JSX.Element {
    // check what the person may do, which the object's roles decide
    const reference = () => properties.object.reference(properties.row.scope, properties.row.id);
    const client = useClient(
        { relationship },
        { scope: () => properties.object.accessScope(properties.row) },
    );
    const check = (permission: string) =>
        client.relationship.check({ object: reference(), permission });
    const isWriter = useQuery(() => check("write"));
    const isCommenter = useQuery(() => check("comment"));

    return (
        <Show when={!isWriter()}>
            <ObjectViewOnly object={reference()} isCommenter={isCommenter()} />
        </Show>
    );
}

/** Render who has access to a shareable object, with ways to share it for a manager. */
export function ObjectAccess(properties: {
    /** The object's type. */
    readonly object: ObjectType;
    /** The object. */
    readonly row: ObjectRow;
    /** Whether the answers take the size of the rows that stood for them. */
    readonly isReserved?: boolean;
    /** Follow whether answers are missing. */
    readonly onWaiting?: (isWaiting: boolean) => void;
}): JSX.Element {
    // follow the object's relationships through roles
    const locale = useLocale();
    const actions = useActions();
    const reference = () => properties.object.reference(properties.row.scope, properties.row.id);
    const client = useClient({ relationship }, { scope: () => properties.row.scope });
    const inner = useClient(
        { relationship, role },
        { scope: () => properties.object.accessScope(properties.row) },
    );

    // read the relationships in its scope and inside it
    const where = () => ({ object: reference() });
    const isScope = () => properties.object.isPartition;
    const outside = useQuery(() => client.relationship.findMany({ where: where() }));
    const inside = useQuery(() => inner.relationship.findMany({ where: where() }));
    const rows = () => [...outside(), ...(isScope() ? inside() : [])];

    // check what the person may do, in the scope that decides its access
    const check = (permission: string) =>
        inner.relationship.check({ object: reference(), permission });
    const isEditable = useQuery(() =>
        check(
            present(
                properties.object.policy.definition.grantedBy,
                `the sharing permission of ${properties.object.name}`,
            ),
        ),
    );
    const isManager = useQuery(() => check("manage"));

    // read the roles it can bind
    const defined = useQuery(() => inner.role.findMany({ orderBy: { name: "asc" } }));
    const roleOf = (id: RoleId) => {
        const predefined = PREDEFINED.find((each) => each.id === id);
        const found = defined().find((each) => each.id === id);

        return predefined ?? role.reference(present(found, `the role '${id}'`).scope, id);
    };
    const titleOf = (id: RoleId) => {
        // read the title of a predefined role
        const predefined = Role.predefined(id);
        if (predefined !== undefined) {
            return locale().render(ROLE_TITLES[predefined.name]);
        }

        // leave the title blank until the roles are whole
        const found = defined().find((each) => each.id === id);
        const isWhole = defined.status() === "complete";

        return found === undefined && !isWhole ? "" : present(found, `the role '${id}'`).name;
    };
    const custom = () =>
        // leave out the roles an app manages for itself, and the universe's
        defined()
            .filter(
                ({ managerInstallationId, scope }) =>
                    managerInstallationId === null && scope !== Scope.universe.id,
            )
            .map((each) => RoleId.parse(each.id))
            .filter((id) => Role.predefined(id) === undefined);

    // offer the predefined roles up to the person's own, and the scopes' roles to a manager
    const isWriter = useQuery(() => check("write"));
    const isCommenter = useQuery(() => check("comment"));
    const offered = () => [
        ...(isManager() ? custom() : []),
        ...RANKED.filter((each) =>
            each === Role.OWNER.id
                ? false
                : each === Role.EDITOR.id
                  ? isWriter()
                  : each === Role.COMMENTER.id
                    ? isCommenter()
                    : true,
        ),
    ];
    const shares = createMemo(() =>
        rows().flatMap(({ id, scope, subject, roleId, relation, isMemberOnly }) => {
            // read the owner relation of the object's owner field
            if (relation === "owner") {
                return [Share.parse({ id, scope, subject, role: Role.OWNER.id, isMemberOnly })];
            }
            // read a role
            else if (roleId !== null) {
                return [Share.parse({ id, scope, subject, role: roleId, isMemberOnly })];
            }
            // skip another relation
            else {
                return [];
            }
        }),
    );
    const isSelf = (subject: Subject) => subject.id === properties.row.id;
    const people = () =>
        shares()
            .filter((each) => !Subject.isWildcard(each.subject) && !isSelf(each.subject))
            .toSorted((one, other) => rank(one.role) - rank(other.role));
    const link = () => shares().find((each) => Subject.isWildcard(each.subject));

    // follow whether the home answered who has access, and whether the person changes it
    const status = () => QueryStatus.join([outside.status(), inside.status(), isEditable.status()]);

    // follow who holds each permission, through the object or the scopes around it
    const subjects = Object.fromEntries(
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
        for (const [permission, roleId] of PERMISSION_ROLES) {
            for (const subject of subjects[permission]?.() ?? []) {
                const key = Subject.key(subject);
                const isShown = !Subject.isWildcard(subject) && !isSelf(subject);
                if (isShown && !listed.has(key) && !seen.has(key)) {
                    seen.add(key);
                    entries.push({ subject, role: roleId });
                }
            }
        }

        return entries;
    });

    // find the shares of people who left the scope, which give them nothing until given again,
    //  none where the person may not see who reads the object
    const readers = createMemo(() => {
        const reading = subjects["read"]?.();

        return reading === undefined
            ? undefined
            : new Set(reading.map((each) => Subject.key(each)));
    });
    const isEnded = (share: Share) =>
        share.isMemberOnly && readers()?.has(Subject.key(share.subject)) === false;

    // address the object at the shell's origin, else the page's
    const mount = useMount();
    const address = () => {
        const origin = mount().host?.origin ?? document.location.origin;

        return new URL(ObjectPath.of(reference()), origin);
    };

    // offer the principals without access
    const principals = createMemo(usePrincipals());
    const choices = () => {
        const keys = new Set(
            people()
                .filter((each) => !isEnded(each))
                .map((each) => Subject.key(each.subject)),
        );

        return principals().filter((choice) => !keys.has(Subject.key(Subject.parse(choice.value))));
    };

    // start a relationship action
    const [anchor, setAnchor] = createSignal<HTMLElement | null>(null, { ownedWrite: true });
    const start = (method: string, given: Readonly<Record<string, unknown>>) => {
        actions.start(relationship.action(method), anchor(), JsonValue.object(given));
    };

    // grant a role, or act on a share
    const grant = (roleId: RoleId, given: Readonly<Record<string, unknown>>) =>
        start("create", { object: reference(), role: roleOf(roleId), ...given });
    const startOn = (
        method: string,
        current: Share,
        given: Readonly<Record<string, unknown>> = {},
    ) => {
        const action = relationship.action(method);
        const target = action.on([relationship.reference(current.scope, current.id)]);
        start(method, { ...target, ...given });
    };

    // let a chosen principal view at once
    const [chosenKey, setChosenKey] = createSignal<string | undefined>(undefined, {
        ownedWrite: true,
    });
    const add = (key: string | null | undefined) => {
        // find who was chosen, and what is left of an earlier share with them
        const chosen = choices().find((choice) => choiceKey(choice) === key);
        const subject = chosen === undefined ? undefined : Subject.parse(chosen.value);
        const ended = people().find(
            (each) => subject !== undefined && isEnded(each) && Subject.same(each.subject, subject),
        );

        // give an ended share again as a viewer
        if (ended !== undefined) {
            startOn("update", ended, { role: roleOf(Role.VIEWER.id) });
        }
        // share with anyone else
        else if (subject !== undefined) {
            grant(Role.VIEWER.id, { subject });
        }
        setChosenKey(undefined);
    };

    // copy an address, telling the person
    const toaster = useToast();
    const copy = async (url: URL) => {
        await writeClipboard(url.href);
        toaster.info(t.context("title")`Link copied`, {});
    };

    // copy the address with the link's secret
    const copySecret = async (current: Share) => {
        // read the secret
        const home = current.scope === properties.row.scope ? client : inner;
        const shared = await home.relationship.link({ id: current.id });

        // copy the address with it
        const url = address();
        url.searchParams.set(LINK_PARAMETER, shared.secret);
        await copy(url);
    };

    // copy the link with its secret once the home answered, else the address alone
    const copyLink = () => {
        const current = status() === "complete" && isEditable() ? link() : undefined;
        const copied = current === undefined ? copy(address()) : copySecret(current);
        copied.catch((error: unknown) => {
            toaster.error(t.context("title")`Could not copy the link`, {});
            reportError(error);
        });
    };

    // share by a link with a new secret
    const share = (chosen: RoleId) => {
        const current = link();

        // create the link
        if (current === undefined) {
            grant(chosen, { subject: anyone.reference("*", "*"), isLink: true });
        }
        // give the current link the role and a new secret
        else {
            startOn("update", current, { role: roleOf(chosen), isLink: true });
        }
    };

    // let the person of a typed email view
    const addEmail = (typed: string) => {
        const subject = Contact.subject(Contact.email(schema.email().parse(typed)));
        grant(Role.VIEWER.id, { subject });
    };

    // read who the person is, to mark their own row
    const context = useActionContext();
    const isYou = (subject: Subject) => {
        const person = context().subject;

        return person !== undefined && Subject.key(subject) === Subject.key(person);
    };

    // change a role
    const change = (current: Share, next: RoleId) => {
        startOn("update", current, { role: roleOf(next) });
    };

    // make the object private to the people listed here, or open again, where an update sets it
    const accessField = () =>
        Object.hasOwn(properties.object.methods, "update") &&
        properties.object.hasInput("update", "access")
            ? properties.object.fields?.["access"]
            : undefined;
    const changeAccess = (value: string) => {
        // update the object's access
        const action = properties.object.action("update");
        const target = action.on([reference()]);
        actions.start(action, anchor(), { ...target, access: value });
    };

    // draw a row for each of the people, the inherited and the general access
    const groups = () => [
        PEOPLE,
        ...(accessField() === undefined ? [] : [1]),
        ...(properties.object.roles?.isPublic === true ? [1] : []),
    ];

    // draw the rows of the answers the home still owes, else why they are missing
    const waiting = () => (
        <Show
            when={status() === "pending" || status() === "complete"}
            fallback={<SectionEmpty status={status()} />}
        >
            <ObjectAccessSkeleton groups={groups()} onWaiting={properties.onWaiting} />
        </Show>
    );

    return (
        <div ref={setAnchor}>
            <Stack space="4">
                {/* Answers, in the size of the rows that stood for them while the menu stays open */}
                <div {...style.attrs(properties.isReserved === true && styles.reserved)}>
                    <Show when={properties.isReserved}>
                        <div aria-hidden="true" {...style.attrs(styles.hidden)}>
                            <ObjectAccessSkeleton groups={groups()} />
                        </div>
                    </Show>
                    <div {...style.attrs(properties.isReserved === true && styles.answers)}>
                        <Loading fallback={waiting()}>
                            <Stack space="4">
                                {/* Invite, for a manager */}
                                <Show when={isEditable()}>
                                    <Combobox
                                        value={chosenKey()}
                                        onValueChange={add}
                                        onCreate={addEmail}
                                        isCreatable={isEmail}
                                    >
                                        <ComboboxInput
                                            autofocus
                                            aria-label={locale().render(t.context("label")`Person`)}
                                            placeholder={locale().render(
                                                t.context("label")`Add people, agents or an email`,
                                            )}
                                        />
                                        <ComboboxContent>
                                            <ComboboxEmpty status="complete">
                                                {locale().render(
                                                    t.context("title")`Enter a person or an email`,
                                                )}
                                            </ComboboxEmpty>
                                            <ComboboxCreate>
                                                {(typed) =>
                                                    locale().render(
                                                        t.context(
                                                            "action",
                                                        )`Share with ${argument("email")}`,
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

                                {/* Requests for access */}
                                <Show when={isEditable()}>
                                    <ObjectRequests object={reference()} titleOf={titleOf} />
                                </Show>

                                {/* Who has access */}
                                <Stack space="1">
                                    <h3 {...style.attrs(text.xs, styles.heading)}>
                                        {locale().render(t.context("title")`Who has access`)}
                                    </h3>
                                    <div {...style.attrs(styles.rows)}>
                                        <ItemGroup>
                                            <For
                                                each={access().filter(
                                                    (each) =>
                                                        !principal.installation.is(each.subject),
                                                )}
                                            >
                                                {(each) => (
                                                    <ObjectShareSubject
                                                        subject={each.subject}
                                                        role={each.role}
                                                        titleOf={titleOf}
                                                        isYou={isYou(each.subject)}
                                                    />
                                                )}
                                            </For>
                                            <For
                                                each={people().filter(
                                                    (each) =>
                                                        !principal.installation.is(each.subject),
                                                )}
                                            >
                                                {(each) => (
                                                    <ObjectShareSubject
                                                        subject={each.subject}
                                                        role={each.role}
                                                        titleOf={titleOf}
                                                        isYou={isYou(each.subject)}
                                                        isEnded={isEnded(each)}
                                                        isEditable={
                                                            isEditable() &&
                                                            each.role !== Role.OWNER.id
                                                        }
                                                        roles={offered()}
                                                        onRoleChange={(next) => change(each, next)}
                                                        onRemove={() => startOn("delete", each)}
                                                    />
                                                )}
                                            </For>
                                        </ItemGroup>
                                    </div>
                                </Stack>

                                {/* Open or private, where an update sets it */}
                                <Show when={accessField()}>
                                    {(field) => (
                                        <Stack space="1">
                                            <h3 {...style.attrs(text.xs, styles.heading)}>
                                                {locale().render(
                                                    t.context("title")`Inherited access`,
                                                )}
                                            </h3>
                                            <div {...style.attrs(styles.rows)}>
                                                <AccessItem
                                                    object={properties.object}
                                                    row={properties.row}
                                                    choices={(field().choices ?? []).map((choice) =>
                                                        field().choice(choice.value, locale()),
                                                    )}
                                                    current={field().choice(
                                                        ChoiceValue.parse(properties.row["access"]),
                                                        locale(),
                                                    )}
                                                    isEditable={isManager()}
                                                    onChange={changeAccess}
                                                />
                                            </div>
                                        </Stack>
                                    )}
                                </Show>

                                {/* General access, where the type lets anyone in */}
                                <Show when={properties.object.roles?.isPublic === true}>
                                    <Stack space="1">
                                        <h3 {...style.attrs(text.xs, styles.heading)}>
                                            {locale().render(t.context("title")`General access`)}
                                        </h3>
                                        <div {...style.attrs(styles.rows)}>
                                            <Show
                                                when={status() === "complete"}
                                                fallback={<SectionEmpty status={status()} />}
                                            >
                                                <ObjectShareLink
                                                    link={link()}
                                                    isEditable={isEditable()}
                                                    roles={offered()}
                                                    titleOf={titleOf}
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
                                                            startOn("delete", current);
                                                        }
                                                    }}
                                                    onReset={() => {
                                                        const current = link();
                                                        if (current !== undefined) {
                                                            share(current.role);
                                                        }
                                                    }}
                                                />
                                            </Show>
                                        </div>
                                    </Stack>
                                </Show>

                                {/* Way to people without an account, whom Destack does not email */}
                                <Show
                                    when={people().some(({ subject }) =>
                                        principal.contact.is(subject),
                                    )}
                                >
                                    <p {...style.attrs(text.sm, styles.hint)}>
                                        {locale().render(
                                            t`Send the link to people who are not on Destack yet. Destack does not email them.`,
                                        )}
                                    </p>
                                </Show>
                            </Stack>
                        </Loading>
                    </div>
                </div>

                {/* Link to the object */}
                <Cluster justify="end">
                    <Button
                        variant="outline"
                        size="sm"
                        disabled={status() === "pending"}
                        onClick={copyLink}
                    >
                        <Icon icon="link" />
                        {locale().render(t.context("action")`Copy link`)}
                    </Button>
                </Cluster>
            </Stack>
        </div>
    );
}

/** Render grey rows in place of who has access, as many as a small group. */
function ObjectAccessSkeleton(properties: {
    /** How many rows each group has. */
    readonly groups: readonly number[];
    /** Follow whether they stand for missing answers. */
    readonly onWaiting?: ((isWaiting: boolean) => void) | undefined;
}): JSX.Element {
    // hide the menu for a moment, as the answers are often close
    useContext(OverlayContext)?.wait(() => false);

    // report the wait until the answers replace the rows
    const report = untrack(() => properties.onWaiting);
    report?.(true);
    onCleanup(() => report?.(false));

    return (
        <Stack space="4" aria-hidden="true">
            <Skeleton xstyle={[styles.waiting, styles.field]} />
            <For each={properties.groups} keyed={false}>
                {(count) => (
                    <Stack space="1">
                        <Skeleton xstyle={[styles.waiting, styles.title]} />
                        <div {...style.attrs(styles.rows)}>
                            <Repeat count={count()}>
                                {() => (
                                    <Item size="xs">
                                        <ItemMedia>
                                            <Skeleton xstyle={[styles.waiting, styles.picture]} />
                                        </ItemMedia>
                                        <ItemContent>
                                            <Skeleton xstyle={[styles.waiting, styles.line]} />
                                        </ItemContent>
                                    </Item>
                                )}
                            </Repeat>
                        </div>
                    </Stack>
                )}
            </For>
        </Stack>
    );
}

/** Render whether an object takes the access of what it is in or is private, with its menu. */
function AccessItem(properties: {
    /** The object's type. */
    readonly object: ObjectType;
    /** The object. */
    readonly row: ObjectRow;
    /** The choices of the object's access field. */
    readonly choices: readonly Choice[];
    /** The current choice. */
    readonly current: Choice;
    /** Whether the person may change it. */
    readonly isEditable: boolean;
    /** Choose open or private. */
    readonly onChange: (value: string) => void;
}): JSX.Element {
    // read what the object is in, its parent or the space
    const locale = useLocale();
    const lookup = useLookup();
    const parent = createMemo(() => properties.object.parentReference(properties.row));
    const around = createMemo(async () => parent() ?? (await lookup.host().space()));
    const appearance = useObjectAppearance(around);

    // say who has access through it
    const titleOf = (choice: Choice) => {
        const name = choice.value === "open" ? appearance()?.title : undefined;

        return name === undefined
            ? choice.title
            : locale().render(t.context("option")`Everyone in ${argument("name")}`, { name });
    };
    const isFromSpace = () => properties.current.value === "open" && parent() === undefined;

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
                    fallback={<ItemTitle>{titleOf(properties.current)}</ItemTitle>}
                >
                    <ItemTitle>
                        <DropdownMenu>
                            <DropdownMenuTrigger
                                render={(attributes) => (
                                    <button {...attributes} {...style.attrs(styles.access)} />
                                )}
                            >
                                {titleOf(properties.current)}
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
                                                {titleOf(choice)}
                                            </DropdownMenuRadioItem>
                                        )}
                                    </For>
                                </DropdownMenuRadioGroup>
                            </DropdownMenuContent>
                        </DropdownMenu>
                    </ItemTitle>
                </Show>

                {/* Space it comes from */}
                <Show when={isFromSpace()}>
                    <ItemDescription>
                        {locale().render(t.context("label")`From the space`)}
                    </ItemDescription>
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
    /** Read a role's title. */
    readonly titleOf: (role: RoleId) => string;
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
                                            properties.onShare(Role.VIEWER.id);
                                        }
                                        // keep the object to people with access
                                        else if (value === "people" && isOn()) {
                                            properties.onRemove();
                                        }
                                    }}
                                >
                                    <DropdownMenuRadioItem value="people">
                                        <DropdownMenuMedia>
                                            <Icon icon="lock" />
                                        </DropdownMenuMedia>
                                        {locale().render(
                                            t.context("option")`Only people with access`,
                                        )}
                                    </DropdownMenuRadioItem>
                                    <DropdownMenuRadioItem value="link">
                                        <DropdownMenuMedia>
                                            <Icon icon="globe" />
                                        </DropdownMenuMedia>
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
                            titleOf={properties.titleOf}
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
    /** Read a role's title. */
    readonly titleOf: (role: RoleId) => string;
    /** Whether the subject is the person reading the menu. */
    readonly isYou: boolean;
    /** Whether the access ended as the person left the scope. */
    readonly isEnded?: boolean;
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
    const subjectTitle = useSubjectTitle(() => properties.subject);
    const title = () => {
        // say so where the person cannot find who it is, such as a deleted group
        const name = subjectTitle() ?? locale().render(t.context("label")`Unknown`);

        return properties.isYou
            ? locale().render(t.context("label")`${argument("name")} (you)`, { name })
            : name;
    };
    const kind = () => KINDS[properties.subject.type];

    // say why the access gives nothing yet, or no longer
    const isAddress = () => principal.contact.is(properties.subject);
    const reason = () => {
        if (properties.isEnded === true) {
            return t.context("label")`No longer in the space`;
        }

        return isAddress() ? t.context("label")`Not opened yet` : undefined;
    };

    return (
        <Item size="xs">
            <ItemMedia xstyle={properties.isEnded === true && styles.ended}>
                <Show
                    when={isAddress()}
                    fallback={<SubjectAvatar subject={properties.subject} size="sm" />}
                >
                    <Avatar aria-hidden="true" size="sm">
                        <AvatarFallback>
                            <Icon icon="mail" />
                        </AvatarFallback>
                    </Avatar>
                </Show>
            </ItemMedia>
            <ItemContent>
                <ItemTitle xstyle={properties.isEnded === true && styles.quiet}>
                    <span>{title()}</span>
                    <Show when={kind()}>
                        {(shown) => (
                            <span {...style.attrs(styles.kind)}>{locale().render(shown())}</span>
                        )}
                    </Show>
                </ItemTitle>

                {/* Why the access gives nothing */}
                <Show when={reason()}>
                    {(shown) => <ItemDescription>{locale().render(shown())}</ItemDescription>}
                </Show>
            </ItemContent>

            {/* Role */}
            <ItemActions>
                <RoleMenu
                    role={properties.role}
                    titleOf={properties.titleOf}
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
    /** Read a role's title. */
    readonly titleOf: (role: RoleId) => string;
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
                    <Icon icon={iconOf(properties.role)} />
                    {properties.titleOf(properties.role)}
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
                            xstyle={[text.sm, styles.quiet, styles.choice]}
                        />
                    )}
                >
                    <Icon icon={iconOf(properties.role)} />
                    {properties.titleOf(properties.role)}
                    <Icon icon="chevron-down" />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                    {/* Roles */}
                    <DropdownMenuRadioGroup
                        aria-label={locale().render(t.context("label")`Role`)}
                        value={properties.role}
                        onValueChange={(value) => properties.onRoleChange(RoleId.parse(value))}
                    >
                        <For each={properties.roles}>
                            {(each) => (
                                <DropdownMenuRadioItem value={each}>
                                    <DropdownMenuMedia>
                                        <Icon icon={iconOf(each)} />
                                    </DropdownMenuMedia>
                                    {properties.titleOf(each)}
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

/** Rank a role in the list of people: owner, then the scopes' own roles, then the share roles. */
function rank(id: RoleId): number {
    const index = RANKED.indexOf(id);

    return index === -1 ? 0.5 : index;
}
