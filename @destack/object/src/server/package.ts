import { AccessContext, Caller, PermissionReference } from "@destack/access";
import { Now } from "@destack/db";
import { present } from "@destack/schema";
import accessRequestHandler from "../access/ask.handler.ts";
import { accessRequest, REQUEST_ROLES } from "../access/ask.ts";
import { relationship } from "../access/relationship.ts";
import grantRequestHandler from "../access/request.handler.ts";
import { GRANT_REQUEST, GrantRequest, type grantRequest } from "../access/request.ts";
import approvalHandler from "../approval/approval.handler.ts";
import { approval } from "../approval/approval.ts";
import branchHandler from "../branch/object.handler.ts";
import commentHandler from "../comment/comment.handler.ts";
import favoriteHandler from "../favorite/favorite.handler.ts";
import type { ObjectServer } from "../object/object.ts";
import objectPackage from "../package.ts";
import availabilityHandler from "../presence/availability.handler.ts";
import presenceHandler from "../presence/presence.handler.ts";
import layoutHandler from "../presentation/object/layout.handler.ts";
import propertyHandler from "../property/property.handler.ts";
import tagHandler from "../tag/tag.handler.ts";
import taggingHandler from "../tag/tagging.handler.ts";
import templateHandler from "../template/template.handler.ts";
import type { template } from "../template/template.ts";
import { defineServer, type PackageServer, type ServerDefinition } from "./implementation.ts";

/** Settle each open access request once its person has what they ask for. */
const accessRequestServer: ObjectServer<typeof accessRequest> = {
    controllers: [
        {
            name: "settle",
            when: { state: "open" },
            // settle again as the object is shared
            reads: [
                { table: relationship.table, fields: ["roleId"], on: { objectId: "objectId" } },
            ],
            reconcile: async ({ rows, now, store: { authorizer }, database, mutate }) => {
                const snapshot = database.snapshot();
                for (const row of rows) {
                    // check whether the person has what they ask for by now
                    const { name } = present(
                        REQUEST_ROLES.find((each) => each.role.id === row.role.id),
                        `the permission of role '${row.role.id}'`,
                    );
                    const { packageId, type } = row.object;
                    const target = { ...row.object, scope: row.scope };
                    const access = await authorizer.resolve(
                        snapshot,
                        authorizer.chain.governingScope(target),
                        AccessContext.of(Caller.of(row.requester), now),
                    );
                    const { isAllowed } = await authorizer.check(
                        snapshot,
                        PermissionReference.parse({ packageId, type, name }),
                        target,
                        access,
                    );

                    // settle the request
                    if (isAllowed) {
                        await mutate([accessRequest.call("settle", accessRequest.target(row))]);
                    }
                }
            },
        },
    ],
};

/** Decide each open or rejected grant request as its approvals change. */
const grantRequestServer: ObjectServer<typeof grantRequest> = {
    controllers: [
        {
            name: "decide",
            when: { state: { in: ["open", "rejected"] } },
            // decide again as an approval changes
            reads: [
                {
                    table: approval.table,
                    where: {
                        parentPackageId: import.meta.destack.package.id,
                        parentType: GRANT_REQUEST,
                    },
                    fields: ["state"],
                    on: { id: "parentId" },
                },
            ],
            reconcile: async (reconciliation) => {
                for (const row of reconciliation.rows) {
                    await new GrantRequest(row).decide(reconciliation);
                }
            },
        },
    ],
};

/** Use each due template, as its timing gives. */
const templateServer: ObjectServer<typeof template> = {
    controllers: [
        { name: "use", when: { nextAt: { lte: new Now() } }, by: ["scope"], call: "use" },
    ],
};

/** Serve object's package with its handlers: access, comments, tags, layouts and the call log. */
export function serveObject(
    definition: Omit<ServerDefinition<typeof objectPackage>, "handlers"> = {},
): PackageServer {
    return defineServer(objectPackage, {
        ...definition,
        handlers: [
            accessRequestHandler,
            grantRequestHandler,
            approvalHandler,
            branchHandler,
            commentHandler,
            favoriteHandler,
            availabilityHandler,
            presenceHandler,
            layoutHandler,
            propertyHandler,
            tagHandler,
            taggingHandler,
            templateHandler,
        ],
        objects: {
            accessRequest: accessRequestServer,
            grantRequest: grantRequestServer,
            template: templateServer,
            ...definition.objects,
        },
    });
}

/** Object's package, served as every scope does. */
export default serveObject();
