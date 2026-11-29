import { Modal, Setting, type App } from "obsidian";
import type { BridgeDiscoveredPaper, ImportDestination } from "./bridge";
import { destinationValue, identifierLine, type DestinationOption } from "./onlineImport";

/** A destination the dialog offers first, such as "with the paper this Raw belongs to". */
export interface SuggestedDestination {
  label: string;
  destination: ImportDestination;
}

/**
 * Ask before adding a found paper to Zotero. Resolves with the chosen
 * destination, or undefined when the user cancels or closes the dialog.
 */
export function confirmImport(
  app: App,
  paper: BridgeDiscoveredPaper,
  options: {
    destinations: DestinationOption[];
    initial?: ImportDestination;
    suggested?: SuggestedDestination;
    attachments: boolean;
  },
): Promise<ImportDestination | undefined> {
  return new Promise((resolve) => { new ImportModal(app, paper, options, resolve).open(); });
}

const SUGGESTED = "suggested";

class ImportModal extends Modal {
  private settled = false;

  constructor(
    app: App,
    private readonly paper: BridgeDiscoveredPaper,
    private readonly options: Parameters<typeof confirmImport>[2],
    private readonly resolve: (destination: ImportDestination | undefined) => void,
  ) { super(app); }

  onOpen(): void {
    const { paper, options } = this;
    this.titleEl.setText("Add to Zotero?");
    this.contentEl.createEl("p", { text: paper.title }).addClass("unizero-import__title");
    const authors = paper.authors.slice(0, 6).join(", ") + (paper.authors.length > 6 ? " et al." : "");
    const meta = [authors, paper.year, paper.venue].filter(Boolean).join(" · ");
    if (meta) { this.contentEl.createEl("p", { cls: "setting-item-description", text: meta }); }
    const ids = identifierLine(paper);
    if (ids) { this.contentEl.createEl("p", { cls: "setting-item-description", text: ids }); }

    const choices = new Map<string, ImportDestination>();
    if (options.suggested) { choices.set(SUGGESTED, options.suggested.destination); }
    for (const option of options.destinations) { choices.set(option.value, option.destination); }
    let selected = options.suggested
      ? SUGGESTED
      : options.initial ? destinationValue(options.initial) : options.destinations[0]?.value;
    if (selected && !choices.has(selected) && options.initial) {
      // The saved default is gone from Zotero's list: offer it anyway, Zotero will refuse it clearly.
      choices.set(selected, options.initial);
    }

    new Setting(this.contentEl).setName("Add to").addDropdown((dropdown) => {
      if (options.suggested) { dropdown.addOption(SUGGESTED, options.suggested.label); }
      for (const option of options.destinations) { dropdown.addOption(option.value, option.label); }
      if (selected && !options.destinations.some((o) => o.value === selected) && selected !== SUGGESTED) {
        dropdown.addOption(selected, selected);
      }
      if (selected) { dropdown.setValue(selected); }
      dropdown.onChange((value) => { selected = value; });
    });
    this.contentEl.createEl("p", {
      cls: "setting-item-description",
      text: options.attachments
        ? "Zotero fills in the metadata and downloads an open-access PDF when it finds one."
        : "Zotero fills in the metadata; PDF download is off in UniZero's settings.",
    });

    new Setting(this.contentEl)
      .addButton((button) => button.setButtonText("Cancel").onClick(() => this.finish(undefined)))
      .addButton((button) => button.setButtonText("Add to Zotero").setCta().onClick(() => {
        const destination = selected ? choices.get(selected) : undefined;
        if (destination) { this.finish(destination); }
      }));
  }

  onClose(): void {
    this.contentEl.empty();
    this.finish(undefined);
  }

  private finish(destination: ImportDestination | undefined): void {
    if (this.settled) { return; }
    this.settled = true;
    this.resolve(destination);
    this.close();
  }
}
