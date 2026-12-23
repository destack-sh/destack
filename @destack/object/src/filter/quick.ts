import type { JsonCondition } from "@destack/db";
import { type Message, t } from "@destack/locale";
import type { IconName } from "@destack/icon";
import type { ObjectType } from "../object/object.ts";
import { ObjectAppearance } from "../presentation/appearance.ts";
import { Comparison } from "./comparison.ts";

/** A filter a list offers in one click, derived from what its type declares. */
export class QuickFilter {
    /** The name, unique in its type. */
    readonly name: string;
    /** What it is called. */
    readonly title: Message;
    /** The icon beside its title. */
    readonly icon: IconName;
    /** The condition it filters by. */
    readonly where: JsonCondition;

    /** Create a quick filter. */
    constructor(name: string, title: Message, icon: IconName, where: JsonCondition) {
        // take what a list shows and filters by
        this.name = name;
        this.title = title;
        this.icon = icon;
        this.where = where;
    }

    /** List a type's quick filters: what is overdue, who is missing, and what changed. */
    static of(object: ObjectType): QuickFilter[] {
        // read the fields people inspect
        const properties = object.properties.flatMap((name) => {
            const field = object.fields[name];

            return field === undefined ? [] : [{ name, field }];
        });

        // find the dates and times that show as a danger, such as a due date in the past
        const overdue = properties.flatMap(({ name, field }) => {
            const danger = ObjectAppearance.tones(object, name)?.danger;

            return danger === undefined || (field.type !== "date" && field.type !== "time")
                ? []
                : [
                      new QuickFilter(
                          `${name}-overdue`,
                          t.context("option")`Overdue`,
                          "clock-alert",
                          danger,
                      ),
                  ];
        });

        // find the unfinished objects without a person, titled as the field titles none
        const unfinished = Object.fromEntries(object.unfinished(undefined).flatMap(Object.entries));
        const missing = properties.flatMap(({ name, field }) =>
            field.none === undefined || field.valueType.kind !== "person"
                ? []
                : [
                      new QuickFilter(`${name}-missing`, field.none, "circle-user-dashed", {
                          [name]: { isNull: true },
                          ...unfinished,
                      }),
                  ],
        );

        // find the objects changed this week
        const [within] = Comparison.of({ kind: "time", unit: "millisecond", precision: "minute" });
        const week = within?.write(["this-week"]);
        const changed =
            week === undefined
                ? []
                : [
                      new QuickFilter(
                          "changed",
                          t.context("option")`Changed this week`,
                          "history",
                          {
                              updatedAt: week,
                          },
                      ),
                  ];

        return [...overdue, ...missing, ...changed];
    }
}
