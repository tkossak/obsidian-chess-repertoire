interface CodeBlock {
	body: string;
	/** Zero-based line of the opening fence. */
	line: number;
}

/**
 * The bodies and locations of fenced code blocks in `content` for `language`.
 *
 * A scan rather than a regex, so a fence inside a longer fence - a markdown
 * example holding a chessRepertoire block, say - is read as content and not as a
 * block of its own. A block left unterminated at the end of the note is not
 * returned: it is not a block yet.
 *
 * Its own module, free of Obsidian imports, so it can be tested without
 * dragging the whole API into the test bundle.
 */
export const findCodeBlocks = (content: string, language: string): CodeBlock[] => {
	const blocks: CodeBlock[] = [];

	let fence: string | null = null;
	let isWanted = false;
	let body: string[] = [];
	let start = 0;

	for (const [index, line] of content.split(/\r?\n/).entries()) {
		if (fence === null) {
			const opening = line.match(/^\s*(`{3,})\s*(\S*)/);

			if (!opening) continue;

			fence = opening[1];
			isWanted = opening[2] === language;
			body = [];
			start = index;

			continue;
		}

		// A closing fence carries no info string and is at least as long as the
		// one that opened the block.
		const closing = line.match(/^\s*(`{3,})\s*$/);

		if (closing && closing[1].length >= fence.length) {
			if (isWanted) blocks.push({ body: body.join('\n'), line: start });

			fence = null;

			continue;
		}

		body.push(line);
	}

	return blocks;
};
