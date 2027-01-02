import { ViewAddress } from "@destack/view/declare";
import { HOME_INSTALLATION } from "@destack/account/object";
import type { CollectionRecord, SourceType } from "@destack/bridge/declare";
import { BridgeError } from "@destack/bridge/error";
import {
    PROBLEM_MESSAGES,
    PublicAddress,
    type ProviderDescription,
    type BridgePackage,
    source,
    type SourceProblem,
} from "@destack/bridge/object";
import { Failure } from "@destack/error";
import type { IconName } from "@destack/icon";
import { argument, plural, t } from "@destack/locale";
import type { FindResult, ObjectAppearance } from "@destack/object";
import type { PackageId } from "@destack/package";
import { DeclarationReference } from "@destack/package/declare";
import { present, schema } from "@destack/schema";
import * as style from "@destack/style";
import type { ObjectReference } from "@destack/sync";
import { size, space } from "@destack/theme/tokens.stylex";
import {
    createEffect,
    createMemo,
    createSignal,
    For,
    type JSX,
    Match,
    onSettled,
    Show,
    Switch,
    untrack,
    useClient,
    useLocale,
    useQuery,
} from "@destack/view";
import { useShell } from "@destack/view/frame";
import { createAutofocus } from "@destack/view/primitives/focus";
import { Button } from "../button/index.ts";
import { Checkbox } from "../checkbox/index.ts";
import { ObjectIcon } from "../choice-icon/index.ts";
import { Field, FieldError, FieldLabel } from "../field/index.ts";
import { Icon } from "../icon/index.ts";
import { Input } from "../input/index.ts";
import {
    Item,
    ItemActions,
    ItemButton,
    ItemContent,
    ItemDescription,
    ItemGroup,
    ItemMedia,
    ItemNote,
    ItemTitle,
} from "../item/index.ts";
import { Label } from "../label/index.ts";
import { Spinner } from "../spinner/index.ts";
import { type ConnectionChoice, useConnectionDialog } from "./dialog.tsx";
import { type ConnectionRequest, useConnectionRequest } from "./request.ts";
import { accountOf, useProviderAppearance } from "./source.tsx";

/** The styles of the accounts. */
const styles = style.create({
    // align the records with the title of their account
    inside: { paddingInlineStart: `calc(${space[4]} + ${size[2]} + ${space[3]})` },
    choice: { inlineSize: "100%", gap: space[3], fontWeight: "inherit" },
    problem: { display: "flex", gap: space[1], textWrap: "wrap" },
    mark: { flexShrink: 0, blockSize: "1lh" },
    // align the icon with the label
    address: { alignItems: "flex-start" },
    form: { flex: 1, minInlineSize: 0 },
    line: { display: "flex", gap: space[2] },
});

/** The sources that a space follows. */
const FOLLOWING = { where: { endedAt: { isNull: true } } } as const;

/** The path of the packages that a space can add, in its Home. */
const PACKAGES_PATH = "/packages";

/** A provider with the accounts of the person. */
type LentProvider = ProviderDescription & {
    /** The loans of the person for the app. */
    readonly loans: NonNullable<ProviderDescription["loans"]>;
};

/** A provider whose collections need an account. */
type AccountProvider = LentProvider & {
    /** The account that its collections need. */
    readonly account: NonNullable<ProviderDescription["account"]>;
};

