import { fail, isRecord } from './errors.mjs';

const compareCodeUnits = (left, right) => {
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const difference = left.charCodeAt(index) - right.charCodeAt(index);
    if (difference !== 0) return difference;
  }
  return left.length - right.length;
};

function scanJson(source, name) {
  let index = 0;
  const whitespace = () => { while (index < source.length && /\s/.test(source[index])) index += 1; };
  const scanString = () => {
    const start = index++;
    while (index < source.length) {
      const character = source[index++];
      if (character === '\\') { if (index >= source.length) fail('json_invalid', 'unterminated escape', name); index += source[index] === 'u' ? 5 : 1; }
      else if (character === '"') { try { return JSON.parse(source.slice(start, index)); } catch { fail('json_invalid', 'invalid string escape', name); } }
      else if (character < ' ') fail('json_invalid', 'control character in string', name);
    }
    fail('json_invalid', 'unterminated string', name);
  };
  const scanValue = () => {
    whitespace();
    const character = source[index];
    if (character === '"') { scanString(); return; }
    if (character === '{') { scanObject(); return; }
    if (character === '[') { scanArray(); return; }
    if (source.startsWith('true', index)) { index += 4; return; }
    if (source.startsWith('false', index)) { index += 5; return; }
    if (source.startsWith('null', index)) { index += 4; return; }
    const match = source.slice(index).match(/^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/);
    if (!match) fail('json_invalid', 'invalid JSON value', name);
    index += match[0].length;
  };
  const scanObject = () => {
    index += 1; whitespace(); const keys = new Set();
    if (source[index] === '}') { index += 1; return; }
    while (index < source.length) {
      whitespace(); if (source[index] !== '"') fail('json_invalid', 'object key must be a string', name);
      const key = scanString(); if (keys.has(key)) fail('duplicate_key', `duplicate object key ${key}`, name); keys.add(key);
      whitespace(); if (source[index++] !== ':') fail('json_invalid', 'expected colon after object key', name); scanValue(); whitespace();
      if (source[index] === '}') { index += 1; return; }
      if (source[index++] !== ',') fail('json_invalid', 'expected comma in object', name);
    }
    fail('json_invalid', 'unterminated object', name);
  };
  const scanArray = () => {
    index += 1; whitespace(); if (source[index] === ']') { index += 1; return; }
    while (index < source.length) { scanValue(); whitespace(); if (source[index] === ']') { index += 1; return; } if (source[index++] !== ',') fail('json_invalid', 'expected comma in array', name); }
    fail('json_invalid', 'unterminated array', name);
  };
  scanValue(); whitespace(); if (index !== source.length) fail('json_invalid', 'unexpected trailing JSON', name);
}

export function parseJson(source, name = 'JSON') {
  if (typeof source !== 'string') fail('json_invalid', 'must be text', name);
  scanJson(source, name);
  try { return JSON.parse(source); } catch (error) { fail('json_invalid', error.message, name); }
}

export function canonicalJson(value) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') { if (!Number.isFinite(value)) fail('schema_invalid', 'canonical values require finite numbers'); return JSON.stringify(value); }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (isRecord(value)) {
    const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort(compareCodeUnits);
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  fail('schema_invalid', `canonical values cannot contain ${typeof value}`);
}