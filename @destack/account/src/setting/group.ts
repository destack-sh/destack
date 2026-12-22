import { t } from "@destack/locale";
import { role } from "@destack/object";
import { defineSettingGroup } from "@destack/setting/declare";
import { account } from "../object/account.ts";
import { agent } from "../object/agent.ts";
import { group } from "../object/group.ts";
import { space } from "../object/space.ts";
import { user } from "../object/user.ts";

/** The person's language and time zone, below their picture and name. */
export const profileGroup = defineSettingGroup({
    name: "profile",
    title: t.context("title")`Profile`,
    icon: "circle-user",
    color: "blue",
    of: user,
    fields: ["locale", "timeZone"],
});

/** The space's picture and title, when its changes wait for approval, and where it runs. */
export const spaceGroup = defineSettingGroup({
    name: "space",
    title: t.context("title")`General`,
    icon: "settings",
    color: "gray",
    of: space,
    fields: ["approval", "tenancy"],
});

/** The roles of a space. */
export const rolesGroup = defineSettingGroup({
    name: "roles",
    title: t.context("title")`Roles`,
    icon: "shield",
    color: "orange",
    of: space,
    objects: role,
});

/** The groups of an account. */
export const groupsGroup = defineSettingGroup({
    name: "groups",
    title: t.context("title")`Groups`,
    icon: "users",
    color: "green",
    of: account,
    objects: group,
});

/** The agents of an account. */
export const agentsGroup = defineSettingGroup({
    name: "agents",
    title: t.context("title")`Agents`,
    icon: "bot",
    color: "purple",
    of: account,
    objects: agent,
});

/** The device sign-in settings. */
export const signInGroup = defineSettingGroup({
    name: "signIn",
    title: t.context("title")`Sign-in`,
    icon: "key-round",
    color: "green",
});

/** The space name settings. */
export const spacesGroup = defineSettingGroup({
    name: "spaces",
    title: t.context("title")`Spaces`,
    icon: "at-sign",
    color: "orange",
});