/** Render the accounts of a person and what they can follow. */
export function ConnectionDialogAccounts(): JSX.Element {
    // read the providers with the person's accounts
    const { definition, isBack, report } = useConnectionDialog();
    const locale = useLocale();
    const client = useClient({ source });
    const appearanceOf = useProviderAppearance();
    const [providers, setProviders] = createSignal<readonly LentProvider[]>();
    const [looks, setLooks] = createSignal(0);
    const look = async () => {
        // read the providers
        const answer = await client.source.providers({ definition: definition.reference });

        // refuse an answer without the accounts of the person
        if (!answer.providers.every(isLent)) {
            throw new TypeError("accounts are unavailable: the page does not call as the app");
        }

        // show them, counting the reading
        setProviders(answer.providers);
        setLooks((count) => count + 1);
    };
    const [isFailed, setFailed] = createSignal(false);
    const read = () => {
        setFailed(false);
        look().catch((error: unknown) => {
            setFailed(true);
            reportError(error);
        });
    };
    onSettled(read);
    const request = useConnectionRequest(look, report);

    // sign in at once at the only provider
    const [isAsked, setAsked] = createSignal(untrack(() => isBack));
    const ask = (bridge: PackageId) => {
        setAsked(true);
        request.signIn(bridge, definition.reference).catch(reportError);
    };
    const start = (bridges: readonly BridgePackage[]) => {
        // stop where the person already has a choice
        const known = untrack(providers) ?? [];
        const isReady =
            known.some((each) => !hasAccount(each) || each.loans.length > 0) ||
            bridges.some(({ isPublic }) => isPublic);
        if (isReady || untrack(isAsked)) {
            return;
        }

        // sign in at the only provider
        const [only, ...others] = new Set([
            ...known.map(({ packageId }) => packageId),
            ...bridges.map(packageOf),
        ]);
        if (only !== undefined && others.length === 0) {
            ask(only);
        }
    };
    const isOnly = () =>
        isAsked() && providers()?.reduce((count, { loans }) => count + loans.length, 0) === 1;

    // title the way to another account by its provider
    const anotherOf = (provider: AccountProvider) => {
        const { title } = appearanceOf(provider);

        return locale().render(t.context("action")`Another ${argument("provider")} account`, {
            provider: title,
        });
    };

    return (
        <Show
            when={providers()}
            fallback={
                <ItemGroup variant="inset">
                    <Show when={isFailed()} fallback={<ConnectionItem isReading />}>
                        <ConnectionItem problem={locale().render(t`Cannot read your accounts.`)}>
                            <ConnectionRetry onRetry={read} />
                        </ConnectionItem>
                    </Show>
                </ItemGroup>
            }
        >
            {(known) => (
                <>
                    <For each={known().filter(hasAccount)} keyed={(each) => each.packageId}>
                        {(provider) => {
                            // follow the sign-in to it
                            const id = () => provider().packageId;

                            return (
                                <ItemGroup variant="inset">
                                    {/* What each account has */}
                                    <For each={provider().loans} keyed={({ loan }) => loan.id}>
                                        {(account) => (
                                            <ConnectionDialogAccount
                                                provider={provider()}
                                                appearance={appearanceOf(provider())}
                                                loan={account().loan}
                                                title={account().title}
                                                looks={looks()}
                                                isOnly={isOnly()}
                                                onSignIn={() => ask(id())}
                                            />
                                        )}
                                    </For>

                                    {/* First account */}
                                    <Show
                                        when={provider().loans.length > 0}
                                        fallback={
                                            <ConnectionItem
                                                object={provider().installation}
                                                appearance={appearanceOf(provider())}
                                                title={appearanceOf(provider()).title}
                                                {...request.progress(id())}
                                                onOpen={() => ask(id())}
                                            />
                                        }
                                    >
                                        <ConnectionItem
                                            icon="plus"
                                            title={anotherOf(provider())}
                                            {...request.progress(id())}
                                            onOpen={() => ask(id())}
                                        />
                                    </Show>
                                </ItemGroup>
                            );
                        }}
                    </For>

                    {/* Bridges and addresses */}
                    <ConnectionBridges
                        known={known().map((each) => each.packageId)}
                        request={request}
                        onRead={start}
                        onSignIn={ask}
                    >
                        <For
                            each={known().filter((each) => !hasAccount(each))}
                            keyed={(each) => each.packageId}
                        >
                            {(provider) => (
                                <ConnectionDialogAddress
                                    provider={provider()}
                                    appearance={appearanceOf(provider())}
                                    isFocused={known().every((each) => each.loans.length === 0)}
                                />
                            )}
                        </For>
                    </ConnectionBridges>
                </>
            )}
        </Show>
    );
}

