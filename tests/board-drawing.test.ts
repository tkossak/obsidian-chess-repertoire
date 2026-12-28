/**
 * The board's drawing boundary, exercised against real chessground in a real
 * DOM.
 *
 * Everything else here is pure logic, and none of it could have caught the bug
 * these exist for. Chessground reports drawn shapes by handing over its own
 * `drawable.shapes` array and then goes on mutating it; the state it is handed
 * to freezes whatever it is given. Freezing it meant the next arrow's
 * `shapes.push` threw - inside chessground's `end()`, before the arrow was
 * released - so the arrow followed the pointer around for ever and every shape
 * after the first was lost with the exception.
 *
 * It takes a rendered board and three arrows to see that, hence jsdom.
 */
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { Chess } from 'chess.js';
import type { Api } from 'chessground/api';
import { JSDOM } from 'jsdom';

import type { ChessRepertoireFileData } from '../src/lib/storage';
import { displayMoveInHistory } from '../src/lib/ui-state';
import { closeDom, installDom } from './stubs/dom';

const BOARD_PX = 512;

type Modifiers = Pick<MouseEventInit, 'ctrlKey' | 'altKey' | 'shiftKey'>;

/**
 * React and chessground both read browser globals when they are first imported,
 * so the document has to exist before either of them does. That is why every
 * import below this point is dynamic.
 */

/** The part of chessground's api these tests look at. */
interface BoardApi {
	state: {
		drawable: { shapes: unknown[]; current: unknown };
		dom: { bounds: () => unknown };
	};
}

interface Board {
	/** Tears the React tree down, so the suite can let go of the document. */
	unmount: () => void;
	/** Chessground's own state, to look at what the component cannot report. */
	state: BoardApi['state'];
	/** Shapes as the app stored them, after the reducer and its freezing. */
	stored: () => unknown[];
	/** True if any `onChange` handed over chessground's live array itself. */
	leakedLiveArray: () => boolean;
	drawArrow: (
		from: [number, number],
		to: [number, number],
		modifiers?: Modifiers,
		releaseModifiers?: Modifiers
	) => Promise<void>;
}

const mountBoard = async (
	dom: JSDOM,
	host = dom.window.document.getElementById('root')
): Promise<Board> => {
	assert.ok(host);
	const React = await import('react');
	const { createRoot } = await import('react-dom/client');
	const { act } = await import('react-dom/test-utils');
	const { useImmerReducer } = await import('use-immer');
	const { ChessgroundWrapper } = await import(
		'../src/components/react/ChessgroundWrapper'
	);

	// Held on an object rather than in a bare `let`: it is only ever assigned
	// from inside the component, which the checker cannot see happen.
	const captured: { api: BoardApi | null } = { api: null };
	let stored: unknown[] = [];
	let leaked = false;
	const chess = new Chess();

	// What ChessRepertoire's SYNC_SHAPES does with them: straight onto the move,
	// which is where immer's freezing comes in.
	const reducer = (draft: { shapes: unknown[] }, shapes: unknown[]) => {
		draft.shapes = shapes;
	};

	const Harness = () => {
		const [state, dispatch] = useImmerReducer(reducer, { shapes: [] });
		const [instance, setInstance] = React.useState<BoardApi | null>(null);

		if (instance && !captured.api) captured.api = instance;

		return React.createElement(
			ChessgroundWrapper as never,
			{
				api: instance,
				setApi: setInstance,
				chess,
				addMoveToHistory: () => undefined,
				syncShapes: (shapes: unknown[]) => {
					if (shapes === captured.api?.state.drawable.shapes) leaked = true;

					stored = shapes;
					dispatch(shapes);
				},
				canDraw: true,
				savesShapes: true,
				isViewOnly: false,
				shapes: state.shapes,
			} as never
		);
	};

	const settle = async () => {
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 30));
		});
	};

	const root = createRoot(host);

	// `act` wants a promise back even where nothing is awaited inside it.
	await act(() => {
		root.render(React.createElement(Harness));

		return Promise.resolve();
	});
	await settle();

	const api = captured.api;

	assert.ok(api, 'the board should have handed back its api');

	// jsdom does no layout, so the board has to be told how big it is or every
	// pointer position lands outside it and no square is ever hit.
	api.state.dom.bounds = () => ({
		left: 0,
		top: 0,
		right: BOARD_PX,
		bottom: BOARD_PX,
		width: BOARD_PX,
		height: BOARD_PX,
		x: 0,
		y: 0,
	});

	/** Centre of a square, as file and rank indices from a1. */
	const at = (file: number, rank: number) => ({
		clientX: (file + 0.5) * (BOARD_PX / 8),
		clientY: (7 - rank + 0.5) * (BOARD_PX / 8),
	});

	const drawArrow = async (
		from: [number, number],
		to: [number, number],
		modifiers: Modifiers = {},
		releaseModifiers = modifiers
	) => {
		const board = host.querySelector('cg-board');

		assert.ok(board, 'the board should have rendered');

		// Right button down on the board, drag, release: chessground's own
		// gesture for drawing an arrow. Move and release go to the document,
		// which is where it listens for them.
		await act(async () => {
			board.dispatchEvent(
				new dom.window.MouseEvent('mousedown', {
					...at(...from),
					...modifiers,
					button: 2,
					bubbles: true,
					cancelable: true,
				})
			);
			await new Promise((resolve) => setTimeout(resolve, 25));

			dom.window.document.dispatchEvent(
				new dom.window.MouseEvent('mousemove', { ...at(...to), bubbles: true })
			);
			await new Promise((resolve) => setTimeout(resolve, 25));

			dom.window.document.dispatchEvent(
				new dom.window.MouseEvent('mouseup', {
					...at(...to),
					...releaseModifiers,
					button: 2,
					bubbles: true,
				})
			);
			await new Promise((resolve) => setTimeout(resolve, 25));
		});
	};

	return {
		unmount: () => act(() => root.unmount()),
		state: api.state,
		stored: () => stored,
		leakedLiveArray: () => leaked,
		drawArrow,
	};
};

