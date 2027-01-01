import { Condition, type JsonCondition, Moment, Predicate } from "@destack/db";
import { type Localization, t } from "@destack/locale";
import { type ActionType, Choice, Comparison, type FilterField, TIME_SPANS } from "@destack/object";
import { canonicalize, type JsonValue } from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import {
    type Accessor,
    createContext,
    createControllableSignal,
    createMemo,
    createSignal,
    untrack,
    useContext,
} from "@destack/view";

/** The comparison with any of some values, as the object package names it. */
const IS = "is";

/** The comparison with none of some values. */
const IS_NOT = "is-not";

/** The comparison of a field without a value. */
const EMPTY = "is-empty";

/** The comparison of a field with any value. */
const PRESENT = "is-present";

/** The comparison of a field with a first and a last value. */
const BETWEEN = "between";

/** The names of a condition that combine others. */
const COMBINING: ReadonlySet<string> = new Set(["AND", "OR", "NOT"]);

/** Find the objects a person picks for an object filter's value, by what they type. */
export type ObjectFilterSearch = (
    type: Extract<ActionType, { readonly kind: "object" }>,
    text: string,
) => Promise<readonly Choice[]>;

/** A condition on one field, as far as a person gave it. */
export interface ObjectFilterRule {
    /** What tells it from others. */
    readonly id: number;
    /** What it is. */
    readonly kind: "rule";
    /** The field. */
    readonly field: string;
    /** The name of how it compares. */
    readonly comparison: string;
    /** What it compares with. */
    readonly values: readonly JsonValue[];
}

/** What a filter says of some values of a field. */
export interface FilterChoice {
    /** The values, null for none. */
    readonly values: readonly JsonValue[];
    /** Whether the filter leaves the objects with them out. */
    readonly isExcluded: boolean;
}

/** Conditions that all hold, or of which any does. */
export interface ObjectFilterSet {
    /** What tells it from others. */
    readonly id: number;
    /** What it is. */
    readonly kind: "set";
    /** Whether all hold, or any does. */
    readonly match: "AND" | "OR";
    /** The conditions. */
    readonly items: readonly ObjectFilterEntry[];
}

/** A condition no field's comparison writes, kept as it is. */
export interface ObjectFilterOther {
    /** What tells it from others. */
    readonly id: number;
    /** What it is. */
    readonly kind: "other";
    /** The condition. */
    readonly where: JsonCondition;
}

/** One condition of a filter. */
export type ObjectFilterEntry = ObjectFilterRule | ObjectFilterSet | ObjectFilterOther;

/** The condition a filter edits. */
export interface ObjectFilterOptions {
    /** The fields a person filters by, as their type lists them. */
    readonly filters: readonly FilterField[];
    /** The values a person picks from for some filters, by name, such as the people of a space. */
    readonly choices?: Readonly<Record<string, readonly Choice[]>> | undefined;
    /** Count what has a value of a filter, shown beside it. */
    readonly count?: ((name: string, value: JsonValue) => number | undefined) | undefined;
    /** The condition, which makes the filter controlled, as a query takes it. */
    readonly value?: JsonCondition | undefined;
    /** The condition an uncontrolled filter starts from. */
    readonly defaultValue?: JsonCondition | undefined;
    /** Handle the condition changing, conditions a person has not finished left out. */
    readonly onValueChange?: (value: JsonCondition) => void;
}

/** Find the comparison that takes a field's values or none, or leaves them out. */
function comparisonOf(isNone: boolean, isExcluded: boolean): string {
    if (isNone) {
        return isExcluded ? PRESENT : EMPTY;
    }

    return isExcluded ? IS_NOT : IS;
}

