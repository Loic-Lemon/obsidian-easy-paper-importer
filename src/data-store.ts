import type { Plugin } from "obsidian";

const pending = new WeakMap<Plugin, Promise<void>>();

/** Serialize read-modify-write operations on the plugin's shared data file. */
export function updatePluginData(plugin: Plugin, update: (data: Record<string, unknown>) => Record<string, unknown>): Promise<void> {
	const previous = pending.get(plugin) ?? Promise.resolve();
	const next = previous.catch(() => {}).then(async () => {
		const data = (await plugin.loadData()) as Record<string, unknown> | null ?? {};
		await plugin.saveData(update(data));
	});
	pending.set(plugin, next);
	return next;
}
