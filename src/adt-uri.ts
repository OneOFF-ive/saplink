import { AppError } from './errors.js';

export function adtUri(uri: string): string {
  if (!uri.startsWith('/sap/bc/adt/') || /[?#\\\s]/.test(uri)) throw new AppError('INVALID_URI', 'Use an ADT relative object URI');
  let decoded: string;
  try { decoded = decodeURIComponent(uri); } catch { throw new AppError('INVALID_URI', 'Invalid URI encoding'); }
  if (decoded.includes('%') || decoded.includes('\\') || /[?#\x00-\x20]/.test(decoded) || decoded.split('/').some(s => s === '.' || s === '..')) {
    throw new AppError('INVALID_URI', 'Unsafe ADT URI');
  }
  return uri;
}

export function programUri(uri: string): string {
  adtUri(uri);
  if (!/^\/sap\/bc\/adt\/(?:programs\/(?:programs|includes)\/[a-zA-Z0-9_%]+|functions\/groups\/[a-zA-Z0-9_%]+(?:\/(?:fmodules|includes)\/[a-zA-Z0-9_%]+)?)(?:\/source\/main)?$/.test(uri)) {
    throw new AppError('CAPABILITY_UNSUPPORTED', 'Unsupported ABAP source object URI');
  }
  return uri.replace(/\/source\/main$/, '');
}

export function functionGroupUri(uri: string): string {
  const object = programUri(uri);
  const match = object.match(/^(\/sap\/bc\/adt\/functions\/groups\/[a-zA-Z0-9_%]+)(?:\/(?:fmodules|includes)\/[^/]+)?$/);
  if (!match) throw new AppError('INVALID_URI', 'Use a function group or member URI');
  return match[1];
}

const ddicSourcePath = /^\/sap\/bc\/adt\/ddic\/(?:structures|tables)\/([a-z0-9_]+)(?:\/source\/main)?$/i;
export function ddicUriName(uri: string) {
  return ddicSourcePath.exec(uri)?.[1].toUpperCase();
}

// A registered namespace is encoded inside the name, never a separate path segment.
export function ooTarget(uri: string) {
  const match = /^\/sap\/bc\/adt\/oo\/(classes|interfaces)\/((?:%2[fF][a-zA-Z0-9_]+%2[fF])?[a-zA-Z0-9_]+)(?:\/source\/main)?$/.exec(uri);
  if (!match) return undefined;
  return {
    object: uri.replace(/\/source\/main$/, ''),
    type: match[1] === 'classes' ? 'CLAS/OC' : 'INTF/OI',
    name: decodeURIComponent(match[2]).toUpperCase()
  };
}

export type OoKind = 'class' | 'interface';
export function ooCreationUri(kind: OoKind, name: string) {
  return '/sap/bc/adt/oo/' + (kind === 'class' ? 'classes/' : 'interfaces/') + encodeURIComponent(name.toLowerCase());
}

export function classInclude(uri: string) {
  const match = /^(.*)\/includes\/(definitions|implementations|macros|testclasses)$/.exec(uri);
  if (!match) return;
  const owner = ooTarget(match[1]);
  if (owner?.type === 'CLAS/OC' && owner.object === match[1])
    return { owner: owner.object, kind: match[2] };
}

export function transportObjectUri(uri: string) {
  const include = classInclude(uri);
  if (include) return include.owner;
  return ooTarget(uri)?.object ?? programUri(uri);
}

export function sourceObjectUri(uri: string) {
  if (classInclude(uri)) return uri;
  return ddicUriName(uri) ? adtUri(uri).replace(/\/source\/main$/i,'') : transportObjectUri(uri);
}
