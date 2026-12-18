import { t } from "@destack/locale";
import { ActionInput, FilterField } from "@destack/object";
import {
    ObjectFilter,
    ObjectFilterAdd,
    ObjectFilterBar,
    ObjectFilterClear,
    ObjectFilterList,
    ObjectFilterMatch,
} from "./index.ts";

/** The fields of a task. */
const FILTERS = [
    new FilterField(
        new ActionInput({
            name: "title",
            label: t.context("label")`title`,
            presence: "optional",
            type: { kind: "text", form: "plain" },
        }),
    ),
];

/** A filter composed of its parts. */
export function Composed() {
    return (
        <div>
            <ObjectFilter filters={FILTERS} defaultValue={{ title: { ilike: "%book%" } }}>
                <ObjectFilterAdd />
                <ObjectFilterBar>
                    <ObjectFilterList />
                    <ObjectFilterMatch />
                    <ObjectFilterClear />
                </ObjectFilterBar>
            </ObjectFilter>
        </div>
    );
}