describe('drawing arrows on the board', () => {
	let dom: JSDOM;
	let board: Board;

	beforeEach(async () => {
		dom = installDom();
		board = await mountBoard(dom);
	});

	// Chessground needs an animation-frame loop, so the document is a visual
	// one, and React's scheduler holds a message channel open for as long as it
	// is mounted. Both are let go of here; `--test-force-exit` covers whatever
	// either of them leaves behind.
	afterEach(() => {
		board.unmount();
		closeDom(dom);
	});

	it('releases and saves each successive arrow without freezing the board’s array', async () => {
		// a1-a4, then b1-b4, then c1-c4. The second is the one that used to
		// stick: the first is what froze the array it went on to push onto.
		await board.drawArrow([0, 0], [0, 3]);
		assert.equal(
			board.state.drawable.current,
			undefined,
			'the first arrow should have been released'
		);

		await board.drawArrow([1, 0], [1, 3]);
		assert.equal(
			board.state.drawable.current,
			undefined,
			'the second arrow should have been released, not left following the pointer'
		);

		await board.drawArrow([2, 0], [2, 3]);
		assert.equal(
			board.state.drawable.current,
			undefined,
			'the third arrow should have been released'
		);

		assert.equal(board.state.drawable.shapes.length, 3);
		assert.equal(board.stored().length, 3);
		// What is stored gets frozen, so it must never be the live array.
		assert.equal(board.leakedLiveArray(), false);
		assert.equal(Object.isFrozen(board.state.drawable.shapes), false);
	});

	it('leaves room for an arrowhead where two arrows meet on h5', async () => {
		await board.drawArrow([4, 4], [7, 4]); // e5 to h5.
		await board.drawArrow([7, 4], [7, 7]); // h5 to h8.

		const { document } = dom.window;
		const [incoming, outgoing] = document.querySelectorAll('.cg-shapes > g > line');
		const head = document.querySelector('.cg-shapes marker');
		assert.ok(incoming && outgoing && head);

		const headTop =
			Number(incoming.getAttribute('y2')) -
			Number(head.getAttribute('refY')) *
				Number(incoming.getAttribute('stroke-width'));
		const tailY = Number(outgoing.getAttribute('y1'));
		const cap = outgoing.getAttribute('stroke-linecap') ?? 'butt';
		const capExtension =
			cap === 'butt' ? 0 : Number(outgoing.getAttribute('stroke-width')) / 2;
		assert.ok(tailY + capExtension < headTop, 'the outgoing tail clears the incoming head');
	});

	it('keeps adjacent arrows pointing toward their shared destination', async () => {
		await board.drawArrow([6, 6], [6, 7]); // g7 to g8.
		await board.drawArrow([7, 6], [6, 7]); // h7 to g8.

		const [up, diagonal] = dom.window.document.querySelectorAll('.cg-shapes > g > line');
		assert.ok(up && diagonal);
		assert.ok(Number(up.getAttribute('y1')) > Number(up.getAttribute('y2')));
		assert.ok(Number(diagonal.getAttribute('x1')) > Number(diagonal.getAttribute('x2')));
		assert.ok(Number(diagonal.getAttribute('y1')) > Number(diagonal.getAttribute('y2')));
	});

	it('draws knight arrows with the longer leg first and a head on the short leg', async () => {
		await board.drawArrow([3, 3], [2, 5]); // d4 to c6: up, then left.
		await board.drawArrow([4, 3], [6, 2]); // e4 to g3: right, then down.

		const arrows = dom.window.document.querySelectorAll(
			'.cg-shapes > g > polyline'
		);
		assert.equal(arrows.length, 2);
		const [upThenLeft, rightThenDown] = Array.from(arrows, (arrow) => {
			assert.ok(arrow.getAttribute('marker-end'));
			assert.equal(arrow.getAttribute('stroke-width'), '0.22');
			const points = arrow.getAttribute('points');
			assert.ok(points);
			const coordinates = points.split(/[\s,]+/).map(Number);
			assert.equal(coordinates.length, 6);
			return coordinates;
		});

		// In the SVG, the center of the board is (0, 0) and each square is 1 unit wide.
		assert.equal(upThenLeft[0], -0.5);
		assert.ok(upThenLeft[1] > -0.5 && upThenLeft[1] < 0.5);
		assert.deepEqual(upThenLeft.slice(2, 4), [-0.5, -1.5]);
		assert.equal(upThenLeft[5], -1.5);
		assert.ok(upThenLeft[4] > -2 && upThenLeft[4] < -1);

		assert.ok(rightThenDown[0] > 0.5 && rightThenDown[0] < 1.5);
		assert.equal(rightThenDown[1], 0.5);
		assert.deepEqual(rightThenDown.slice(2, 4), [2.5, 0.5]);
		assert.equal(rightThenDown[4], 2.5);
		assert.ok(rightThenDown[5] > 1 && rightThenDown[5] < 2);
	});

	it('resolves both kinds of arrowhead on the visible board, not the hidden board', async () => {
		const { document } = dom.window;
		const first = document.getElementById('root');
		assert.ok(first);
		await board.drawArrow([0, 3], [2, 3]);
		first.hidden = true;

		const second = document.createElement('div');
		document.body.appendChild(second);
		const visibleBoard = await mountBoard(dom, second);

		try {
			await visibleBoard.drawArrow([1, 5], [1, 3]); // b6-b4, the same yellow brush.
			await visibleBoard.drawArrow([3, 3], [2, 5]); // d4-c6, a knight arrow.

			const svg = second.querySelector('.cg-shapes');
			assert.ok(svg);
			for (const tag of ['line', 'polyline']) {
				const id = svg.querySelector(`g > ${tag}`)?.getAttribute('marker-end')
					?.match(/^url\(#(.+)\)$/)?.[1];
				assert.ok(id, `${tag} must reference an arrowhead`);
				const marker = document.getElementById(id);
				assert.ok(
					marker?.matches('marker') && marker.closest('svg') === svg,
					`${tag} must resolve to a marker on its own board`
				);
			}
		} finally {
			visibleBoard.unmount();
		}
	});

	it('keeps a shared source piece above both arrows without lifting the target', async () => {
		const { document, getComputedStyle } = dom.window;
		document.body.classList.add('chess-repertoire');
		const style = document.createElement('style');
		style.textContent =
			readFileSync('assets/board/themes.css', 'utf8') +
			readFileSync('node_modules/chessground/assets/chessground.base.css', 'utf8');
		document.head.appendChild(style);

		const layer = (element: Element) => Number(getComputedStyle(element).zIndex);
		const layerAt = (key: string) => {
			for (const piece of document.querySelectorAll<HTMLElement & { cgKey: string }>(
				'cg-board piece'
			)) {
				if (piece.cgKey === key) return layer(piece);
			}
			assert.fail(`expected a piece on ${key}`);
		};
		const arrows = document.querySelector('.cg-shapes');
		assert.ok(arrows);

		await board.drawArrow([1, 0], [3, 1]); // b1-d2, onto a pawn.
		await board.drawArrow([1, 0], [0, 2]); // b1-a3.
		assert.equal(arrows.querySelectorAll('g > polyline').length, 2);
		assert.ok(layerAt('b1') > layer(arrows), 'the knight stays visible');
		assert.ok(layerAt('d2') <= layer(arrows), 'the arrowhead still overlays the pawn');

		await board.drawArrow([1, 0], [3, 1]); // Toggle off the first arrow.
		assert.ok(layerAt('b1') > layer(arrows), 'the remaining arrow still starts behind the knight');
		await board.drawArrow([1, 0], [0, 2]);
		assert.ok(layerAt('b1') <= layer(arrows), 'the knight returns to its normal layer');
	});

	it('renders and saves Chess.com colors using the modifiers held at release', async () => {
		await board.drawArrow([0, 3], [2, 3]);
		await board.drawArrow([0, 4], [2, 4], { ctrlKey: true });
		await board.drawArrow([0, 5], [2, 5], { altKey: true });
		await board.drawArrow([0, 6], [2, 6], { shiftKey: true });
		await board.drawArrow([0, 7], [2, 7], { ctrlKey: true }, {});

		assert.deepEqual(board.stored(), [
			{ orig: 'a4', dest: 'c4', brush: 'yellow' },
			{ orig: 'a5', dest: 'c5', brush: 'red' },
			{ orig: 'a6', dest: 'c6', brush: 'blue' },
			{ orig: 'a7', dest: 'c7', brush: 'green' },
			{ orig: 'a8', dest: 'c8', brush: 'yellow' },
		]);
		const arrows = dom.window.document.querySelectorAll('.cg-shapes g > line');
		assert.deepEqual(
			Array.from(arrows, (line) => [
				line.getAttribute('stroke'),
				line.getAttribute('opacity'),
				line.getAttribute('stroke-width'),
			]),
			[
				['#ffaa00', '0.64', '0.22'],
				['#f8553f', '0.64', '0.22'],
				['#48c1f9', '0.64', '0.22'],
				['#9fcf3f', '0.64', '0.22'],
				['#ffaa00', '0.64', '0.22'],
			]
		);
	});
});

it('keeps the saved Be3 arrow when reselecting the move', async (t) => {
	// React and Chessground need browser globals at import time.
	const dom = installDom();
	const React = await import('react');
	const { createRoot } = await import('react-dom/client');
	const { act } = await import('react-dom/test-utils');
	const { useImmerReducer } = await import('use-immer');
	const { ChessgroundWrapper } = await import(
		'../src/components/react/ChessgroundWrapper'
	);

	const line = new Chess();
	const repertoire: ChessRepertoireFileData = {
		version: '0.0.10',
		header: { title: null },
		rootFEN: line.fen(),
		rootVariants: [],
		moves: ['d4', 'd5', 'Be3', 'Nf6'].map((san) => ({
			...line.move(san),
			moveId: san,
			variants: [],
			shapes: san === 'Be3' ? [{ orig: 'c1', dest: 'e3', brush: 'yellow' }] : [],
			comment: null,
		})),
	};

	const Harness = () => {
		const [api, setApi] = React.useState<Api | null>(null);
		const [chess, setChess] = React.useState(line);
		const [game, select] = useImmerReducer(
			(draft, moveId: string) => {
				if (!api) return;

				displayMoveInHistory(draft, api, setChess, {
					offset: 0,
					selectedMoveId: moveId,
				});
			},
			{ repertoire, currentMove: repertoire.moves[3] }
		);

		return React.createElement(
			React.Fragment,
			null,
			React.createElement(ChessgroundWrapper, {
				api,
				setApi,
				chess,
				shapes: game.currentMove.shapes,
				isViewOnly: false,
				canDraw: true,
				savesShapes: true,
				addMoveToHistory: () => assert.fail('navigation played a move'),
				syncShapes: () => assert.fail('navigation changed the saved arrow'),
			}),
			...['Be3', 'Nf6'].map((san) =>
				React.createElement('button', { key: san, onClick: () => select(san) }, san)
			)
		);
	};

	const host = dom.window.document.getElementById('root');
	assert.ok(host);
	const root = createRoot(host);
	t.after(async () => {
		await act(async () => root.unmount());
		closeDom(dom);
	});

	const clickMove = async (san: string) => {
		const button = Array.from(host.querySelectorAll('button')).find(
			(el) => el.textContent === san
		);
		assert.ok(button);
		await act(async () => button.click());
		await delay(30); // Chessground draws on an animation frame.
	};
	const arrow = () => host.querySelector('.cg-shapes g > line[marker-end]');

	await act(async () => root.render(React.createElement(Harness)));

	await clickMove('Be3');
	assert.ok(arrow(), 'selecting Be3 shows its saved arrow');
	await clickMove('Be3');
	assert.ok(arrow(), 'reselecting Be3 keeps its arrow visible');
	await clickMove('Nf6');
	assert.equal(arrow(), null, 'the arrow belongs only to Be3');
	await clickMove('Be3');
	assert.ok(arrow(), 'returning to Be3 restores its arrow');
});
