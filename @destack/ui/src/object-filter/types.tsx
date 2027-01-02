import { installation } from "@destack/installation/object";
import { t } from "@destack/locale";
import { isSameList, type JsonValue } from "@destack/schema";
import { ObjectReference, ObjectTypeReference } from "@destack/sync";
import {
    createMemo,
    type JSX,
    useAppearance,
    useLocale,
    useObjectTypes,
    useView,
} from "@destack/view";
import { useInstallations } from "../installation/index.ts";

/** Read the object types of a condition, absent for other values. */
export function typesOf(values: readonly JsonValue[]): readonly ObjectTypeReference[] | undefined {
    const types = values.flatMap((value) =>
        ObjectReference.safeParse(value).success
            ? []
            : (ObjectTypeReference.safeParse(value).data ?? []),
    );

    return types.length > 0 && types.length === values.length ? types : undefined;
}

/** Write a few object types of one app by their titles, and others by their apps. */
export function ObjectFilterTypeWords(properties: {
    /** The types. */
    readonly types: readonly ObjectTypeReference[];
    /** The most types written by their titles. */
    readonly most: number;
}): JSX.Element {
    // find the apps of the types
    const locale = useLocale();
    const installations = useInstallations();
    const appearance = useAppearance(installation);
    const packages = createMemo(
        () => [...new Set(properties.types.map(({ packageId }) => packageId))],
        { equals: isSameList },
    );
    const isShort = () => packages().length === 1 && properties.types.length <= properties.most;

    // find the titles of a few types
    const view = useView();
    const found = useObjectTypes(
        () => (isShort() ? properties.types : []),
        () => view().space,
    );
    const words = () =>
        isShort()
            ? found().map(({ declared }) =>
                  locale().capitalize(locale().render(declared.title, { count: 2 })),
              )
            : [
                  ...new Set(
                      packages().map((id) => {
                          const row = installations().get(id);

                          return row === undefined
                              ? locale().render(t.context("label")`Space`)
                              : appearance(row).title;
                      }),
                  ),
              ];

    return <>{locale().list(words(), { type: "disjunction" })}</>;
}
