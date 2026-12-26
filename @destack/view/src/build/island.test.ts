import { expect, test } from "@destack/test";
import { wrapIsland } from "./island.ts";

test("wrap named islands", () => {
    const code = [
        `import { createSignal } from "@destack/view";`,
        `export default function Counter(properties: { readonly start: number }) {`,
        `    return <button>{properties.start}</button>;`,
        `}`,
    ].join("\n");

    expect(wrapIsland(code, "counter.tsx", "/src/islands/counter.tsx").code.split("\n")).toEqual([
        `import { island } from "@destack/view/static";`,
        `import { createSignal } from "@destack/view";`,
        `function Counter(properties: { readonly start: number }) {`,
        `    return <button>{properties.start}</button>;`,
        `}`,
        `export default island(Counter, "/src/islands/counter.tsx");`,
        ``,
    ]);
});

test("bind island expressions", () => {
    expect(
        wrapIsland(
            `export default () => <p>hi</p>;`,
            "hello.tsx",
            "/src/islands/hello.tsx",
        ).code.split("\n"),
    ).toEqual([
        `import { island } from "@destack/view/static";`,
        `const component = () => <p>hi</p>;`,
        `export default island(component, "/src/islands/hello.tsx");`,
        ``,
    ]);
});

test("pass the declared hydration", () => {
    expect(
        wrapIsland(
            `export const hydration = "visible";\nexport default function Chart() {}`,
            "chart.tsx",
            "/src/islands/chart.tsx",
        ).code.split("\n"),
    ).toEqual([
        `import { island } from "@destack/view/static";`,
        `export const hydration = "visible";`,
        `function Chart() {}`,
        `export default island(Chart, "/src/islands/chart.tsx", hydration);`,
        ``,
    ]);
});
