import { Icon } from "@destack/ui/icon";
import { Button } from "@destack/ui/button";
import caretDown from "@destack/icon/phosphor/caret-down";
import copy from "@destack/icon/phosphor/copy";
import { ButtonGroup } from "@destack/ui/button-group";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "@destack/ui/dropdown-menu";
import { useActions } from "@destack/view";

import { copyPage } from "../layout/action";
import { origin } from "../content/site";
import type { PageFormats } from "../content/source";

/** Offer the page as Markdown: copy it, view it, or open it in an assistant. */
export function SourceActions(properties: { readonly source: PageFormats }) {
    // ask an assistant to read the page's Markdown
    const actions = useActions();
    const prompt = () => {
        const address = new URL(properties.source.markdownRoute, origin).href;

        return encodeURIComponent(`Read ${address} so I can ask questions about it.`);
    };

    return (
        <ButtonGroup aria-label="Page formats">
            <Button
                variant="ghost"
                isIconOnly
                aria-label="copy page"
                title="Copy page as Markdown"
                onClick={(event) =>
                    actions.start(copyPage, event.currentTarget, { format: "markdown" })
                }
            >
                <Icon icon={copy} />
            </Button>
            <DropdownMenu>
                <DropdownMenuTrigger
                    render={(attributes) => <Button isIconOnly {...attributes} variant="ghost" />}
                    aria-label="More page formats"
                >
                    <Icon icon={caretDown} />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                    <DropdownMenuItem
                        render={(item) => (
                            <a
                                {...item}
                                href={properties.source.markdownRoute}
                                type="text/markdown"
                                target="_blank"
                                rel="alternate noopener"
                            />
                        )}
                    >
                        View as Markdown
                    </DropdownMenuItem>
                    <DropdownMenuItem
                        render={(item) => (
                            <a
                                {...item}
                                href={properties.source.textRoute}
                                type="text/plain"
                                target="_blank"
                                rel="alternate noopener"
                            />
                        )}
                    >
                        View as plain text
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                        render={(item) => (
                            <a
                                {...item}
                                href={`https://claude.ai/new?q=${prompt()}`}
                                target="_blank"
                                rel="noopener"
                            />
                        )}
                    >
                        Open in Claude
                    </DropdownMenuItem>
                    <DropdownMenuItem
                        render={(item) => (
                            <a
                                {...item}
                                href={`https://chatgpt.com/?q=${prompt()}`}
                                target="_blank"
                                rel="noopener"
                            />
                        )}
                    >
                        Open in ChatGPT
                    </DropdownMenuItem>
                </DropdownMenuContent>
            </DropdownMenu>
        </ButtonGroup>
    );
}