/** Render the bridges that the space can add for more accounts, by title. */
function ConnectionBridges(properties: {
    /** The packages of the bridges above. */
    readonly known: readonly PackageId[];
    /** How the person connects them. */
    readonly request: ConnectionRequest;
    /** Handle the bridges, once read. */
    readonly onRead: (bridges: readonly BridgePackage[]) => void;
    /** Sign in to an account of a bridge. */
    readonly onSignIn: (bridge: PackageId) => void;
    /** What stands below, once the bridges are read. */
    readonly children: JSX.Element;
}): JSX.Element {
    // read them apart from the accounts
    const { definition } = useConnectionDialog();
    const locale = useLocale();
    const client = useClient({ source });
    const appearanceOf = useProviderAppearance();
    const [bridges, setBridges] = createSignal<readonly BridgePackage[]>();
    const [isFailed, setFailed] = createSignal(false);
    const [isRead, setRead] = createSignal(false);
    const read = () => {
        setFailed(false);
        client.source
            .bridges({ definition: definition.reference })
            .then(
                (answer) => {
                    setBridges(answer.bridges);
                    properties.onRead(answer.bridges);
                },
                (error: unknown) => {
                    // report all but an unreachable universe
                    setFailed(true);
                    if (!Failure.isOutage(Failure.of(error))) {
                        reportError(error);
                    }
                },
            )
            .finally(() => setRead(true));
    };
    onSettled(read);

    // list the bridges with accounts first
    const rows = createMemo(() => {
        const known = new Set<string>(properties.known);

        return (bridges() ?? [])
            .filter((each) => !known.has(each.package.id))
            .map((bridge) => ({ bridge, appearance: appearanceOf(bridge) }))
            .toSorted(
                (one, other) =>
                    Number(one.bridge.isPublic) - Number(other.bridge.isPublic) ||
                    one.appearance.title.localeCompare(other.appearance.title),
            );
    });
    const isAlone = () => properties.known.length === 0;
    const descriptionOf = ({ description }: BridgePackage) =>
        description === undefined ? undefined : locale().render(description);

    return (
        <>
            <Switch>
                <Match when={isFailed()}>
                    <ItemGroup variant="inset">
                        <ConnectionItem problem={locale().render(t`Cannot read what you can add.`)}>
                            <ConnectionRetry onRetry={read} />
                        </ConnectionItem>
                    </ItemGroup>
                </Match>
                <Match when={bridges() === undefined}>
                    <ItemGroup variant="inset">
                        <ConnectionItem isReading />
                    </ItemGroup>
                </Match>
                <Match when={rows().length > 0}>
                    <ItemGroup variant="inset">
                        <For each={rows()} keyed={({ bridge }) => bridge.package.id}>
                            {(row) => {
                                const id = () => packageOf(row().bridge);

                                // add a public bridge, sign in to another
                                const connect = () => {
                                    if (row().bridge.isPublic) {
                                        properties.request
                                            .add(id(), definition.reference)
                                            .catch(reportError);
                                    } else {
                                        properties.onSignIn(id());
                                    }
                                };

                                return (
                                    <ConnectionItem
                                        object={row().bridge.package}
                                        appearance={row().appearance}
                                        title={row().appearance.title}
                                        description={descriptionOf(row().bridge)}
                                        {...properties.request.progress(id())}
                                        onOpen={connect}
                                    />
                                );
                            }}
                        </For>
                    </ItemGroup>
                </Match>
                <Match when={isAlone()}>
                    <ConnectionProviders />
                </Match>
            </Switch>
            <Show when={isRead()}>{properties.children}</Show>
        </>
    );
}

/** Render a provider or an account as a row, with what happened and what to do at its end. */
function ConnectionItem(properties: {
    /** The object with the icon, absent for none. */
    readonly object?: ObjectReference;
    /** The icon of a row without an object. */
    readonly icon?: IconName;
    /** The appearance of the provider. */
    readonly appearance?: ObjectAppearance | undefined;
    /** The title. */
    readonly title?: string | undefined;
    /** What it is, such as who publishes it. */
    readonly description?: string | undefined;
    /** What the person waits for. */
    readonly note?: string | undefined;
    /** What happened, absent for no problem. */
    readonly problem?: string | undefined;
    /** Whether it is being read. */
    readonly isReading?: boolean;
    /** Open the provider, which makes the row a button. */
    readonly onOpen?: () => void;
    /** What to do. */
    readonly children?: JSX.Element;
}): JSX.Element {
    return (
        <Item size="sm">
            <Show when={properties.icon}>
                {(named) => (
                    <ItemMedia variant="icon">
                        <Icon icon={named()} />
                    </ItemMedia>
                )}
            </Show>
            <Show when={properties.object}>
                {(object) => (
                    <ItemMedia variant="icon" icon={properties.appearance?.icon}>
                        <ObjectIcon reference={object()} appearance={properties.appearance} />
                    </ItemMedia>
                )}
            </Show>
            <ItemContent>
                <Show when={properties.title}>
                    {(title) => (
                        <ItemTitle>
                            <Show when={properties.onOpen} fallback={title()}>
                                {(open) => (
                                    <ItemButton onClick={() => open()()}>{title()}</ItemButton>
                                )}
                            </Show>
                        </ItemTitle>
                    )}
                </Show>
                <Show when={properties.note === undefined ? properties.description : undefined}>
                    {(description) => <ItemDescription>{description()}</ItemDescription>}
                </Show>
                <Show when={properties.note}>
                    {(note) => <ItemDescription role="status">{note()}</ItemDescription>}
                </Show>
                <Show when={properties.problem}>
                    {(problem) => (
                        <ItemDescription role="alert" xstyle={styles.problem}>
                            <Icon icon="triangle-alert" xstyle={styles.mark} />
                            {problem()}
                        </ItemDescription>
                    )}
                </Show>
            </ItemContent>
            <ItemActions>
                <Switch fallback={properties.children}>
                    <Match when={properties.isReading}>
                        <Spinner />
                    </Match>
                    <Match when={properties.note}>
                        <Spinner aria-hidden="true" />
                    </Match>
                    <Match when={properties.object && properties.onOpen}>
                        <Icon icon="chevron-right" />
                    </Match>
                </Switch>
            </ItemActions>
        </Item>
    );
}

