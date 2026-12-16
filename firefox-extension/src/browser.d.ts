interface ExtensionSender {
	id?: string;
	url?: string;
	frameId?: number;
	documentId?: string;
	tab?: { id?: number; url?: string };
}
interface ExtensionTab { id?: number; url?: string }
interface ScriptRegistration { id: string; matches?: string[]; js?: string[]; runAt?: "document_idle" }
interface PermissionEvent { addListener(listener: (permissions: { origins?: string[] }) => void): void }
declare const browser: {
	runtime: {
		id: string;
		getURL(path: string): string;
		openOptionsPage(): Promise<void>;
		sendMessage(message: unknown): Promise<unknown>;
		onMessage: { addListener(listener: (message: unknown, sender: ExtensionSender) => Promise<unknown> | undefined): void };
		onInstalled: { addListener(listener: (details: { reason: string }) => void): void };
	};
	storage: { local: {
		get(key: string): Promise<Record<string, unknown>>;
		set(values: Record<string, unknown>): Promise<void>;
		remove(key: string): Promise<void>;
	} };
	tabs: {
		create(options: { url: string; active?: boolean }): Promise<ExtensionTab>;
		remove(tabId: number): Promise<void>;
		get(tabId: number): Promise<ExtensionTab>;
		query(query: { active?: boolean; currentWindow?: boolean }): Promise<ExtensionTab[]>;
		sendMessage(tabId: number, message: unknown): Promise<unknown>;
		onUpdated: { addListener(listener: (tabId: number, change: { url?: string; status?: string }) => void): void };
		onRemoved: { addListener(listener: (tabId: number) => void): void };
	};
	permissions: {
		contains(permissions: { origins: string[] }): Promise<boolean>;
		request(permissions: { origins: string[] }): Promise<boolean>;
		remove(permissions: { origins: string[] }): Promise<boolean>;
		onAdded: PermissionEvent;
		onRemoved: PermissionEvent;
	};
	scripting: {
		getRegisteredContentScripts(): Promise<ScriptRegistration[]>;
		registerContentScripts(scripts: ScriptRegistration[]): Promise<void>;
		unregisterContentScripts(filter: { ids: string[] }): Promise<void>;
		executeScript(options: { target: { tabId: number }; files: string[] }): Promise<unknown>;
	};
};

declare module "*.css" { const contents: string; export default contents; }
