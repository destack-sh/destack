import type { Duration } from "@destack/schema";
import { callableTrait, type TraitBehavior, type TraitPermission } from "./trait.ts";
import { presentable } from "./presentable.ts";
import { searchable } from "./searchable.ts";
import { tracked } from "./tracked.ts";
import { trashable } from "./trashable.ts";

/** How long deleted authored objects stay restorable, as in common document trash. */
const TRASH_WINDOW: Duration = { days: 30 };

/** Objects people author. */
const authoredTrait: TraitBehavior<TraitPermission> = {
    key: "authored",
    storages: ["durable"],
    options: (definition) => definition.authored,
    columns: () => ({}),
    constraints: () => [],
    methods: () => ({}),
};

/** Declare objects people author. */
const declareAuthored = callableTrait("authored", authoredTrait);

/** Make objects people author: tracked, trashable, presentable and searchable. */
export const authored = Object.assign(
    <const Permission extends string>(options: TraitPermission<Permission>) => ({
        ...declareAuthored(options),
        requires: [
            tracked<{ readonly by: Permission }>({ by: options.by }),
            trashable<{ readonly within: Duration; readonly by: Permission }>({
                within: TRASH_WINDOW,
                by: options.by,
            }),
            presentable(),
            searchable({}),
        ],
    }),
    authoredTrait,
);
