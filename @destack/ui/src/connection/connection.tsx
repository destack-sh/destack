import { SpaceAddress } from "@destack/account/address";
import { account, space } from "@destack/account/object";
import * as connections from "@destack/connection/object";
import { installation } from "@destack/installation/object";
import { argument, type Message, t } from "@destack/locale";
import {
    defineAction,
    definePlaceKey,
    EVERY_SCOPE,
    type ObjectAppearance,
    Place,
} from "@destack/object";
import * as style from "@destack/style";
import { ObjectReference, Scope } from "@destack/sync";
import {
    createContext,
    For,
    type JSX,
    omit,
    handle,
    place,
    QueryStatus,
    Show,
    useAppearance,
    useClient,
    useContext,
    useEnvironment,
    useLocale,
    useObjects,
    useQuery,
    useView,
} from "@destack/view";
import { ActionButton, MenuAction } from "../action/index.ts";
import { AsyncBoundary } from "../boundary/index.ts";
import { Button } from "../button/index.ts";
import { ObjectIcon } from "../choice-icon/index.ts";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "../dropdown-menu/index.ts";
import { Icon } from "../icon/index.ts";
import {
    Item,
    ItemActions,
    ItemContent,
    ItemDescription,
    type ItemElementProperties,
    ItemMedia,
    type ItemProperties,
    ItemTitle,
} from "../item/index.ts";
import { ObjectCondition } from "../object-condition/index.ts";
import { contentOr } from "../render/index.ts";

/** The text of each reason that keeps an account from working. */
const REASONS: Readonly<Record<string, Message>> = {
    Pending: t.context("label")`Not signed in`,
    Expired: t.context("label")`Signed out`,
    Denied: t.context("label")`Sign-in failed`,
};

/** The text of a provider that does not answer. */
const FAILING = t`Cannot reach ${argument("provider")}.`;

/** The reasons that a sign-in ends. */
const SIGN_IN_REASONS: ReadonlySet<string> = new Set(["Pending", "Expired", "Denied"]);

/** The least width of the text beside the mark, before the buttons go below it. */
const CONTENT_WIDTH = "12rem";

/** The styles of a connection. */
const styles = style.create({
    content: { flexBasis: CONTENT_WIDTH, minInlineSize: 0 },
});

/** The account to sign in to. */
const target = definePlaceKey({ name: "connection.target", schema: ObjectReference });

/** Open the sign-in page of an account's provider. */
export const signIn = defineAction({
    name: "connection.signIn",
    title: t.context("action")`Sign in`,
    icon: "log-in",
    category: t.context("title")`Connections`,
    input: { target },
});

/** The connection of the nearest container, null outside one. */
const ConnectionContext = createContext<(() => connections.Connection) | null>(null);

/** The properties of a connection. */
export type ConnectionProperties = Omit<ItemProperties, "children"> & {
    /** The connection. */
    readonly connection: connections.Connection;
    /** Its parts. */
    readonly children: JSX.Element;
};

/** Render a connected account around its parts. */
export function Connection(properties: ConnectionProperties): JSX.Element {
    const rest = omit(properties, "connection", "children");

    return (
        <ConnectionContext value={() => properties.connection}>
            <Item size="sm" {...rest}>
                <AsyncBoundary fallback={<ItemMedia variant="icon" />}>
                    <ConnectionMedia />
                </AsyncBoundary>
                {properties.children}
            </Item>
        </ConnectionContext>
    );
}

/** Render the logo of the provider in its color, a key for an account without one. */
function ConnectionMedia(): JSX.Element {
    const current = useConnection();
    const provider = useProvider();

    return (
        <ItemMedia variant="icon" icon={provider()?.icon}>
            <Show when={current().integration ?? undefined} fallback={<Icon icon="key" />}>
                {(reference) => <ObjectIcon reference={reference()} appearance={provider()} />}
            </Show>
        </ItemMedia>
    );
}

/** Render the text of a connection beside its mark. */
export function ConnectionContent(properties: ItemElementProperties): JSX.Element {
    return <ItemContent {...properties} xstyle={[styles.content, properties.xstyle]} />;
}

/** Render the account as people know it. */
export function ConnectionTitle(): JSX.Element {
    const current = useConnection();

    return <ItemTitle>{current().title ?? current().name}</ItemTitle>;
}

