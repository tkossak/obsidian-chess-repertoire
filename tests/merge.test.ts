import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import {
	mergeDrillStats,
	mergeRepertoires as mergeInputs,
} from '../src/lib/merge';
import {
	buildSegments,
	cardHeading,
	flattenSegments,
	mapCardSources,
	mapCardTitles,
	toScoresheet,
} from '../src/lib/move-map';
import {
	ChessRepertoireFileData,
	ChessRepertoireMove,
} from '../src/lib/storage';

let seq = 0;

const note = (text: string | undefined) => {
	if (!text) return null;

	return {
		type: 'doc',
		content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
	};
};

const mv = (
	san: string,
	options: {
		comment?: string;
		classification?: string;
		excluded?: boolean;
		variants?: unknown[];
		/** The position it reaches, which is where a continuation joins on. */
		after?: string;
	} = {}
): ChessRepertoireMove =>
	({
		san,
		// Real repertoires use nanoids, so the same move in two repertoires has two ids.
		moveId: `${san}-${seq++}`,
		color: 'w',
		after: options.after ?? `after-${san}`,
		variants: options.variants ?? [],
		shapes: [],
		comment: note(options.comment),
		classification: options.classification,
		excluded: options.excluded,
	} as unknown as ChessRepertoireMove);

const va = (moves: ChessRepertoireMove[], parentMoveId = '') => ({
	variantId: `v${seq++}`,
	parentMoveId,
	moves,
});

const ROOT = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

const repertoire = (
	moves: ChessRepertoireMove[],
	overrides: Partial<ChessRepertoireFileData> = {}
): ChessRepertoireFileData => ({
	version: '0.0.7',
	header: { title: null },
	moves,
	rootVariants: [],
	rootFEN: ROOT,
	...overrides,
});

const mergeRepertoires = (
	repertoires: ChessRepertoireFileData[],
	version: string
) =>
	mergeInputs(
		repertoires.map((repertoire, index) => ({
			repertoireId: `source-${index}`,
			repertoire,
		})),
		version
	);

/** The merged tree as `san` lines, mainline first, each variation indented. */
const outline = (moves: ChessRepertoireMove[], depth = 0): string[] =>
	moves.flatMap((move) => [
		`${'  '.repeat(depth)}${move.san}`,
		...(move.variants ?? []).flatMap((variant) =>
			outline(variant.moves, depth + 1)
		),
	]);

