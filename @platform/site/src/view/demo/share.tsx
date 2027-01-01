import type { IconName } from "@destack/icon";
import { argument, type Message, t } from "@destack/locale";
import { schema } from "@destack/schema";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color, space, stroke, weight } from "@destack/theme/tokens.stylex";
import { Avatar, AvatarFallback } from "@destack/ui/avatar";
import { Button } from "@destack/ui/button";
import {
    Combobox,
    ComboboxContent,
    ComboboxCreate,
    ComboboxEmpty,
    ComboboxInput,
    ComboboxItem,
} from "@destack/ui/combobox";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuMedia,
    DropdownMenuRadioGroup,
    DropdownMenuRadioItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "@destack/ui/dropdown-menu";
import { Icon } from "@destack/ui/icon";
import {
    Item,
    ItemActions,
    ItemContent,
    ItemDescription,
    ItemGroup,
    ItemMedia,
    ItemTitle,
} from "@destack/ui/item";
import {
    Popover,
    PopoverContent,
    PopoverHeader,
    PopoverTitle,
    PopoverTrigger,
} from "@destack/ui/popover";
import { createSignal, For, type JSX, Show, useLocale, usePageWindow } from "@destack/view";
import { writeClipboard } from "@destack/view/primitives/clipboard";
import { Timeout } from "@destack/view/primitives/timer";
import { useDemo } from "./demo";
import type { Role, Sharing } from "./object";
import { Face, part } from "./part";

/** The milliseconds the button says that the link is copied. */
const COPIED_MILLISECONDS = 1600;

/** Each role with its title and icon. */
const ROLES: Readonly<Record<Role, { readonly title: Message; readonly icon: IconName }>> = {
    owner: { title: t.context("label")`Owner`, icon: "crown" },
    editor: { title: t.context("label")`Can edit`, icon: "pencil" },
    commenter: { title: t.context("label")`Can comment`, icon: "message-circle" },
    viewer: { title: t.context("label")`Can view`, icon: "eye" },
};

/** The roles you give, highest first. */
const GIVEN = ["editor", "commenter", "viewer"] as const satisfies Role[];

/** Draw the button that opens who has access to an object, the same for every type. */
export function ObjectShare(properties: { readonly id: string }) {
    const locale = useLocale();

    return (
        <Popover>
            <PopoverTrigger
                render={(attributes) => (
                    <Button
                        {...attributes}
                        size="sm"
                        variant="ghost"
                        aria-label={locale().render(t.context("action")`Share`)}
                    />
                )}
            >
                <Icon icon="user-plus" />
                <span {...style.attrs(part.wide)}>
                    {locale().render(t.context("action")`Share`)}
                </span>
            </PopoverTrigger>
            <PopoverContent align="end" width="wide">
                <PopoverHeader>
                    <PopoverTitle>{locale().render(t.context("title")`Share`)}</PopoverTitle>
                </PopoverHeader>
                <ObjectAccess id={properties.id} />
            </PopoverContent>
        </Popover>
    );
}

