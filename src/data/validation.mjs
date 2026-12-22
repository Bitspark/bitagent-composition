import { canonicalJson } from './json.mjs';
import { fail, isRecord } from './errors.mjs';

export const hasOwn = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
export { isRecord };
export const record = (value, path) => { if (!isRecord(value)) fail('schema_invalid', 'must be an object', path); return value; };
export const array = (value, path) => { if (!Array.isArray(value)) fail('schema_invalid', 'must be an array', path); return value; };
export const text = (value, path) => { if (typeof value !== 'string' || value.trim() === '') fail('schema_invalid', 'must be a non-empty string', path); return value; };
export const integer = (value, path, min = 0) => { if (!Number.isInteger(value) || value < min) fail('schema_invalid', `must be an integer >= ${min}`, path); return value; };
export const unknown = (value, allowed, path) => { for (const key of Object.keys(value)) if (!allowed.has(key)) fail('unknown_field', `unknown field ${key}`, `${path}.${key}`); };
export const digest = (value, path) => { if (typeof value !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(value)) fail('digest_invalid', 'must be a sha256: digest', path); return value; };
export const sha1 = (value, path) => { if (typeof value !== 'string' || !/^[0-9a-f]{40}$/.test(value)) fail('source_invalid', 'must be a full 40-character lowercase commit', path); return value; };
export const safePath = (value, path) => { text(value, path); if (value.includes('\0') || /^[A-Za-z]:[\\/]/.test(value) || value.startsWith('/') || value.startsWith('\\') || value.split(/[\\/]+/).includes('..')) fail('unsafe_output_path', 'must be a relative path without traversal', path); return value; };
export const symlinkTarget = (value, path) => { text(value, path); if (value.length === 0 || value.includes('\0') || value.includes('\\') || value.startsWith('/') || /^[A-Za-z]:/.test(value)) fail('unsafe_output_path', 'must be a non-empty relative POSIX path', path); return value; };
export const dateTime = (value, path) => { text(value, path); if (Number.isNaN(Date.parse(value))) fail('schema_invalid', 'must be an ISO date-time', path); return value; };
export const uniqueStrings = (values, path) => { const seen = new Set(); values.forEach((value, index) => { text(value, `${path}[${index}]`); if (seen.has(value)) fail('duplicate_entry', `duplicate value ${value}`, `${path}[${index}]`); seen.add(value); }); };
export const compareCodeUnits = (left, right) => { const length = Math.min(left.length, right.length); for (let index = 0; index < length; index += 1) { const difference = left.charCodeAt(index) - right.charCodeAt(index); if (difference !== 0) return difference; } return left.length - right.length; };
export const sortSet = (values) => [...values].sort((left, right) => compareCodeUnits(canonicalJson(left), canonicalJson(right)));
