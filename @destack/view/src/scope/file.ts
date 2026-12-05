import { type ObjectType, PackageMount } from "@destack/object";
import type { ObjectReference } from "@destack/sync";
import { ObjectFileClient } from "@destack/object/client";
import { ScopePath } from "../declare/context.ts";
import { useEnvironment, useView } from "../page/context.ts";
import { useOrigin } from "../page/view.ts";
import { type ScopeOptions, scopeOf } from "./query.ts";
import { type Accessor, createMemo } from "../solid/reactive.ts";

/** Open the files of a type's objects in the view's scope that keeps them, as the page. */
export function useFiles(type: ObjectType, options: ScopeOptions = {}): Accessor<ObjectFileClient> {
    // read the view once mounted, and the stores below the page's origin
    const view = useView();
    const clientAt = useClientAt();

    return createMemo(() => clientAt(scopeOf(view(), type, options), type.package.id));
}

/** Address objects' files in the stores keeping them, as the page reads them. */
export function useFileAddress(): (object: ObjectReference, field: string) => string {
    // read the stores below the page's origin
    const clientAt = useClientAt();

    return (object, field) => clientAt(object.scope, object.packageId).address(object, field);
}

/** Open the files of a package's store in a scope below the page's origin. */
function useClientAt(): (scope: string, packageId: string) => ObjectFileClient {
    // read the page's origin and environment once mounted
    const origin = useOrigin();
    const environment = useEnvironment();

    return (scope, packageId) => {
        // address the package in the scope
        const path = `${ScopePath.of(scope)}${PackageMount.path(packageId)}`;

        return new ObjectFileClient({ ...origin(path), environment });
    };
}
