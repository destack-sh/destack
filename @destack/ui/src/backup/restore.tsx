import { agent, user } from "@destack/account/object";
import {
    type Backup,
    backup,
    BACKUP_OMISSIONS,
    BackupComparison,
    type BackupInstallation,
    ISOLATED,
} from "@destack/installation/object";
import { argument, type Message, plural, t } from "@destack/locale";
import { AccessPresentation } from "@destack/object";
import { schema } from "@destack/schema";
import * as style from "@destack/style";
import { ObjectReference, ObjectTypeReference, Scope } from "@destack/sync";
import { text } from "@destack/theme/text";
import { color, space } from "@destack/theme/tokens.stylex";
import {
    type ActionQuestion,
    createMemo,
    For,
    type JSX,
    Show,
    useClient,
    useLocale,
} from "@destack/view";
import { ActionDialog } from "../action/index.ts";
import { ObjectTitle } from "../avatar/index.ts";
import { AsyncBoundary } from "../boundary/index.ts";
import { DataList, DataListItem, DataListLabel, DataListValue } from "../data-list/index.ts";
import { Icon } from "../icon/index.ts";
import { Section, SectionHeader, SectionTitle } from "../section/index.ts";
import { SkeletonText } from "../skeleton/index.ts";
import { BackupCounts, useTypeEntries } from "./contents.tsx";

/** The action that makes a space equal to a backup. */
export const restoreBackup = backup.action("restore");

/** The kind of a group that gets access. */
const GROUP = t.context("label")`Group`;

/** The kind of a contact that gets access. */
const CONTACT = t.context("label")`Contact`;

/** The styles of what a restore changes. */
const styles = style.create({
    // separate the changes, the people, the apps and what is missing
    changes: {
        display: "flex",
        flexDirection: "column",
        gap: space[4],
        minWidth: 0,
        textAlign: "start",
    },
    // line up the values of every list
    list: { gridTemplateColumns: "minmax(0, 2fr) minmax(0, 3fr)" },
    // read an icon and its title as one
    title: {
        display: "flex",
        alignItems: "center",
        gap: space[2],
    },
    quiet: { margin: 0, color: color.mutedForeground },
    // set each access of an app on a line of its own
    line: { display: "block" },
});

/** Render the question before a restore, with what it changes. */
export function BackupRestoreDialog(): JSX.Element {
    return (
        <ActionDialog questions={restoreBackup} confirm="default">
            {(question) => (
                <Show when={backupOf(question)}>
                    {(id) => (
                        <AsyncBoundary fallback={<SkeletonText lines={3} />}>
                            <BackupQuestion id={id()} />
                        </AsyncBoundary>
                    )}
                </Show>
            )}
        </ActionDialog>
    );
}

/** Read the one backup of a question, absent for none or several. */
function backupOf({ action, values }: ActionQuestion): Backup["id"] | undefined {
    // parse the call's target
    const target = action.call?.target;
    const given = target === undefined ? undefined : values[target];
    const [first, ...others] = [given].flat();
    const { data } = ObjectReference.safeParse(first);

    return others.length > 0 || data === undefined
        ? undefined
        : schema.identifier("backup").parse(data.id);
}

/** Compare a backup with the space, and render the changes. */
export function BackupQuestion(properties: {
    /** The backup. */
    readonly id: Backup["id"];
}): JSX.Element {
    const client = useClient({ backup });
    const comparison = createMemo(async () => await client.backup.compare({ id: properties.id }));

    return <BackupChanges comparison={comparison()} />;
}

