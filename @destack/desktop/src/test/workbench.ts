import { machine, placement, space } from "@destack/account/object";
import { Login, login } from "@destack/account/native";
import { principal } from "@destack/access";
import { TokenCache } from "@destack/access/token";
import { type ObjectReference, Scope, type Subject } from "@destack/sync";
import { Localization, SOURCE_LOCALE } from "@destack/locale";
import { computer } from "@destack/machine/device";
import { installation } from "@destack/installation/object";
import { message } from "@destack/message/object";
import { notice, notification } from "@destack/notification/object";
import { Bookmark } from "@destack/object/client";
import type { DeviceClient } from "@destack/object/device";
import type { testSimulation } from "@destack/object/test";
import { Identifier, present, schema } from "@destack/schema";
import { deviceSetting, setting } from "@destack/setting/object";
import { startSilentTelemetry } from "@destack/telemetry/test";
import { TelemetryMeterProvider } from "@destack/telemetry/sdk";
import { type Address, presence, receipt } from "@destack/object";
import { SpaceAddress } from "@destack/account/address";
import { Session, type UserIdentity } from "@destack/account/client";
import { Link } from "../link/index.ts";
import { BannerCapabilities, Menu } from "../server/index.ts";
import { Workbench, type WorkbenchDesktop } from "../workload/workbench.ts";
import { desktopObjects, localObjects } from "./objects.ts";
import { recordShell } from "./shell.ts";

/** The links of the stable desktop. */
const links = new Link("destack");

/** The objects of a person's inbox. */
export const INBOX = { presence, notification, notice, message, receipt };

/** Refuse a call the person makes to a space, which these tests never make. */
export function refuse(): Promise<never> {
    return Promise.reject(new TypeError("the person calls no space here"));
}

/** A person's session whose home is at `@florian/home`. */
class HomeSession extends Session<UserIdentity> {
    /** Read the person's account. */
    override async personal(userId: Identifier<"user">) {
        const id = schema.identifier("account").parse(userId.replace("user-", "account-"));

        return { id, name: "Florian", handle: "florian" };
    }

    /** Address the home. */
    override async spaceAddress() {
        return SpaceAddress.of({ handle: "florian", space: "home" });
    }
}

/** Open the workbench of a person on a desktop in memory. */
export async function openWorkbench(
    simulation: ReturnType<typeof testSimulation>,
    options: {
        readonly url: (
            address: Address,
        ) => Promise<{ readonly url: string; readonly space: Identifier<"space"> }>;
        /** The person with their replicated inbox, a new one with an empty inbox by default. */
        readonly person?: {
            readonly subject: Subject;
            readonly inbox: DeviceClient<typeof INBOX>;
            /** The installation the person is at. */
            readonly home?: ObjectReference;
        };
    },
) {
    // store the windows and the person's login in memory, and record what the shell is sent
    const environment = simulation.environment("desktop");
    const objects = await desktopObjects(environment);
    const { shell, sent } = recordShell();
    const localization = Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" });
    const logins = await localObjects({ login }, environment);
    const creation = logins.login.create({
        issuer: "https://destack.test",
        subject:
            options.person?.subject ??
            principal.user.reference(Scope.universe.id, Identifier.create("user", environment)),
        client: principal.client.reference(
            Scope.universe.id,
            Identifier.create("client", environment),
        ),
        name: "Florian",
        status: "authenticated",
    });
    await creation;
    const row = present(
        await logins.login.findFirst({ where: { id: (await creation.predicted).id } }),
        "the login",
    );
    const userLogin = new Login(
        row,
        { tokens: () => new TokenCache(), issue: refuse, prove: refuse, forget: refuse },
        refuse,
        environment,
        new Bookmark(),
    );

    // record this computer's machine with an open tunnel, replicating nothing from the person's scopes
    const machineId = Identifier.create("machine", environment);
    const computers = await localObjects({ computer }, environment);
    await computers.$call(computer, "create", {
        ...computer.in(computers.$scope),
        machine: principal.machine.reference(Scope.universe.id, machineId),
        version: "2026.11.0",
        pid: 1,
        startedAt: environment.clock.now(),
        tunnel: "open",
    }).predicted;

    // show the person on a separate desktop
    const local = await localObjects({ deviceSetting }, environment);
    const desktop: WorkbenchDesktop & { presence: "viewing" | "idle" } = {
        presence: "idle",
        objects,
        computers,
        shell,
        menu: new Menu(shell, localization),
        links,
        localization,
        report: (_, error) => {
            throw error;
        },
        device: {
            id: Identifier.create("device", environment),
            local: async () => local,
            url: async (_session, address) => options.url(address),
            page: async (_session, address) => (await options.url(address)).url,
            locate: refuse,
            view: refuse,
            open: refuse,
            issuer: { url: "https://destack.test/oauth" },
        },
        openLink: async (url) => {
            await objects.window.open({ link: present(url, "the link") });
        },
        reopen: async () => undefined,
        openPalette: async () => undefined,
        openSettings: async () => undefined,
        notify: (key, title, body) =>
            shell.send({
                action: "banner.show",
                id: `notice.${key}`,
                title,
                body,
                interruption: "active",
                actions: [],
            }),
    };
    const person = new Workbench(desktop, {
        session: new HomeSession(userLogin.session.credential, {
            universe: userLogin.session.universe,
            bookmark: userLogin.session.bookmark,
            environment,
            send: refuse,
        }),
        login: userLogin,
        inbox: options.person?.inbox ?? (await localObjects(INBOX, environment)),
        account: await localObjects({ machine, placement, space }, environment),
        settings: await localObjects({ setting }, environment),
        telemetry: await startSilentTelemetry(
            {
                name: "desktop",
                version: "0.0.0",
                meters: () => TelemetryMeterProvider.none(),
                signals: () => ({ traces: {}, logs: {} }),
                report: (error) => {
                    throw error;
                },
            },
            environment,
        ),
        machineId,
        home:
            options.person?.home ??
            installation.reference(
                "space-01996ab0-0000-7000-8000-000000000001",
                "installation-01996ab0-0000-7000-8000-000000000001",
            ),
        capabilities: BannerCapabilities.of("darwin"),
    });

    return { person, desktop, objects, sent };
}