/** Draw who has access to an object, and the ways to give it to others. */
function ObjectAccess(properties: { readonly id: string }) {
    // read and change who has access
    const demo = useDemo();
    const locale = useLocale();
    const sharing = () => demo().space.sharing(properties.id);
    const share = (fields: Partial<Sharing>) => demo().space.share(properties.id, fields);

    // give access, change it, and take it away
    const add = (to: string) => share({ grants: [...sharing().grants, { to, role: "viewer" }] });
    const change = (to: string, role: Role) =>
        share({ grants: sharing().grants.map((each) => (each.to === to ? { to, role } : each)) });
    const remove = (to: string) =>
        share({ grants: sharing().grants.filter((each) => each.to !== to) });

    // offer the people and agents without access
    const choices = () =>
        demo()
            .space.contacts.all()
            .filter(
                ({ id, kind }) =>
                    id !== "florian" &&
                    kind !== "company" &&
                    !sharing().grants.some(({ to }) => to === id),
            );

    // copy the address, and say so on the button
    const [isCopied, setCopied] = createSignal(false);
    const timeout = new Timeout();
    const copy = async () => {
        await writeClipboard(`https://${demo().host()}${demo().path()}/${properties.id}`);
        setCopied(true);
        timeout.set(() => setCopied(false), COPIED_MILLISECONDS);
    };

    return (
        <div {...style.attrs(styles.menu)}>
            {/* Invite */}
            <Combobox
                value={undefined}
                onValueChange={(id) => {
                    // skip an emptied field
                    if (typeof id === "string") {
                        add(id);
                    }
                }}
                onCreate={add}
                isCreatable={isEmail}
            >
                <ComboboxInput
                    aria-label={locale().render(t.context("label")`Person`)}
                    placeholder={locale().render(
                        t.context("label")`Add people, agents or an email`,
                    )}
                />
                <ComboboxContent>
                    <ComboboxEmpty status="complete">
                        {locale().render(t.context("title")`Enter a person or an email`)}
                    </ComboboxEmpty>
                    <ComboboxCreate>
                        {(typed) =>
                            locale().render(t.context("action")`Share with ${argument("email")}`, {
                                email: typed,
                            })
                        }
                    </ComboboxCreate>
                    <For each={choices()}>
                        {(contact) => (
                            <ComboboxItem value={contact.id} textValue={contact.title}>
                                <Face contact={contact} />
                                {contact.title}
                            </ComboboxItem>
                        )}
                    </For>
                </ComboboxContent>
            </Combobox>

            {/* Who has access */}
            <Group title={t.context("title")`Who has access`}>
                <Grant to="florian" role="owner" />
                <For each={sharing().grants} keyed={({ to }) => to}>
                    {(grant) => (
                        <Grant
                            to={grant().to}
                            role={grant().role}
                            onChange={(role) => change(grant().to, role)}
                            onRemove={() => remove(grant().to)}
                        />
                    )}
                </For>
            </Group>

            {/* Access from the space */}
            <Group title={t.context("title")`Inherited access`}>
                <Choice
                    label={t.context("title")`Inherited access`}
                    value={sharing().access}
                    choices={{
                        open: {
                            icon: "users",
                            title: locale().render(
                                t.context("option")`Everyone in ${argument("name")}`,
                                { name: "@florian" },
                            ),
                        },
                        private: {
                            icon: "lock",
                            title: locale().render(t.context("option")`Private`),
                        },
                    }}
                    description={
                        sharing().access === "open" ? t.context("label")`From the space` : undefined
                    }
                    onChange={(access) => share({ access })}
                />
            </Group>

            {/* Access by the link */}
            <Group title={t.context("title")`General access`}>
                <Choice
                    label={t.context("title")`General access`}
                    value={sharing().link === null ? "people" : "link"}
                    choices={{
                        people: {
                            icon: "lock",
                            title: locale().render(t.context("option")`Only people with access`),
                        },
                        link: {
                            icon: "globe",
                            title: locale().render(t.context("option")`Anyone with the link`),
                        },
                    }}
                    onChange={(who) => share({ link: who === "link" ? "viewer" : null })}
                >
                    <Show when={sharing().link}>
                        {(role) => <RoleMenu role={role()} onChange={(link) => share({ link })} />}
                    </Show>
                </Choice>
            </Group>

            {/* Link */}
            <Button
                size="sm"
                variant="outline"
                xstyle={styles.link}
                onClick={() => void copy().catch(reportError)}
            >
                <Icon icon={isCopied() ? "check" : "link"} />
                {isCopied()
                    ? locale().render(t.context("title")`Link copied`)
                    : locale().render(t.context("action")`Copy link`)}
            </Button>
        </div>
    );
}

