import { ObjectRow, type ObjectType, RelationGraph } from "@destack/object";
import { type ObjectStoreDescription, Subscription } from "@destack/object/client";
import { type JsonObject, schema } from "@destack/schema";
import { useMount, type ViewMount } from "../page/context.ts";
import { type Accessor, createStream, onCleanup } from "../solid/reactive.ts";
import { useObjectStoreDescription } from "./description.ts";
import type { LookupObject } from "./lookup.ts";
import { openTypes } from "./replica.ts";

/** The rows a relation reads with an object. */
const Rows = schema.array(schema.jsonObject());

/** Follow the first objects in one: those its progress counts, else those nested in it. */
export function useObjectContents(
    object: Accessor<LookupObject>,
    limit: number,
): Accessor<readonly LookupObject[]> {
    // read the types its package defines, its contents' among them
    const mount = useMount();
    const description = useObjectStoreDescription();

    return createStream(() => {
        // stop following once the object changes or the component goes
        const stop = new AbortController();
        onCleanup(() => stop.abort());

        return follow(object(), limit, mount(), description(), stop.signal);
    });
}

/** Yield no objects at first, then the contents of an object after each change. */
async function* follow(
    { type, row }: LookupObject,
    limit: number,
    mount: ViewMount,
    { packages }: ObjectStoreDescription,
    signal: AbortSignal,
): AsyncGenerator<readonly LookupObject[]> {
    // start without any
    yield [];

    // declare them where the view's replica lacks them
    const references = packages
        .flatMap((each) => each.types)
        .filter((each) => each.packageId === type.package.id);
    const replica = await openTypes(mount, row.scope, references, signal);
    const container = replica.$type(type.typeReference);
    const types = replica.$objects.value.filter((each) => each.package.id === type.package.id);
    const relation = countedOf(type);
    const nested = nestedOf(container, types);

    // follow those its progress counts, read with it
    if (relation !== undefined) {
        const live = replica
            .$collection(container)
            .findMany({ where: { id: row.id }, with: { [relation]: { limit } }, limit: 1 })
            .subscribe();
        const contained = new RelationGraph(types).related(container, relation).object;
        yield* contents(live, contained, signal, ([first]) => first?.[relation] ?? []);
    }
    // follow those nested in it
    else if (nested !== undefined) {
        const live = replica
            .$collection(nested)
            .findMany({ where: { parent: { id: row.id } }, limit })
            .subscribe();
        yield* contents(live, nested, signal, (rows) => rows);
    }
}

/** Yield the objects of a type each read of some rows has, then close it. */
async function* contents(
    live: Subscription<readonly JsonObject[]>,
    type: ObjectType,
    signal: AbortSignal,
    select: (rows: readonly JsonObject[]) => unknown,
): AsyncGenerator<readonly LookupObject[]> {
    try {
        for await (const { value } of Subscription.watch(live, signal)) {
            yield Rows.parse(select(value)).map((each) => ({ type, row: ObjectRow.of(each) }));
        }
    } finally {
        await live.close();
    }
}

/** Read the relation to the objects a type's progress counts, absent for one counting none. */
function countedOf(type: ObjectType): string | undefined {
    const { progress } = type.presentation;
    const counted = progress === undefined ? undefined : type.rollups[progress.total];

    return counted?.kind === "rollup" ? counted.via : undefined;
}

/** Find the type nested in one among those of its package: the type itself, else the only one. */
function nestedOf(type: ObjectType, types: readonly ObjectType[]): ObjectType | undefined {
    const nested = types.filter(
        ({ parent }) => parent !== undefined && parent.object !== "any" && parent.object.same(type),
    );

    return nested.find((each) => each.same(type)) ?? (nested.length === 1 ? nested[0] : undefined);
}
