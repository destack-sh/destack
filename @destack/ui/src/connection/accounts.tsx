import { HOME_INSTALLATION } from "@destack/account/object";
import type { CollectionRecord, SourceType } from "@destack/bridge/declare";
import { BridgeError } from "@destack/bridge/error";
import { type ProviderDescription, source, type SourceProblem } from "@destack/bridge/object";
import { argument, type Message, plural, t } from "@destack/locale";
import type { FindResult, ObjectAppearance } from "@destack/object";
import { DeclarationReference } from "@destack/package/declare";
import * as style from "@destack/style";
import { color, icon, size, space } from "@destack/theme/tokens.stylex";
import {
    createEffect,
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
import { Button } from "../button/index.ts";
import { Checkbox } from "../checkbox/index.ts";
import { ObjectIcon } from "../choice-icon/index.ts";
import { Icon } from "../icon/index.ts";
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
import { useConnectionRequest } from "./request.ts";
import { useProviderAppearance } from "./source.tsx";

/** The styles of the accounts. */
const styles = style.create({
    accounts: { display: "flex", flexDirection: "column", flexShrink: 0, gap: space[2] },
    // align the records with the title of their account
    inside: { paddingInlineStart: `calc(${space[4]} + ${size[2]} + ${space[3]})` },
    choice: { inlineSize: "100%", gap: space[3], fontWeight: "inherit" },
    problem: { display: "flex", gap: space[1], textWrap: "wrap" },
    mark: { flexShrink: 0, blockSize: "1lh" },
    // align the icon with the tiles and the text with the titles
    more: {
        alignSelf: "flex-start",
        gap: `calc(${space[3]} + (${size[2]} - ${icon.base}) / 2)`,
        paddingInlineStart: `calc(${space[4]} + (${size[2]} - ${icon.base}) / 2)`,
        color: color.mutedForeground,
    },
});

/** The text of each problem of an account. */
const PROBLEMS: Readonly<Record<SourceProblem, Message<"provider">>> = {
    Unreachable: t`Cannot reach ${argument("provider")}.`,
    Invalid: t`Destack cannot read this account.`,
    Unauthorized: t`This account needs a new sign-in.`,
    Forbidden: t`This app cannot use this account.`,
    Missing: t`${argument("provider")} cannot find this account.`,
    Emptied: t`Destack cannot read this account.`,
    Uninstalled: t`${argument("provider")} is no longer installed.`,
};

/** The sources that a space follows. */
const FOLLOWING = { where: { endedAt: { isNull: true } } } as const;

/** The path of the apps that a space can add, in its Home. */
const APPS_PATH = "/apps";

/** A provider whose collections need an account. */
type AccountProvider = ProviderDescription & {
    /** The account that its collections need. */
    readonly account: NonNullable<ProviderDescription["account"]>;
};

/** Render the accounts of a person with what they can follow, and the way to another account. */
export function ConnectionDialogAccounts(): JSX.Element {
    // read the providers with the person's accounts
    const { definition, report } = useConnectionDialog();
    const locale = useLocale();
    const client = useClient({ source });
    const appearanceOf = useProviderAppearance();
    const [providers, setProviders] = createSignal<readonly AccountProvider[]>();
    const [looks, setLooks] = createSignal(0);
    const look = async () => {
        const answer = await client.source.providers({ definition: definition.reference });
        setProviders(
            answer.providers.filter((each): each is AccountProvider => each.account !== null),
        );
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
    const request = useConnectionRequest(definition, look, report);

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
                <For
                    each={known()}
                    keyed={(each) => each.installation.id}
                    fallback={<ConnectionProviders />}
                >
                    {(provider) => {
                        // follow the sign-in to it
                        const id = () => provider().installation.id;
                        const ask = () => request.ask(id());
                        const isWaiting = () => request.isWaiting(id());
                        const isBlocked = () => request.isBlocked(id());

                        return (
                            <div {...style.attrs(styles.accounts)}>
                                {/* What each account has */}
                                <For each={provider().loans} keyed={({ loan }) => loan.id}>
                                    {(account) => (
                                        <ConnectionDialogAccount
                                            provider={provider()}
                                            appearance={appearanceOf(provider())}
                                            loan={account().loan}
                                            title={account().title}
                                            looks={looks()}
                                            onSignIn={ask}
                                        />
                                    )}
                                </For>

                                {/* The first account or a sign-in, else another account */}
                                <Show
                                    when={
                                        provider().loans.length === 0 || isWaiting() || isBlocked()
                                    }
                                    fallback={
                                        <Button
                                            type="button"
                                            variant="ghost"
                                            size="sm"
                                            xstyle={styles.more}
                                            onClick={ask}
                                        >
                                            <Icon icon="plus" />
                                            {anotherOf(provider())}
                                        </Button>
                                    }
                                >
                                    <ItemGroup variant="inset">
                                        <ConnectionItem
                                            provider={provider()}
                                            appearance={appearanceOf(provider())}
                                            title={appearanceOf(provider()).title}
                                            note={
                                                isWaiting()
                                                    ? locale().render(
                                                          t`Continue in the other window.`,
                                                      )
                                                    : undefined
                                            }
                                            problem={
                                                isBlocked()
                                                    ? locale().render(
                                                          t`Your browser blocked the window.`,
                                                      )
                                                    : undefined
                                            }
                                            onOpen={ask}
                                        />
                                    </ItemGroup>
                                </Show>
                            </div>
                        );
                    }}
                </For>
            )}
        </Show>
    );
}

/** Render a provider or an account as a row, with what happened and what to do at its end. */
function ConnectionItem(properties: {
    /** The provider, absent for none. */
    readonly provider?: AccountProvider;
    /** The appearance of the provider. */
    readonly appearance?: ObjectAppearance | undefined;
    /** The title. */
    readonly title?: string | undefined;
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
            <Show when={properties.provider}>
                {(provider) => (
                    <ItemMedia variant="icon" icon={properties.appearance?.icon}>
                        <ObjectIcon
                            reference={provider().installation}
                            appearance={properties.appearance}
                        />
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
                    <Match when={properties.onOpen}>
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
    readonly loan: ConnectionChoice["loan"];
    /** The title of the account, such as its address. */
    readonly title: string;
    /** How often the page looked for accounts, which reads a refused account again. */
    readonly looks: number;
    /** Sign in to the account again. */
    readonly onSignIn: () => void;
}): JSX.Element {
    // read what the space follows already
    const { definition, isChosen, choose } = useConnectionDialog();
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

        // tick the only one of an account
        const [only, ...others] = found;
        if (only !== undefined && others.length === 0) {
            choose(only, !isAmong(definition, only, await client.source.findMany(FOLLOWING)));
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

    // tell the problem with the provider's title
    const problemText = () => {
        const found = problem();
        const provider = properties.appearance.title;

        return found === undefined ? undefined : locale().render(PROBLEMS[found], { provider });
    };

    return (
        <ItemGroup variant="inset">
            {/* The account, unless its one record is titled the same */}
            <Show when={!isAlike()}>
                <ConnectionItem
                    provider={properties.provider}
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
                                    { installation: HOME_INSTALLATION, path: APPS_PATH },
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

/** Report whether a choice is among the sources that an app follows. */
function isAmong(
    { reference }: SourceType,
    { address, collection }: ConnectionChoice,
    sources: readonly FindResult<typeof source, typeof source>[],
): boolean {
    return sources.some(
        (each) =>
            each.address === address &&
            DeclarationReference.key(each.definition) === DeclarationReference.key(reference) &&
            DeclarationReference.key(each.collection) === DeclarationReference.key(collection),
    );
}
