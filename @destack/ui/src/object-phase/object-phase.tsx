import { argument, plural, t } from "@destack/locale";
import { AsyncBoundary } from "../boundary/index.ts";
import { type ObjectRow, type ObjectType, Place, type QueryPhase, template } from "@destack/object";
import { Duration, present, schema } from "@destack/schema";
import * as style from "@destack/style";
import { space } from "@destack/theme/tokens.stylex";
import {
    createContext,
    createSignal,
    For,
    type JSX,
    LayoutCatalog,
    LayoutQuery,
    type LayoutSource,
    onCleanup,
    place,
    QueryStatus,
    Show,
    untrack,
    useClient,
    useContext,
    useLocale,
    useOutlet,
    useQuery,
} from "@destack/view";
import { ActionButton } from "../action/index.ts";
import {
    Empty,
    EmptyHeader,
    EmptyMedia,
    EmptyTitle,
    type EmptyProperties,
} from "../empty/index.ts";
import { Icon } from "../icon/index.ts";
import { ObjectListItemMeta } from "../object-list/index.ts";
import { ObjectFieldValue } from "../value-field/index.ts";
import {
    LAYOUT_PHASES,
    ObjectLayoutContent,
    ObjectLayoutDisplay,
    ObjectLayoutList,
    ObjectLayoutListItem,
} from "../object-layout/index.ts";
import {
    Section,
    SectionActions,
    SectionCount,
    SectionDescription,
    SectionHeader,
    SectionTitle,
} from "../section/index.ts";

/** The milliseconds of a day, which the trash's window counts in. */
const DAY = 24 * 60 * 60 * 1000;

/** The styles of a phase's sections. */
const styles = style.create({
    // center the message in the page
    none: {
        flexGrow: 999,
    },
    // set a schedule's value after its field's icon
    schedule: {
        display: "inline-flex",
        alignItems: "center",
        gap: space[1],
    },
});

/** A section of a phase's route, reporting whether it shows none and whether it knows. */
interface ObjectPhaseSectionState {
    /** Whether it shows none. */
    readonly isEmpty: () => boolean;
    /** Whether its objects are whole. */
    readonly status: () => QueryStatus;
}

/** The sections of a phase's route. */
interface ObjectPhaseState {
    /** Add a section, removed once it goes. */
    readonly add: (section: ObjectPhaseSectionState) => void;
}

/** The phase route's sections around a part, absent outside one. */
const ObjectPhaseContext = createContext<ObjectPhaseState | null>(null);

/** Read the lifecycle phase the nearest outlet's address picks. */
function usePhase(): () => QueryPhase | undefined {
    const [location] = useOutlet();

    return () => location().query.phase;
}

/** Render a view's objects in the phase its address picks, as one section per type. */
export function ObjectPhase(properties: { readonly children: JSX.Element }): JSX.Element {
    // follow each section's emptiness, so the route tells when all show none
    const [sections, setSections] = createSignal<readonly ObjectPhaseSectionState[]>([], {
        ownedWrite: true,
    });
    const add = (section: ObjectPhaseSectionState) => {
        setSections((each) => [...each, section]);
        onCleanup(() => void setSections((each) => each.filter((other) => other !== section)));
    };
    const isEmpty = () => sections().every((each) => each.isEmpty());
    const status = () => QueryStatus.join(sections().map((each) => each.status()));
    const phase = usePhase();

    return (
        <ObjectPhaseContext value={{ add }}>
            {properties.children}

            {/* None in any section, once each knows */}
            <Show when={isEmpty() ? phase() : undefined}>
                {(shown) => (
                    <ObjectPhaseEmpty phase={shown()} status={status()} xstyle={styles.none} />
                )}
            </Show>
        </ObjectPhaseContext>
    );
}

/** Tell that a phase shows none, such as an empty trash. */
function ObjectPhaseEmpty(
    properties: Pick<EmptyProperties, "status" | "xstyle"> & {
        /** The phase. */
        readonly phase: QueryPhase;
    },
): JSX.Element {
    const locale = useLocale();

    return (
        <Empty status={properties.status} role="status" xstyle={properties.xstyle}>
            <EmptyHeader>
                <EmptyMedia variant="icon">
                    <Icon icon={LAYOUT_PHASES[properties.phase].icon} />
                </EmptyMedia>
                <EmptyTitle>{locale().render(LAYOUT_PHASES[properties.phase].empty)}</EmptyTitle>
            </EmptyHeader>
        </Empty>
    );
}

/** Render the title of the phase the address picks, such as Trash. */
export function ObjectPhaseTitle(): JSX.Element {
    const phase = usePhase();
    const locale = useLocale();

    return (
        <Show when={phase()}>
            {(shown) => <>{locale().render(LAYOUT_PHASES[shown()].title)}</>}
        </Show>
    );
}

/** Render a type's objects in the address's phase as a list, absent where the type has none. */
export function ObjectPhaseSection<Row extends ObjectRow>(properties: {
    /** The collection of the type whose objects the section lists. */
    readonly collection: LayoutSource<Row> & { readonly object: ObjectType };
}): JSX.Element {
    // list the objects only in a phase the type allows
    const phase = usePhase();
    const allows = () => {
        const shown = phase();

        return shown !== undefined && properties.collection.object.lifecycle.phases.includes(shown);
    };

    return (
        <Show when={allows()}>
            <ObjectPhaseList collection={properties.collection} />
        </Show>
    );
}

