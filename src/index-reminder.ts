export const INDEX_REMINDER_INTERVAL = 7 * 24 * 60 * 60 * 1000;

export function indexReminderDue(saved: string, now = Date.now()): boolean {
	const time = Date.parse(saved);
	return !Number.isFinite(time) || now - time >= INDEX_REMINDER_INTERVAL;
}