/** Draw a titled group of rows. */
function Group(properties: { readonly title: Message; readonly children: JSX.Element }) {
    const locale = useLocale();

    return (
        <section {...style.attrs(styles.group)}>
            <h3 {...style.attrs(text.xs, styles.heading)}>{locale().render(properties.title)}</h3>
            <div {...style.attrs(styles.rows)}>
                <ItemGroup>{properties.children}</ItemGroup>
            </div>
        </section>
    );
}

/** Draw someone with access and their role, a menu given a handler. */
function Grant(properties: {
    readonly to: string;
    readonly role: Role;
    readonly onChange?: (role: Role) => void;
    readonly onRemove?: () => void;
}) {
    // read the contact, none for an invited email
    const demo = useDemo();
    const locale = useLocale();
    const contact = () => demo().space.contacts.find(properties.to);
    const title = () => {
        const name = contact()?.title ?? properties.to;

        return properties.role === "owner"
            ? locale().render(t.context("label")`${argument("name")} (you)`, { name })
            : name;
    };
    const kind = () =>
        contact() === undefined
            ? locale().render(t.context("label")`Invited`)
            : contact()?.kind === "agent"
              ? locale().render(t.context("label")`Agent`)
              : undefined;

    return (
        <Item size="xs">
            <ItemMedia>
                <Face
                    contact={contact() ?? { id: properties.to, title: properties.to, hue: "gray" }}
                />
            </ItemMedia>
            <ItemContent>
                <ItemTitle>
                    <span {...style.attrs(styles.title)}>{title()}</span>
                    <Show when={kind()}>
                        {(shown) => <span {...style.attrs(styles.kind)}>{shown()}</span>}
                    </Show>
                </ItemTitle>
            </ItemContent>
            <ItemActions>
                <RoleMenu
                    role={properties.role}
                    onChange={properties.onChange}
                    onRemove={properties.onRemove}
                />
            </ItemActions>
        </Item>
    );
}

/** Draw a role, as a menu of the roles you give with a handler. */
function RoleMenu(properties: {
    readonly role: Role;
    readonly onChange?: ((role: Role) => void) | undefined;
    readonly onRemove?: (() => void) | undefined;
}) {
    // leave the icon out on a phone, where the person needs the width
    const locale = useLocale();
    const pageWindow = usePageWindow();

    return (
        <Show
            when={properties.onChange}
            fallback={
                <span {...style.attrs(text.sm, styles.role)}>
                    <Icon icon={ROLES[properties.role].icon} />
                    {locale().render(ROLES[properties.role].title)}
                </span>
            }
        >
            {(change) => (
                <DropdownMenu>
                    <DropdownMenuTrigger
                        render={(attributes) => (
                            <Button
                                {...attributes}
                                size="sm"
                                variant="ghost"
                                xstyle={[text.sm, styles.quiet, styles.choice]}
                            />
                        )}
                    >
                        <Show when={pageWindow.size() !== "compact"}>
                            <Icon icon={ROLES[properties.role].icon} />
                        </Show>
                        {locale().render(ROLES[properties.role].title)}
                        <Icon icon="chevron-down" />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                        {/* Roles */}
                        <DropdownMenuRadioGroup
                            aria-label={locale().render(t.context("label")`Role`)}
                            value={properties.role}
                            onValueChange={(value) => {
                                const role = GIVEN.find((each) => each === value);
                                if (role !== undefined) {
                                    change()(role);
                                }
                            }}
                        >
                            <For each={GIVEN}>
                                {(role) => (
                                    <DropdownMenuRadioItem value={role}>
                                        <DropdownMenuMedia>
                                            <Icon icon={ROLES[role].icon} />
                                        </DropdownMenuMedia>
                                        {locale().render(ROLES[role].title)}
                                    </DropdownMenuRadioItem>
                                )}
                            </For>
                        </DropdownMenuRadioGroup>

                        {/* Removal */}
                        <Show when={properties.onRemove}>
                            {(remove) => (
                                <>
                                    <DropdownMenuSeparator />
                                    <DropdownMenuItem
                                        variant="destructive"
                                        onSelect={() => remove()()}
                                    >
                                        {locale().render(t.context("action")`Remove access`)}
                                    </DropdownMenuItem>
                                </>
                            )}
                        </Show>
                    </DropdownMenuContent>
                </DropdownMenu>
            )}
        </Show>
    );
}

