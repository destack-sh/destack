import {
    createSignal,
    For,
    type JSX,
    LayoutCatalog,
    LayoutQuery,
    Show,
    useClient,
} from "@destack/view";
import { ObjectNavigationContext } from "../object-chip/index.ts";
import { ObjectLayoutCalendar, ObjectLayoutDisplay } from "../object-layout/display.tsx";
import { ObjectLayoutContent } from "../object-layout/status.tsx";
import { session, type Session } from "./session.ts";

/** The places the calendar's part takes. */
const PLACES = ["page", "aside", "default"] as const;

/** Refuse to open an object. */
function refuse(): never {
    throw new TypeError("the wiki opens no objects");
}

/** Render the sessions with their calendar in the page, in an aside, or by default. */
export default function Placed(): JSX.Element {
    // read the sessions by their calendar layout
    const client = useClient({ session });
    const query = new LayoutQuery<Session>(client.session, {
        catalog: new LayoutCatalog(session),
        within: {},
    });

    // place the calendar in the page first
    const [shown, setShown] = createSignal<(typeof PLACES)[number]>("page");

    return (
        <ObjectNavigationContext
            value={{ link: () => undefined, open: refuse, enter: refuse, show: refuse }}
        >
            <For each={PLACES}>
                {(each) => (
                    <button type="button" onClick={() => setShown(each)}>
                        {each}
                    </button>
                )}
            </For>
            <ObjectLayoutContent query={query}>
                <ObjectLayoutDisplay query={query}>
                    <Show
                        when={shown() === "aside"}
                        fallback={
                            <Show when={shown() === "page"}>
                                <ObjectLayoutCalendar />
                            </Show>
                        }
                    >
                        <aside>
                            <ObjectLayoutCalendar />
                        </aside>
                    </Show>
                </ObjectLayoutDisplay>
            </ObjectLayoutContent>
        </ObjectNavigationContext>
    );
}
