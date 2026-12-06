import { t } from "@destack/locale";
import { ActionInput, ObjectFilter } from "@destack/object";
import { Filter, FilterAdd, FilterBar, FilterClear, FilterList, FilterMatch } from "./index.ts";

/** The fields of a task. */
const FILTERS = [
    new ObjectFilter(
        new ActionInput({
            name: "title",
            label: t.context("label")`Title`,
            presence: "optional",
            value: { kind: "text" },
        }),
    ),
];

/** A filter composed of its parts, as a page lays them out. */
export function Composed() {
    return (
        <div>
            <Filter filters={FILTERS} defaultValue={{ title: { ilike: "%book%" } }}>
                <FilterAdd />
                <FilterBar>
                    <FilterList />
                    <FilterMatch />
                    <FilterClear />
                </FilterBar>
            </Filter>
        </div>
    );
}
