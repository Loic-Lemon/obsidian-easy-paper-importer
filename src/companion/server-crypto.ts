import { createHash, createHmac, timingSafeEqual } from "crypto";
import { Buffer } from "buffer";

export function bodyHash(body: Uint8Array | string): string {
	return createHash("sha256").update(body).digest("hex");
}

export function sign(secret: string, value: string): string {
	return createHmac("sha256", Buffer.from(secret, "hex")).update(value).digest("hex");
}

export function matchesProof(expected: string, actual: string): boolean {
	return /^[a-f0-9]{64}$/.test(actual) && timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(actual, "hex"));
}
