import { argument, type Message, plural, t } from "@destack/locale";
import { AsyncBoundary } from "../boundary/index.ts";
import {
    type ObjectRow,
    type ObjectType,
    Place,
    type QueryPhase,
    template,
    Trashable,
} from "@destack/object";
import { ObjectReference } from "@destack/sync";
import { Duration, present, schema } from "@destack/schema";
import * as style from "@destack/style";
import { space } from "@destack/theme/tokens.stylex";
import {
    createMemo,
    createSignal,
    For,
    type JSX,
    LayoutCatalog,
    LayoutQuery,
    onCleanup,
    place,
    QueryStatus,
    Show,
    untrack,
    useClient,
    useLayoutSource,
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
import { FrameHeader } from "../frame/index.ts";
import { useFrame } from "../frame/context.ts";
import { HeaderTitle } from "../header/index.ts";
import { Emblem } from "../emblem/index.ts";
import { Icon } from "../icon/index.ts";
import { ObjectListItemMeta } from "../object-list/index.ts";
import { ObjectFieldValue } from "../value-field/index.ts";
import {
    LAYOUT_PHASES,
    ObjectLayoutContent,
    ObjectLayoutDisplay,
    ObjectLayoutListItem,
} from "../object-layout/index.ts";
import { Page, PageMain } from "../page/index.ts";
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

/** Read the lifecycle phase the nearest outlet's address picks. */
function usePhase(): () => QueryPhase | undefined {
    const [location] = useOutlet();

    return () => location().query.phase;
}

/** Render a view's objects in the phase its address picks, one section per type its routes list. */
export default function ObjectPhaseRoute(): JSX.Element {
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
    const { collections } = useFrame();
    const phase = usePhase();
    const locale = useLocale();

    return (
        <Show when={phase()}>
            {(shown) => (
                <>
                    {/* Phase */}
                    <FrameHeader>
                        <HeaderTitle>{locale().render(LAYOUT_PHASES[shown()].title)}</HeaderTitle>
                    </FrameHeader>

                    <Page>
                        <PageMain>
                            {/* Each type's objects in it */}
                            <For each={collections}>
                                {(type) => <ObjectPhaseSection object={type} sections={{ add }} />}
                            </For>

                            {/* None in any section, once each knows */}
                            <Show when={isEmpty()}>
                                <ObjectPhaseEmpty phase={shown()} status={status()} />
                            </Show>
                        </PageMain>
                    </Page>
                </>
            )}
        </Show>
    );
}

/** Tell that a phase shows none, such as an empty trash. */
function ObjectPhaseEmpty(
    properties: Pick<EmptyProperties, "status"> & {
        /** The phase. */
        readonly phase: QueryPhase;
    },
): JSX.Element {
    const locale = useLocale();

    return (
        <Empty status={properties.status} role="status">
            <EmptyHeader>
                <EmptyMedia>
                    <Emblem icon={LAYOUT_PHASES[properties.phase].icon} look="bare" />
                </EmptyMedia>
                <EmptyTitle>{locale().render(LAYOUT_PHASES[properties.phase].empty)}</EmptyTitle>
            </EmptyHeader>
        </Empty>
    );
}

/** The properties of a section of a phase. */
interface ObjectPhaseSectionProperties {
    /** The type whose objects the section lists. */
    readonly object: ObjectType;
    /** The sections of the route. */
    readonly sections: ObjectPhaseState;
}

/** Render a type's objects in the address's phase, absent where the type has none. */
function ObjectPhaseSection(properties: ObjectPhaseSectionProperties): JSX.Element {
    const phase = usePhase();
    const allows = () => {
        const shown = phase();

        return shown !== undefined && properties.object.lifecycle.phases.includes(shown);
    };

    return (
        <Show when={allows()}>
            <ObjectPhaseList {...properties} />
        </Show>
    );
}

/** Render a type's objects in the address's phase as a section, while it lists or makes any. */
function ObjectPhaseList(properties: ObjectPhaseSectionProperties): JSX.Element {
    // follow the type's objects in the phase
    const object = untrack(() => properties.object);
    const source = useLayoutSource(object);
    const query = new LayoutQuery(source, { catalog: new LayoutCatalog(object), within: {} });

    // list a type that makes templates, even before its first
    const isCreatable = () =>
        query.phase() === "template" && object.lifecycle.templated !== undefined;
    const isShown = () => !query.isEmpty() || isCreatable();
    const blockOf = useBlocks(object);
    const sections = untrack(() => properties.sections);
    sections.add({ isEmpty: () => !isShown(), status: query.groups.status });
    const locale = useLocale();

    return (
        <Show when={isShown()}>
            <Section>
                {/* Type, count, and what the phase does to them */}
                <SectionHeader>
                    <SectionTitle>
                        {locale().capitalize(locale().render(object.declared.title, { count: 2 }))}
                    </SectionTitle>
                    <AsyncBoundary fallback={null}>
                        <SectionCount>{locale().number(query.count())}</SectionCount>
                    </AsyncBoundary>
                    <SectionActions>
                        <ObjectPhaseActions query={query} blockOf={blockOf} />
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
                                    <Show
                                        when={
                                            query.phase() === "trashed"
                                                ? blockOf(item.item)
                                                : undefined
                                        }
                                    >
                                        {(reason) => (
                                            <ObjectListItemMeta>
                                                {locale().render(reason())}
                                            </ObjectListItemMeta>
                                        )}
                                    </Show>
                                </ObjectLayoutListItem>
                            )}
                        />
                    </ObjectLayoutContent>
                </Show>
            </Section>
        </Show>
    );
}

/** Follow why objects of a type stay in the trash, absent for one that may go. */
function useBlocks(object: ObjectType): (row: ObjectRow) => Message | undefined {
    // read the types that block, of those the view opens
    const { objects } = useFrame();
    const blocks = Trashable.blocks(object, objects).map(({ type, where, reason }) => {
        // follow them
        const client = useClient({ blocking: type });
        const found = useQuery(() => client.blocking.findMany({ where }));

        // list the objects they are in, none before the device has them
        const blocked = createMemo(() => {
            const rows = found.status() === "pending" ? [] : found();

            return new Set(rows.map((row) => ObjectReference.parse(row["parent"]).id));
        });

        return { blocked, reason };
    });

    return (row) => blocks.find(({ blocked }) => blocked().has(row.id))?.reason;
}

/** Render what a section's phase offers on all its objects: emptying the trash, a new template. */
function ObjectPhaseActions<Row extends ObjectRow>(properties: {
    /** The objects the section shows. */
    readonly query: LayoutQuery<Row>;
    /** Read why an object stays in the trash, absent for one that may go. */
    readonly blockOf: (row: ObjectRow) => Message | undefined;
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
            .filter((row) => properties.blockOf(row) === undefined)
            .map((row) => type.reference(row.scope, row.id));

    return (
        <>
            {/* Empty the trash of the objects that may go */}
            <Show when={query.phase() === "trashed" && all().length > 0 ? purge : undefined}>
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
