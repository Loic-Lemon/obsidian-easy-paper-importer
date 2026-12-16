import { publisherForPage } from "../../src/publishers";

const KEY = "customSites";
const PREFIX = "custom-site-";

/** Only public-looking, exact HTTPS hostnames can be enabled by the user. */
export function customHost(value: string): string | null {
	try {
		const url = new URL(value);
		const host = url.hostname;
		if (url.protocol !== "https:" || url.username || url.password || url.port || host.endsWith(".") ||
			!host.includes(".") || /^\d+(?:\.\d+){3}$/.test(host) || host.includes(":") ||
			/(?:^|\.)(?:localhost|local|internal|test|invalid)$/.test(host) ||
			!host.split(".").every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return null;
		return host;
	} catch { return null; }
}

export function origin(host: string): string { return `https://${host}/*`; }

export async function storedSites(): Promise<string[]> {
	const value = (await browser.storage.local.get(KEY))[KEY];
	if (!Array.isArray(value)) return [];
	return [...new Set(value.filter((host): host is string => typeof host === "string" && customHost(`https://${host}/`) === host && !publisherForPage(`https://${host}/`)))];
}

export async function authorizedSite(url: string): Promise<boolean> {
	if (publisherForPage(url)) return browser.permissions.contains({ origins: [origin(new URL(url).hostname)] });
	const host = customHost(url);
	return !!host && (await storedSites()).includes(host) && await browser.permissions.contains({ origins: [origin(host)] });
}

export async function saveSites(sites: string[]): Promise<void> { await browser.storage.local.set({ [KEY]: sites }); }

/** Registrations persist across Firefox restarts and are rebuilt from live grants. */
export async function reconcileSites(): Promise<void> {
	const sites = await storedSites();
	const granted: string[] = [];
	for (const host of sites) if (await browser.permissions.contains({ origins: [origin(host)] })) granted.push(host);
	const existing = await browser.scripting.getRegisteredContentScripts();
	const ours = existing.filter(item => item.id.startsWith(PREFIX));
	const desired = new Map(granted.map(host => [PREFIX + host, host]));
	const remove = ours.filter(item => !desired.has(item.id)).map(item => item.id);
	if (remove.length) await browser.scripting.unregisterContentScripts({ ids: remove });
	const existingIds = new Set(ours.map(item => item.id));
	const add = [...desired].filter(([id]) => !existingIds.has(id)).map(([id, host]) => ({ id, matches: [origin(host)], js: ["content.js"], runAt: "document_idle" as const }));
	if (add.length) await browser.scripting.registerContentScripts(add);
}
