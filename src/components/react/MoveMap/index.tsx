import { LayoutGrid, Maximize2, ZoomIn, ZoomOut } from 'lucide-react';
import type { Scope } from 'obsidian';
import * as React from 'react';
import {
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from 'react';
import { BoardColor } from 'src/components/obsidian/SettingsTab';
import { MiniBoard } from 'src/components/react/MiniBoard';
import { CanvasCard, JsonCanvas, toCanvas } from 'src/lib/canvas';
import { collectDrawnMoveIds } from 'src/lib/chess-logic';
import {
	CLASSIFICATIONS,
	DRAW_MARK,
	readClassification,
} from 'src/lib/classification';
import { collectExcludedMoveIds } from 'src/lib/drill';
import { suspendRepertoireKeys } from 'src/lib/keyboard';
import {
	MapNode,
	MapSegment,
	ScoresheetRow,
	Transposition,
	buildSegments,
	cardHeading,
	findTranspositions,
	layoutSegments,
	mapCardSources,
	mapCardTitles,
	toScoresheet,
} from 'src/lib/move-map';
import { MoveTree, moveNumberAtPly } from 'src/lib/move-tree';
import {
	ChessRepertoireMove,
	MergedRepertoireSource,
	MergedSourceLine,
	MoveDrillStats,
} from 'src/lib/storage';

const CARD_WIDTH = 248;
const GAP_X = 64;
const GAP_Y = 20;
const DEFAULT_HEIGHT = 180;
const MIN_ZOOM = 0.2;
const MAX_ZOOM = 2;
/**
 * Fitting may zoom in as well as out, but only so far: a repertoire of two cards
 * should fill the space rather than sit marooned in the middle of it, and
 * blowing those two up to fill a 1400px modal is no better.
 */
const MAX_FIT_ZOOM = 1.4;
const FIT_PADDING = 32;

const clamp = (value: number, low: number, high: number) =>
	Math.min(Math.max(value, low), high);

/** What a card says it holds. The root card holds a choice rather than a run. */
const countLabel = (segment: MapSegment): string => {
	const count = segment.moves.length;

	if (!count) return 'first moves';

	return `${count} ${count === 1 ? 'move' : 'moves'}`;
};

/** How well the moves you own inside one segment have held up under drilling. */
interface SegmentState {
	/** No drill can reach this segment. */
	isExcluded: boolean;
	/** The line stops on the opponent's move: nothing answers it yet. */
	isHole: boolean;
	attempts: number;
	misses: number;
}

const segmentState = (
	segment: MapSegment,
	excluded: Set<string>,
	stats: Record<string, MoveDrillStats>,
	userColor: 'w' | 'b'
): SegmentState => {
	const last = segment.moves[segment.moves.length - 1];
	const own = segment.moves.filter((move) => move.color === userColor);

	return {
		// The root card holds no move of its own, so nothing can exclude it.
		isExcluded: !!segment.moves[0] && excluded.has(segment.moves[0].moveId),
		isHole: !segment.children.length && !!last && last.color !== userColor,
		attempts: own.reduce(
			(total, move) => total + (stats[move.moveId]?.attempts ?? 0),
			0
		),
		misses: own.reduce(
			(total, move) => total + (stats[move.moveId]?.misses ?? 0),
			0
		),
	};
};

const stateClass = ({ isExcluded, isHole, attempts, misses }: SegmentState) => {
	if (isExcluded) return 'is-excluded';
	if (isHole) return 'is-hole';
	if (!attempts) return 'is-untested';

	return misses / attempts > 0.25 ? 'is-shaky' : 'is-known';
};

/**
 * A move and the label it carries, as one string. These glyphs are plain enough
 * to survive a canvas card, unlike the chess pieces.
 */
const labelled = (
	move: ChessRepertoireMove | null,
	drawn: Set<string>
): string | null => {
	if (!move) return null;

	const known = readClassification(move.classification);
	const marks = [
		known ? CLASSIFICATIONS[known].glyph : null,
		drawn.has(move.moveId) ? DRAW_MARK.glyph : null,
	].filter(Boolean);

	return marks.length ? `${move.san} ${marks.join(' ')}` : move.san;
};

/** One mark on a move, in the colour it is drawn in everywhere else. */
const Mark = ({
	glyph,
	color,
	label,
}: {
	glyph: string;
	color: string;
	label: string;
}) => (
	<span
		className="cs-map-classification"
		style={{ '--cs-classification': color } as React.CSSProperties}
		title={label}
	>
		{glyph}
	</span>
);

/** What a move carries: the label it was given, and whether it draws. */
const MoveMarks = ({
	move,
	isDraw,
}: {
	move: ChessRepertoireMove;
	isDraw: boolean;
}) => {
	const known = readClassification(move.classification);

	return (
		<>
			{known && <Mark {...CLASSIFICATIONS[known]} />}
			{isDraw && <Mark {...DRAW_MARK} />}
		</>
	);
};

/** Canvas's preset colours, for the states worth colouring. */
const STATE_COLORS: Record<string, string> = {
	'is-hole': '1',
	'is-shaky': '2',
	'is-known': '4',
};

const stateTitle = (state: SegmentState) => {
	if (state.isExcluded) return 'Excluded from drills';
	if (state.isHole) return 'No reply recorded yet';
	if (!state.attempts) return 'Never drilled';

	return `${state.misses} missed of ${state.attempts} drilled`;
};

/**
 * Says that this move reaches a position another line reaches too, and takes
 * you there. Drawn on the move rather than on the card because a card holds a
 * dozen positions and only one of them transposes.
 */
const TranspositionMark = ({
	elsewhere,
	onFollow,
}: {
	elsewhere: Transposition[] | undefined;
	onFollow: (segmentId: string) => void;
}) => {
	if (!elsewhere?.length) return null;

	const [first] = elsewhere;

	return (
		<button
			className="cs-map-transposition"
			title={`Also reached after ${first.san}${
				elsewhere.length > 1 ? `, and ${elsewhere.length - 1} more` : ''
			} - click to go there`}
			onClick={() => onFollow(first.segmentId)}
		>
			{'\u21c4'}
		</button>
	);
};

type StepPreview = (offset: -1 | 1) => void;

const MapCard = ({
	node: { segment, x, y },
	rows,
	title,
	state,
	holdsCurrent,
	cardRef,
	stepPreviewRef,
	rootFEN,
	flipped,
	boardColor,
	sourceButton,
	excluded,
	drawn,
	transpositions,
	onMoveClick,
	onFollow,
}: {
	node: MapNode;
	rows: ScoresheetRow[];
	title?: string;
	state: SegmentState;
	holdsCurrent: boolean;
	cardRef: React.Ref<HTMLDivElement>;
	stepPreviewRef: React.MutableRefObject<StepPreview | null>;
	rootFEN: string;
	flipped: boolean;
	boardColor: BoardColor;
	sourceButton: React.ReactElement | null;
	excluded: ReadonlySet<string>;
	drawn: ReadonlySet<string>;
	transpositions: ReadonlyMap<string, Transposition[]>;
	onMoveClick: (moveId: string) => void;
	onFollow: (segmentId: string) => void;
}) => {
	const { moves, children } = segment;
	const [previewIndex, setPreviewIndex] = useState(0);
	const previewMove = moves[previewIndex];
	const board = (
		<MiniBoard
			fen={previewMove?.after ?? rootFEN}
			flipped={flipped}
			boardColor={boardColor}
			arrow={previewMove ?? children[0]?.moves[0]}
		/>
	);

	return (
		<div
			ref={cardRef}
			className={`cs-map-card ${stateClass(state)}${
				holdsCurrent ? ' is-current' : ''
			}`}
			style={{ left: x, top: y, width: CARD_WIDTH }}
			onPointerEnter={({ pointerType }) => {
				if (pointerType === 'touch' || moves.length < 2) return;

				stepPreviewRef.current = (offset) => {
					setPreviewIndex((index) => clamp(index + offset, 0, moves.length - 1));
				};
			}}
			onPointerLeave={({ pointerType }) => {
				if (pointerType === 'touch') return;

				stepPreviewRef.current = null;
				setPreviewIndex(0);
			}}
		>
			<div className="cs-map-card-head" title={stateTitle(state)}>
				<span className="cs-map-card-state" />
				<span className="cs-map-card-range">{cardHeading(rows, title)}</span>
				<span className="cs-map-card-count">{countLabel(segment)}</span>
			</div>

			<div className="cs-map-sheet">
				{sourceButton ? (
					<div className="cs-map-thumbnail">
						{sourceButton}
						{board}
					</div>
				) : (
					board
				)}

				<div
					className="cs-map-sheet-moves"
					onPointerLeave={({ pointerType }) => {
						if (pointerType !== 'touch') setPreviewIndex(0);
					}}
				>
					{rows.map((row) => (
						<React.Fragment key={row.number}>
							<span className="cs-map-sheet-number">{row.number}.</span>
							{[row.white, row.black].map((move) =>
								move ? (
									<span className="cs-map-cell" key={move.moveId}>
										<button
											className={`cs-map-move${
												excluded.has(move.moveId) ? ' is-undrilled' : ''
											}`}
											aria-current={move === previewMove || undefined}
											title="Show this move on the board"
											onPointerEnter={({ pointerType }) => {
												if (pointerType !== 'touch')
													setPreviewIndex(moves.indexOf(move));
											}}
											onClick={() => onMoveClick(move.moveId)}
										>
											{move.san}
											<MoveMarks move={move} isDraw={drawn.has(move.moveId)} />
										</button>
										<TranspositionMark
											elsewhere={transpositions.get(move.moveId)}
											onFollow={onFollow}
										/>
									</span>
								) : (
									// A row holds at least one move, so a single gap key is enough.
									<span key="gap" className="cs-map-sheet-gap" aria-hidden="true">
										{'\u2026'}
									</span>
								)
							)}
						</React.Fragment>
					))}
				</div>
			</div>

			{state.isHole && (
				<p className="cs-map-card-note">No reply recorded yet.</p>
			)}
		</div>
	);
};

interface MoveMapProps {
	scope: Scope;
	tree: MoveTree;
	rootFEN: string;
	title: string | null;
	mergedLines?: readonly MergedSourceLine[];
	mergedSources?: readonly MergedRepertoireSource[];
	currentMoveId: string | null;
	firstPlayer: string;
	initialMoveNumber: number;
	/** The side the repertoire is written for, taken from the board's orientation. */
	userColor: 'w' | 'b';
	/** The repertoire's own board theme, so the map does not show a different one. */
	boardColor: BoardColor;
	loadStats: () => Promise<Record<string, MoveDrillStats>>;
	onSelectMove: (moveId: string) => void;
	onSelectSources: (
		sources: MergedRepertoireSource[],
		thumbnail: HTMLButtonElement
	) => void;
	/** Writes the diagram out as a canvas file, answering where it went. */
	onExport: (canvas: JsonCanvas) => Promise<string>;
}

/**
 * The repertoire as a diagram: one card per run of moves with no choice in it, and a
 * fork wherever the line branches.
 *
 * Read left to right, a card is a stretch of play nobody had to decide anything
 * in, and the columns are the points where the opponent did. That is the shape
 * a repertoire actually has, and it is the one thing the move list cannot show:
 * there, a branch is an indent that could be one move or forty.
 */
export const MoveMap = ({
	scope,
	tree,
	rootFEN,
	title,
	mergedLines,
	mergedSources,
	currentMoveId,
	firstPlayer,
	initialMoveNumber,
	userColor,
	boardColor,
	loadStats,
	onSelectMove,
	onSelectSources,
	onExport,
}: MoveMapProps) => {
	const [stats, setStats] = useState<Record<string, MoveDrillStats>>({});
	const [heights, setHeights] = useState<Record<string, number>>({});
	const [view, setView] = useState({ x: 0, y: 0, z: 1 });

	const viewportRef = useRef<HTMLDivElement>(null);
	const cardsRef = useRef(new Map<string, HTMLDivElement>());
	const stepPreviewRef = useRef<StepPreview | null>(null);
	const hasFittedRef = useRef(false);
	const pannedRef = useRef(false);

	useEffect(() => {
		const resumeRepertoireKeys = suspendRepertoireKeys();
		const step = (offset: -1 | 1): false | void => {
			const stepPreview = stepPreviewRef.current;

			if (!stepPreview) return;

			stepPreview(offset);

			return false;
		};
		const previous = scope.register([], 'ArrowLeft', () => step(-1));
		const next = scope.register([], 'ArrowRight', () => step(1));

		return () => {
			scope.unregister(previous);
			scope.unregister(next);
			resumeRepertoireKeys();
		};
	}, [scope]);

	// The diagram draws without them and colours in when they arrive; a repertoire
	// never drilled has none to wait for.
	useEffect(() => {
		let cancelled = false;

		loadStats()
			.then((loaded) => {
				if (!cancelled) setStats(loaded);
			})
			.catch((e) =>
				console.error('chess-repertoire: could not read the drill history', e)
			);

		return () => {
			cancelled = true;
		};
	}, [loadStats]);

	const root = useMemo(() => buildSegments(tree), [tree]);
	const cardTitles = useMemo(
		() => (root ? mapCardTitles(root, title, mergedLines) : undefined),
		[mergedLines, root, title]
	);
	const cardSources = useMemo(
		() => (root ? mapCardSources(root, mergedSources) : undefined),
		[mergedSources, root]
	);
	const excluded = useMemo(() => collectExcludedMoveIds(tree), [tree]);
	const drawn = useMemo(
		() => collectDrawnMoveIds(tree, rootFEN),
		[rootFEN, tree]
	);
	const transpositions = useMemo(
		() => (root ? findTranspositions(root) : new Map<string, Transposition[]>()),
		[root]
	);

	const layout = useMemo(() => {
		if (!root) return null;

		return layoutSegments(root, heights, {
			cardWidth: CARD_WIDTH,
			gapX: GAP_X,
			gapY: GAP_Y,
			defaultHeight: DEFAULT_HEIGHT,
		});
	}, [heights, root]);

	// Cards size themselves to their content, so the packing needs their real
	// heights. Measure after paint and lay out again if anything moved.
	useLayoutEffect(() => {
		const measured: Record<string, number> = {};
		let changed = false;

		for (const [id, element] of cardsRef.current) {
			measured[id] = element.offsetHeight;

			if (heights[id] !== measured[id]) changed = true;
		}

		if (changed || Object.keys(heights).length !== cardsRef.current.size)
			setHeights(measured);
		// A title can wrap and resize a card without changing its moves.
		// Measuring the same cards twice settles rather than loops.
	}, [cardTitles, heights, layout]);

	const fit = useCallback(() => {
		const viewport = viewportRef.current;

		if (!viewport || !layout) return;

		const zoom = clamp(
			Math.min(
				(viewport.clientWidth - FIT_PADDING * 2) / layout.width,
				(viewport.clientHeight - FIT_PADDING * 2) / layout.height,
				MAX_FIT_ZOOM
			),
			MIN_ZOOM,
			MAX_ZOOM
		);

		setView({
			z: zoom,
			x: (viewport.clientWidth - layout.width * zoom) / 2,
			y: (viewport.clientHeight - layout.height * zoom) / 2,
		});
	}, [layout]);

	// Frame the whole thing once, after the first measured layout rather than
	// the guessed one, then leave the view alone.
	useEffect(() => {
		if (hasFittedRef.current || !layout || !Object.keys(heights).length) return;

		hasFittedRef.current = true;
		fit();
	}, [fit, heights, layout]);

	// Native listener rather than onWheel: React attaches wheel handlers
	// passively, and a passive one cannot stop the modal scrolling underneath.
	useEffect(() => {
		const viewport = viewportRef.current;

		if (!viewport) return;

		const onWheel = (event: WheelEvent) => {
			event.preventDefault();

			const rect = viewport.getBoundingClientRect();
			const pointerX = event.clientX - rect.left;
			const pointerY = event.clientY - rect.top;

			setView((current) => {
				const zoom = clamp(
					current.z * Math.exp(-event.deltaY * 0.0015),
					MIN_ZOOM,
					MAX_ZOOM
				);
				const ratio = zoom / current.z;

				// Keep whatever is under the pointer under the pointer.
				return {
					z: zoom,
					x: pointerX - (pointerX - current.x) * ratio,
					y: pointerY - (pointerY - current.y) * ratio,
				};
			});
		};

		viewport.addEventListener('wheel', onWheel, { passive: false });

		return () => viewport.removeEventListener('wheel', onWheel);
	}, []);

	const onPointerDown = useCallback((event: React.PointerEvent) => {
		if (event.button !== 0) return;

		let lastX = event.clientX;
		let lastY = event.clientY;

		pannedRef.current = false;

		const onPointerMove = (moveEvent: PointerEvent) => {
			const { clientX, clientY } = moveEvent;
			const dx = clientX - lastX;
			const dy = clientY - lastY;

			// A few pixels of slop, so a click that wobbles is still a click.
			if (!pannedRef.current && Math.abs(dx) + Math.abs(dy) < 4) return;

			lastX = clientX;
			lastY = clientY;
			pannedRef.current = true;

			setView((current) => ({ ...current, x: current.x + dx, y: current.y + dy }));
		};

		const onPointerUp = () => {
			window.removeEventListener('pointermove', onPointerMove);
			window.removeEventListener('pointerup', onPointerUp);
		};

		window.addEventListener('pointermove', onPointerMove);
		window.addEventListener('pointerup', onPointerUp);
	}, []);

	/**
	 * Brings a card to the middle of the viewport at the current zoom. Following
	 * a transposition is navigation inside the diagram, so the map neither
	 * closes nor rescales - only the view moves.
	 */
	const focusSegment = useCallback(
		(segmentId: string) => {
			const viewport = viewportRef.current;
			const node = layout?.nodes.find(
				(candidate) => candidate.segment.id === segmentId
			);

			if (!viewport || !node) return;

			setView((current) => ({
				...current,
				x: viewport.clientWidth / 2 - (node.x + CARD_WIDTH / 2) * current.z,
				y: viewport.clientHeight / 2 - (node.y + node.height / 2) * current.z,
			}));
		},
		[layout]
	);

	const zoomBy = useCallback((factor: number) => {
		const viewport = viewportRef.current;

		if (!viewport) return;

		const centreX = viewport.clientWidth / 2;
		const centreY = viewport.clientHeight / 2;

		setView((current) => {
			const zoom = clamp(current.z * factor, MIN_ZOOM, MAX_ZOOM);
			const ratio = zoom / current.z;

			return {
				z: zoom,
				x: centreX - (centreX - current.x) * ratio,
				y: centreY - (centreY - current.y) * ratio,
			};
		});
	}, []);

	/**
	 * The same facts the cards are drawn from, in the shape the canvas writer
	 * wants. Built here rather than in the writer so the file says exactly what
	 * the diagram says.
	 */
	const canvasCards = useMemo((): CanvasCard[] => {
		if (!layout) return [];

		return layout.nodes.map(({ segment }) => {
			const state = segmentState(segment, excluded, stats, userColor);
			const rows = toScoresheet(segment, (ply) =>
				moveNumberAtPly(ply, firstPlayer, initialMoveNumber)
			);

			return {
				segmentId: segment.id,
				fen: segment.moves[0]?.after ?? rootFEN,
				flipped: userColor === 'b',
				heading: cardHeading(rows, cardTitles?.get(segment.id)),
				rows: rows.map((row) => ({
					number: row.number,
					white: labelled(row.white, drawn),
					black: labelled(row.black, drawn),
				})),
				state: stateTitle(state),
				color: STATE_COLORS[stateClass(state)],
			};
		});
	}, [
		cardTitles,
		drawn,
		excluded,
		firstPlayer,
		initialMoveNumber,
		layout,
		rootFEN,
		stats,
		userColor,
	]);

	const onExportClick = useCallback(async () => {
		if (!layout) return;

		await onExport(toCanvas(layout, canvasCards));
	}, [canvasCards, layout, onExport]);

	const onMoveClick = useCallback(
		(moveId: string) => {
			// The pointer that just finished a pan is not choosing a move.
			if (pannedRef.current) return;

			onSelectMove(moveId);
		},
		[onSelectMove]
	);

	if (!root || !layout)
		return (
			<div className="cs-map">
				<p className="cs-empty-state">
					This repertoire has no moves to map yet. Play a move on the board to start
					the line.
				</p>
			</div>
		);

	return (
		<div className="cs-map">
			<div className="cs-map-toolbar">
				<span className="cs-map-title">{title || 'Repertoire map'}</span>
				<span className="cs-map-legend">
					<span className="cs-map-key is-known" /> drilled
					<span className="cs-map-key is-shaky" /> shaky
					<span className="cs-map-key is-untested" /> new
					<span className="cs-map-key is-hole" /> no reply
					<span className="cs-map-key is-excluded" /> excluded
					<span className="cs-map-key is-transposition">{'\u21c4'}</span> transposes
				</span>
				<span className="cs-map-spacer" />
				<button
					className="cs-icon-button"
					title="Zoom out"
					onClick={() => zoomBy(1 / 1.25)}
				>
					<ZoomOut size={16} />
				</button>
				<button
					className="cs-icon-button"
					title="Zoom in"
					onClick={() => zoomBy(1.25)}
				>
					<ZoomIn size={16} />
				</button>
				<button className="cs-icon-button" title="Fit to view" onClick={fit}>
					<Maximize2 size={16} />
				</button>
				<button
					className="cs-icon-button"
					title="Export as an Obsidian canvas"
					onClick={() => void onExportClick()}
				>
					<LayoutGrid size={16} />
				</button>
			</div>

			<div
				className="cs-map-viewport"
				ref={viewportRef}
				onPointerDown={onPointerDown}
			>
				<div
					className="cs-map-world"
					style={{
						transform: `translate(${view.x}px, ${view.y}px) scale(${view.z})`,
					}}
				>
					<svg className="cs-map-edges" width={layout.width} height={layout.height}>
						{layout.edges.map(({ from, to }) => {
							const x1 = from.x + CARD_WIDTH;
							const y1 = from.y + from.height / 2;
							const x2 = to.x;
							const y2 = to.y + to.height / 2;
							const bend = GAP_X / 2;

							return (
								<path
									key={`${from.segment.id}-${to.segment.id}`}
									className="cs-map-edge"
									d={`M ${x1} ${y1} C ${x1 + bend} ${y1}, ${
										x2 - bend
									} ${y2}, ${x2} ${y2}`}
								/>
							);
						})}
					</svg>

					{layout.nodes.map((node) => {
						const { segment } = node;
						const state = segmentState(segment, excluded, stats, userColor);
						const firstMove = segment.moves[0];
						const rows = toScoresheet(segment, (ply) =>
							moveNumberAtPly(ply, firstPlayer, initialMoveNumber)
						);
						const holdsCurrent = segment.moves.some(
							(move) => move.moveId === currentMoveId
						);
						const sources = cardSources?.get(segment.id);
						const sourceAction =
							sources?.size === 1
								? 'Open the source repertoire'
								: 'Choose a source repertoire';
						const sourceButton = sources ? (
							<button
								type="button"
								className="cs-map-source-button"
								onClick={(event) => {
									if (event.detail && pannedRef.current) return;

									onSelectSources([...sources.values()], event.currentTarget);
								}}
							>
								{sourceAction} (
								{firstMove
									? `After ${rows[0].number}${
											firstMove.color === 'b' ? '...' : '.'
									  } ${firstMove.san}`
									: 'Starting position'}
								)
							</button>
						) : null;

						return (
							<MapCard
								key={segment.id}
								node={node}
								rows={rows}
								title={cardTitles?.get(segment.id)}
								state={state}
								holdsCurrent={holdsCurrent}
								cardRef={(element) => {
									if (element) cardsRef.current.set(segment.id, element);
									else cardsRef.current.delete(segment.id);
								}}
								stepPreviewRef={stepPreviewRef}
								rootFEN={rootFEN}
								flipped={userColor === 'b'}
								boardColor={boardColor}
								sourceButton={sourceButton}
								excluded={excluded}
								drawn={drawn}
								transpositions={transpositions}
								onMoveClick={onMoveClick}
								onFollow={focusSegment}
							/>
						);
					})}
				</div>
			</div>
		</div>
	);
};
