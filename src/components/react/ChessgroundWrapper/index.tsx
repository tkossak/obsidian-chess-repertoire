import { Chess, Move, PieceSymbol, Square } from 'chess.js';
import { Chessground as ChessgroundApi } from 'chessground';
import { Api } from 'chessground/api';
import { Config } from 'chessground/config';
import { DrawShape } from 'chessground/draw';
import * as React from 'react';
import { useEffect, useRef, useState } from 'react';
import { BoardColor } from 'src/components/obsidian/SettingsTab';
import {
	isPromotionMove,
	playOtherSide,
	toColor,
	toDests,
} from 'src/lib/chess-logic';
import { PromotionPicker } from './PromotionPicker';

// Match Chess.com's effective opacity and shaft width. Chessground stores
// widths in units of 1/64 of a square.
const arrowOpacity = 0.64;
const lineWidth = 0.22 * 64;
const arrowBrushes = {
	yellow: { key: 'cc-y', color: '#ffaa00', opacity: arrowOpacity, lineWidth },
	red: { key: 'cc-r', color: '#f8553f', opacity: arrowOpacity, lineWidth },
	blue: { key: 'cc-b', color: '#48c1f9', opacity: arrowOpacity, lineWidth },
	green: { key: 'cc-g', color: '#9fcf3f', opacity: arrowOpacity, lineWidth },
};

function setRightDragBrush(state: Api['state'], event: MouseEvent) {
	if (event.button !== 2) return;

	const drawing = state.drawable.current;
	if (!drawing) return;

	drawing.brush = event.altKey
		? 'blue'
		: event.ctrlKey
		? 'red'
		: event.shiftKey
		? 'green'
		: 'yellow';
}

export interface ChessgroundProps {
	api: Api | null;
	setApi: React.Dispatch<React.SetStateAction<Api>>;
	chess: Chess;
	addMoveToHistory: (move: Move) => void;
	syncShapes: (shapes: DrawShape[]) => void;
	/**
	 * Whether the board takes arrows at all. Off, chessground refuses the
	 * right-drag that draws one and the click that wipes the board clean, and
	 * goes on showing the ones it has been given.
	 */
	canDraw: boolean;
	/**
	 * Whether `syncShapes` is being listened to. A drill lets arrows be drawn
	 * and writes none of them down, so the board has to be swept when it ends -
	 * see the effect below.
	 */
	savesShapes: boolean;
	isViewOnly: boolean;
	shapes: DrawShape[];
	/**
	 * Decorations owned by the plugin rather than the user. These go to
	 * setAutoShapes, a separate array that never fires drawable.onChange, so they
	 * can never leak into the arrows saved with the repertoire.
	 */
	autoShapes?: DrawShape[];
	config?: Config;
	boardColor?: BoardColor;
}