/** Render a type's objects in the address's phase as a section, while it lists or makes any. */
function ObjectPhaseList<Row extends ObjectRow>(properties: {
    /** The collection of the type whose objects the section lists. */
    readonly collection: LayoutSource<Row> & { readonly object: ObjectType };
}): JSX.Element {
    // follow the type's objects in the phase
    const collection = untrack(() => properties.collection);
    const { object } = collection;
    const query = new LayoutQuery(collection, { catalog: new LayoutCatalog(object), within: {} });

    // list a type that makes templates, even before its first
    const isCreatable = () =>
        query.phase() === "template" && object.lifecycle.templated !== undefined;
    const isShown = () => !query.isEmpty() || isCreatable();
    const phases = useContext(ObjectPhaseContext);
    phases?.add({ isEmpty: () => !isShown(), status: query.groups.status });
    const locale = useLocale();
    const count = () => query.groups().reduce((total, group) => total + group.rows.length, 0);

    return (
        <Show when={isShown()}>
            <Section>
                {/* Type, count, and what the phase does to them */}
                <SectionHeader>
                    <SectionTitle>
                        {locale().capitalize(locale().render(object.declared.title, { count: 2 }))}
                    </SectionTitle>
                    <Show when={query.groups.status() === "complete"}>
                        <SectionCount>{count()}</SectionCount>
                    </Show>
                    <SectionActions>
                        <ObjectPhaseActions query={query} />
                    </SectionActions>
                    <ObjectPhaseDescription query={query} />
                </SectionHeader>

                {/* Objects, templates with their schedule */}
                <Show
                    when={!query.isEmpty()}
                    fallback={<ObjectPhaseEmpty phase="template" status={query.groups.status()} />}
                >
                    <ObjectLayoutContent query={query}>
                        <ObjectLayoutDisplay
                            query={query}
                            scroll="page"
                            row={(item) => (
                                <ObjectLayoutListItem {...item}>
                                    <Show when={query.phase() === "template"}>
                                        <ObjectPhaseSchedule row={item.item} />
                                    </Show>
                                </ObjectLayoutListItem>
                            )}
                        >
                            <ObjectLayoutList />
                        </ObjectLayoutDisplay>
                    </ObjectLayoutContent>
                </Show>
            </Section>
        </Show>
    );
}

/** Render what a section's phase offers on all its objects: emptying the trash, a new template. */
function ObjectPhaseActions<Row extends ObjectRow>(properties: {
    /** The objects the section shows. */
    readonly query: LayoutQuery<Row>;
}): JSX.Element {
    // read the type and its purge, which stay for the part's lifetime
    const query = untrack(() => properties.query);
    const { type } = query.catalog;
    const purge = Object.entries(type.methods).find(([, method]) => method.kind === "purge");
    const isTemplated = type.lifecycle.templated !== undefined;
    const locale = useLocale();
    const all = () =>
        query
            .groups()
            .flatMap((group) => group.rows)
            .map((row) => type.reference(row.scope, row.id));

    return (
        <>
            {/* Empty the trash */}
            <Show when={query.phase() === "trashed" ? purge : undefined}>
                {(found) => (
                    <span ref={place(() => Place.objects(all()))}>
                        <ActionButton action={type.action(found()[0])} variant="outline" size="sm">
                            {locale().render(t.context("action")`Empty trash`)}
                        </ActionButton>
                    </span>
                )}
            </Show>

            {/* Create a template */}
            <Show when={query.phase() === "template" && isTemplated}>
                <ActionButton action={type.action("createTemplate")} variant="outline" size="sm" />
            </Show>
        </>
    );
}

/** Tell how long a section's trash keeps its objects, nothing in another phase. */
function ObjectPhaseDescription<Row extends ObjectRow>(properties: {
    /** The objects the section shows. */
    readonly query: LayoutQuery<Row>;
}): JSX.Element {
    // read the trash's window, which stays for the part's lifetime
    const query = untrack(() => properties.query);
    const { trashable } = query.catalog.type.lifecycle;
    const locale = useLocale();

    return (
        <Show when={query.phase() === "trashed" ? trashable : undefined}>
            {(trash) => (
                <SectionDescription>
                    {locale().render(
                        t`Deleted forever after ${plural(argument("days"), { one: "# day", other: "# days" })}.`,
                        { days: Math.round(Duration.milliseconds(trash().within) / DAY) },
                    )}
                </SectionDescription>
            )}
        </Show>
    );
}

/** Render a template root's schedule and next use, each by its field's icon. */
function ObjectPhaseSchedule(properties: {
    /** The template's root. */
    readonly row: ObjectRow;
}): JSX.Element {
    // follow the template the root belongs to
    const client = useClient({ template });
    const found = useQuery(() =>
        client.template.findFirst({
            where: { id: template.identifier(schema.string().parse(properties.row["templateId"])) },
        }),
    );

    return (
        <AsyncBoundary fallback={null}>
            <Show when={found()}>
                {(row) => (
                    <For each={["timing", "nextAt"] as const}>
                        {(name) => (
                            <Show when={row()[name] !== null}>
                                <ObjectListItemMeta xstyle={styles.schedule}>
                                    <Icon
                                        icon={present(
                                            template.fields[name].icon,
                                            `the icon of '${name}'`,
                                        )}
                                    />
                                    <ObjectFieldValue
                                        object={template}
                                        row={row()}
                                        name={name}
                                        properties={{}}
                                    />
                                </ObjectListItemMeta>
                            </Show>
                        )}
                    </For>
                )}
            </Show>
        </AsyncBoundary>
    );
}
