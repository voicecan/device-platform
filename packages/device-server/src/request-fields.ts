import type { FastifyRequest } from 'fastify';
import { HttpError } from './http-error.js';

type Row = Record<string, unknown>;

/**
 * Read the request body as a field bag.
 *
 * OAuth token and revocation endpoints take `application/x-www-form-urlencoded`
 * per RFC 6749, so those routes opt into form parsing; everything else expects a
 * JSON object.
 */
export function bodyOf(request: FastifyRequest, options: { form?: boolean } = {}): Row {
  if (options.form && typeof request.body === 'string') return Object.fromEntries(new URLSearchParams(request.body));
  if (!request.body || typeof request.body !== 'object' || Array.isArray(request.body)) {
    throw new HttpError(400, 'INVALID_REQUEST', options.form ? 'Request body is required' : 'JSON object required');
  }
  return request.body as Row;
}

export function requiredString(body: Row, key: string, maximum = 512): string {
  const value = body[key];
  if (typeof value !== 'string' || !value.trim() || value.length > maximum) throw new HttpError(400, 'INVALID_REQUEST', `${key} is required`);
  return value.trim();
}

export function optionalString(body: Row, key: string, maximum = 512): string | null {
  const value = body[key];
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || value.length > maximum) throw new HttpError(400, 'INVALID_REQUEST', `${key} is invalid`);
  return value.trim();
}

export function stringArray(body: Row, key: string, maximum = 100): string[] {
  const value = body[key];
  if (!Array.isArray(value) || value.length > maximum || value.some((item) => typeof item !== 'string' || !item || item.length > 500)) {
    throw new HttpError(400, 'INVALID_REQUEST', `${key} must be a string array`);
  }
  return [...new Set(value as string[])];
}

export function integer(body: Row, key: string, fallback: number, minimum: number, maximum: number): number {
  const value = body[key] === undefined ? fallback : Number(body[key]);
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new HttpError(400, 'INVALID_REQUEST', `${key} must be between ${minimum} and ${maximum}`);
  }
  return value;
}

/** Parse a JSON column that should hold a list of strings; anything else is empty. */
export function parseJsonArray(value: unknown): string[] {
  try {
    const parsed = JSON.parse(String(value));
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}