describe('mergeRepertoires', () => {
	it('leaves a single repertoire as it found it', () => {
		const merged = mergeRepertoires([repertoire([mv('e4'), mv('e5')])], '0.0.6');

		assert.deepEqual(outline(merged.repertoire.moves), ['e4', 'e5']);
		assert.equal(merged.skipped, 0);
	});

	it('adds nothing when the second repertoire says the same thing', () => {
		const merged = mergeRepertoires(
			[repertoire([mv('e4'), mv('e5')]), repertoire([mv('e4'), mv('e5')])],
			'0.0.6'
		);

		assert.deepEqual(outline(merged.repertoire.moves), ['e4', 'e5']);
	});

	it('hangs a diverging line off the move it branches from', () => {
		const merged = mergeRepertoires(
			[
				repertoire([mv('e4'), mv('e5'), mv('Nf3')]),
				repertoire([mv('e4'), mv('e5'), mv('Nc3'), mv('Nf6')]),
			],
			'0.0.6'
		);

		// Nc3 is an alternative to Nf3, so it hangs off e5 - the move before it.
		assert.deepEqual(outline(merged.repertoire.moves), [
			'e4',
			'e5',
			'  Nc3',
			'  Nf6',
			'Nf3',
		]);
	});

	it('keeps the first repertoire as the mainline', () => {
		const merged = mergeRepertoires(
			[repertoire([mv('e4'), mv('c5')]), repertoire([mv('e4'), mv('e5')])],
			'0.0.6'
		);

		assert.equal(merged.repertoire.moves[1].san, 'c5');
	});

	it("carries a grafted line's own variations with it", () => {
		const merged = mergeRepertoires(
			[
				repertoire([mv('e4'), mv('e5')]),
				repertoire([
					mv('e4'),
					mv('c5', { variants: [va([mv('e6'), mv('d4')])] }),
					mv('Nf3'),
				]),
			],
			'0.0.6'
		);

		assert.deepEqual(outline(merged.repertoire.moves), [
			'e4',
			'  c5',
			'    e6',
			'    d4',
			'  Nf3',
			'e5',
		]);
	});

	it('descends into a line both repertoires already share', () => {
		const merged = mergeRepertoires(
			[
				repertoire([mv('e4'), mv('e5'), mv('Nf3'), mv('Nc6')]),
				repertoire([mv('e4'), mv('e5'), mv('Nf3'), mv('Nf6')]),
			],
			'0.0.6'
		);

		assert.deepEqual(outline(merged.repertoire.moves), [
			'e4',
			'e5',
			'Nf3',
			'  Nf6',
			'Nc6',
		]);
	});

	it('leaves out a repertoire that starts from another position', () => {
		const merged = mergeRepertoires(
			[
				repertoire([mv('e4')]),
				repertoire([mv('Nf3')], { rootFEN: '8/8/4k3/8/8/4K3/8/8 w - - 0 1' }),
			],
			'0.0.6'
		);

		assert.equal(merged.skipped, 1);
		assert.deepEqual(outline(merged.repertoire.moves), ['e4']);
	});

	it('keeps an alternative first move beside the mainline', () => {
		const merged = mergeRepertoires(
			[repertoire([mv('e4'), mv('e5')]), repertoire([mv('d4'), mv('d5')])],
			'0.0.7'
		);

		// Nothing precedes it, so it hangs off the root rather than off a move -
		// but it is kept, not dropped.
		assert.deepEqual(outline(merged.repertoire.moves), ['e4', 'e5']);
		assert.deepEqual(
			merged.repertoire.rootVariants.map((variant) => outline(variant.moves)),
			[['d4', 'd5']]
		);
	});

	it('descends into an alternative first move it already has', () => {
		const merged = mergeRepertoires(
			[
				repertoire([mv('e4'), mv('e5')], {
					rootVariants: [va([mv('d4'), mv('d5')])],
				}),
				repertoire([mv('d4'), mv('Nf6')]),
			],
			'0.0.7'
		);

		// d4 already stands at the root, so Nf6 joins it as a variation there
		// rather than opening a second d4 beside it.
		assert.equal(merged.repertoire.rootVariants.length, 1);
		assert.deepEqual(outline(merged.repertoire.rootVariants[0].moves), [
			'd4',
			'  Nf6',
			'd5',
		]);
	});

	it('fills in annotations the first repertoire lacks without overwriting any', () => {
		const merged = mergeRepertoires(
			[
				repertoire([mv('e4', { comment: 'mine' }), mv('e5')]),
				repertoire([
					mv('e4', { comment: 'theirs', classification: 'Great' }),
					mv('e5', { comment: 'theirs', excluded: true }),
				]),
			],
			'0.0.6'
		);

		const [e4, e5] = merged.repertoire.moves;

		assert.equal(e4.comment?.content?.[0].content?.[0].text, 'mine');
		assert.equal(e4.classification, 'Great');
		assert.equal(e5.comment?.content?.[0].content?.[0].text, 'theirs');
		assert.equal(e5.excluded, true);
	});

	it('never shares a move with the repertoires it was built from', () => {
		const source = repertoire([mv('e4'), mv('e5')]);
		const merged = mergeRepertoires([source], '0.0.6');

		merged.repertoire.moves[0].comment = null;
		merged.repertoire.moves[0].variants.push(va([mv('c5')]));

		assert.equal(source.moves[0].variants.length, 0);
	});

	/**
	 * A note often holds an opening in instalments: a base line, then a repertoire
	 * opening from the position it ends in, and so on. Each one starts from a FEN
	 * the one before it reaches, so the merge has to join them end to end rather
	 * than demand they all share a root.
	 */
	describe('a repertoire that continues from another', () => {
		const AFTER_H6 = 'after-h6-position w KQkq - 0 5';
		const AFTER_NXE5 = 'after-Nxe5-position b KQ - 0 8';

		const base = () => repertoire([mv('c3'), mv('h6', { after: AFTER_H6 })]);

		const middle = () =>
			repertoire([mv('b4'), mv('Nxe5', { after: AFTER_NXE5 })], {
				rootFEN: AFTER_H6,
			});

		const tail = () =>
			repertoire([mv('Kf8'), mv('Ng6')], { rootFEN: AFTER_NXE5 });

		it('carries the line on from the move that reaches the position', () => {
			const merged = mergeRepertoires([base(), middle()], '0.0.7');

			assert.equal(merged.skipped, 0);
			// The base line stops at h6, so what continues from there is the
			// continuation rather than a variation resuming it.
			assert.deepEqual(outline(merged.repertoire.moves), [
				'c3',
				'h6',
				'b4',
				'Nxe5',
			]);
		});

		it('chains three of them end to end', () => {
			const merged = mergeRepertoires([base(), middle(), tail()], '0.0.7');

			assert.equal(merged.skipped, 0);
			assert.deepEqual(outline(merged.repertoire.moves), [
				'c3',
				'h6',
				'b4',
				'Nxe5',
				'Kf8',
				'Ng6',
			]);
		});

		it('joins them whatever order they are given in', () => {
			// The tail opens from a position only the middle brings into the tree,
			// so it has to wait for the pass after that one attaches.
			const merged = mergeRepertoires([base(), tail(), middle()], '0.0.7');

			assert.equal(merged.skipped, 0);
			assert.deepEqual(outline(merged.repertoire.moves), [
				'c3',
				'h6',
				'b4',
				'Nxe5',
				'Kf8',
				'Ng6',
			]);
		});

		it('hangs the rest of its replies off the join as alternatives', () => {
			const merged = mergeRepertoires(
				[
					base(),
					repertoire([mv('b4')], {
						rootFEN: AFTER_H6,
						rootVariants: [va([mv('d4')]), va([mv('Qb3')])],
					}),
				],
				'0.0.7'
			);

			// Only one of them can be the continuation; the others are alternatives
			// to it, which is to say variations on the move before it.
			assert.deepEqual(outline(merged.repertoire.moves), [
				'c3',
				'h6',
				'  d4',
				'  Qb3',
				'b4',
			]);
		});

		it('stays a variation where the line it joins already goes on', () => {
			const merged = mergeRepertoires(
				[
					// h6 is no longer the end of the line: Bb6 follows it.
					repertoire([mv('c3'), mv('h6', { after: AFTER_H6 }), mv('Bb6')]),
					middle(),
				],
				'0.0.7'
			);

			// b4 is an alternative to Bb6 now, not a continuation of the line.
			assert.deepEqual(outline(merged.repertoire.moves), [
				'c3',
				'h6',
				'  b4',
				'  Nxe5',
				'Bb6',
			]);
		});

		it('ignores the clocks when matching the position', () => {
			// The same position reached by another move order disagrees about the
			// halfmove and fullmove counters, and is still the same position.
			const merged = mergeRepertoires(
				[base(), repertoire([mv('b4')], { rootFEN: `${AFTER_H6} 41 99` })],
				'0.0.7'
			);

			assert.equal(merged.skipped, 0);
			assert.deepEqual(outline(merged.repertoire.moves), ['c3', 'h6', 'b4']);
		});

		it('still counts one going nowhere in the tree as skipped', () => {
			const merged = mergeRepertoires(
				[base(), repertoire([mv('Nf3')], { rootFEN: 'nowhere w - - 0 1' })],
				'0.0.7'
			);

			assert.equal(merged.skipped, 1);
			assert.deepEqual(outline(merged.repertoire.moves), ['c3', 'h6']);
		});

		it('names every repertoire that joined in the title', () => {
			const merged = mergeRepertoires(
				[
					repertoire(base().moves, { header: { title: 'Base' } }),
					repertoire(middle().moves, {
						rootFEN: AFTER_H6,
						header: { title: 'Response' },
					}),
				],
				'0.0.7'
			);

			assert.equal(merged.repertoire.header.title, 'Base + Response');
		});
	});

	it('joins the titles and takes the first colour anyone recorded', () => {
		const merged = mergeRepertoires(
			[
				repertoire([mv('e4')], { header: { title: 'Italian' } }),
				repertoire([mv('e4')], { header: { title: 'Ruy' }, playerColor: 'b' }),
				repertoire([mv('e4')], { header: { title: 'Italian' } }),
			],
			'0.0.6'
		);

		assert.equal(merged.repertoire.header.title, 'Italian + Ruy');
		assert.equal(merged.repertoire.playerColor, 'b');
	});
});

