import * as style from "@destack/style";
import { t } from "@destack/locale";
import type { Layout, ObjectRow } from "@destack/object";
import {
    createContext,
    handle,
    type JSX,
    type LayoutQuery,
    Show,
    useContext,
    useLocale,
} from "@destack/view";
import { present } from "@destack/schema";
import { ActionButton } from "../action/index.ts";
import { saveLayout } from "./actions.ts";
import { Icon } from "../icon/index.ts";
import {
    Overflow,
    OverflowMenu,
    OverflowMenuContent,
    OverflowMenuTrigger,
} from "../overflow/index.ts";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../select/index.ts";
import { Tabs, TabsList, TabsTrigger } from "../tabs/index.ts";

/** The query of a bar without room for the button saving a layout. */
const NARROW_QUERY = "@container (max-width: 36rem)";

/** The styles of a layout choice's parts. */
const styles = style.create({
    // leave the room of a narrow bar to its title and layouts
    save: {
        display: { default: null, [NARROW_QUERY]: "none" },
    },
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

/** Render a listing's layouts as tabs, for a route's bar, picking the one chosen. */
export function ObjectLayoutTabs(properties: ObjectLayoutChoiceProperties): JSX.Element {
    return (
        <ObjectLayoutChoiceContext value={properties.query}>
            <Tabs
                value={properties.query.name()}
                onValueChange={(name: string) => properties.query.pick(name)}
            >
                {properties.children}
            </Tabs>
        </ObjectLayoutChoiceContext>
    );
}

/** Render the tabs of a layout choice, those that do not fit in a menu after them. */
export function ObjectLayoutTabsList(properties: { readonly children?: JSX.Element }): JSX.Element {
    const locale = useLocale();
    const label = () => locale().render(t.context("label")`Layouts`);

    return (
        <Overflow>
            <TabsList variant="subtle" aria-label={label()}>
                {properties.children}
            </TabsList>
            <OverflowMenu>
                <OverflowMenuTrigger aria-label={label()}>
                    <Icon icon="chevron-down" />
                </OverflowMenuTrigger>
                <OverflowMenuContent />
            </OverflowMenu>
        </Overflow>
    );
}

/** Render a layout's tab, with its icon and title. */
export function ObjectLayoutTab(properties: { readonly layout: Layout }): JSX.Element {
    const locale = useLocale();

    return (
        <TabsTrigger value={properties.layout.name}>
            <Show when={properties.layout.icon}>{(icon) => <Icon icon={icon()} />}</Show>
            {locale().render(properties.layout.title)}
        </TabsTrigger>
    );
}

/** Render the button saving the layout shown as a new one under a title, then showing it. */
export function ObjectLayoutTabsSave(): JSX.Element {
    // save as the person sees it, then show the new layout
    const query = useObjectLayoutChoice();
    const saving = handle(saveLayout, {
        run: async ({ values }) => {
            const saved = await query.catalog.saveAs(query.name(), values.title);
            query.pick(saved);
        },
    });

    return (
        <ActionButton
            ref={saving}
            action={saveLayout}
            icon="plus"
            variant="ghost"
            size="sm"
            isIconOnly
            xstyle={styles.save}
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
