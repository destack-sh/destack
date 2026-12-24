import { defineScenario } from "@destack/scenario";
import { present } from "@destack/schema";
import {
    createSignal,
    For,
    type JSX,
    useContext,
    useDisplay,
    useEnvironment,
    useTheme,
} from "@destack/view";
import { IconSpriteContext } from "@destack/view/declare";
import { viewInteraction } from "@destack/view/scenario";
import { Favicon, type FaviconDrawing } from "./favicon.ts";

/** The favicons drawn side by side: plain and marked, in two swatches. */
const DRAWINGS: readonly FaviconDrawing[] = [
    { icon: "square-check", color: "blue", isMarked: false },
    { icon: "square-check", color: "blue", isMarked: true },
    { icon: "notebook-text", color: "orange", isMarked: false },
    { icon: "calendar-check", color: "red", isMarked: true },
];

/** Draw each favicon at its real size and enlarged. */
function Favicons(): JSX.Element {
    // draw them on a press, in this page's theme
    const library = present(useContext(IconSpriteContext), "the page's icon sprite").library;
    const [addresses, setAddresses] = createSignal<readonly string[]>([]);
    const environment = useEnvironment();
    const theme = useTheme();
    const display = useDisplay();
    const draw = async () => {
        setAddresses(
            await Promise.all(
                DRAWINGS.map((drawing) => Favicon.address(drawing, library, theme(), display())),
            ),
        );
    };

    return (
        <div style={{ display: "grid", gap: "16px" }}>
            {/* Draw */}
            <button
                type="button"
                onClick={() => void environment.scheduler.task(draw).catch(reportError)}
            >
                Draw
            </button>

            {/* Favicons, at 16 and 64 pixels */}
            <div style={{ display: "flex", gap: "16px", "align-items": "end" }}>
                <For each={addresses()}>
                    {(address) => (
                        <>
                            <img src={address} alt="Favicon" width="16" height="16" />
                            <img src={address} alt="Favicon" width="64" height="64" />
                        </>
                    )}
                </For>
            </div>
        </div>
    );
}

/** Each favicon on the app's tile, with the dot while unread. */
export const faviconDraw = defineScenario({
    of: Favicons,
    interaction: viewInteraction,
    name: "draw",
    parameters: {},
    render: () => <Favicons />,
    when: [{ click: { role: "button", name: "Draw" } }],
    then: [{ count: { role: "img", name: "Favicon" }, is: 8 }],
});
