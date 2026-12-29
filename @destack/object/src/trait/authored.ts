import { type Duration, Retention } from "@destack/schema";
import { callableTrait, type TraitBehavior, type TraitPermission } from "./trait.ts";
import { presentable } from "./presentable.ts";
import { searchable } from "./searchable.ts";
import { tracked } from "./tracked.ts";
import { trashable } from "./trashable.ts";

/** The options of objects people author. */
export interface AuthoredDefinition<
    Permission extends string = string,
> extends TraitPermission<Permission> {}

/** Objects people author. */
const authoredTrait: TraitBehavior<AuthoredDefinition> = {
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
    <const Permission extends string>(options: AuthoredDefinition<Permission>) => ({
        ...declareAuthored(options),
        requires: [
            tracked<{ readonly by: Permission }>({ by: options.by }),
            trashable<{ readonly within: Duration; readonly by: Permission }>({
                within: Retention.month,
                by: options.by,
            }),
            presentable(),
            searchable({}),
        ],
    }),
    authoredTrait,
);
