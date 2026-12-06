import type { Table } from "@destack/db";
import { permission } from "@destack/access";
import type { Method } from "../method/method.ts";
import { method } from "../method/builder.ts";
import { derivePermissions, type TraitBehavior } from "./trait.ts";

/** The get and list methods a type derives, those it declares itself left out. */
export type ReadableMethodMap<Methods, Defined extends Table> = ("get" extends keyof Methods
    ? {}
    : {
          readonly get: Method<{ kind: "get"; permission: "read"; mutates: false; table: Defined }>;
      }) &
    ("list" extends keyof Methods
        ? {}
        : {
              readonly list: Method<{
                  kind: "list";
                  permission: "list";
                  mutates: false;
                  table: Defined;
              }>;
          });

/** Every object type, readable one by one by its read permission and in lists by its list one. */
export const readable: TraitBehavior<{}> = {
    options: () => ({}),
    columns: () => ({}),
    constraints: () => [],
    policy: (_options, _object, permissions) => ({
        // derive read from roles, and list from read
        permissions: {
            ...derivePermissions(permissions, ["read"]).permissions,
            ...(permissions.includes("list") ? {} : { list: permission("read") }),
        },
    }),
    methods: (_options, declared) => ({
        ...(Object.hasOwn(declared, "get") ? {} : { get: method.get("read") }),
        ...(Object.hasOwn(declared, "list") ? {} : { list: method.list() }),
    }),
};