/** The conditions of a filter, which its parts edit. */
export class ObjectFilterState {
    /** The conditions, those a person has not finished included. */
    readonly root: Accessor<ObjectFilterSet>;
    /** The options. */
    readonly #options: ObjectFilterOptions;
    /** The condition. */
    readonly #value: Accessor<JsonCondition>;
    /** Replace the condition. */
    readonly #setValue: (value: JsonCondition) => void;
    /** The conditions as edited, and the condition they were written as. */
    readonly #draft: Accessor<
        { readonly root: ObjectFilterSet; readonly written: string } | undefined
    >;
    /** Replace the conditions as edited. */
    readonly #setDraft: (draft: {
        readonly root: ObjectFilterSet;
        readonly written: string;
    }) => void;
    /** Find the objects a person picks for an object filter, none without a page. */
    readonly #search: ObjectFilterSearch | undefined;
    /** The objects found for each object filter, by name. */
    readonly #found: Accessor<Readonly<Record<string, readonly Choice[]>>>;
    /** Replace the objects found for an object filter. */
    readonly #setFound: (name: string, choices: readonly Choice[]) => void;
    /** The objects a condition's values name, by filter, found by their identifiers. */
    readonly #resolved: Accessor<Readonly<Record<string, readonly Choice[]>>>;
    /** Replace the objects a condition's values name for an object filter. */
    readonly #setResolved: (name: string, choices: readonly Choice[]) => void;
    /** The latest search of each object filter, whose answer alone is kept. */
    readonly #searches = new Map<string, number>();
    /** The last entry's id. */
    #last = 0;

    /** Edit a condition, finding the objects of object filters through a search. */
    constructor(options: ObjectFilterOptions, search?: ObjectFilterSearch) {
        // follow the controlled condition or the filter's own
        this.#options = options;
        this.#search = search;
        const [found, setFound] = createSignal<Readonly<Record<string, readonly Choice[]>>>(
            {},
            { ownedWrite: true },
        );
        this.#found = found;
        this.#setFound = (name, choices) => setFound((all) => ({ ...all, [name]: choices }));
        const [resolved, setResolved] = createSignal<Readonly<Record<string, readonly Choice[]>>>(
            {},
            { ownedWrite: true },
        );
        this.#resolved = resolved;
        this.#setResolved = (name, choices) => setResolved((all) => ({ ...all, [name]: choices }));
        const [value, setValue] = createControllableSignal<JsonCondition>({
            isControlled: () => "value" in options,
            value: () => options.value ?? {},
            defaultValue: untrack(() => options.defaultValue) ?? {},
            onChange: (next) => options.onValueChange?.(next),
        });
        this.#value = value;
        this.#setValue = setValue;
        const [draft, setDraft] = createSignal<
            { readonly root: ObjectFilterSet; readonly written: string } | undefined
        >(undefined, { ownedWrite: true });
        this.#draft = draft;
        this.#setDraft = (next) => setDraft(next);

        // keep the edited conditions while they are of the condition, unfinished ones included
        this.root = createMemo(() => {
            const edited = this.#draft();
            const where = this.#value();

            return edited !== undefined && edited.written === JSON.stringify(where)
                ? edited.root
                : this.#read(where);
        });
    }

    /** Read the fields a person filters by. */
    filters(): readonly FilterField[] {
        return this.#options.filters;
    }

    /** Read a filter by its name, undefined for one a person does not filter by. */
    filter(name: string): FilterField | undefined {
        return this.#options.filters.find((each) => each.input.name === name);
    }

    /** Read the filter that searches the objects' text, undefined for a type without one. */
    textFilter(): FilterField | undefined {
        return this.#options.filters.find((each) => each.comparisons.includes(Comparison.search));
    }

    /** List how a filter compares. */
    comparisons(name: string): readonly Comparison[] {
        return this.filter(name)?.comparisons ?? [];
    }

    /** List what a filter's values are chosen from: those given, its choices, or objects found. */
    choices(name: string, locale: Localization): readonly Choice[] {
        // take the values given for it, else what it holds offers
        const given = this.#options.choices?.[name];
        const type = this.filter(name)?.input.type;
        if (given !== undefined) {
            return given;
        } else if (type?.kind === "choice") {
            return type.choices.map((choice) => Choice.of(choice, locale));
        } else if (type?.kind === "boolean") {
            return [
                { value: true, title: locale.render(t.context("option")`yes`) },
                { value: false, title: locale.render(t.context("option")`no`) },
            ];
        }

        return this.#objects(name);
    }

    /** Find the objects some values of an object filter name, which its choices then list. */
    resolve(name: string, values: readonly JsonValue[]): void {
        // find only the objects of a searched filter that no choice lists yet, as they are now
        const { type, known, isSearched } = untrack(() => ({
            type: this.filter(name)?.input.type,
            known: this.#objects(name),
            isSearched: this.isSearched(name),
        }));
        const missing = values.filter(
            (each): each is string =>
                typeof each === "string" && !known.some((choice) => choice.value === each),
        );
        if (!isSearched || type?.kind !== "object" || missing.length === 0) {
            return;
        }

        // find them by their identifiers, within what the filter offers
        const named = { id: { in: missing } };
        const where = type.where === undefined ? named : { AND: [type.where, named] };
        this.#search?.({ ...type, where }, "")
            .then((choices) => {
                this.#setResolved(name, ObjectFilterState.#identified(choices));
            })
            .catch(reportError);
    }

    /** Read found objects by their identifiers, the values their conditions compare. */
    static #identified(choices: readonly Choice[]): Choice[] {
        return choices.map((choice) => {
            const reference = ObjectReference.safeParse(choice.value);

            return reference.success ? { ...choice, value: reference.data.id } : choice;
        });
    }

    /** List the objects of an object filter: those found, then the others resolved. */
    #objects(name: string): readonly Choice[] {
        const found = this.#found()[name] ?? [];
        const resolved = (this.#resolved()[name] ?? []).filter(
            (choice) => !found.some((each) => each.value === choice.value),
        );

        return [...found, ...resolved];
    }

    /** Report whether a filter's values are found by what a person types, not narrowed here. */
    isSearched(name: string): boolean {
        return (
            this.#search !== undefined &&
            this.#options.choices?.[name] === undefined &&
            this.filter(name)?.input.type.kind === "object"
        );
    }

    /** Find the objects of an object filter by what a person types. */
    search(name: string, text: string): void {
        // search only a filter whose objects are found
        const type = this.filter(name)?.input.type;
        if (!this.isSearched(name) || type?.kind !== "object") {
            return;
        }

        // keep the answer of the latest search alone, as an earlier one may answer later
        const search = (this.#searches.get(name) ?? 0) + 1;
        this.#searches.set(name, search);
        this.#search?.(type, text)
            .then((choices) => {
                if (this.#searches.get(name) === search) {
                    this.#setFound(name, ObjectFilterState.#identified(choices));
                }
            })
            .catch(reportError);
    }

    /** Count what has a value of a filter, undefined where nothing counts it. */
    count(name: string, value: JsonValue): number | undefined {
        return this.#options.count?.(name, value);
    }

    /** List the values offered beside a field as a person types: spans of time, or its choices. */
    suggestions(name: string, locale: Localization): readonly Choice[] {
        const isSpan = this.comparisons(name)[0]?.arity === "span";

        return isSpan
            ? TIME_SPANS.map((span) => ({ value: span.name, title: locale.render(span.title) }))
            : this.choices(name, locale);
    }

    /** Find how a rule compares. */
    comparison(rule: ObjectFilterRule): Comparison | undefined {
        return this.comparisons(rule.field).find(({ name }) => name === rule.comparison);
    }

    /** Add a condition on a field, returning its id. */
    add(field: string, values: readonly JsonValue[] = [], set: number = this.root().id): number {
        // compare as its kind does first
        const [comparison] = this.comparisons(field);
        if (comparison === undefined) {
            throw new TypeError(`filter field '${field}' is invalid: missing operators`);
        }
        const id = this.next();
        const rule = { id, kind: "rule", field, comparison: comparison.name, values } as const;
        this.edit(append(this.root(), set, rule));

        return id;
    }

    /** Add a search of the objects' text to a set, returning its id. */
    addSearch(text: string, set: number = this.root().id): number {
        // search with the filter that searches the text
        const filter = this.textFilter();
        if (filter === undefined) {
            throw new TypeError("filter is invalid: missing a filter searching the objects' text");
        }
        const id = this.next();
        const rule = {
            id,
            kind: "rule",
            field: filter.input.name,
            comparison: Comparison.search.name,
            values: [text],
        } as const;
        this.edit(append(this.root(), set, rule));

        return id;
    }

    /** Add a set of conditions of which any holds, returning its id. */
    addSet(set: number = this.root().id): number {
        const id = this.next();
        this.edit(append(this.root(), set, { id, kind: "set", match: "OR", items: [] }));

        return id;
    }

    /** Change a condition's comparison, its values kept where they fit. */
    compare(rule: ObjectFilterRule, comparison: Comparison): void {
        const before = this.comparison(rule);
        const values =
            before?.arity === comparison.arity ||
            (comparison.arity === "many" && before?.arity === "one")
                ? rule.values
                : [];
        this.edit(replace(this.root(), { ...rule, comparison: comparison.name, values }));
    }

    /** Set what a condition compares with. */
    set(rule: ObjectFilterRule, values: readonly JsonValue[]): void {
        this.edit(replace(this.root(), { ...rule, values }));
    }

    /** Set whether all of a set's conditions hold, or any does. */
    match(set: ObjectFilterSet, match: ObjectFilterSet["match"]): void {
        this.edit(replace(this.root(), { ...set, match }));
    }

    /** Remove a condition. */
    remove(id: number): void {
        this.edit(drop(this.root(), id));
    }

    /** Remove every condition. */
    clear(): void {
        this.edit({ ...this.root(), items: [] });
    }

    /** Read what the filter says of a field's values, null for none, undefined without a rule. */
    choice(name: string): FilterChoice | undefined {
        const rule = this.#facet(name);
        const isExcluded = rule?.comparison === IS_NOT || rule?.comparison === PRESENT;

        // take or leave some values
        if (rule?.comparison === IS || rule?.comparison === IS_NOT) {
            return { values: rule.values, isExcluded };
        }
        // take or leave the objects without a value
        else if (rule?.comparison === EMPTY || rule?.comparison === PRESENT) {
            return { values: [null], isExcluded };
        }
        // read no other comparison as a choice
        else {
            return undefined;
        }
    }

    /** Replace what the filter says of a field's values, beside its other conditions. */
    choose(name: string, { values, isExcluded }: FilterChoice): void {
        // take the other conditions, without the field's own rule
        const others = this.#others(name);
        if (values.length === 0) {
            this.edit(others);
            return;
        }

        // write one rule, which says nothing of values beside the objects without one
        const isNone = values.includes(null);
        const comparison = comparisonOf(isNone, isExcluded);
        if (!this.comparisons(name).some((each) => each.name === comparison)) {
            throw new TypeError(`filter field '${name}' is invalid: has no '${comparison}'`);
        }
        const rule: ObjectFilterRule = {
            id: this.next(),
            kind: "rule",
            field: name,
            comparison,
            values: isNone ? [] : values,
        };
        this.edit({ ...others, items: [...others.items, rule] });
    }

    /** Read the first and last value the filter selects of a field, absent without a range. */
    range(name: string): readonly [start: JsonValue, end: JsonValue] | undefined {
        const rule = this.#facet(name);
        const [start, end] = rule?.comparison === BETWEEN ? rule.values : [];

        return start === undefined || end === undefined ? undefined : [start, end];
    }

    /** Select a range of a field, or clear the range once the filter selects the same one. */
    toggleRange(name: string, range: readonly [start: JsonValue, end: JsonValue]): void {
        const isChosen = canonicalize(this.range(name) ?? null) === canonicalize(range);
        this.chooseRange(name, isChosen ? undefined : range);
    }

    /** Write the condition that a field has a value, absent where no filter compares it. */
    whereValue(name: string, value: JsonValue): JsonCondition | undefined {
        const comparison = comparisonOf(value === null, false);

        return this.#whereRule(name, comparison, value === null ? [] : [value]);
    }

    /** Write the condition that a field is in a range, absent where no filter compares it. */
    whereRange(
        name: string,
        range: readonly [start: JsonValue, end: JsonValue],
    ): JsonCondition | undefined {
        return this.#whereRule(name, BETWEEN, range);
    }

    /** Write the condition of a comparison, absent for a field without the comparison. */
    #whereRule(
        name: string,
        comparison: string,
        values: readonly JsonValue[],
    ): JsonCondition | undefined {
        const rule = this.comparisons(name).find((each) => each.name === comparison);
        const condition = rule?.write(values);

        return condition === undefined ? undefined : { [name]: condition };
    }

    /** Replace the range the filter selects of a field, none when absent. */
    chooseRange(
        name: string,
        range: readonly [start: JsonValue, end: JsonValue] | undefined,
    ): void {
        const others = this.#others(name);
        const rules: readonly ObjectFilterRule[] =
            range === undefined
                ? []
                : [
                      {
                          id: this.next(),
                          kind: "rule",
                          field: name,
                          comparison: BETWEEN,
                          values: range,
                      },
                  ];
        this.edit({ ...others, items: [...others.items, ...rules] });
    }

    /** Read the conditions beside a field's own rule, all of which apply. */
    #others(name: string): ObjectFilterSet {
        const root = this.root();

        return root.match === "AND"
            ? {
                  ...root,
                  items: root.items.filter((item) => !ObjectFilterState.#isOn(item, name)),
              }
            : { id: this.next(), kind: "set", match: "AND", items: [root] };
    }

    /** Whether a field can leave a value out, as a boolean's other value says the same. */
    isExcludable(field: string, value: JsonValue): boolean {
        const name = comparisonOf(value === null, true);
        const comparison = this.comparisons(field).find((each) => each.name === name);

        return comparison?.write(value === null ? [] : [value]) !== undefined;
    }

    /** Add a value to those the filter takes or leaves of a field, or remove it from them. */
    toggleValue(name: string, value: JsonValue, isExcluded = false): void {
        // go on with the values of the same rule
        const current = this.choice(name);
        const values = current?.isExcluded === isExcluded ? current.values : [];
        const isChosen = values.some((each) => canonicalize(each) === canonicalize(value));

        // compare with several values where the field can, and never beside none
        const comparison = isExcluded ? IS_NOT : IS;
        const isMany =
            this.comparisons(name).find((each) => each.name === comparison)?.arity === "many";
        const kept = values.filter(
            (each) => canonicalize(each) !== canonicalize(value) && each !== null && isMany,
        );

        // write them
        this.choose(name, {
            values: isChosen ? kept : value === null ? [null] : [...kept, value],
            isExcluded,
        });
    }

    /** Read the condition the conditions write. */
    where(): JsonCondition {
        return this.#value();
    }

    /** Report whether each part of a condition is beside the filter's other conditions. */
    has(where: JsonCondition): boolean {
        const root = this.root();
        const present = new Set(root.items.map((item) => this.#key(item)));

        return (
            root.match === "AND" &&
            this.#entries(where).every((each) => present.has(this.#key(each)))
        );
    }

    /** Add a condition beside the others, or remove its parts when the filter has them all. */
    toggle(where: JsonCondition): void {
        // remove its parts
        const root = this.root();
        if (this.has(where)) {
            this.edit({ ...root, items: this.#beside(where) });
            return;
        }

        // add the parts the filter lacks, a set of any conditions as one condition
        const items: readonly ObjectFilterEntry[] = root.match === "AND" ? root.items : [root];
        const present = new Set(items.map((item) => this.#key(item)));
        const added = this.#entries(where).filter((each) => !present.has(this.#key(each)));
        this.edit({ id: this.next(), kind: "set", match: "AND", items: [...items, ...added] });
    }

    /** Read the filter's condition without another's parts, as a count of the other goes by. */
    beside(where: JsonCondition): JsonCondition {
        const root = this.root();

        return (
            this.#write(root.match === "AND" ? { ...root, items: this.#beside(where) } : root) ?? {}
        );
    }

    /** List the filter's entries that are not parts of a condition. */
    #beside(where: JsonCondition): readonly ObjectFilterEntry[] {
        const parts = new Set(this.#entries(where).map((each) => this.#key(each)));

        return this.root().items.filter((item) => !parts.has(this.#key(item)));
    }

    /** Read what an entry writes as text, equal for entries that filter alike. */
    #key(entry: ObjectFilterEntry): string {
        return canonicalize(this.#write(entry) ?? null);
    }

    /** Read the condition without a field's own rule, as a facet counts its values by. */
    without(name: string): JsonCondition {
        const root = this.root();
        const others =
            root.match === "AND"
                ? {
                      ...root,
                      items: root.items.filter((item) => !ObjectFilterState.#isOn(item, name)),
                  }
                : root;

        return this.#write(others) ?? {};
    }

    /** Find a field's own rule beside the other conditions, none inside sets of any. */
    #facet(name: string): ObjectFilterRule | undefined {
        const root = this.root();

        return root.match === "AND"
            ? root.items.find((item): item is ObjectFilterRule =>
                  ObjectFilterState.#isOn(item, name),
              )
            : undefined;
    }

    /** Report whether an entry is a rule on a field. */
    static #isOn(entry: ObjectFilterEntry, name: string): boolean {
        return entry.kind === "rule" && entry.field === name;
    }

    /** Keep the conditions as edited, and give the condition they write. */
    edit(root: ObjectFilterSet): void {
        // give the condition where it changes
        const where: JsonCondition = this.#write(root) ?? {};
        const written = JSON.stringify(where);
        this.#setDraft({ root, written });
        if (written !== JSON.stringify(this.#value())) {
            this.#setValue(where);
        }
    }

    /** Write an entry as a condition, undefined for one a person has not finished. */
    #write(entry: ObjectFilterEntry): JsonCondition | undefined {
        // write a field's comparison, and what is kept as it is
        if (entry.kind === "rule") {
            const comparison = this.comparison(entry)?.write(entry.values);

            return comparison === undefined ? undefined : { [entry.field]: comparison };
        } else if (entry.kind === "other") {
            return entry.where;
        }

        // write a set's one condition alone, and several together
        const items = entry.items
            .map((item) => this.#write(item))
            .filter((item) => item !== undefined);
        const [first] = items;

        return items.length > 1 ? { [entry.match]: items } : first;
    }

    /** Read a condition as the entries it has. */
    #read(where: JsonCondition): ObjectFilterSet {
        const entries = this.#entries(where);
        const [first] = entries;

        return entries.length === 1 && first?.kind === "set"
            ? first
            : { id: this.next(), kind: "set", match: "AND", items: entries };
    }

    /** Read a condition's entries: its sets, its fields' comparisons, and what else it has. */
    #entries(where: JsonCondition): readonly ObjectFilterEntry[] {
        return Object.entries(where).flatMap(([name, entry]): ObjectFilterEntry[] => {
            // read the conditions of a set
            if ((name === "AND" || name === "OR") && Array.isArray(entry)) {
                const conditions: readonly unknown[] = entry;
                const items = conditions
                    .filter(Condition.is)
                    .flatMap((condition) => this.#member(condition));

                return [{ id: this.next(), kind: "set", match: name, items }];
            }

            // read a field's comparison, or its comparisons one by one
            return this.#comparisons(name, entry);
        });
    }

    /** Read one condition of a set, as a set of its own where it has several entries. */
    #member(where: JsonCondition): readonly ObjectFilterEntry[] {
        const items = this.#entries(where);

        return items.length > 1 ? [{ id: this.next(), kind: "set", match: "AND", items }] : items;
    }

    /** Read the comparisons of a field. */
    #comparisons(field: string, entry: JsonCondition[string]): ObjectFilterEntry[] {
        // read it whole, as what one operator writes
        const whole = this.#rule(field, entry);
        if (whole !== undefined) {
            return [whole];
        }

        // read each comparison alone, and keep it all as it is where one is not read
        const parts = Condition.is(entry)
            ? Object.entries(entry).map(([name, value]) => this.#rule(field, { [name]: value }))
            : [];
        const rules = parts.filter((rule) => rule !== undefined);

        return rules.length > 0 && rules.length === parts.length
            ? rules
            : [{ id: this.next(), kind: "other", where: { [field]: entry } }];
    }

    /** Read a comparison as a rule, undefined where no operator of its field writes it. */
    #rule(field: string, entry: JsonCondition[string]): ObjectFilterRule | undefined {
        if (isConditions(entry)) {
            return undefined;
        }
        for (const comparison of this.comparisons(field)) {
            const values = comparison.read(entry);
            if (values !== undefined) {
                return {
                    id: this.next(),
                    kind: "rule",
                    field,
                    comparison: comparison.name,
                    values,
                };
            }
        }

        return undefined;
    }

    /** Count an entry, giving its id. */
    next(): number {
        this.#last += 1;

        return this.#last;
    }
}

/** Report whether an entry of a condition is a list of conditions. */
function isConditions(entry: JsonCondition[string]): entry is readonly JsonCondition[] {
    return Array.isArray(entry) && entry.some((each) => typeof each === "object");
}

/** Append an entry to a set. */
function append(set: ObjectFilterSet, id: number, entry: ObjectFilterEntry): ObjectFilterSet {
    return set.id === id
        ? { ...set, items: [...set.items, entry] }
        : {
              ...set,
              items: set.items.map((item) =>
                  item.kind === "set" ? append(item, id, entry) : item,
              ),
          };
}

/** Replace an entry by another with its id. */
function replace(set: ObjectFilterSet, entry: ObjectFilterEntry): ObjectFilterSet {
    if (set.id === entry.id && entry.kind === "set") {
        return entry;
    }

    return {
        ...set,
        items: set.items.map((item) =>
            item.id === entry.id ? entry : item.kind === "set" ? replace(item, entry) : item,
        ),
    };
}

/** Drop an entry. */
function drop(set: ObjectFilterSet, id: number): ObjectFilterSet {
    return {
        ...set,
        items: set.items
            .filter((item) => item.id !== id)
            .map((item) => (item.kind === "set" ? drop(item, id) : item)),
    };
}

/** List the fields a condition compares. */
function fieldsOf(where: JsonCondition): string[] {
    return Object.entries(where).flatMap(([name, entry]) => {
        // look inside what combines conditions
        if (!COMBINING.has(name)) {
            return [name];
        }
        const conditions: readonly unknown[] = Array.isArray(entry) ? entry : [entry];

        return conditions.filter(Condition.is).flatMap((condition) => fieldsOf(condition));
    });
}

/** Report whether a row meets a condition, as the engine's queries decide it. */
export function matchesFilter(
    where: JsonCondition,
    row: Readonly<Record<string, JsonValue | undefined>>,
    moment: { readonly now: number; readonly timeZone: string },
): boolean {
    // decide it by the fields the row and the condition have
    const fields = new Set([...Object.keys(row), ...fieldsOf(where)]);
    const predicate = Condition.resolve(
        Condition.bind(where, (name) => Moment.read(moment, name)),
        fields,
    );
    const columns = Object.fromEntries([...fields].map((name) => [name, row[name] ?? null]));

    return Predicate.matches(Predicate.compile(predicate), columns);
}

/** The filter of the nearest root, null outside one. */
export const ObjectFilterContext = createContext<ObjectFilterState | null>(null);

/** Read the filter of the nearest root, refusing a part outside one. */
export function useObjectFilter(): ObjectFilterState {
    const state = useContext(ObjectFilterContext);
    if (state === null) {
        throw new TypeError("a part of a filter needs a filter around it");
    }

    return state;
}
