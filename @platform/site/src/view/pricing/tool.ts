import type { IconDrawing } from "@destack/icon";
import { BRAND_COLORS } from "@destack/icon/icons";
import airtable from "@destack/icon/fill/brand-airtable";
import asana from "@destack/icon/fill/brand-asana";
import caldotcom from "@destack/icon/fill/brand-caldotcom";
import calendly from "@destack/icon/fill/brand-calendly";
import clickup from "@destack/icon/fill/brand-clickup";
import coda from "@destack/icon/fill/brand-coda";
import confluence from "@destack/icon/fill/brand-confluence";
import discord from "@destack/icon/fill/brand-discord";
import excalidraw from "@destack/icon/fill/brand-excalidraw";
import figma from "@destack/icon/fill/brand-figma";
import gmail from "@destack/icon/fill/brand-gmail";
import googlecalendar from "@destack/icon/fill/brand-googlecalendar";
import googlechat from "@destack/icon/fill/brand-googlechat";
import googledocs from "@destack/icon/fill/brand-googledocs";
import googlesheets from "@destack/icon/fill/brand-googlesheets";
import ifttt from "@destack/icon/fill/brand-ifttt";
import jira from "@destack/icon/fill/brand-jira";
import linear from "@destack/icon/fill/brand-linear";
import lucid from "@destack/icon/fill/brand-lucid";
import make from "@destack/icon/fill/brand-make";
import microsoftexcel from "@destack/icon/fill/brand-microsoftexcel";
import microsoftoutlook from "@destack/icon/fill/brand-microsoftoutlook";
import microsoftpowerautomate from "@destack/icon/fill/brand-microsoftpowerautomate";
import microsoftteams from "@destack/icon/fill/brand-microsoftteams";
import microsoftword from "@destack/icon/fill/brand-microsoftword";
import miro from "@destack/icon/fill/brand-miro";
import n8n from "@destack/icon/fill/brand-n8n";
import notion from "@destack/icon/fill/brand-notion";
import obsidian from "@destack/icon/fill/brand-obsidian";
import slack from "@destack/icon/fill/brand-slack";
import superhuman from "@destack/icon/fill/brand-superhuman";
import thunderbird from "@destack/icon/fill/brand-thunderbird";
import tldraw from "@destack/icon/fill/brand-tldraw";
import trello from "@destack/icon/fill/brand-trello";
import whatsapp from "@destack/icon/fill/brand-whatsapp";
import zapier from "@destack/icon/fill/brand-zapier";
import { present } from "@destack/schema";

/** What a team rents a tool for, as it shops for one. */
export type Category =
    | "documents"
    | "tables"
    | "tasks"
    | "calendar"
    | "chat"
    | "mail"
    | "canvas"
    | "workflows";

/** A tool a team rents: its mark and the plan it bills under. */
export type Tool = {
    /** The tool's name. */
    name: string;
    /** The tool's name in a row of its category, its brand left to its mark, such as Docs. */
    label: string;
    /** What a team rents it for. */
    category: Category;
    /** The tool's mark. */
    icon: IconDrawing;
    /** The tool's brand colour. */
    tint: string;
    /** The subscription it bills under, shared by a suite's tools. */
    subscription: string;
};

