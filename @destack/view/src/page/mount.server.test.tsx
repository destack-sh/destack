import { IconLibrary, IconSprite } from "@destack/icon";
import { testHost } from "@destack/test/host";
import { BrowserEnvironment } from "@destack/environment/browser";
import { t } from "@destack/locale";
import { defineObject, definePackage, field } from "@destack/object";
import { testIdentity } from "@destack/object/test";
import { none } from "@destack/access";
import { Scope } from "@destack/sync";
import { expect, test } from "@destack/test";
import { createComponent } from "solid-js";
import { renderToString } from "@solidjs/web";
import { Loading } from "../solid/loading.ts";
import { useActionContext, useAppearance, useClient, useQuery } from "../scope/query.ts";
import { useDraft } from "../scope/draft.ts";
import { useSetting } from "../scope/scope.ts";
import { useSearch } from "../scope/search.ts";
import { useSync } from "../scope/sync.ts";
import { objectViews } from "../setting/view.ts";
import { useConnect, useOrigin, usePackage } from "./view.ts";
import { ActionRegistry } from "./action.ts";
import { useView } from "./context.ts";
import { PageRoot } from "./root.ts";
import { IconSpriteStream } from "../page/sprite.ts";

/** A note a view lists. */
const note = defineObject({
    name: "note",
    plural: "notes",
    title: t`Notes`,
    scope: Scope.universe.id,
    fields: { title: field.string() },
    access: { permissions: { read: none() } },
});

/** A package of notes a view calls. */
const notebook = definePackage({ ...testIdentity, objects: [note] });

test("prerender loading fallbacks", () => {
    // render a list of notes and the page's space before a mount, each under its own loading boundary
    const html = renderToString(() =>
        createComponent(PageRoot, {
            environment: BrowserEnvironment.server(testHost(), "https://example.test/"),
            actions: new ActionRegistry(),
            sprite: new IconSprite(new IconLibrary([]), new IconSpriteStream()),
            get children() {
                // set up every hook above the boundaries, each reading the mount only once read
                const objects = useClient({ note });
                const notes = useQuery(() => objects.note.findMany());
                const view = useView();
                useActionContext();
                useAppearance(note);
                useOrigin();
                useConnect();
                useSync();
                useSetting(objectViews);
                useDraft(() => "note");
                usePackage(notebook);
                useSearch(() => "", { types: [note], limit: 1, scope: () => view().space });

                return [
                    createComponent(Loading, {
                        fallback: "loading notes",
                        get children() {
                            return notes()
                                .map((each) => each.title)
                                .join(", ");
                        },
                    }),
                    createComponent(Loading, {
                        fallback: "loading space",
                        get children() {
                            return view().space;
                        },
                    }),
                ];
            },
        }),
    );

    // expect both fallbacks rendered busy and marked as fallbacks for the browser's hydration, as a host mounts the view only there
    expect(html.replace(/<!--[^>]*-->/gu, "")).toEqual(
        '<span _hk=000o10 data-slot="loading" aria-busy="true" style="display:contents">loading notes</span><span _hk=000p10 data-slot="loading" aria-busy="true" style="display:contents">loading space</span><script>(self.$R=self.$R||{})[""]=[];_$HY.r["000o"]="$$f";_$HY.r["000p"]="$$f";</script>',
    );
});
