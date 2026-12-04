import { type ObjectType, PackageMount } from "@destack/object";
import { ObjectFileClient } from "@destack/object/client";
import { ScopePath } from "../declare/context.ts";
import { useEnvironment, useView } from "../page/context.ts";
import { useOrigin } from "../page/view.ts";
import { type ScopeOptions, scopeOf } from "./query.ts";
import { type Accessor, createMemo } from "../solid/reactive.ts";

/** Open the files of a type's objects in the view's scope that keeps them, as the page. */
export function useFiles(type: ObjectType, options: ScopeOptions = {}): Accessor<ObjectFileClient> {
    // read the view and its origin once mounted
    const view = useView();
    const origin = useOrigin();
    const environment = useEnvironment();

    return createMemo(() => {
        // address the type's package in its scope below the page's origin
        const scope = scopeOf(view(), type, options);
        const path = `${ScopePath.of(scope)}${PackageMount.path(type.package.id)}`;

        return new ObjectFileClient({ ...origin(path), environment });
    });
}
