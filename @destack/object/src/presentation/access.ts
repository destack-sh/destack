import { GrantPermission, PRESENT, WILDCARD } from "@destack/access";
import { CatalogIconName } from "@destack/icon";
import { argument, type Localization, Message, t } from "@destack/locale";
import { canonicalize, schema } from "@destack/schema";
import type { ObjectTypeReference } from "@destack/sync";
import type { ObjectType } from "../object/object.ts";
import { AccessLevel } from "./level.ts";

/** What each action lets somebody do, as the end of "Can view and create". */
const ACTIONS: Readonly<Record<string, Message>> = {
    read: t.context("option")`view`,
    comment: t.context("option")`comment`,
    create: t.context("option")`create`,
    write: t.context("option")`edit`,
    delete: t.context("option")`delete`,
    share: t.context("option")`share`,
    manage: t.context("option")`manage`,
    use: t.context("option")`use`,
    connect: t.context("option")`connect`,
    run: t.context("option")`run`,
    open: t.context("option")`open`,
    apply: t.context("option")`update`,
    publish: t.context("option")`publish`,
    record: t.context("option")`record`,
    place: t.context("option")`place`,
    wake: t.context("option")`leave on`,
    receive: t.context("option")`receive`,
    members: t.context("option")`see members`,
    administer: t.context("option")`administer`,
    impersonate: t.context("option")`act as others`,
    delegate: t.context("option")`delegate`,
    issue: t.context("option")`issue tokens`,
    rotate: t.context("option")`replace keys`,
    reveal: t.context("option")`reveal`,
    export: t.context("option")`export`,
    restore: t.context("option")`restore`,
    purge: t.context("option")`delete for good`,
};

/** What each action does with some things, as the end of "Update wants to view events". */
const PHRASES: Readonly<Record<string, Message>> = {
    [WILDCARD]: t.context("option")`manage ${argument("things")}`,
    read: t.context("option")`view ${argument("things")}`,
    comment: t.context("option")`comment on ${argument("things")}`,
    create: t.context("option")`create ${argument("things")}`,
    write: t.context("option")`edit ${argument("things")}`,
    delete: t.context("option")`delete ${argument("things")}`,
    share: t.context("option")`share ${argument("things")}`,
    manage: t.context("option")`manage ${argument("things")}`,
    use: t.context("option")`use ${argument("things")}`,
    connect: t.context("option")`connect to ${argument("things")}`,
    run: t.context("option")`run ${argument("things")}`,
    open: t.context("option")`open ${argument("things")}`,
    apply: t.context("option")`update ${argument("things")}`,
    publish: t.context("option")`publish ${argument("things")}`,
    record: t.context("option")`record ${argument("things")}`,
    place: t.context("option")`place ${argument("things")}`,
    wake: t.context("option")`leave ${argument("things")} on`,
    receive: t.context("option")`receive ${argument("things")}`,
    members: t.context("option")`see the members of ${argument("things")}`,
    administer: t.context("option")`administer ${argument("things")}`,
    impersonate: t.context("option")`act as ${argument("things")}`,
    delegate: t.context("option")`delegate ${argument("things")}`,
    issue: t.context("option")`issue tokens for ${argument("things")}`,
    rotate: t.context("option")`replace the keys of ${argument("things")}`,
    reveal: t.context("option")`reveal ${argument("things")}`,
    export: t.context("option")`export ${argument("things")}`,
    restore: t.context("option")`restore ${argument("things")}`,
    purge: t.context("option")`delete ${argument("things")} for good`,
};

/** A title in the reader's words, or a plain name without any. */
const Title = schema.union([Message, schema.string()]);

/** The schema of what somebody may do with one kind of thing. */
const accessPresentation = schema.object({
    /** The things, such as events, a camera or an address. */
    title: Title,
    /** Their icon, absent for one of a package's own. */
    icon: CatalogIconName.exactOptional(),
    /** The permissions on them by name, such as read, empty where the title says it all. */
    actions: schema.array(schema.string()),
    /** The actions that wait for an approval each time. */
    asks: schema.array(schema.string()),
    /** Where or when it applies, such as in the whole account. */
    limits: schema.array(Message),
    /** When it ends, in UTC epoch milliseconds, absent while it lasts until revoked. */
    until: schema.number().exactOptional(),
});
/** What somebody may do with one kind of thing, as the person who allows it reads it. */
export type AccessPresentation = schema.Infer<typeof accessPresentation>;

