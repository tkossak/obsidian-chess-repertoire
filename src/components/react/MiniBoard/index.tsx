import type { Move, Square } from 'chess.js';
import * as React from 'react';
import { useMemo } from 'react';
import { BoardColor } from 'src/components/obsidian/SettingsTab';
import { fenToBoard } from 'src/lib/move-map';

const FILES = 'abcdefgh';

type BoardArrow = Pick<Move, 'from' | 'to'>;

const squareCenter = (square: Square, flipped: boolean): [number, number] => {
	const file = FILES.indexOf(square[0]);
	const rank = Number(square[1]);

	return flipped ? [7.5 - file, rank - 0.5] : [file + 0.5, 8.5 - rank];
};

const MoveArrow = ({
	arrow: { from, to },
	flipped,
}: {
	arrow: BoardArrow;
	flipped: boolean;
}) => {
	const [x1, y1] = squareCenter(from, flipped);
	const [x2, y2] = squareCenter(to, flipped);
	const dx = x2 - x1;
	const dy = y2 - y1;
	const length = Math.hypot(dx, dy);
	const unitX = dx / length;
	const unitY = dy / length;
	const headX = x2 - 0.35 * unitX;
	const headY = y2 - 0.35 * unitY;
	const wingX = 0.26 * unitY;
	const wingY = 0.26 * unitX;

	return (
		<svg className="cs-map-board-arrow" viewBox="0 0 8 8">
			<line
				x1={x1}
				y1={y1}
				x2={headX}
				y2={headY}
				stroke="currentColor"
				strokeWidth="0.22"
			/>
			<polygon
				points={`${x2},${y2} ${headX - wingX},${headY + wingY} ${
					headX + wingX
				},${headY - wingY}`}
				fill="currentColor"
			/>
		</svg>
	);
};

/** FEN letter to the role name chessground keys its sprites by. */
export const ROLES: Record<string, string> = {
	k: 'king',
	q: 'queen',
	r: 'rook',
	b: 'bishop',
	n: 'knight',
	p: 'pawn',
};

/**
 * One piece, drawn with the same sprite the real board uses.
 *
 * `piece` is chessground's own element and JSX has no type for it, hence
 * `createElement`. Reaching for the sprites rather than the Unicode chess
 * glyphs because font coverage of those is patchy - the pawns arrive and the
 * pieces come back as empty boxes - and because a diagram of a repertoire should not
 * show a different set of pieces from the repertoire.
 */
export const Piece = ({ role, color }: { role: string; color: string }) =>
	React.createElement('piece', { className: `${role} ${color}` });

export interface MiniBoardProps {
	fen: string;
	flipped: boolean;
	boardColor: BoardColor;
	arrow?: BoardArrow;
	/** Board edge in px. Left off, it fills whatever box it is put in. */
	size?: number;
}

/**
 * A position, drawn as a grid of squares with the real piece sprites dropped
 * into them.
 *
 * Not a live board: no moves, no drag, no chessground instance. A map can hold
 * a hundred of these and a hundred board instances is a different feature.
 */
export const MiniBoard = ({
	fen,
	flipped,
	boardColor,
	arrow,
	size,
}: MiniBoardProps) => {
	// Flattened to sixty-four squares, each carrying its own name. Naming them
	// here rather than in the markup is what lets the grid below key a cell by
	// the square it is instead of by where it sits in an array.
	const squares = useMemo(() => {
		const board = fenToBoard(fen);
		const rows = flipped
			? board.map((rank) => [...rank].reverse()).reverse()
			: board;

		return rows.flatMap((rank, rankIndex) =>
			rank.map((piece, fileIndex) => ({
				name: flipped
					? `${FILES[7 - fileIndex]}${rankIndex + 1}`
					: `${FILES[fileIndex]}${8 - rankIndex}`,
				piece,
				isDark: (rankIndex + fileIndex) % 2 === 1,
			}))
		);
	}, [fen, flipped]);

	// `cg-wrap` on the outside is what lets chessground's sprite rules find the
	// pieces; the grid itself carries the board colours.
	return (
		<div
			className="cs-map-board-wrap cg-wrap"
			style={size ? { width: size, height: size } : undefined}
		>
			<div className={`cs-map-board ${boardColor}-board`} aria-hidden="true">
				{squares.map(({ name, piece, isDark }) => (
					<div
						key={name}
						className={`cs-map-square ${isDark ? 'is-dark' : 'is-light'}`}
					>
						{piece && (
							<Piece
								role={ROLES[piece.toLowerCase()]}
								color={piece === piece.toUpperCase() ? 'white' : 'black'}
							/>
						)}
					</div>
				))}
				{arrow && <MoveArrow arrow={arrow} flipped={flipped} />}
			</div>
		</div>
	);
};