export const ChessgroundWrapper = React.memo(
	({
		api,
		setApi,
		chess,
		addMoveToHistory,
		syncShapes: setShapes,
		canDraw,
		savesShapes,
		isViewOnly,
		shapes,
		autoShapes,
		boardColor = 'blue',
		config = {},
	}: ChessgroundProps) => {
		const ref = useRef<HTMLDivElement>(null);

		// A pawn drop that reaches the last rank waits here for a piece before
		// it becomes a move: chessground reports orig/dest only, and the choice
		// isn't chess.js's to make.
		const [pendingPromotion, setPendingPromotion] = useState<{
			orig: Square;
			dest: Square;
		} | null>(null);

		//Chessground Init
		useEffect(() => {
			if (!ref.current || api) return;

			const ground = ChessgroundApi(ref.current, {
				fen: chess.fen(),
				animation: { enabled: true, duration: 100 },
				check: chess.isCheck(),
				movable: {
					free: false,
					color: toColor(chess),
					dests: toDests(chess),
				},
				highlight: {
					check: true,
				},
				drawable: {
					brushes: arrowBrushes,
					// Chessground erases the drawn shapes on any left click and
					// reports that through onChange, which for a repertoire means
					// clicking a piece to move it wipes the arrows saved against
					// the move you are on - and autosave commits the loss. Off,
					// the erase is left to clicks on an empty square or an enemy
					// piece, and picking up your own piece keeps them.
					eraseOnClick: false,
					// Copied, not passed on. This is chessground's own array and
					// it goes on mutating it, while the state it is handed to
					// freezes whatever it is given. Freezing it means the next
					// arrow's `shapes.push` throws - inside chessground's `end`,
					// before it releases the arrow, which then follows the mouse
					// around for ever.
					onChange: (shapes) => {
						setShapes([...shapes]);
					},
				},
				turnColor: toColor(chess),
				...config,
				events: {
					...config.events,
					insert: (elements) => {
						// Chessground starts the preview on this element before us.
						// It replaces the element when the board is flipped.
						elements.board.addEventListener('mousedown', (event) => {
							setRightDragBrush(ground.state, event);
						});
						config.events?.insert?.(elements);
					},
				},
			});
			setApi(ground);
		}, [api, chess, config, setApi, setShapes]);

		useEffect(() => {
			if (!api) return;

			// Chess.com uses the keys held at release. Pick the brush before
			// Chessground's document listener commits the shape.
			const doc = api.state.dom.elements.board.ownerDocument;
			const onRelease = (event: MouseEvent) =>
				setRightDragBrush(api.state, event);
			doc.addEventListener('mouseup', onRelease, true);

			return () => doc.removeEventListener('mouseup', onRelease, true);
		}, [api]);

		// Orientation and coordinates, which the board does not derive itself.
		// Its own effect, or every render of the widget re-applied them.
		useEffect(() => {
			api?.set(config);
		}, [api, config]);

		//Sync Chess Logic
		useEffect(() => {
			api?.set({
				movable: {
					events: {
						//Hook up the Chessground UI changes to our App State
						after: (orig, dest, _metadata) => {
							if (isPromotionMove(chess, orig as Square, dest as Square)) {
								setPendingPromotion({ orig: orig as Square, dest: dest as Square });
								return;
							}

							const handler = playOtherSide(api, chess);

							addMoveToHistory(handler(orig, dest));
						},
					},
				},
			});
		}, [addMoveToHistory, api, chess]);

		//Sync View Only
		useEffect(() => {
			api?.set({ viewOnly: isViewOnly });
		}, [isViewOnly, api]);

		// Whether arrows can be drawn. Its own effect rather than part of
		// `config`, which is spread over the initial drawable and would take
		// `onChange` and `eraseOnClick` with it.
		useEffect(() => {
			api?.set({ drawable: { enabled: canDraw } });
		}, [api, canDraw]);

		// Loading a FEN clears Chessground's drawings even when the move and
		// its saved shapes haven't changed. Restore them with the new chess instance.
		//
		// Re-run when the board starts or stops saving them, and not only when
		// they change: an arrow drawn while it was not saving lives in
		// chessground alone, and leaving it on the board once the drill or the
		// lock is over would mean the next arrow drawn is reported alongside it
		// and the pair of them saved onto the move. The stored arrows are put
		// back over it instead.
		useEffect(() => {
			if (shapes) {
				api?.setShapes([...shapes]);
			}
		}, [api, chess, savesShapes, shapes]);

		// Plugin-owned decorations, kept apart from the user's own shapes.
		useEffect(() => {
			api?.setAutoShapes([...(autoShapes ?? [])]);
		}, [api, autoShapes]);

		const cancelPromotion = () => {
			if (!pendingPromotion || !api) return;

			// Nothing was ever played, only shown - chess.js's state didn't move,
			// so putting the board back is just re-reading it.
			api.set({
				fen: chess.fen(),
				turnColor: toColor(chess),
				movable: { color: toColor(chess), dests: toDests(chess) },
				check: chess.isCheck(),
			});
			setPendingPromotion(null);
		};

		const choosePromotion = (piece: PieceSymbol) => {
			if (!pendingPromotion || !api) return;

			const handler = playOtherSide(api, chess);

			addMoveToHistory(
				handler(pendingPromotion.orig, pendingPromotion.dest, piece)
			);
			setPendingPromotion(null);
		};

		return (
			<div className={`cs-board ${boardColor}-board`}>
				<div ref={ref} className="height-width-100" />

				{pendingPromotion && (
					<PromotionPicker
						dest={pendingPromotion.dest}
						color={chess.turn()}
						orientation={api?.state.orientation ?? 'white'}
						onChoose={choosePromotion}
						onCancel={cancelPromotion}
					/>
				)}
			</div>
		);
	}
);

ChessgroundWrapper.displayName = 'ChessgroundWrapper';
