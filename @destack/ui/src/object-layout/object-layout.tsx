import { t } from "@destack/locale";
import type { Layout, ObjectRow } from "@destack/object";
import { handle, type JSX, type LayoutQuery, useLocale } from "@destack/view";
import { ActionButton } from "../action/index.ts";
import { saveLayout } from "./actions.ts";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../select/index.ts";

/** The listing whose layouts the parts of a choice show, picks and saves. */
type ObjectLayoutChoice = Pick<LayoutQuery<ObjectRow>, "catalog" | "name" | "pick">;

/** The properties of a choice between a listing's layouts. */
export interface ObjectLayoutChoiceProperties {
    /** The listing whose layouts the choice shows. */
    readonly query: ObjectLayoutChoice;
    /** The parts of the choice. */
    readonly children?: JSX.Element;
}

/** Render the button saving the layout shown as a new one under a title, then showing it. */
export function ObjectLayoutSave(properties: {
    /** The listing whose layout shows. */
    readonly query: ObjectLayoutChoice;
}): JSX.Element {
    // save as the person sees it, then show the new layout
    const attach = handle(saveLayout, {
        run: async ({ values }) => {
            const saving = properties.query.catalog.saveAs(properties.query.name(), values.title);
            properties.query.pick(await saving.predicted);
            await saving;
        },
    });

    return <ActionButton ref={attach} action={saveLayout} variant="ghost" size="sm" isIconOnly />;
}

/** Render a listing's layouts as a picker, for a section's heading, picking the one chosen. */
export function ObjectLayoutPicker(properties: ObjectLayoutChoiceProperties): JSX.Element {
    const locale = useLocale();

    return (
        <Select
            size="sm"
            variant="ghost"
            aria-label={locale().render(t.context("label")`Layouts`)}
            value={properties.query.name()}
            onValueChange={(name: string) => properties.query.pick(name)}
        >
            {properties.children}
        </Select>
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
