import { graph } from "@destack/package";
import { ViewRender } from "@destack/package/manifest";
import { schema } from "@destack/schema";
import type { View, ViewDeclaration } from "../declare/view.ts";

/** Describe a view: its name, routes, panels, actions, types, roles, packages, keys and render. */
export function describeView(view: View): ViewDeclaration {
    return {
        name: view.name,
        title: view.title,
        routes: view.routes.map((route) => route.describe()),
        panels: view.panels.map(({ name, title, region }) => ({ name, title, region })),
        actions: view
            .offered()
            .filter((action) => action.isStandalone())
            .map((action) => action.describe()),
        opens: view.objects.map((object) => ({ packageId: object.package.id, type: object.name })),
        categories: [...view.categories],
        audience: view.audience,
        packages: view.packages.map((handle) => handle.id),
        keys: view.keys,
        render: renderedOf(view),
    };
}

/** Describe how a view renders, with a static view's origin. */
function renderedOf(view: View): schema.Infer<typeof ViewRender.declaration> {
    // describe a client or server view by its mode
    const { render } = view;
    if (render.mode !== "static") {
        return { mode: render.mode };
    }

    // describe a static view by its origin
    return { mode: "static", origin: render.origin };
}

/** Relate a view to each object type its routes show. */
export function viewSymbols(view: View): graph.MemberSymbol[] {
    return schema.array(graph.MemberSymbol).parse([
        {
            relationships: view.routes
                .flatMap((route) => Object.values(route.describe().objects))
                .map((object) => ({
                    kind: "opens",
                    symbol: { packageId: object.packageId, kind: "object", name: object.type },
                })),
        },
    ]);
}
