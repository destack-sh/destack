import { HOME_INSTALLATION } from "@destack/account/object";
import type { CollectionRecord, SourceType } from "@destack/bridge/declare";
import { BridgeError } from "@destack/bridge/error";
import { type ProviderDescription, source, type SourceProblem } from "@destack/bridge/object";
import { installation } from "@destack/installation/object";
import { argument, plural, t } from "@destack/locale";
import type { FindResult } from "@destack/object";
import { DeclarationReference } from "@destack/package/declare";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color, space } from "@destack/theme/tokens.stylex";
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
    useAction,
    useAppearance,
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
    ItemContent,
    ItemEnd,
    ItemGroup,
    ItemMedia,
    ItemNote,
    ItemTitle,
} from "../item/index.ts";
import { Label } from "../label/index.ts";
import { SkeletonText } from "../skeleton/index.ts";
import { type ConnectionChoice, useConnectionDialog } from "./dialog.tsx";
import { useConnectionRequest } from "./request.ts";

/** The styles of the accounts. */
const styles = style.create({
    accounts: { display: "flex", flexDirection: "column", gap: space[2] },
    account: { display: "flex", flexDirection: "column" },
    row: { paddingInline: 0 },
    title: { margin: 0, color: color.mutedForeground },
    choice: { inlineSize: "100%", fontWeight: "inherit" },
    more: { alignSelf: "flex-start", marginInlineStart: `calc(-1 * ${space[2]})` },
});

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
    const client = useClient({ source, installation });
    const appearance = useAppearance(installation);
    const installations = useQuery(() => client.installation.findMany());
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
            report(error);
        });
    };
    onSettled(read);
    const request = useConnectionRequest(definition, look, report);

    // show a provider as its bridge appears
    const appearanceOf = ({ installation: { id } }: AccountProvider) => {
        const row = installations().find((each) => each.id === id);

        return row === undefined ? undefined : appearance(row);
    };

    // name the provider of another account once it is known
    const anotherOf = (provider: AccountProvider) => {
        const title = appearanceOf(provider)?.title;

        return title === undefined
            ? locale().render(t.context("action")`Another account`)
            : locale().render(t.context("action")`Another ${argument("provider")} account`, {
                  provider: title,
              });
    };

    return (
        <Show
            when={providers()}
            fallback={
                <Show when={isFailed()} fallback={<SkeletonText lines={2} />}>
                    <ConnectionFailure isReported onRetry={read} />
                </Show>
            }
        >
            {(known) => (
                <For
                    each={known()}
                    keyed={(each) => each.installation.id}
                    fallback={<ConnectionProviders />}
                >
                    {(provider) => (
                        <Show
                            when={provider().loans.length > 0}
                            fallback={
                                <ItemGroup>
                                    <Item
                                        variant="outline"
                                        size="sm"
                                        render={(attributes) => (
                                            <button
                                                type="button"
                                                {...attributes}
                                                onClick={() =>
                                                    request.ask(provider().installation.id)
                                                }
                                            />
                                        )}
                                    >
                                        <ItemMedia
                                            variant="icon"
                                            icon={appearanceOf(provider())?.icon}
                                        >
                                            <ObjectIcon
                                                reference={provider().installation}
                                                appearance={appearanceOf(provider())}
                                            />
                                        </ItemMedia>
                                        <ItemContent>
                                            <ItemTitle>{appearanceOf(provider())?.title}</ItemTitle>
                                        </ItemContent>
                                        <ItemEnd>
                                            <Switch fallback={<Icon icon="chevron-right" />}>
                                                <Match
                                                    when={request.isWaiting(
                                                        provider().installation.id,
                                                    )}
                                                >
                                                    <ItemNote role="status">
                                                        {locale().render(
                                                            t`Continue in the other window`,
                                                        )}
                                                    </ItemNote>
                                                </Match>
                                                <Match
                                                    when={request.isBlocked(
                                                        provider().installation.id,
                                                    )}
                                                >
                                                    <ItemNote role="alert">
                                                        {locale().render(
                                                            t`Your browser blocked the window`,
                                                        )}
                                                    </ItemNote>
                                                </Match>
                                            </Switch>
                                        </ItemEnd>
                                    </Item>
                                </ItemGroup>
                            }
                        >
                            {/* The provider */}
                            <p {...style.attrs(text.sm, styles.title)}>
                                {appearanceOf(provider())?.title}
                            </p>

                            {/* What each account has */}
                            <div {...style.attrs(styles.accounts)}>
                                <For each={provider().loans} keyed={({ loan }) => loan.id}>
                                    {(account) => (
                                        <ConnectionDialogAccount
                                            provider={provider()}
                                            loan={account().loan}
                                            title={account().title}
                                            looks={looks()}
                                            onSignIn={() => request.ask(provider().installation.id)}
                                        />
                                    )}
                                </For>
                            </div>

                            {/* Another account */}
                            <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                xstyle={styles.more}
                                onClick={() => request.ask(provider().installation.id)}
                            >
                                <Icon icon="plus" />
                                {anotherOf(provider())}
                            </Button>
                        </Show>
                    )}
                </For>
            )}
        </Show>
    );
}

