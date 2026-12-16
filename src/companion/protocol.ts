export const PROTOCOL_VERSION = 1;
export const DEFAULT_PORT = 27124;
export const MAX_PDF_BYTES = 50 * 1024 * 1024;
export const MAX_CHUNK_BYTES = 1024 * 1024;
export const MAX_JSON_BYTES = 16 * 1024;

export interface CompanionConfig {
	version: 1;
	vault: string;
	vaultKey: string;
	port: number;
	secret: string;
}

export interface ImportReply {
	jobId: string;
	filePath: string;
	title: string;
	existing: boolean;
	pdfStatus: "needed" | "saved" | "disabled" | "failed";
}

/** Connection setup contains only this plugin's pairing data, never a website session. */
export function validateCompanionConfig(value: unknown): CompanionConfig {
	const fail = () => { throw new Error("Invalid connection setup. Copy it again from Obsidian."); };
	if (!value || typeof value !== "object" || Array.isArray(value)) return fail();
	const config = value as Record<string, unknown>;
	if (Object.keys(config).some(key => !["version", "vault", "vaultKey", "port", "secret"].includes(key)) ||
		config.version !== PROTOCOL_VERSION || typeof config.vault !== "string" || !config.vault.trim() ||
		config.vault.length > 256 || Array.from(config.vault).some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127) ||
		typeof config.vaultKey !== "string" || !/^[a-f0-9]{32}$/.test(config.vaultKey) ||
		typeof config.secret !== "string" || !/^[a-f0-9]{64}$/.test(config.secret) ||
		typeof config.port !== "number" || !Number.isInteger(config.port) || config.port < 1024 || config.port > 65535) return fail();
	return { version: PROTOCOL_VERSION, vault: config.vault, vaultKey: config.vaultKey, port: config.port, secret: config.secret };
}