describe('merged map card titles', () => {
	const titled = (title: string, sans: string) =>
		repertoire(sans.split(' ').map((san) => mv(san)), {
			header: { title },
		});

	const headings = (data: ChessRepertoireFileData) => {
		const root = buildSegments(data)!;
		const titles = mapCardTitles(root, data.header.title, data.mergedLines);

		return flattenSegments(root).map((segment) =>
			cardHeading(
				toScoresheet(segment, (ply) => Math.floor(ply / 2) + 1),
				titles?.get(segment.id)
			)
		);
	};

	it('keeps the original branch titles after either repertoire is renamed', () => {
		const sideline = titled(
			'3. e5 sideline',
			'e4 d6 d4 Nf6 e5 dxe5 dxe5 Qxd1+ Kxd1 Ng4 Ke1 Nxe5'
		);
		const bc4 = titled(
			'5. Bc4',
			'e4 d6 d4 Nf6 Nc3 g6 Nf3 Bg7 Bc4 O-O O-O Nxe4 Nxe4 d5 Bd3 dxe4 Bxe4 Nd7 Be3 c5'
		);
		const merged = mergeRepertoires([sideline, bc4], '0.0.9').repertoire;

		assert.equal(headings(merged)[0], '3. e5 sideline + 5. Bc4 · 1–2');

		sideline.header.title = 'Renamed original';
		const saved = JSON.parse(JSON.stringify(merged)) as ChessRepertoireFileData;

		saved.header.title = 'Pirc Defense';

		assert.deepEqual(headings(saved), [
			'Pirc Defense · 1–2',
			'3. e5 sideline · 3–6',
			'5. Bc4 · 3–10',
		]);
	});

	it('puts distinct titles on the first distinguishing card, not on shared cards or later variations', () => {
		const knight = repertoire(
			[mv('e4'), mv('e5'), mv('Nf3', { variants: [va([mv('Nf6')])] }), mv('Nc6')],
			{ header: { title: 'King Knight' } }
		);
		const merged = mergeRepertoires(
			[
				knight,
				titled('Vienna', 'e4 e5 Nc3'),
				titled('King Knight again', 'e4 e5 Nf3 Nc6'),
				titled('King Knight', 'e4 e5 Nf3 Nc6'),
				titled('Sicilian', 'e4 c5'),
			],
			'0.0.9'
		).repertoire;

		merged.header.title = 'Openings';

		assert.deepEqual(headings(merged), [
			'Openings · 1',
			'1',
			'King Knight + King Knight again · 2',
			'2',
			'2',
			'Vienna · 2',
			'Sicilian · 1',
		]);
	});

	it('keeps only the merged title on a one-card map and leaves old headings alone', () => {
		const first = titled('First', 'e4 e5');
		const merged = mergeRepertoires(
			[first, titled('Second', 'e4 e5')],
			'0.0.9'
		).repertoire;

		merged.header.title = 'One line';

		assert.deepEqual(headings(merged), ['One line · 1']);
		assert.deepEqual(headings(first), ['1']);
	});

	it('does not place a title above the card where its source mainline starts', () => {
		const afterC5 = 'after-c5 w KQkq - 0 2';
		const base = repertoire(
			[
				mv('e4', {
					variants: [
						va([
							mv('c5', { after: afterC5, variants: [va([mv('c3')])] }),
							mv('Nf3'),
						]),
					],
				}),
				mv('e5'),
			],
			{ header: { title: 'Open Game' } }
		);
		const sicilian = repertoire([mv('Nf3')], {
			rootFEN: afterC5,
			header: { title: 'Sicilian: Nf3' },
		});
		const merged = mergeRepertoires([base, sicilian], '0.0.9').repertoire;

		assert.deepEqual(headings(merged), [
			'Open Game + Sicilian: Nf3 · 1',
			'Open Game · 1',
			'1',
			'Sicilian: Nf3 · 2',
			'2',
		]);
	});
});

