import { readFileSync } from 'node:fs';

// Chessground 8.3.7 has no arrow-rendering hook. Extend its shared renderer
// without changing the saved DrawShape format.
const scopedArrowStart = `// SVG fragment IDs are document-wide, even across hidden Obsidian tabs.
const arrowheadPrefixes = new WeakMap();
let nextArrowheadScope = 0;
function arrowheadId(drawable, brush) {
    let prefix = arrowheadPrefixes.get(drawable);
    if (!prefix) {
        prefix = 'cs-arrowhead-' + ++nextArrowheadScope + '-';
        arrowheadPrefixes.set(drawable, prefix);
    }
    return prefix + brush.key;
}

// Leave room around the source square's center for incoming arrowheads.
const arrowTailInset = 0.36;

function renderArrow(brush, orig, dest, current, shorten, bounds, drawable) {
    const markerEnd = 'url(#' + arrowheadId(drawable, brush) + ')';`;
const arrowGeometry = `
    const files = Math.abs(dest[0] - orig[0]), ranks = Math.abs(dest[1] - orig[1]);
    if ((files === 2 && ranks === 1) || (files === 1 && ranks === 2)) {
        const [x1, y1] = pos2user(orig, bounds), [x2, y2] = pos2user(dest, bounds);
        const bendX = files === 2 ? x2 : x1, bendY = files === 2 ? y1 : y2;
        const startX = x1 + (bendX - x1) * (arrowTailInset / 2);
        const startY = y1 + (bendY - y1) * (arrowTailInset / 2);
        const margin = arrowMargin(shorten && !current);
        const endX = x2 - Math.sign(x2 - bendX) * margin;
        const endY = y2 - Math.sign(y2 - bendY) * margin;
        return setAttributes(createElement('polyline'), {
            stroke: brush.color,
            'stroke-width': lineWidth(brush, current),
            'marker-end': markerEnd,
            opacity: opacity(brush, current),
            fill: 'none',
            points: startX + ',' + startY + ' ' + bendX + ',' + bendY + ' ' + endX + ',' + endY,
        });
    }
    const startFraction = arrowTailInset / Math.hypot(files, ranks);`;

const replacements = [
	[
		'function renderArrow(brush, orig, dest, current, shorten, bounds) {',
		scopedArrowStart + arrowGeometry,
	],
	[
		'current, (arrowDests.get(shape.dest) || 0) > 1, bounds);',
		'current, (arrowDests.get(shape.dest) || 0) > 1, bounds, state.drawable);',
	],
	[
		`        'stroke-linecap': 'round',
        'marker-end': 'url(#arrowhead-' + brush.key + ')',
        opacity: opacity(brush, current),
        x1: a[0],
        y1: a[1],`,
		`        'marker-end': markerEnd,
        opacity: opacity(brush, current),
        x1: a[0] + dx * startFraction,
        y1: a[1] + dy * startFraction,`,
	],
	[
		'defsEl.appendChild(renderMarker(brush));',
		'defsEl.appendChild(renderMarker(brush, d));',
	],
	[
		`function renderMarker(brush) {
    const marker = setAttributes(createElement('marker'), {
        id: 'arrowhead-' + brush.key,`,
		`function renderMarker(brush, drawable) {
    const marker = setAttributes(createElement('marker'), {
        id: arrowheadId(drawable, brush),`,
	],
	// SVG markers scale with the stroke. With the wider shaft, keep the head
	// at Chess.com's proportions: 34% of a square long and 52% tall.
	[
		`markerWidth: 4,
        markerHeight: 8,
        refX: 2.05,
        refY: 2.01,`,
		`markerWidth: 1.55,
        markerHeight: 2.36,
        refX: 0.72,
        refY: 1.18,`,
	],
	["d: 'M0,0 V4 L3,2 Z'", "d: 'M0,0 V2.36 L1.55,1.18 Z'"],
	// Update the source pieces before the SVG hash check: a piece can move or
	// be replaced even when the arrows themselves haven't changed.
	[
		`    for (const s of d.shapes.concat(nonPieceAutoShapes).concat(cur ? [cur] : [])) {
        if (s.dest)
            arrowDests.set(s.dest, (arrowDests.get(s.dest) || 0) + 1);
    }`,
		`    let arrowOrigins;
    for (const s of d.shapes.concat(nonPieceAutoShapes).concat(cur ? [cur] : [])) {
        if (s.dest) {
            arrowDests.set(s.dest, (arrowDests.get(s.dest) || 0) + 1);
            if (!s.customSvg && state.pieces.has(s.orig))
                (arrowOrigins ??= new Set()).add(s.orig);
        }
    }
    const board = state.dom.elements.board;
    if (arrowOrigins || board.querySelector('.cs-arrow-origin')) {
        for (const piece of board.children) {
            if (piece.tagName === 'PIECE')
                piece.classList.toggle('cs-arrow-origin', arrowOrigins?.has(piece.cgKey) ?? false);
        }
    }`,
	],
];

export const chessgroundPatch = {
	name: 'chessground-patch',
	setup(build) {
		build.onLoad({ filter: /chessground[\\/]svg\.js$/ }, ({ path }) => {
			let contents = readFileSync(path, 'utf8');
			for (const [before, after] of replacements) {
				const at = contents.indexOf(before);
				if (at === -1 || at !== contents.lastIndexOf(before)) {
					throw new Error(
						`chessground-patch: the SVG renderer no longer matches ${before.split('\n')[0]}`
					);
				}
				contents = contents.replace(before, after);
			}
			return { contents };
		});
	},
};
