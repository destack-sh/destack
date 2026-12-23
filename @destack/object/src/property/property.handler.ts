import type { MethodCall } from "../method/call.ts";
import { defineHandler } from "../declare/handler.ts";
import { KEY_ALPHABET, KEY_LETTERS, property, PropertyField, Property } from "./property.ts";

/** Define properties. */
export default defineHandler(property, {
    create: {
        handle: async (call, next) => {
            // refuse a type holding no properties or no more, at the home that knows the space's types
            if (!call.isPredicted) {
                Property.requireCustomizable(call.type(call.input.of), call.input);
                Property.requireRoom(await Property.count(call.input.of, call), call.input);
            }

            // refuse a field that does not replay
            Property.require(call.input.field, undefined);

            return next(call);
        },
    },
    addOption: {
        handle: async (call) => {
            // add the option under a key the call draws, the same in its prediction
            const { title, ...look } = call.input;
            const key = `o${await drawLetters(call)}`;
            const added = PropertyField.addOption(call.target.field, key, title);
            await call.update({ field: PropertyField.setOption(added, key, look) });

            return { key };
        },
    },
    setOption: {
        handle: (call) => {
            const { key, ...look } = call.input;

            return call.update({
                field: PropertyField.setOption(call.target.field, key, look),
            });
        },
    },
    moveOption: {
        handle: (call) => {
            const { key, before } = call.input;

            return call.update({
                field: PropertyField.moveOption(call.target.field, key, before),
            });
        },
    },
    archiveOption: {
        handle: (call) => {
            const { key } = call.input;

            return call.update({
                field: PropertyField.archiveOption(call.target.field, key, call.now),
            });
        },
    },
    update: {
        handle: (call, next) => {
            // refuse a field that does not replay, and a changed builder
            if (call.input.field !== undefined) {
                Property.require(call.input.field, call.target.field);
            }

            return next(call);
        },
    },
});

/** Draw the random letters of a key from a call, the same in its prediction and at its home. */
async function drawLetters(call: MethodCall): Promise<string> {
    const drawn: string[] = [];
    for (let index = 0; index < KEY_LETTERS; index++) {
        const draw = await call.random();
        drawn.push(KEY_ALPHABET.charAt(Math.floor(draw * KEY_ALPHABET.length)));
    }

    return drawn.join("");
}
