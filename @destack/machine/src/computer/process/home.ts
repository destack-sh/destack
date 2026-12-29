import type { Environment } from "@destack/environment";
import { dirname, join, resolve } from "node:path";
import { Install, Release } from "@destack/update";
import type { DistributionHost } from "@destack/update/server";
import { Profile } from "@destack/update/release";

/** The directory under a user's home that keeps every profile's checkouts, as ghq keeps `~/ghq`. */
const CHECKOUTS = "Destack";

/** A profile installed at a device directory for one user, signing in at a universe. */
export class MachineHome {
    /** The profile installed here, which names its commands, directory and application. */
    readonly profile: Profile;
    /** The origin of the universe people sign in at. */
    readonly universe: string;
    /** The device directory, the profile's own in the user's home unless one is set. */
    readonly directory: string;
    /** The user's home directory, with the profile's own directory and applications. */
    readonly #user: string;

    /** Place a profile in a user's home, in its own device directory unless one is given. */
    constructor(
        profile: Profile,
        universe: string,
        user: string,
        directory: string = join(user, profile.directory),
    ) {
        // take the profile, the universe, the device directory and the user's home
        this.profile = profile;
        this.universe = universe;
        this.directory = directory;
        this.#user = user;
    }

    /** Read the home of the profile the build selected, at its universe and directory when set. */
    static current(environment: Environment<"process" | "host">): MachineHome {
        const { variables } = environment.process;
        const profile = Profile.current(environment);

        return new MachineHome(
            profile,
            variables["DESTACK_UNIVERSE_ORIGIN"] ?? profile.universe,
            environment.host.home,
            variables["DESTACK_DIRECTORY"],
        );
    }

    /** Place a repository's checkout at its remote's host and path, as `~/Destack/<host>/@a/b`. */
    checkout(remote: string): string {
        // read relative remotes against the profile's pages host, then drop scheme, port and `.git`
        const base = this.universe === this.profile.universe ? this.profile.pages : this.universe;
        const url = new URL(remote, base);
        const path = url.pathname.replace(/\.git$/u, "");

        return join(this.#user, CHECKOUTS, url.hostname, path);
    }

    /** Whether the device directory is an explicit one, apart from the profile's own. */
    get isCustom(): boolean {
        return resolve(this.directory) !== join(this.#user, this.profile.directory);
    }

    /** The installed distribution of this profile's executables. */
    distribution(environment: Environment<"files" | "process" | "host">): DistributionHost {
        // describe the installation this executable belongs to
        const { profile } = this;
        const { variables, executable } = environment.process;
        const { os, architecture } = environment.host;
        const applications = this.isCustom ? resolve(this.directory) : this.#user;
        const distribution = new Install({
            home: this.directory,
            repository: new URL(variables["DESTACK_UPDATE_URL"] ?? Install.feed()),
            root: Install.root(),
            running: new Release(
                import.meta.destack.package.version,
                Release.target(os, architecture),
            ),
            executable,
            applications: join(applications, "Applications"),
            profile,
            environment,
        });

        // activate through the installed command, detached as it replaces this process
        const command = join(dirname(executable), os === "win32" ? "destack.exe" : "destack");
        const activate = () => {
            environment.process.spawn([command, "self", "activate"], {
                isDetached: true,
                stdin: "ignore",
                stdout: "ignore",
                stderr: "ignore",
            });
        };

        return { distribution, activate };
    }
}
