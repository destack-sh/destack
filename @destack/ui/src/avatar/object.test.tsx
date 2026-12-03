import { expect, test } from "@destack/test";
import { render } from "@destack/view/test";
import { ObjectAvatar } from "./object.tsx";

test("draw a dashed outline for no object", () => {
    const { container } = render(() => <ObjectAvatar reference={null} />);

    expect(container.querySelector("svg")?.getAttribute("data-slot")).toBe("icon");
});