/** What somebody may do with one kind of thing, as the person who allows it reads it. */
export const AccessPresentation = Object.assign(accessPresentation, {
    /** Describe a granted permission by its type, one of an unknown type by its name. */
    of(
        entry: Omit<GrantPermission, "scope">,
        find: (reference: ObjectTypeReference) => ObjectType | undefined,
    ): AccessPresentation {
        // limit it to one object, one method and its condition
        const { permission, objectId, method, where, mode, until } = entry;
        const limits = [
            ...(objectId === undefined ? [] : [t.context("label")`One item`]),
            ...(method === undefined ? [] : [t`Through ${method}`]),
            ...(where === undefined ? [] : [t.context("label")`Only some items`]),
        ];

        // describe what it gives, and what of it asks first
        const given = describe(permission, find);

        return {
            ...given,
            asks: mode === "approval" ? given.actions : [],
            limits: [...given.limits, ...limits],
            ...(until === undefined ? {} : { until }),
        };
    },

    /** Merge the access to the same things, in order. */
    merge(access: readonly AccessPresentation[]): AccessPresentation[] {
        // group by all but the actions
        const groups = Map.groupBy(access, ({ actions: _, asks: _asks, ...things }) =>
            canonicalize(things),
        );

        return [...groups.values()].flatMap((group) =>
            group.slice(0, 1).map((first) => {
                // an action asks first unless another permission gives it at once
                const atOnce = new Set(
                    group.flatMap(({ actions, asks }) =>
                        actions.filter((action) => !asks.includes(action)),
                    ),
                );
                const actions = [...new Set(group.flatMap((each) => each.actions))];

                return { ...first, actions, asks: actions.filter((each) => !atOnce.has(each)) };
            }),
        );
    },

    /** Write the things, such as "Contacts". */
    things({ title }: AccessPresentation, locale: Localization): string {
        return locale.capitalize(typeof title === "string" ? title : locale.render(title));
    },

    /** Write the level the actions give, else the actions themselves, empty without any. */
    actions({ actions }: AccessPresentation, locale: Localization): string {
        // write a level
        const level = AccessLevel.of(actions);
        if (actions.length === 0) {
            return "";
        } else if (level !== undefined) {
            return locale.render(AccessLevel.titles[level]);
        }

        // write each action
        const names = actions.map((name) => {
            const known = ACTIONS[name];

            return known === undefined ? name.replaceAll("-", " ") : locale.render(known);
        });

        return locale.render(t`Can ${argument("actions")}`, { actions: locale.list(names) });
    },

    /** List what the actions do with the things, such as "view contacts". */
    phrases({ title, actions }: AccessPresentation): Message[] {
        // use the things of access without actions
        const values = { things: title };
        if (actions.length === 0) {
            return [{ ...t.context("option")`use ${argument("things")}`, values }];
        }

        // write a level by the action it adds, else each action
        const level = AccessLevel.of(actions);
        const names = level === undefined ? actions : AccessLevel.permissions[level].slice(-1);

        return names.map((name) => {
            const known = PHRASES[name];

            return known === undefined
                ? {
                      ...t.context("option")`use ${argument("things")} (${argument("action")})`,
                      values: { ...values, action: name.replaceAll("-", " ") },
                  }
                : { ...known, values };
        });
    },

    /** Write what asks first, the limits and the end. */
    notes({ actions, asks, limits, until }: AccessPresentation, locale: Localization): string[] {
        // write what asks first
        const asking =
            asks.length === 0
                ? []
                : [
                      actions.length === asks.length
                          ? t.context("label")`Asks first`
                          : t.context("label")`Asks before it changes`,
                  ];

        // write when it ends
        const end =
            until === undefined
                ? []
                : [
                      locale.render(t`Until ${argument("time")}`, {
                          time: locale.date(until, { dateStyle: "medium", timeStyle: "short" }),
                      }),
                  ];

        return [...[...asking, ...limits].map((each) => locale.render(each)), ...end];
    },

    /** Write the access in a line, such as "Contacts: Can edit (Asks before it changes)". */
    write(access: AccessPresentation, locale: Localization): string {
        // write the whole access by its level alone, unless something narrows it
        const actions = AccessPresentation.actions(access, locale);
        const notes = AccessPresentation.notes(access, locale);
        if (access.actions.includes(WILDCARD) && notes.length === 0) {
            return actions;
        }

        // write the things with what somebody may do
        const things = AccessPresentation.things(access, locale);
        const line =
            actions === ""
                ? things
                : locale.render(t`${argument("things")}: ${argument("access")}`, {
                      things,
                      access: actions,
                  });

        return notes.length === 0 ? line : `${line} (${notes.join(", ")})`;
    },
});

/** What a plan deletes for good, as an approver reads it. */
export const Deletion = schema.object({
    /** The things that lose it, such as mailboxes. */
    title: Title,
    /** Their icon, absent for one of a package's own. */
    icon: CatalogIconName.exactOptional(),
    /** The field they lose, absent where the things themselves go. */
    field: Title.exactOptional(),
    /** Whether only values that no longer fit go. */
    isPartial: schema.boolean(),
});
/** What a plan deletes for good, as an approver reads it. */
export type Deletion = schema.Infer<typeof Deletion>;

/** Describe the things a permission is on and what it lets somebody do with them. */
function describe(
    permission: GrantPermission["permission"],
    find: (reference: ObjectTypeReference) => ObjectType | undefined,
): Pick<AccessPresentation, "title" | "icon" | "actions" | "limits"> {
    // describe a wildcard
    if (permission === WILDCARD) {
        return {
            title: t.context("label")`everything you have access to`,
            icon: "layers",
            actions: [WILDCARD],
            limits: [],
        };
    }
    // describe PRESENT
    else if (permission === PRESENT) {
        return {
            title: t.context("label")`titles of everything you have access to`,
            icon: "layers",
            actions: ["read"],
            limits: [],
        };
    }
    // describe everything of a package
    else if (!("type" in permission)) {
        return {
            title: t.context("label")`everything in this app`,
            icon: "layers",
            actions: [WILDCARD],
            limits: [],
        };
    }

    // describe an unknown type by the permission's name
    const { packageId, type: name } = permission;
    const type = find({ packageId, type: name });
    if (type === undefined) {
        return { title: GrantPermission.name(permission), actions: [], limits: [] };
    }

    // describe a type's permission with what it covers
    const covered = type.declared.descriptions?.[permission.name];
    const { title: things, ...icon } = thingsOf(type);
    const title =
        covered === undefined
            ? things
            : {
                  ...t.context("label")`${argument("things")}, including ${argument("covered")}`,
                  values: { things, covered },
              };

    return { title, ...icon, actions: [permission.name], limits: [] };
}

/** Title the objects of a type, with its icon. */
export function thingsOf(type: ObjectType): Pick<AccessPresentation, "title" | "icon"> {
    const icon = CatalogIconName.safeParse(type.declared.icon).data;

    return {
        title: { ...type.title, values: { count: 2 } },
        ...(icon === undefined ? {} : { icon }),
    };
}