/** Every tool the page names, grouped by category, a tool rented for two jobs listed in each. */
export const tools: readonly Tool[] = [
    // docs
    {
        name: "Notion",
        label: "Notion",
        category: "documents",
        icon: notion,
        tint: BRAND_COLORS["brand-notion"],
        subscription: "Notion",
    },
    {
        name: "Google Docs",
        label: "Docs",
        category: "documents",
        icon: googledocs,
        tint: BRAND_COLORS["brand-googledocs"],
        subscription: "Google Workspace",
    },
    {
        name: "Confluence",
        label: "Confluence",
        category: "documents",
        icon: confluence,
        tint: BRAND_COLORS["brand-confluence"],
        subscription: "Confluence",
    },
    {
        name: "Obsidian",
        label: "Obsidian",
        category: "documents",
        icon: obsidian,
        tint: BRAND_COLORS["brand-obsidian"],
        subscription: "Obsidian",
    },
    {
        name: "Word",
        label: "Word",
        category: "documents",
        icon: microsoftword,
        tint: BRAND_COLORS["brand-microsoftword"],
        subscription: "Microsoft 365",
    },

    // tasks
    {
        name: "Linear",
        label: "Linear",
        category: "tasks",
        icon: linear,
        tint: BRAND_COLORS["brand-linear"],
        subscription: "Linear",
    },
    {
        name: "Jira",
        label: "Jira",
        category: "tasks",
        icon: jira,
        tint: BRAND_COLORS["brand-jira"],
        subscription: "Jira",
    },
    {
        name: "Asana",
        label: "Asana",
        category: "tasks",
        icon: asana,
        tint: BRAND_COLORS["brand-asana"],
        subscription: "Asana",
    },
    {
        name: "Trello",
        label: "Trello",
        category: "tasks",
        icon: trello,
        tint: BRAND_COLORS["brand-trello"],
        subscription: "Trello",
    },
    {
        name: "ClickUp",
        label: "ClickUp",
        category: "tasks",
        icon: clickup,
        tint: BRAND_COLORS["brand-clickup"],
        subscription: "ClickUp",
    },

    // chat
    {
        name: "Slack",
        label: "Slack",
        category: "chat",
        icon: slack,
        tint: BRAND_COLORS["brand-slack"],
        subscription: "Slack",
    },
    {
        name: "Teams",
        label: "Teams",
        category: "chat",
        icon: microsoftteams,
        tint: BRAND_COLORS["brand-microsoftteams"],
        subscription: "Microsoft 365",
    },
    {
        name: "Discord",
        label: "Discord",
        category: "chat",
        icon: discord,
        tint: BRAND_COLORS["brand-discord"],
        subscription: "Discord",
    },
    {
        name: "Google Chat",
        label: "Chat",
        category: "chat",
        icon: googlechat,
        tint: BRAND_COLORS["brand-googlechat"],
        subscription: "Google Workspace",
    },
    {
        name: "WhatsApp",
        label: "WhatsApp",
        category: "chat",
        icon: whatsapp,
        tint: BRAND_COLORS["brand-whatsapp"],
        subscription: "WhatsApp",
    },

    // calendar
    {
        name: "Calendly",
        label: "Calendly",
        category: "calendar",
        icon: calendly,
        tint: BRAND_COLORS["brand-calendly"],
        subscription: "Calendly",
    },
    {
        name: "Cal.com",
        label: "Cal.com",
        category: "calendar",
        icon: caldotcom,
        tint: BRAND_COLORS["brand-caldotcom"],
        subscription: "Cal.com",
    },
    {
        name: "Google Calendar",
        label: "Calendar",
        category: "calendar",
        icon: googlecalendar,
        tint: BRAND_COLORS["brand-googlecalendar"],
        subscription: "Google Workspace",
    },
    {
        name: "Outlook Calendar",
        label: "Outlook",
        category: "calendar",
        icon: microsoftoutlook,
        tint: BRAND_COLORS["brand-microsoftoutlook"],
        subscription: "Microsoft 365",
    },

    // mail
    {
        name: "Gmail",
        label: "Gmail",
        category: "mail",
        icon: gmail,
        tint: BRAND_COLORS["brand-gmail"],
        subscription: "Google Workspace",
    },
    {
        name: "Outlook",
        label: "Outlook",
        category: "mail",
        icon: microsoftoutlook,
        tint: BRAND_COLORS["brand-microsoftoutlook"],
        subscription: "Microsoft 365",
    },
    {
        name: "Superhuman",
        label: "Superhuman",
        category: "mail",
        icon: superhuman,
        tint: BRAND_COLORS["brand-superhuman"],
        subscription: "Superhuman",
    },
    {
        name: "Thunderbird",
        label: "Thunderbird",
        category: "mail",
        icon: thunderbird,
        tint: BRAND_COLORS["brand-thunderbird"],
        subscription: "Thunderbird",
    },

    // tables
    {
        name: "Airtable",
        label: "Airtable",
        category: "tables",
        icon: airtable,
        tint: BRAND_COLORS["brand-airtable"],
        subscription: "Airtable",
    },
    {
        name: "Google Sheets",
        label: "Sheets",
        category: "tables",
        icon: googlesheets,
        tint: BRAND_COLORS["brand-googlesheets"],
        subscription: "Google Workspace",
    },
    {
        name: "Excel",
        label: "Excel",
        category: "tables",
        icon: microsoftexcel,
        tint: BRAND_COLORS["brand-microsoftexcel"],
        subscription: "Microsoft 365",
    },
    {
        name: "Coda",
        label: "Coda",
        category: "tables",
        icon: coda,
        tint: BRAND_COLORS["brand-coda"],
        subscription: "Coda",
    },
    {
        name: "Notion",
        label: "Notion",
        category: "tables",
        icon: notion,
        tint: BRAND_COLORS["brand-notion"],
        subscription: "Notion",
    },

    // canvas
    {
        name: "FigJam",
        label: "FigJam",
        category: "canvas",
        icon: figma,
        tint: BRAND_COLORS["brand-figma"],
        subscription: "FigJam",
    },
    {
        name: "Miro",
        label: "Miro",
        category: "canvas",
        icon: miro,
        tint: BRAND_COLORS["brand-miro"],
        subscription: "Miro",
    },
    {
        name: "tldraw",
        label: "tldraw",
        category: "canvas",
        icon: tldraw,
        tint: BRAND_COLORS["brand-tldraw"],
        subscription: "tldraw",
    },
    {
        name: "Lucid",
        label: "Lucid",
        category: "canvas",
        icon: lucid,
        tint: BRAND_COLORS["brand-lucid"],
        subscription: "Lucid",
    },
    {
        name: "Excalidraw",
        label: "Excalidraw",
        category: "canvas",
        icon: excalidraw,
        tint: BRAND_COLORS["brand-excalidraw"],
        subscription: "Excalidraw",
    },

    // workflows
    {
        name: "Zapier",
        label: "Zapier",
        category: "workflows",
        icon: zapier,
        tint: BRAND_COLORS["brand-zapier"],
        subscription: "Zapier",
    },
    {
        name: "Make",
        label: "Make",
        category: "workflows",
        icon: make,
        tint: BRAND_COLORS["brand-make"],
        subscription: "Make",
    },
    {
        name: "n8n",
        label: "n8n",
        category: "workflows",
        icon: n8n,
        tint: BRAND_COLORS["brand-n8n"],
        subscription: "n8n",
    },
    {
        name: "Power Automate",
        label: "Power Automate",
        category: "workflows",
        icon: microsoftpowerautomate,
        tint: BRAND_COLORS["brand-microsoftpowerautomate"],
        subscription: "Microsoft 365",
    },
    {
        name: "IFTTT",
        label: "IFTTT",
        category: "workflows",
        icon: ifttt,
        tint: BRAND_COLORS["brand-ifttt"],
        subscription: "IFTTT",
    },
];

/** Return a tool's first entry by its name, the job it is rented for first. */
export function toolOf(name: string): Tool {
    return present(
        tools.find((tool) => tool.name === name),
        `tool ${name}`,
    );
}