/** Draw a choice of who reads an object, as a row whose title opens the others. */
function Choice<Value extends string>(properties: {
    readonly label: Message;
    readonly value: Value;
    readonly choices: Readonly<Record<Value, { readonly icon: IconName; readonly title: string }>>;
    readonly description?: Message | undefined;
    readonly children?: JSX.Element;
    readonly onChange: (value: Value) => void;
}) {
    // read the choice made, and all of them
    const locale = useLocale();
    const current = () => properties.choices[properties.value];
    const values = () =>
        Object.keys(properties.choices).filter((each): each is Value => each in properties.choices);

    return (
        <Item size="xs">
            <ItemMedia>
                <Avatar size="sm">
                    <AvatarFallback>
                        <Icon icon={current().icon} />
                    </AvatarFallback>
                </Avatar>
            </ItemMedia>
            <ItemContent>
                <ItemTitle>
                    <DropdownMenu>
                        <DropdownMenuTrigger
                            render={(attributes) => (
                                <button {...attributes} {...style.attrs(styles.access)} />
                            )}
                        >
                            {current().title}
                            <Icon icon="chevron-down" />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="start">
                            <DropdownMenuRadioGroup
                                aria-label={locale().render(properties.label)}
                                value={properties.value}
                                onValueChange={(value) => {
                                    const chosen = values().find((each) => each === value);
                                    if (chosen !== undefined) {
                                        properties.onChange(chosen);
                                    }
                                }}
                            >
                                <For each={values()}>
                                    {(value) => (
                                        <DropdownMenuRadioItem value={value}>
                                            <DropdownMenuMedia>
                                                <Icon icon={properties.choices[value].icon} />
                                            </DropdownMenuMedia>
                                            {properties.choices[value].title}
                                        </DropdownMenuRadioItem>
                                    )}
                                </For>
                            </DropdownMenuRadioGroup>
                        </DropdownMenuContent>
                    </DropdownMenu>
                </ItemTitle>
                <Show when={properties.description}>
                    {(description) => (
                        <ItemDescription>{locale().render(description())}</ItemDescription>
                    )}
                </Show>
            </ItemContent>
            <Show when={properties.children}>
                <ItemActions>{properties.children}</ItemActions>
            </Show>
        </Item>
    );
}

/** Report whether typed text is an email address. */
function isEmail(typed: string): boolean {
    return schema.email().safeParse(typed).success;
}

/** The styles of who has access, as the kit draws them. */
const styles = style.create({
    menu: { display: "grid", gap: space[4], gridTemplateColumns: "minmax(0, 1fr)" },
    group: { display: "grid", gap: space[1] },
    heading: { color: color.mutedForeground, fontWeight: weight.medium, margin: 0 },
    // line the rows up with the headings, their hover reaching the menu's edge
    rows: { marginInline: `calc(-1 * (${space[4]} + ${stroke.border}))` },
    access: {
        alignItems: "center",
        backgroundColor: "transparent",
        borderWidth: 0,
        color: "inherit",
        cursor: "pointer",
        display: "inline-flex",
        font: "inherit",
        fontWeight: weight.medium,
        gap: space[1],
        padding: 0,
    },
    title: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
    kind: {
        color: color.mutedForeground,
        fontWeight: weight.regular,
        marginInlineStart: space[2],
        whiteSpace: "nowrap",
    },
    quiet: { color: color.mutedForeground, fontWeight: weight.regular },
    choice: { marginInlineEnd: `calc(-1 * ${space.controlSm})` },
    role: {
        alignItems: "center",
        color: color.mutedForeground,
        display: "flex",
        gap: space[2],
        whiteSpace: "nowrap",
    },
    link: { justifySelf: "end" },
});