/** Render the button that asks a provider again. */
function ConnectionRetry(properties: {
    /** Ask again. */
    readonly onRetry: () => void;
}): JSX.Element {
    const locale = useLocale();

    return (
        <Button type="button" variant="outline" size="sm" onClick={() => properties.onRetry()}>
            {locale().render(t.context("action")`Try again`)}
        </Button>
    );
}

/** Render what a person can follow at one account, each with a checkbox. */
function ConnectionDialogAccount(properties: {
    /** The provider. */
    readonly provider: AccountProvider;
    /** The appearance of the provider. */
    readonly appearance: ObjectAppearance;
    /** The loan of the account. */
    readonly loan: ObjectReference;
    /** The title of the account, such as its address. */
    readonly title: string;
    /** How often the page looked for accounts, which reads a refused account again. */
    readonly looks: number;
    /** Whether it is the only account, just signed in to. */
    readonly isOnly: boolean;
    /** Sign in to the account again. */
    readonly onSignIn: () => void;
}): JSX.Element {
    // read what the space follows already
    const { definition, isChosen, choose, add } = useConnectionDialog();
    const locale = useLocale();
    const client = useClient({ source });
    const sources = useQuery(() => client.source.findMany(FOLLOWING));
    const isFollowed = (choice: ConnectionChoice) => isAmong(definition, choice, sources());

    // list the records that others are inside
    const [choices, setChoices] = createSignal<readonly ConnectionChoice[]>();
    const [problem, setProblem] = createSignal<SourceProblem>();
    const [isPartial, setPartial] = createSignal(false);
    const list = async () => {
        // find the collection that a person follows
        const [provider, loan] = untrack(() => [properties.provider, properties.loan] as const);
        const inside = provider.collections.find(({ of }) => of !== null);
        if (inside === undefined || inside.of === null) {
            return [];
        }

        // read the first page of them
        const { collection } = inside;
        const { records, hasMore } = await client.source.preview({
            definition: definition.reference,
            collection: inside.of,
            address: provider.account.resource,
            loan,
            values: {},
        });

        // read each as a choice
        const found = records.map(({ key, values }: CollectionRecord): ConnectionChoice => ({
            collection,
            loan,
            address: key,
            values,
        }));

        // tick the only source, and follow it after a sign-in
        const [only, ...others] = found;
        if (only !== undefined && others.length === 0) {
            const followed = await client.source.findMany(FOLLOWING);
            const isNew = !isAmong(definition, only, followed);
            choose(only, isNew);
            if (isNew && untrack(() => properties.isOnly)) {
                await add(only);
            }
        }

        // note whether the provider has more
        setPartial(hasMore);

        return found;
    };
    let newest = 0;
    const read = () => {
        // take the newest answer alone
        newest += 1;
        const number = newest;
        list().then(
            (found) => {
                if (number === newest) {
                    setProblem(undefined);
                    setChoices(found);
                }
            },
            (error: unknown) => {
                // tell the problem at the account, and report an error of another kind
                if (number !== newest) {
                    return;
                } else if (BridgeError.is(error, "SOURCE_UNAVAILABLE")) {
                    setProblem(error.data.problem);
                } else {
                    setProblem("Invalid");
                    reportError(error);
                }
            },
        );
    };
    onSettled(read);

    // read a refused account again once the person may have signed in
    const isRefused = () => problem() === "Unauthorized" || problem() === "Forbidden";
    createEffect(
        () => properties.looks,
        () => {
            if (untrack(isRefused)) {
                read();
            }
        },
        { defer: true },
    );

    // title a record by its name, else by its key, such as an address
    const { title } = definition.object.presentation;
    const titleOf = ({ address, values }: ConnectionChoice) => {
        const name = title === undefined ? undefined : values[title];

        return typeof name === "string" ? name : address;
    };
    const isAlike = () => {
        const [only, ...others] = choices() ?? [];

        return only !== undefined && others.length === 0 && titleOf(only) === properties.title;
    };

    // tell the problem of the provider or the account
    const problemText = () => {
        // read its text
        const found = problem();
        const subject = found === "Missing" ? properties.title : properties.appearance.title;
        if (found === undefined) {
            return undefined;
        } else if (found === "Unauthorized") {
            return locale().render(t.context("label")`Signed out`);
        } else {
            return locale().render(PROBLEM_MESSAGES[found], { title: subject });
        }
    };

    return (
        <>
            {/* The account, unless its one record is titled the same */}
            <Show when={!isAlike()}>
                <ConnectionItem
                    object={properties.provider.installation}
                    appearance={properties.appearance}
                    title={properties.title}
                    problem={problemText()}
                    isReading={problem() === undefined && choices() === undefined}
                >
                    <Switch>
                        <Match when={problem() === "Unauthorized"}>
                            <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                onClick={() => properties.onSignIn()}
                            >
                                {locale().render(t.context("action")`Sign in`)}
                            </Button>
                        </Match>
                        <Match when={problem()}>
                            <ConnectionRetry
                                onRetry={() => {
                                    setProblem(undefined);
                                    setChoices(undefined);
                                    read();
                                }}
                            />
                        </Match>
                    </Switch>
                </ConnectionItem>
            </Show>

            {/* Its records */}
            <Show when={problem() === undefined}>
                <For each={choices()} keyed={({ address }) => address}>
                    {(choice) => (
                        <Item size="sm" xstyle={!isAlike() && styles.inside}>
                            <Label xstyle={styles.choice}>
                                <Show when={isAlike()}>
                                    <ItemMedia variant="icon" icon={properties.appearance.icon}>
                                        <ObjectIcon
                                            reference={properties.provider.installation}
                                            appearance={properties.appearance}
                                        />
                                    </ItemMedia>
                                </Show>
                                <ItemContent>
                                    <ItemTitle>{titleOf(choice())}</ItemTitle>
                                </ItemContent>
                                <Show when={isFollowed(choice())}>
                                    <ItemNote>
                                        {locale().render(t.context("label")`Added`)}
                                    </ItemNote>
                                </Show>
                                <Checkbox
                                    checked={isFollowed(choice()) || isChosen(choice())}
                                    disabled={isFollowed(choice())}
                                    onCheckedChange={(isTicked) => choose(choice(), isTicked)}
                                />
                            </Label>
                        </Item>
                    )}
                </For>

                {/* What the list leaves out */}
                <Show when={choices()?.length === 0}>
                    <Item size="sm" xstyle={styles.inside}>
                        <ItemDescription>
                            {locale().render(t`Nothing to add in this account.`)}
                        </ItemDescription>
                    </Item>
                </Show>
                <Show when={isPartial()}>
                    <Item size="sm" xstyle={styles.inside}>
                        <ItemDescription>
                            {locale().render(
                                t`${plural(argument("count"), { one: "Only the first one shows.", other: "Only the first # show." })}`,
                                { count: choices()?.length ?? 0 },
                            )}
                        </ItemDescription>
                    </Item>
                </Show>
            </Show>
        </>
    );
}