/** The properties of a connection's description. */
export interface ConnectionDescriptionProperties {
    /** What uses the account, the apps with a loan by default, null for the provider alone. */
    readonly children?: JSX.Element;
}

/** Render the provider, then what keeps the account from working, else what uses it. */
export function ConnectionDescription(properties: ConnectionDescriptionProperties): JSX.Element {
    // read whether the account works, and whether its provider does not answer
    const current = useConnection();
    const isWorking = () =>
        !connections.connection.lifecycle.isDeleting(current()) &&
        connections.connection.progress(current()) === "current";
    const isFailing = () =>
        current().conditions[connections.AUTHORIZED_CONDITION]?.reason === "Failing";
    const isAlone = () => isWorking() && "children" in properties && properties.children === null;

    return (
        <ItemDescription>
            <Show when={!isFailing()}>
                <AsyncBoundary fallback={null}>
                    <ConnectionProvider isAlone={isAlone()} />
                </AsyncBoundary>
            </Show>
            <Show
                when={isWorking()}
                fallback={
                    <AsyncBoundary fallback={null}>
                        <ConnectionProblem />
                    </AsyncBoundary>
                }
            >
                {contentOr(properties, () => (
                    <AsyncBoundary fallback={null}>
                        <ConnectionUses />
                    </AsyncBoundary>
                ))}
            </Show>
        </ItemDescription>
    );
}

/** Render what keeps the account from working. */
function ConnectionProblem(): JSX.Element {
    // tell which provider does not answer, else the account
    const current = useConnection();
    const provider = useProvider();
    const failing = () => ({
        ...FAILING,
        values: { provider: provider()?.title ?? current().title ?? current().name },
    });

    return (
        <ObjectCondition
            object={connections.connection}
            row={current()}
            reasons={{ ...REASONS, Failing: failing() }}
        />
    );
}

/** Render the provider, before the rest of a line or alone, nothing for a key. */
function ConnectionProvider(properties: {
    /** Whether nothing follows. */
    readonly isAlone: boolean;
}): JSX.Element {
    const provider = useProvider();

    return (
        <Show when={provider()?.title}>
            {(title) => <>{properties.isAlone ? title() : `${title()} · `}</>}
        </Show>
    );
}

/** Render the apps that use the account, by space. */
function ConnectionUses(): JSX.Element {
    // read the loans of the account
    const current = useConnection();
    const locale = useLocale();
    const client = useClient({ loan: connections.loan }, { scope: () => current().scope });
    const loans = useQuery(() => client.loan.findMany({ where: { parent: { id: current().id } } }));

    // read the spaces of their apps, addressed by the handles of their accounts
    const universe = useClient({ space, account }, { scope: () => Scope.universe.id });
    const spaces = useQuery(() =>
        universe.space.findMany({
            scope: EVERY_SCOPE,
            permission: "read",
            where: { id: { in: loans().map((each) => space.identifier(each.installation.scope)) } },
        }),
    );
    const accounts = useQuery(() =>
        universe.account.findMany({
            scope: EVERY_SCOPE,
            where: { id: { in: spaces().map((each) => account.identifier(each.scope)) } },
        }),
    );
    const addressOf = (row: { readonly name: string; readonly scope: string }) => {
        const owner = accounts().find((each) => each.id === row.scope);

        return owner === undefined
            ? row.name
            : SpaceAddress.of({ space: row.name, handle: owner.handle });
    };

    // tell that nothing uses the account once both lists are whole
    const isWhole = () => QueryStatus.join([loans.status(), spaces.status()]) === "complete";
    const unused = () => (isWhole() ? locale().render(t.context("label")`Not used`) : undefined);

    return (
        <Show when={spaces().length > 0} fallback={<>{unused()}</>}>
            <For each={spaces()} keyed={(each) => each.id}>
                {(row, index) => (
                    <>
                        <Show when={index() > 0}>, </Show>
                        <ConnectionSpaceUses
                            scope={row().id}
                            address={addressOf(row())}
                            ids={loans()
                                .filter((each) => each.installation.scope === row().id)
                                .map((each) => each.installation.id)}
                        />
                    </>
                )}
            </For>
        </Show>
    );
}

