import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const serviceUrl = (name, fallback) =>
	(process.env[`OPENFILM_${name}_URL`]?.trim() || fallback).replace(/\/+$/, '');

export async function legacyProviderKey({ id, env }) {
	// Existing API profiles can still resolve older saved credentials, without a Studio installation.
	const file = join(process.env.OPENFILM_HOME || join(homedir(), '.openfilm'), 'providers.json');
	const settings = await readFile(file, 'utf8').then(JSON.parse).catch(() => undefined);
	const key = settings?.keys?.[id];
	if (typeof key === 'string' && key) return key;
	if (Array.isArray(settings?.off) && settings.off.includes(id)) return undefined;
	return process.env[env]?.trim();
}