/** Render the field for a public address. */
function ConnectionDialogAddress(properties: {
    /** The provider. */
    readonly provider: ProviderDescription;
    /** The appearance of the provider. */
    readonly appearance: ObjectAppearance;
    /** Whether it takes the focus once shown. */
    readonly isFocused: boolean;
}): JSX.Element {
    // focus the address without an account
    const [input, setInput] = createSignal<HTMLInputElement>();
    createAutofocus(() => untrack(() => properties.isFocused) && input());

    // read the address and its name
    const dialog = useConnectionDialog();
    const { definition } = dialog;
    const locale = useLocale();
    const client = useClient({ source });
    const [address, setAddress] = createSignal("");
    const [isReading, setReading] = createSignal(false);
    const [problem, setProblem] = createSignal<string>();
    const add = async ({ href, hostname: key }: URL) => {
        // find the collection of public addresses
        const found = present(
            properties.provider.collections.find(({ isPublic }) => isPublic),
            "the collection of public addresses",
        );
        const { collection } = found;

        // read the address with the values that the app adds
        const { root } = await client.source.preview({
            definition: definition.reference,
            collection,
            address: href,
            values: dialog.valuesOf({ key, values: {} }),
        });

        // follow it
        const values = dialog.valuesOf({ key, values: root ?? {} });
        await dialog.add({ collection, address: href, values });
    };
    const submit = () => {
        // skip an empty address and a second submit
        if (address().trim() === "" || isReading() || dialog.isAdding()) {
            return;
        }

        // ask again for an address that cannot be read
        const url = PublicAddress.parse(address());
        const invalid = locale().render(t`Enter a link that starts with https://.`);
        setProblem(url === null ? invalid : undefined);
        if (url === null) {
            return;
        }

        // show a refusal at the field
        setReading(true);
        add(url)
            .catch((error: unknown) => {
                if (BridgeError.is(error, "ADDRESS_INVALID")) {
                    setProblem(invalid);
                } else if (BridgeError.is(error, "SOURCE_UNAVAILABLE")) {
                    const message = PROBLEM_MESSAGES[error.data.problem];
                    setProblem(locale().render(message, { title: url.hostname }));
                } else {
                    dialog.report(error);
                }
            })
            .finally(() => setReading(false));
    };

    return (
        <ItemGroup variant="inset">
            <Item size="sm" xstyle={styles.address}>
                <ItemMedia variant="icon" icon={properties.appearance.icon}>
                    <ObjectIcon
                        reference={properties.provider.installation}
                        appearance={properties.appearance}
                    />
                </ItemMedia>
                <form
                    {...style.attrs(styles.form)}
                    novalidate
                    onSubmit={(event) => {
                        event.preventDefault();
                        submit();
                    }}
                >
                    <Field invalid={problem() !== undefined}>
                        <FieldLabel>{properties.appearance.title}</FieldLabel>
                        <div {...style.attrs(styles.line)}>
                            <Input
                                ref={setInput}
                                inputmode="url"
                                autocomplete="off"
                                placeholder="https://"
                                value={address()}
                                onInput={(event) => {
                                    setAddress(event.currentTarget.value);
                                    setProblem(undefined);
                                }}
                            />
                            <Button
                                type="submit"
                                variant="outline"
                                disabled={address().trim() === ""}
                                loading={isReading() || dialog.isAdding()}
                            >
                                {locale().render(t.context("action")`Add`)}
                            </Button>
                        </div>
                        <FieldError errors={[{ message: problem() }]} />
                    </Field>
                </form>
            </Item>
        </ItemGroup>
    );
}