/** Render the apps of one space that use the account. */
function ConnectionSpaceUses(properties: {
    /** The space. */
    readonly scope: string;
    /** The address of the space. */
    readonly address: string;
    /** The identifiers of the installations. */
    readonly ids: readonly string[];
}): JSX.Element {
    // read the titles of the installations
    const locale = useLocale();
    const client = useClient({ installation }, { scope: () => properties.scope });
    const installations = useQuery(() =>
        client.installation.findMany({
            where: { id: { in: properties.ids.map((id) => installation.identifier(id)) } },
        }),
    );
    const appearance = useAppearance(installation);
    const titles = () => installations().map((each) => appearance(each).title);

    // say which apps of the space use the account
    const uses = () => {
        // list the apps
        const { address } = properties;
        if (titles().length > 0) {
            return locale().render(t`${argument("apps")} in ${argument("space")}`, {
                apps: locale().list(titles()),
                space: address,
            });
        }
        // tell that none is left once the list is whole, the space alone until then
        else {
            return installations.status() === "complete"
                ? locale().render(t`Not used in ${argument("space")}`, { space: address })
                : address;
        }
    };

    return <>{uses()}</>;
}

/** Render the button to sign in again where it helps, and the menu of the account. */
export function ConnectionActions(): JSX.Element {
    // place the menu on the account
    const locale = useLocale();
    const current = useConnection();
    const at = () => Place.current(connections.connection.reference(current().scope, current().id));

    // offer nothing on an account being removed
    const isDeleting = () => connections.connection.lifecycle.isDeleting(current());
    const isDeletable = () =>
        !isDeleting() && connections.connection.isChangeable(current(), { method: "delete" });

    return (
        <ItemActions ref={place(at)}>
            <Show when={!isDeleting() && needsSignIn(current())}>
                <ConnectionSignIn
                    connection={connections.connection.reference(current().scope, current().id)}
                />
            </Show>
            <Show when={isDeletable()}>
                <DropdownMenu>
                    <DropdownMenuTrigger
                        render={(attributes) => (
                            <Button {...attributes} size="sm" variant="ghost" isIconOnly />
                        )}
                        aria-label={locale().render(t.context("label")`More actions`)}
                    >
                        <Icon icon="ellipsis" />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                        <MenuAction action={connections.connection.action("delete")} />
                    </DropdownMenuContent>
                </DropdownMenu>
            </Show>
        </ItemActions>
    );
}

/** Render the button that opens the sign-in page of an account's provider. */
export function ConnectionSignIn(properties: {
    /** The account. */
    readonly connection: ObjectReference;
}): JSX.Element {
    // open the page of the provider, which returns to Home
    const view = useView();
    const { navigation } = useEnvironment();
    const client = useClient(
        { connection: connections.connection },
        { scope: () => properties.connection.scope },
    );

    return (
        <ActionButton
            ref={handle(signIn, {
                run: async ({ values }) => {
                    const { url } = await client.connection.authorize({
                        scope: values.target.scope,
                        id: connections.connection.identifier(values.target.id),
                        redirectUri: connections.Connection.redirectUri(view().pages),
                    });
                    navigation.assign(url);
                },
            })}
            action={signIn}
            size="sm"
            variant="outline"
            given={{ target: properties.connection }}
        />
    );
}

/** Report whether a person must sign in for the account to work. */
function needsSignIn(row: connections.Connection): boolean {
    return SIGN_IN_REASONS.has(row.conditions[connections.AUTHORIZED_CONDITION]?.reason ?? "");
}

/** Follow how the provider of the nearest connection appears, nothing for a key. */
function useProvider(): () => ObjectAppearance | undefined {
    // read the integration at its home
    const current = useConnection();
    const found = useObjects(() => {
        const { integration } = current();

        return integration == null ? [] : [integration];
    });
    const appearance = useAppearance(connections.integration);

    return () => {
        const row = found()[0]?.row;

        return row === undefined ? undefined : appearance(row);
    };
}

/** Read the nearest connection, failing outside one. */
function useConnection(): () => connections.Connection {
    const current = useContext(ConnectionContext);
    if (current === null) {
        throw new TypeError("connection parts need a connection around them");
    }

    return current;
}
