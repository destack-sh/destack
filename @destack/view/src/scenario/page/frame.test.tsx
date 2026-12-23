import { testBrowser } from "../../test/browser.ts";
import { expect, onTestFinished, test } from "@destack/test";
import type { JSX } from "@solidjs/web";
import { useLocale } from "../../page/locale.ts";
import { defineScenario } from "@destack/scenario";
import { type ScenarioFrame, renderScenario } from "./frame.ts";
import { MemoryPort } from "./port.ts";
import { TEST_DECLARED } from "../../test/declared.tsx";

/** The properties of a greeting. */
interface GreetingProperties {
    /** The person greeted. */
    readonly name: string;
    /** How loudly. */
    readonly tone?: "quiet" | "loud";
}

/** Greet a person in the reader's language. */
function Greeting(properties: GreetingProperties): JSX.Element {
    const locale = useLocale();

    return (
        <p>
            {locale().tag} {locale().direction}:{" "}
            {properties.tone === "loud" ? properties.name.toUpperCase() : properties.name}
        </p>
    );
}

/** A loud greeting of Ada. */
export const greetingLoud = defineScenario({
    of: Greeting,
    name: "loud",
    render: (properties) => <Greeting name="Ada" {...properties} />,
    when: [{ set: { tone: "loud" } }],
});

/** Render points into the document and remove them after the test, returning their frames. */
function frames(...rendered: ScenarioFrame[]): HTMLElement[] {
    return rendered.map((properties) => {
        // mount the point into its own element
        const element = document.createElement("main");
        document.body.append(element);
        const mounted = renderScenario(element, properties, testBrowser());
        onTestFinished(() => mounted[Symbol.dispose]());
        onTestFinished(() => element.remove());

        // read the frame the point renders in
        const frame = element.firstElementChild;
        if (!(frame instanceof HTMLElement)) {
            throw new TypeError("the point renders no frame");
        }

        return frame;
    });
}

test("leave a framed page the width of its frame", () => {
    // join the space of a framing page
    const { port1, port2 } = new MessageChannel();
    onTestFinished(() => port2.close());
    const [framed] = frames({
        declared: TEST_DECLARED,
        scenario: greetingLoud,
        globals: { width: 320 },
        space: new MemoryPort(port1, {}, null),
    });

    expect(framed?.style.width).toBe("");
});

test("render in the frame's globals", () => {
    const [arabic, plain, mirrored] = frames(
        {
            declared: TEST_DECLARED,
            scenario: greetingLoud,
            globals: {
                locale: "ar-EG",
                direction: "rtl",
                width: 320,
                theme: { appearance: "dark", textSize: "large" },
            },
        },
        { declared: TEST_DECLARED, scenario: greetingLoud, properties: { tone: "quiet" } },
        {
            declared: TEST_DECLARED,
            scenario: greetingLoud,
            globals: { locale: "en", direction: "rtl" },
        },
    );

    // the frame passes the globals, and the point reads its locale, the frame's direction and its properties
    expect(
        [arabic, plain, mirrored].map((element) => [
            element?.textContent,
            element?.getAttribute("lang"),
            element?.getAttribute("dir"),
            element?.style.width,
            element?.style.getPropertyValue("color-scheme"),
        ]),
    ).toEqual([
        ["ar-EG rtl: ADA", "ar-EG", "rtl", "320px", "dark"],
        ["en-CH ltr: Ada", "en-CH", "ltr", "", "light dark"],
        ["en rtl: ADA", "en", "rtl", "", "light dark"],
    ]);
});