/** Tell that no app connects accounts yet, with the way to one. */
function ConnectionProviders(): JSX.Element {
    const locale = useLocale();
    const shell = useShell();

    return (
        <ItemGroup variant="inset">
            <ConnectionItem title={locale().render(t`Add your provider’s app first.`)}>
                <Show when={shell}>
                    {(home) => (
                        <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() =>
                                home().show(
                                    ViewAddress.path({
                                        installation: HOME_INSTALLATION,
                                        path: PACKAGES_PATH,
                                    }),
                                    "here",
                                )
                            }
                        >
                            {locale().render(t.context("action")`Browse apps`)}
                        </Button>
                    )}
                </Show>
            </ConnectionItem>
        </ItemGroup>
    );
}

/** Read the identifier of a bridge's package. */
function packageOf(bridge: BridgePackage): PackageId {
    return schema.identifier("package").parse(bridge.package.id);
}

/** Report whether a provider comes with the accounts of the person. */
function isLent(provider: ProviderDescription): provider is LentProvider {
    return provider.loans !== null;
}

/** Report whether the collections of a provider need an account. */
function hasAccount(provider: LentProvider): provider is AccountProvider {
    return provider.account !== null;
}

/** Report whether a choice is among the sources that an app follows, whose account is there. */
function isAmong(
    { reference }: SourceType,
    { address, collection }: ConnectionChoice,
    sources: readonly FindResult<typeof source, typeof source>[],
): boolean {
    return sources.some(
        (each) =>
            accountOf(each) === undefined &&
            each.address === address &&
            DeclarationReference.key(each.definition) === DeclarationReference.key(reference) &&
            DeclarationReference.key(each.collection) === DeclarationReference.key(collection),
    );
}
