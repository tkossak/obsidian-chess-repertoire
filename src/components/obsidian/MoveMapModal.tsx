import { App, MarkdownView, Menu, Modal, Notice } from 'obsidian';
import * as React from 'react';
import * as ReactDOM from 'react-dom/client';
import { BoardColor } from 'src/components/obsidian/SettingsTab';
import { MoveMap } from 'src/components/react/MoveMap';
import { JsonCanvas } from 'src/lib/canvas';
import { MoveTree } from 'src/lib/move-tree';
import {
	RepertoireBlockLocation,
	findRepertoireSources,
} from 'src/lib/obsidian';
import {
	MergedRepertoireSource,
	MergedSourceLine,
	MoveDrillStats,
} from 'src/lib/storage';

export interface MoveMapModalOptions {
	tree: MoveTree;
	rootFEN: string;
	title: string | null;
	mergedLines?: readonly MergedSourceLine[];
	mergedSources?: readonly MergedRepertoireSource[];
	notePath: string;
	mergeSourcePath?: string;
	currentMoveId: string | null;
	firstPlayer: string;
	initialMoveNumber: number;
	userColor: 'w' | 'b';
	boardColor: BoardColor;
	loadStats: () => Promise<Record<string, MoveDrillStats>>;
	onSelectMove: (moveId: string) => void;
	onExport: (canvas: JsonCanvas) => Promise<string>;
}

/**
 * Hosts the map in a modal of its own.
 *
 * A modal rather than a workspace leaf because the map is only useful next to
 * the repertoire it belongs to: choosing a move has to move that board, and a leaf
 * would need a registry to find its way back to the right one. It also takes
 * the keyboard with it, which the widget itself cannot do inside CodeMirror.
 *
 * Choosing a move closes it. The board it moves is behind the modal, so leaving
 * it open would hide the thing that just happened.
 */
export class MoveMapModal extends Modal {
	private root: ReactDOM.Root | null = null;

	constructor(app: App, private options: MoveMapModalOptions) {
		super(app);
	}

	private async revealSource({ file, line }: RepertoireBlockLocation) {
		this.close();

		try {
			const leaf = this.app.workspace.getLeaf(false);

			if (!(leaf.view instanceof MarkdownView) || leaf.view.file !== file)
				await leaf.openFile(file, { active: true });

			if (leaf.view instanceof MarkdownView && leaf.view.getMode() === 'source') {
				const position = { line, ch: 0 };

				// Moving the cursor into a Live Preview fence would hide the board.
				leaf.view.editor.scrollIntoView({ from: position, to: position }, true);
			} else {
				leaf.setEphemeralState({ line });
			}
		} catch (error) {
			new Notice(`Could not open the source repertoire: ${error}`);
		}
	}

	private async chooseSource(
		sources: MergedRepertoireSource[],
		button: HTMLButtonElement
	) {
		try {
			const locations = await findRepertoireSources(
				this.app,
				sources.map((source) => source.repertoireId),
				this.options.notePath,
				this.options.mergeSourcePath
			);

			if (!button.isConnected) return;

			if (!locations.size) {
				new Notice('Could not find the original repertoire block.');
				return;
			}

			if (sources.length === 1) {
				await this.revealSource(locations.values().next().value!);
				return;
			}

			const menu = new Menu();

			for (const source of sources) {
				const location = locations.get(source.repertoireId);
				const title = source.title || 'Untitled repertoire';

				menu.addItem((item) => {
					if (location) {
						item
							.setTitle(`${title} · ${location.file.basename}:${location.line + 1}`)
							.onClick(() => void this.revealSource(location));
					} else {
						item.setTitle(`${title} (source block not found)`).setDisabled(true);
					}
				});
			}

			const { left, bottom } = button.getBoundingClientRect();

			menu.showAtPosition({ x: left, y: bottom }, button.ownerDocument);
		} catch (error) {
			new Notice(`Could not find the source repertoire: ${error}`);
		}
	}

	onOpen() {
		this.modalEl.addClass('cs-map-modal');

		this.root = ReactDOM.createRoot(this.contentEl);
		this.root.render(
			<MoveMap
				{...this.options}
				scope={this.scope}
				onSelectSources={(sources, button) => void this.chooseSource(sources, button)}
				onSelectMove={(moveId) => {
					this.close();
					this.options.onSelectMove(moveId);
				}}
			/>
		);
	}

	onClose() {
		this.root?.unmount();
		this.root = null;
		this.contentEl.empty();
	}
}