/** Render what a person can follow at one account, each with a checkbox. */
function ConnectionDialogAccount(properties: {
    /** The provider. */
    readonly provider: AccountProvider;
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
    const { definition, isChosen, choose, report } = useConnectionDialog();
    const locale = useLocale();
    const client = useClient({ source });
    const sources = useQuery(() => client.source.findMany(FOLLOWING));
    const isFollowed = (choice: ConnectionChoice) => isAmong(definition, choice, sources());

    // list the records that others are inside
    const [choices, setChoices] = createSignal<readonly ConnectionChoice[]>();
    const [problem, setProblem] = createSignal<SourceProblem | "unknown">();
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
                // tell the provider's problem at the account, and report any other
                if (number !== newest) {
                    return;
                } else if (BridgeError.is(error, "SOURCE_UNAVAILABLE")) {
                    setProblem(error.data.problem);
                } else {
                    setProblem("unknown");
                    report(error);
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

    return (
        <section {...style.attrs(styles.account)}>
            {/* The account, unless its one record is titled the same */}
            <Show when={!isAlike()}>
                <p {...style.attrs(text.sm, styles.title)}>{properties.title}</p>
            </Show>

            {/* Its records */}
            <Switch>
                <Match when={problem() === "Forbidden"}>
                    <p role="alert" {...style.attrs(text.sm, styles.title)}>
                        {locale().render(t`This app cannot use this account.`)}
                    </p>
                </Match>
                <Match when={problem() === "Unauthorized"}>
                    <p role="alert" {...style.attrs(text.sm, styles.title)}>
                        {locale().render(t`This account needs a new sign-in.`)}{" "}
                        <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => properties.onSignIn()}
                        >
                            {locale().render(t.context("action")`Sign in`)}
                        </Button>
                    </p>
                </Match>
                <Match when={problem()}>
                    <ConnectionFailure
                        isReported={problem() === "unknown"}
                        onRetry={() => {
                            setProblem(undefined);
                            read();
                        }}
                    />
                </Match>
                <Match when={choices()}>
                    {(known) => (
                        <ItemGroup>
                            <For each={known()} keyed={({ address }) => address}>
                                {(choice) => (
                                    <Item size="xs" xstyle={styles.row}>
                                        <Label xstyle={styles.choice}>
                                            <Checkbox
                                                checked={isFollowed(choice()) || isChosen(choice())}
                                                disabled={isFollowed(choice())}
                                                onCheckedChange={(isTicked) =>
                                                    choose(choice(), isTicked)
                                                }
                                            />
                                            <ItemContent>
                                                <ItemTitle>{titleOf(choice())}</ItemTitle>
                                            </ItemContent>
                                            <Show when={isFollowed(choice())}>
                                                <ItemNote>
                                                    {locale().render(t.context("label")`Added`)}
                                                </ItemNote>
                                            </Show>
                                        </Label>
                                    </Item>
                                )}
                            </For>
                            <Show when={isPartial()}>
                                <p {...style.attrs(text.sm, styles.title)}>
                                    {locale().render(
                                        t`${plural(argument("count"), { one: "Only the first one shows.", other: "Only the first # show." })}`,
                                        { count: known().length },
                                    )}
                                </p>
                            </Show>
                        </ItemGroup>
                    )}
                </Match>
                <Match when={true}>
                    <SkeletonText lines={1} />
                </Match>
            </Switch>
        </section>
    );
}

/** Tell that a provider does not answer, with the way to ask again. */
function ConnectionFailure(properties: {
    /** Whether the page told the error already, which leaves only the way. */
    readonly isReported?: boolean;
    /** Ask again. */
    readonly onRetry: () => void;
}): JSX.Element {
    const locale = useLocale();

    return (
        <p role="alert" {...style.attrs(text.sm, styles.title)}>
            <Show when={properties.isReported !== true}>
                {locale().render(t`Cannot reach this account.`)}{" "}
            </Show>
            <Button type="button" variant="ghost" size="sm" onClick={properties.onRetry}>
                {locale().render(t.context("action")`Try again`)}
            </Button>
        </p>
    );
}

/** Tell that no app connects accounts yet, with the way to one for a person who may add it. */
function ConnectionProviders(): JSX.Element {
    // read whether the person may add an app
    const locale = useLocale();
    const shell = useShell();
    const adding = useAction(() => {
        const action = installation.creation();

        return action === undefined ? undefined : { action };
    });

    return (
        <Show
            when={adding.isPermitted() === false}
            fallback={
                <p {...style.attrs(text.sm, styles.title)}>
                    {locale().render(t`Add your provider’s app first.`)}{" "}
                    <Show when={shell}>
                        {(home) => (
                            <Button
                                type="button"
                                variant="ghost"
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
                </p>
            }
        >
            <p {...style.attrs(text.sm, styles.title)}>
                {locale().render(t`Ask a manager of this space to add your provider’s app.`)}
            </p>
        </Show>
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
