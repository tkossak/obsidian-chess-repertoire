import { App, MarkdownView, TFile, parseYaml } from 'obsidian';
import { ChessRepertoirePluginSettings } from 'src/components/obsidian/SettingsTab';
import { findCodeBlocks } from 'src/lib/blocks';

/**
 * A block's settings: the plugin's defaults with whatever the block's YAML
 * says on top. The YAML is hand-written, so it can carry keys this type does
 * not know about - `chessPosition` blocks use their own - and those arrive as
 * `unknown` for the reader to check.
 */
type ChessRepertoireAppConfig = ChessRepertoirePluginSettings & {
	chessRepertoireId: string;
	/** Fraction of the space on either side of the divider used by the board. */
	boardShare?: number;
} & Record<string, unknown>;

/**
 * Only what the block's YAML says, without the plugin's defaults underneath:
 * for the settings where a value written in the block means something a
 * default does not.
 */
export const parseBlockConfig = (
	content: string
): Partial<ChessRepertoireAppConfig> => {
	let parsed: unknown;

	try {
		parsed = parseYaml(content);
	} catch {
		throw Error('Something went wrong during parsing. :(');
	}

	return (parsed as Partial<ChessRepertoireAppConfig> | null) ?? {};
};

export const parseUserConfig = (
	settings: ChessRepertoirePluginSettings,
	content: string
): ChessRepertoireAppConfig => ({
	...settings,
	chessRepertoireId: '',
	...parseBlockConfig(content),
});

/** Repertoire blocks in note order, with the lines of their opening fences. */
export function* repertoireBlocksIn(content: string) {
	for (const { body, line } of findCodeBlocks(content, 'chessRepertoire')) {
		let repertoireId: string | undefined;

		try {
			repertoireId = parseBlockConfig(body).chessRepertoireId?.trim();
		} catch {
			// A malformed block would not render as a repertoire either.
			continue;
		}

		if (repertoireId) yield { repertoireId, line };
	}
}

export interface RepertoireBlockLocation {
	file: TFile;
	line: number;
}

/**
 * Look in the note displaying the merge first, then in the note where it was
 * made. Resolve by id rather than by title or the block's old line number.
 */
export const findRepertoireSources = async (
	app: App,
	repertoireIds: string[],
	notePath: string,
	mergeSourcePath: string | undefined
): Promise<Map<string, RepertoireBlockLocation>> => {
	const wanted = new Set(repertoireIds);
	const locations = new Map<string, RepertoireBlockLocation>();
	const view = app.workspace.getActiveViewOfType(MarkdownView);

	for (const path of new Set([notePath, mergeSourcePath])) {
		const file = path && app.vault.getFileByPath(path);

		if (!file) continue;

		const content =
			view?.file === file && view.getMode() === 'source'
				? view.editor.getValue()
				: await app.vault.cachedRead(file);

		for (const { repertoireId, line } of repertoireBlocksIn(content)) {
			if (!wanted.delete(repertoireId)) continue;

			locations.set(repertoireId, { file, line });
			if (!wanted.size) return locations;
		}
	}

	return locations;
};
