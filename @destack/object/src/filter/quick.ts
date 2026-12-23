import type { JsonCondition } from "@destack/db";
import type { Message } from "@destack/locale";
import type { IconName } from "@destack/icon";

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
}
