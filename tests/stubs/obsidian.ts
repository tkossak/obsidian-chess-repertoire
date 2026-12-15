import type { KeymapEventHandler, Scope } from 'obsidian';

// The `obsidian` package ships types and nothing else, so anything importing a
// value from it cannot be bundled for `node --test`. This stands in for the
// handful of helpers the tested modules actually call; everything else in the
// API is reached through interfaces the tests fake themselves.

/**
 * Obsidian's own `normalizePath`: forward slashes, no repeats, no leading or
 * trailing slash, non-breaking spaces folded to ordinary ones, NFC.
 */
export const normalizePath = (path: string): string =>
	path
		.replace(/([\\/])+/g, '/')
		.replace(/(^\/+|\/+$)/g, '')
		.replace(/\u00A0|\u202F/g, ' ')
		.normalize('NFC') || '/';

/** The unmodified key bindings a modal delivers to a rendered map. */
export const createModalScope = (document: Document): Scope => {
	const listeners = new Map<KeymapEventHandler, (event: KeyboardEvent) => void>();
	const scope: Scope = {
		register(modifiers, key, handle) {
			const binding = { scope, key, modifiers: modifiers?.join(',') ?? null };
			const listener = (event: KeyboardEvent) => {
				if (
					event.key !== key ||
					event.defaultPrevented ||
					event.altKey ||
					event.ctrlKey ||
					event.metaKey ||
					event.shiftKey
				)
					return;

				if (handle(event, { ...binding, vkey: event.key }) === false)
					event.preventDefault();
			};

			document.addEventListener('keydown', listener);
			listeners.set(binding, listener);

			return binding;
		},
		unregister(binding) {
			const listener = listeners.get(binding);

			if (listener) document.removeEventListener('keydown', listener);

			listeners.delete(binding);
		},
	};

	return scope;
};
