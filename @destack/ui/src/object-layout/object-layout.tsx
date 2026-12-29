import { t } from "@destack/locale";
import type { Layout, ObjectRow } from "@destack/object";
import * as style from "@destack/style";
import {
    createContext,
    handle,
    type JSX,
    type LayoutQuery,
    Show,
    untrack,
    useContext,
    useLocale,
} from "@destack/view";
import { present } from "@destack/schema";
import { ActionButton } from "../action/index.ts";
import { FrameContext } from "../frame/context.ts";
import { saveLayout } from "./actions.ts";
import { Icon } from "../icon/index.ts";
import {
    Overflow,
    OverflowMenu,
    OverflowMenuContent,
    OverflowMenuTrigger,
    useOverflow,
} from "../overflow/index.ts";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../select/index.ts";
import { Tabs, TabsList, TabsTrigger } from "../tabs/index.ts";

/** A frame as wide as a phone, whose header fits a title and one tab without its icon. */
const NARROW_QUERY = "@container frame (max-width: 30rem)";

/** The styles of a layout's tab. */
const styles = style.create({
    // leave the room to the titles
    icon: { display: { default: null, [NARROW_QUERY]: "none" } },
});

/** The listing whose layouts the parts of a choice show, picks and saves. */
type ObjectLayoutChoice = Pick<LayoutQuery<ObjectRow>, "catalog" | "name" | "pick">;

/** The listing of the nearest layout choice, null outside one. */
const ObjectLayoutChoiceContext = createContext<ObjectLayoutChoice | null>(null);

/** The properties of a choice between a listing's layouts. */
export interface ObjectLayoutChoiceProperties {
    /** The listing whose layouts the choice shows. */
    readonly query: ObjectLayoutChoice;
    /** The parts of the choice. */
    readonly children?: JSX.Element;
}

/** Read the listing of the nearest layout choice. */
function useObjectLayoutChoice(): ObjectLayoutChoice {
    return present(useContext(ObjectLayoutChoiceContext), "a layout choice around the part");
}

/** Render the layouts as tabs, with a menu for those that do not fit. */
export function ObjectLayoutTabs(properties: ObjectLayoutChoiceProperties): JSX.Element {
    // refuse layouts the sidebar lists
    const locale = useLocale();
    const { type } = untrack(() => properties.query.catalog);
    if (useContext(FrameContext)?.listing(type)?.layouts === "sidebar") {
        throw new TypeError(
            `the layouts of '${type.name}' are in the sidebar, so they show no tabs`,
        );
    }

    return (
        <ObjectLayoutChoiceContext value={properties.query}>
            <Tabs
                value={properties.query.name()}
                onValueChange={(name: string) => properties.query.pick(name)}
            >
                <Overflow>
                    {properties.children}
                    <OverflowMenu>
                        <OverflowMenuTrigger
                            aria-label={locale().render(t.context("label")`Layouts`)}
                        >
                            <Icon icon="chevron-down" />
                        </OverflowMenuTrigger>
                        <OverflowMenuContent />
                    </OverflowMenu>
                </Overflow>
            </Tabs>
        </ObjectLayoutChoiceContext>
    );
}

/** Render the layout tabs. */
export function ObjectLayoutTabsList(properties: { readonly children?: JSX.Element }): JSX.Element {
    const locale = useLocale();

    return (
        <TabsList variant="subtle" aria-label={locale().render(t.context("label")`Layouts`)}>
            {properties.children}
        </TabsList>
    );
}

/** Render a layout's tab, with its icon and title. */
export function ObjectLayoutTab(properties: { readonly layout: Layout }): JSX.Element {
    const locale = useLocale();

    return (
        <TabsTrigger value={properties.layout.name}>
            <Show when={properties.layout.icon}>
                {(icon) => <Icon icon={icon()} xstyle={styles.icon} />}
            </Show>
            {locale().render(properties.layout.title)}
        </TabsTrigger>
    );
}

/** Render the button saving the layout shown after its tabs, which hides before they do. */
export function ObjectLayoutTabsSave(): JSX.Element {
    // hide it before the tabs
    const query = useObjectLayoutChoice();
    let element: HTMLElement | undefined;
    useOverflow().add({ kind: "item", element: () => element });

    return (
        <ObjectLayoutSave
            query={query}
            reference={(created) => {
                element = created;
            }}
        />
    );
}

/** Render the button saving the layout shown as a new one under a title, then showing it. */
export function ObjectLayoutSave(
    properties: ObjectLayoutChoiceProperties & {
        /** Take the button. */
        readonly reference?: (element: HTMLElement) => void;
    },
): JSX.Element {
    // save as the person sees it, then show the new layout
    const attach = handle(saveLayout, {
        run: async ({ values }) => {
            const saving = properties.query.catalog.saveAs(properties.query.name(), values.title);
            properties.query.pick(await saving.predicted);
            await saving;
        },
    });

    // take the button, and run the action on it
    return (
        <ActionButton
            ref={(created: HTMLElement) => {
                properties.reference?.(created);
                attach(created);
            }}
            action={saveLayout}
            variant="ghost"
            size="sm"
            isIconOnly
        />
    );
}

/** Render a listing's layouts as a picker, for a section's heading, picking the one chosen. */
export function ObjectLayoutPicker(properties: ObjectLayoutChoiceProperties): JSX.Element {
    const locale = useLocale();

    return (
        <ObjectLayoutChoiceContext value={properties.query}>
            <Select
                size="sm"
                variant="ghost"
                aria-label={locale().render(t.context("label")`Layouts`)}
                value={properties.query.name()}
                onValueChange={(name: string) => properties.query.pick(name)}
            >
                {properties.children}
            </Select>
        </ObjectLayoutChoiceContext>
    );
}

/** Render the button of a layout picker, showing the layout chosen. */
export function ObjectLayoutPickerTrigger(): JSX.Element {
    return (
        <SelectTrigger>
            <SelectValue />
        </SelectTrigger>
    );
}

/** Render the menu of a layout picker. */
export function ObjectLayoutPickerContent(properties: {
    readonly children?: JSX.Element;
}): JSX.Element {
    return <SelectContent>{properties.children}</SelectContent>;
}

/** Render a layout's item in a picker. */
export function ObjectLayoutPickerItem(properties: { readonly layout: Layout }): JSX.Element {
    const locale = useLocale();

    return (
        <SelectItem value={properties.layout.name}>
            {locale().render(properties.layout.title)}
        </SelectItem>
    );
}
