import { expect, test } from "@destack/test";
import { useLocale } from "@destack/view";
import { render } from "@destack/view/test";
import { FieldContext, FieldState, useFieldState } from "../field/state.ts";
import { JoinContext, useJoin } from "../join/index.ts";
import { OpenChange, OpenState, Overlay } from "./index.ts";

test("render apart from the trigger's group", () => {
    // read the field and the joining styles beside the trigger and inside the top layer
    const read: Record<string, readonly [boolean, unknown]> = {};
    const Probe = (properties: { readonly name: string }) => {
        read[properties.name] = [useFieldState() !== null, useJoin()()];

        return undefined;
    };
    render(() => (
        <FieldContext
            value={
                new FieldState(
                    () => false,
                    () => false,
                    useLocale(),
                )
            }
        >
            <JoinContext value={() => "horizontal"}>
                <Probe name="trigger" />
                <Overlay state={new OpenState({}, "overlay")}>
                    <Probe name="content" />
                </Overlay>
            </JoinContext>
        </FieldContext>
    ));

    // the trigger belongs to the field and the group, the content to neither
    expect({
        trigger: [read["trigger"]?.[0], read["trigger"]?.[1] === null],
        content: read["content"],
    }).toEqual({ trigger: [true, false], content: [false, null] });
});

test("tell keyboard from pointer changes", () => {
    const changes = [
        new OpenChange("escape-key"),
        new OpenChange("input"),
        new OpenChange("trigger-focus"),
        new OpenChange("trigger-press", new KeyboardEvent("keydown", { key: "ArrowDown" })),
        new OpenChange("trigger-press", new MouseEvent("click", { detail: 0 })),
        new OpenChange("trigger-press", new MouseEvent("click", { detail: 1 })),
        new OpenChange("outside-press"),
    ];

    expect(changes.map((change) => change.isByKeyboard)).toEqual([
        true,
        true,
        true,
        true,
        true,
        false,
        false,
    ]);
});
