import { strict as assert } from 'node:assert';
import { it } from 'node:test';

import { Chess } from 'chess.js';
import { createElement } from 'react';

import { closeDom, installDom } from './stubs/dom';
import { createModalScope } from './stubs/obsidian';

it('follows a left-button drag even when the cursor reverses', async (t) => {
	const dom = installDom();
	// The renderer and its browser dependencies detect the DOM on import.
	const { createRoot } = await import('react-dom/client');
	const { act } = await import('react-dom/test-utils');
	const { MoveMap } = await import('../src/components/react/MoveMap');

	const root = createRoot(document.getElementById('root')!);
	t.after(async () => {
		await act(async () => root.unmount());
		closeDom(dom);
	});

	const chess = new Chess();
	const rootFEN = chess.fen();
	const move = {
		...chess.move('e4')!,
		moveId: 'e4',
		variants: [],
		shapes: [],
		comment: null,
	};

	await act(async () => {
		root.render(
			createElement(MoveMap, {
				scope: createModalScope(document),
				tree: { moves: [move], rootVariants: [] },
				rootFEN,
				title: null,
				currentMoveId: null,
				firstPlayer: 'w',
				initialMoveNumber: 1,
				userColor: 'w',
				boardColor: 'blue',
				loadStats: async () => ({}),
				onSelectMove: () => undefined,
				onSelectSources: () => undefined,
				onExport: async () => '',
			})
		);
	});

	const viewport = document.querySelector('.cs-map-viewport')!;
	const world = document.querySelector<HTMLElement>('.cs-map-world')!;
	const translation = () => {
		const match = /translate\(([^,]+)px,\s*([^,]+)px\)/.exec(
			world.style.transform
		);
		assert.ok(match);

		return [Number(match[1]), Number(match[2])];
	};
	const pointer = (target: EventTarget, type: string, x: number, y: number) =>
		act(async () => {
			target.dispatchEvent(
				new window.PointerEvent(type, {
					bubbles: true,
					button: 0,
					buttons: type === 'pointerup' ? 0 : 1,
					clientX: 100 + x,
					clientY: 100 + y,
					pointerType: 'mouse',
				})
			);
		});

	const [startX, startY] = translation();
	await pointer(viewport, 'pointerdown', 0, 0);
	for (const [dx, dy, expectedX, expectedY] of [
		[2, 1, 0, 0], // Below the drag threshold.
		[12, -6, 12, -6],
		[24, -15, 24, -15],
		[17, -10, 17, -10], // Reversed, but still on the same side of the start.
		[0, 0, 0, 0],
	]) {
		await pointer(window, 'pointermove', dx, dy);
		const [x, y] = translation();
		assert.deepEqual(
			[Math.round(x - startX), Math.round(y - startY)],
			[expectedX, expectedY],
			`map offset after dragging the cursor to (${dx}, ${dy})`
		);
	}
	await pointer(window, 'pointerup', 0, 0);
});
