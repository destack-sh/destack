import { Observable, Subscription } from "@destack/object/client";
import { canonicalize, schema } from "@destack/schema";
import { expect, onTestFinished, test } from "@destack/test";
import { deviceSetting, setting, SettingValue } from "./index.ts";
import {
    type Setting,
    SettingPlacement,
    SettingResolution,
    SettingSelection,
} from "../setting/index.ts";
import {
    editor,
    lineNumbers,
    notes,
    offline,
    SETTINGS,
} from "../../tests/fixture/setting/index.ts";
import settingPackage from "../package.ts";
import { openSettingStore } from "../test/index.ts";
import { alice, aliceUser, deviceSource, named, source } from "../../tests/fixture/value.ts";

test("watch user and space values", async () => {
    // serve Alice's personal scope and a space she reads
    await using personalStore = await openSettingStore({ settings: SETTINGS, scope: aliceUser });
    await using spaceStore = await openSettingStore({ settings: SETTINGS, owners: [aliceUser] });
    const spaceId = spaceStore.scope;

    // follow the values of both settings in Alice's personal scope and the space
    const [personal, acted] = await Promise.all([
        personalStore.replicate({ setting, deviceSetting }, { scope: alice, caller: aliceUser }),
        spaceStore.replicate({ setting, deviceSetting }, { scope: spaceId, caller: aliceUser }),
    ]);
    const selection = SettingSelection.parse({ scope: alice, space: spaceId });
    const where = { OR: [editor.condition(selection), lineNumbers.condition(selection)] };
    const queries = [personal, acted].map((client) =>
        client.setting.findMany({ where }).subscribe(),
    );
    onTestFinished(async () => {
        await Promise.all(queries.map((query) => query.close()));
    });
    await Promise.all(queries.map((query) => query.ready));
    const chain = await acted.$replica.chain(acted.$database);
    const resolve = (rows: readonly (readonly SettingValue[])[]) => {
        const values = rows.flat();

        return [editor, lineNumbers].map((declared: Setting) =>
            declared.resolve(selection, values, chain),
        );
    };

    // resolve the defaults
    const standard = {
        setting: editor.reference,
        selection,
        value: "standard",
        sources: [{ kind: "default" as const, package: notes }],
        overridden: [],
        enforcement: "ordinary" as const,
    };
    const numbered = { ...standard, setting: lineNumbers.reference, value: true };
    expect(resolve(await Promise.all(queries.map((query) => query.read())))).toEqual([
        standard,
        numbered,
    ]);

    // watch Alice's value arrive
    const controller = new AbortController();
    onTestFinished(() => controller.abort());
    const watching = Observable.latest(
        queries.map((query) => Subscription.values(query, controller.signal)),
        resolve,
    )[Symbol.asyncIterator]();
    let previous = "";
    const changed = async () => {
        // skip results equal to the last one, such as a confirmed prediction
        for (;;) {
            const next = await watching.next();
            const current = canonicalize(next.value);
            if (current !== previous) {
                previous = current;

                return next;
            }
        }
    };
    expect(await changed()).toEqual({ done: false, value: [standard, numbered] });
    const saved = personal.setting.create({
        ...named(editor),
        ...SettingPlacement.of({ ...selection, scope: alice }),
        mode: "set",
        value: "vim",
        edition: 1,
    });
    await saved;
    const value = await saved.predicted;
    const chosen = {
        ...standard,
        value: "vim",
        sources: [source(value)],
        overridden: standard.sources,
    };
    expect(await changed()).toEqual({ done: false, value: [chosen, numbered] });
    expect(SettingResolution.observed(chosen, { ...selection, scope: alice })).toEqual({
        id: value.id,
        revision: value.revision,
    });

    // watch the space's recommendation apply beneath Alice's values
    const recommended = await spaceStore
        .as(spaceId)
        .client(settingPackage)
        .setting.create({
            scope: spaceId,
            ...named(lineNumbers),
            mode: "recommend",
            value: false,
            edition: 1,
        });
    const lowered = {
        ...numbered,
        value: false,
        sources: [source(recommended)],
        overridden: standard.sources,
    };
    expect(await changed()).toEqual({ done: false, value: [chosen, lowered] });

    // watch the default return once Alice deletes her value
    await personal.setting.delete({ id: value.id });
    expect(await changed()).toEqual({ done: false, value: [standard, lowered] });
    controller.abort();
    await watching.return?.(undefined);

    // resolve the space's recommendation for an anonymous visitor only from the space
    const anonymous = SettingSelection.parse({ scope: null });
    const visited = acted.setting.findMany({ where: lineNumbers.condition(anonymous) }).subscribe();
    onTestFinished(() => visited.close());
    await visited.ready;
    expect(lineNumbers.resolve(anonymous, await visited.read(), chain)).toEqual({
        ...lowered,
        selection: anonymous,
    });
});

test("resolve device values", async () => {
    // store the device's value in its database
    await using served = await openSettingStore({ settings: SETTINGS, scope: aliceUser });
    const personal = await served.replicate(
        { setting, deviceSetting },
        { scope: alice, caller: aliceUser },
    );
    const local = personal.deviceSetting.set({ ...named(offline), value: true, edition: 1 });
    const value = await local.predicted;
    await local;

    // read the device's values and resolve the setting for the device
    const rows = personal.deviceSetting.findMany().subscribe();
    onTestFinished(() => rows.close());
    await rows.ready;
    const device = schema.identifier("device").parse(value.scope);
    const selection = SettingSelection.parse({ scope: device });
    const resolved = offline.resolve(selection, [], [device], await rows.read());

    // take the device's value, and send no mutation of it
    expect({
        value: resolved.value,
        sources: resolved.sources,
        overridden: resolved.overridden,
        mutations: (await personal.$inspect()).mutations,
    }).toEqual({
        value: true,
        sources: [deviceSource(value)],
        overridden: [{ kind: "default", package: notes }],
        mutations: { pending: [], executed: 0, rejected: 0 },
    });
});

test("follow device values", async () => {
    // store the device's value of the offline setting
    await using served = await openSettingStore({ settings: SETTINGS, scope: aliceUser });
    const personal = await served.replicate(
        { setting, deviceSetting },
        { scope: alice, caller: aliceUser },
    );
    const created = await personal.deviceSetting.set({
        ...named(offline),
        value: false,
        edition: 1,
    }).predicted;

    // follow the values along her chain and on the device, then change the device's value
    const stopping = new AbortController();
    onTestFinished(() => stopping.abort());
    const device = schema.identifier("device").parse(created.scope);
    const values = SettingValue.values(personal, offline.reference.packageId, {
        scope: alice,
        device,
    });
    const steps = values.watch(stopping.signal);
    const first = await steps.next();
    await personal.deviceSetting.update({ id: created.id, value: true }).predicted;
    const second = await steps.next();

    // tell the values of the same place from those of a scope alone
    const others = [{ scope: alice, device }, { scope: alice }].map((at) =>
        values.isSame(SettingValue.values(personal, offline.reference.packageId, at)),
    );
    expect(others).toEqual([true, false]);

    // yield the device's value each time it changes
    expect(
        [first, second].map((step) =>
            step.done === true ? [] : step.value.device.map((row) => row.value),
        ),
    ).toEqual([[false], [true]]);
});
