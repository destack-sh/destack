import { t } from "@destack/locale";
import { definePackage } from "./declare/package.ts";
import {
    grant,
    accessRequest,
    grantRequest,
    invitation,
    proof,
    relationship,
    role,
    rolePermission,
} from "./access/index.ts";
import { call } from "./audit/call.ts";
import { branch, branchChange, branchEntry } from "./branch/object.ts";
import { approval } from "./approval/index.ts";
import { ObjectError } from "./error/error.ts";
import { textChunkTable, textNodeTable } from "./text/table.ts";
import { searchDocumentTable } from "./search/table.ts";
import { counter } from "./trait/numbered.ts";
import { formerKey } from "./object/former.ts";
import { mergeChange } from "./trait/mergeable.ts";
import { revision } from "./history/revision.ts";
import { layout } from "./presentation/object/layout.ts";
import { screen } from "./presentation/object/screen.ts";
import { textChunk, textNode } from "./text/object.ts";
import { link } from "./link/link.ts";
import { tag } from "./tag/tag.ts";
import { tagging } from "./tag/tagging.ts";
import { template } from "./template/template.ts";
import { property } from "./property/property.ts";
import { draft } from "./draft/draft.ts";
import { receipt } from "./receipt/receipt.ts";
import { cover } from "./cover/cover.ts";
import { comment } from "./comment/comment.ts";
import { reaction } from "./reaction/reaction.ts";
import { favorite } from "./favorite/favorite.ts";
import { file } from "./file/object.ts";
import { review } from "./review/review.ts";
import { presence } from "./presence/presence.ts";
import { availability } from "./presence/availability.ts";

/** The handle a space and a machine serve their call log and access objects through. */
export default definePackage({
    title: t.context("title")`Objects`,
    description: t`Declare object types with access, methods and sync, and call them from anywhere.`,
    icon: "shapes",
    color: "purple",
    objects: [
        call,
        role,
        rolePermission,
        relationship,
        invitation,
        grant,
        proof,
        branch,
        branchEntry,
        branchChange,
        approval,
        accessRequest,
        grantRequest,
        revision,
        layout,
        screen,
        tag,
        tagging,
        template,
        property,
        draft,
        receipt,
        cover,
        comment,
        reaction,
        favorite,
        file,
        review,
        presence,
        availability,
        link,
        textChunk,
        textNode,
    ],
    // keep the text, search index, number counters and former keys of every package's objects in each space
    tables: [textChunkTable, textNodeTable, searchDocumentTable, counter, formerKey, mergeChange],
    errors: ObjectError,
});