/** Render what a restore changes: the objects, who gets access, the apps, and what is missing. */
export function BackupChanges(properties: {
    /** The changes. */
    readonly comparison: BackupComparison;
}): JSX.Element {
    // write each type by its plural, as the command line does
    const locale = useLocale();
    const entries = useTypeEntries(() => properties.comparison.changes);
    const changes = createMemo(() => {
        const types = new Map(
            entries().map(({ type }) => [ObjectTypeReference.key(type.typeReference), type]),
        );

        return BackupComparison.changes(properties.comparison, (reference) => {
            const title = types.get(ObjectTypeReference.key(reference))?.source.title;

            return title === undefined ? undefined : { ...title, values: { count: 2 } };
        }).map((change) => {
            const { type } = change;
            const known = type && types.get(ObjectTypeReference.key(type));

            return {
                ...change,
                icon: known?.declared.icon ?? (change.isOther ? "settings" : "box"),
            };
        });
    });
    const omitted = () => properties.comparison.file?.omitted ?? [];

    return (
        <Show
            when={changes().length > 0 || properties.comparison.file !== null}
            fallback={
                <p {...style.attrs(text.sm, styles.quiet)}>
                    {locale().render(t`Nothing to change`)}
                </p>
            }
        >
            <div data-slot="backup-changes" {...style.attrs(text.sm, styles.changes)}>
                {/* Objects and other content */}
                <DataList xstyle={styles.list}>
                    <For each={changes()}>
                        {({ title, count, icon }) => (
                            <DataListItem align="center">
                                <DataListLabel xstyle={styles.title}>
                                    <Icon icon={icon} />
                                    {locale().capitalize(locale().render(title))}
                                </DataListLabel>
                                <DataListValue>
                                    <BackupCounts
                                        count={count}
                                        of={
                                            properties.comparison.file === null
                                                ? "restore"
                                                : "import"
                                        }
                                    />
                                </DataListValue>
                            </DataListItem>
                        )}
                    </For>
                </DataList>

                {/* Who gets access */}
                <Show when={properties.comparison.people.length > 0}>
                    <BackupSection title={t.context("title")`Get access`}>
                        <For each={properties.comparison.people}>
                            {({ id, count }) => (
                                <DataListItem align="center">
                                    <DataListLabel>
                                        <BackupPerson id={id} />
                                    </DataListLabel>
                                    <DataListValue>
                                        {locale().render(
                                            t`${plural(argument("count"), { one: "# object", other: "# objects" })}`,
                                            { count },
                                        )}
                                    </DataListValue>
                                </DataListItem>
                            )}
                        </For>
                    </BackupSection>
                </Show>

                {/* Apps of a file */}
                <Show when={(properties.comparison.file?.installations ?? []).length > 0}>
                    <BackupSection title={t.context("title")`Apps`}>
                        <For each={properties.comparison.file?.installations ?? []}>
                            {(each) => <BackupApp installation={each} />}
                        </For>
                    </BackupSection>
                </Show>

                {/* What the file lacks */}
                <Show when={omitted().length > 0}>
                    <BackupSection title={t.context("title")`Left out`}>
                        <For each={omitted()}>
                            {({ kind, title, count }) => (
                                <DataListItem align="center">
                                    <DataListLabel>
                                        {kind === "member"
                                            ? locale().render(BACKUP_OMISSIONS[kind].amount, {
                                                  count,
                                              })
                                            : title}
                                    </DataListLabel>
                                    <DataListValue>
                                        {locale().render(BACKUP_OMISSIONS[kind].reason)}
                                    </DataListValue>
                                </DataListItem>
                            )}
                        </For>
                    </BackupSection>
                </Show>
            </div>
        </Show>
    );
}

/** Render a list below its heading. */
function BackupSection(properties: {
    /** The heading. */
    readonly title: Message;
    /** The items. */
    readonly children: JSX.Element;
}): JSX.Element {
    const locale = useLocale();

    return (
        <Section>
            <SectionHeader>
                <SectionTitle>{locale().render(properties.title)}</SectionTitle>
            </SectionHeader>
            <DataList xstyle={styles.list}>{properties.children}</DataList>
        </Section>
    );
}

/** Render a person or an agent by the name, and a group or a contact by its kind. */
function BackupPerson(properties: {
    /** The identifier. */
    readonly id: string;
}): JSX.Element {
    // find an account of the universe
    const locale = useLocale();
    const found = () =>
        [user, agent].find(({ typeReference }) =>
            properties.id.startsWith(`${typeReference.type}-`),
        );
    const kind = () => (properties.id.startsWith("group-") ? GROUP : CONTACT);

    return (
        <Show when={found()} fallback={locale().render(kind())}>
            {(type) => (
                <ObjectTitle reference={type().reference(Scope.universe.id, properties.id)} />
            )}
        </Show>
    );
}

/** Render an app of a file: whether the space isolates it, and what it may do. */
function BackupApp(properties: {
    /** The app. */
    readonly installation: BackupInstallation;
}): JSX.Element {
    // write each access as a request for it does
    const locale = useLocale();
    const lines = () => {
        const { trust, access } = properties.installation;

        return [
            ...(trust === "untrusted" ? [locale().render(ISOLATED)] : []),
            ...access.map((each) => AccessPresentation.write(each, locale())),
        ];
    };

    return (
        <DataListItem align="center">
            <DataListLabel>{properties.installation.name}</DataListLabel>
            <DataListValue>
                <For each={lines()}>
                    {(line) => <span {...style.attrs(styles.line)}>{line}</span>}
                </For>
            </DataListValue>
        </DataListItem>
    );
}