describe('merged map source thumbnails', () => {
	const targets = (data: ChessRepertoireFileData) => {
		const root = buildSegments(data)!;
		const sources = mapCardSources(root, data.mergedSources);

		return flattenSegments(root).map((segment) => [
			segment.moves.map((move) => move.san).join(' '),
			[...(sources?.get(segment.id)?.keys() ?? [])],
		]);
	};

	it('links shared, mainline and variation thumbnails to the blocks that supplied them', () => {
		const first = repertoire(
			[mv('e4'), mv('e5', { variants: [va([mv('Nc3')])] }), mv('Nf3')],
			{ header: { title: 'Same title' } }
		);
		const second = repertoire([mv('e4'), mv('e5'), mv('Bc4')], {
			header: { title: 'Same title' },
		});
		const short = repertoire([mv('e4')]);
		const merged = mergeRepertoires([first, second, short], '0.0.10').repertoire;

		assert.deepEqual(targets(merged), [
			['e4 e5', ['source-0', 'source-1', 'source-2']],
			['Nf3', ['source-0']],
			['Nc3', ['source-0']],
			['Bc4', ['source-1']],
		]);
	});

	it('offers the sources of the first moves on a starting-position thumbnail', () => {
		const merged = mergeRepertoires(
			[repertoire([mv('e4')]), repertoire([mv('d4')])],
			'0.0.10'
		).repertoire;

		assert.deepEqual(targets(merged), [
			['', ['source-0', 'source-1']],
			['e4', ['source-0']],
			['d4', ['source-1']],
		]);
	});
});

describe('mergeDrillStats', () => {
	const data = (stats: Record<string, [number, number, number]>) => ({
		version: '0.0.1',
		stats: Object.fromEntries(
			Object.entries(stats).map(([id, [attempts, misses, lastSeen]]) => [
				id,
				{ attempts, misses, lastSeen },
			])
		),
	});

	it('adds up what the same move was asked in two repertoires', () => {
		const merged = mergeDrillStats([
			data({ a: [3, 1, 100] }),
			data({ a: [2, 2, 250] }),
		]);

		assert.deepEqual(merged.a, { attempts: 5, misses: 3, lastSeen: 250 });
	});

	it('keeps records only one of them had', () => {
		const merged = mergeDrillStats([
			data({ a: [1, 0, 5] }),
			data({ b: [4, 2, 9] }),
		]);

		assert.deepEqual(Object.keys(merged).sort(), ['a', 'b']);
	});

	it('leaves the records it was given alone', () => {
		const first = data({ a: [1, 0, 5] });

		mergeDrillStats([first, data({ a: [1, 1, 9] })]);

		assert.deepEqual(first.stats.a, { attempts: 1, misses: 0, lastSeen: 5 });
	});
});
