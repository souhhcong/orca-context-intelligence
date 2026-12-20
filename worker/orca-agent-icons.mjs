// Each coding agent's logo as Orca draws it in its sidebar, read from the Orca
// app installed on this computer (nothing of Orca's ships with the plugin).
//
// Orca's AgentIcon module draws an agent one of two ways:
//   - a small React SVG component (Claude, Codex, Copilot…), rebuilt here
//     into a standalone SVG from its literal <path>/<circle>/<rect> elements;
//   - an image in a table of agent -> data URL or asset file (Antigravity,
//     Gemini, Kimi…).
// Anything this can't resolve (a new Orca build laid out differently, an
// agent with no logo) yields null, and the panel shows the agent's tag.
import { readRendererAsset } from './orca-bots.mjs';

const SHAPES = new Set(['path', 'circle', 'rect', 'ellipse', 'polygon', 'polyline', 'line']);
// Attributes worth keeping, as React names them; anything else is dropped.
const ATTRS = new Map([
  ['d', 'd'], ['fill', 'fill'], ['fillRule', 'fill-rule'], ['clipRule', 'clip-rule'], ['fillOpacity', 'fill-opacity'],
  ['opacity', 'opacity'], ['stroke', 'stroke'], ['strokeWidth', 'stroke-width'], ['strokeLinecap', 'stroke-linecap'],
  ['strokeLinejoin', 'stroke-linejoin'], ['transform', 'transform'], ['cx', 'cx'], ['cy', 'cy'], ['r', 'r'],
  ['rx', 'rx'], ['ry', 'ry'], ['x', 'x'], ['y', 'y'], ['width', 'width'], ['height', 'height'], ['points', 'points'],
  ['x1', 'x1'], ['y1', 'y1'], ['x2', 'x2'], ['y2', 'y2']
]);
const ROOT_ATTRS = new Set(['fill', 'fillRule', 'clipRule', 'stroke', 'strokeWidth', 'strokeLinecap', 'strokeLinejoin']);
const MIME = { png: 'image/png', webp: 'image/webp', svg: 'image/svg+xml', jpg: 'image/jpeg', jpeg: 'image/jpeg' };

let cache = { version: '', icons: new Map() };

function escapeAttr(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function textOf(asset) {
  return asset?.bytes ? asset.bytes.toString('utf8') : '';
}

/** `import{a as r,l}from"./x.js"` -> local name -> { file, name }. */
function parseImports(source) {
  const imports = new Map();
  for (const [, list, file] of source.matchAll(/import\{([^}]*)\}from"\.\/([^"]+)"/g)) {
    for (const part of list.split(',')) {
      const [exported, local = exported] = part.trim().split(/\s+as\s+/);
      if (exported) imports.set(local.trim(), { file, name: exported.trim() });
    }
  }
  return imports;
}

/** `export{t as n,e as r}` -> exported name -> local name. */
function parseExports(source) {
  const exports = new Map();
  for (const [, list] of source.matchAll(/export\{([^}]*)\}/g)) {
    for (const part of list.split(',')) {
      const [local, exported = local] = part.trim().split(/\s+as\s+/);
      if (local) exports.set(exported.trim(), local.trim());
    }
  }
  return exports;
}

/** A module-level `name=`data:…`` or `name=new URL(`file`,…)` as a data URL. */
function localImage(source, name) {
  const id = name.replace(/\$/g, '\\$');
  const data = new RegExp(`(?:^|[,;{\\s])${id}=\`(data:image/[a-z+.-]+;base64,[A-Za-z0-9+/=]+)\``).exec(source);
  if (data) return data[1];
  const file = new RegExp(`(?:^|[,;{\\s])${id}=new URL\\(\`([\\w.-]+)\`,import\\.meta\\.url\\)\\.href`).exec(source);
  if (file) return assetDataUrl(file[1]);
  return '';
}

function assetDataUrl(file) {
  const ext = file.split('.').pop().toLowerCase();
  if (!MIME[ext]) return '';
  const asset = readRendererAsset(file);
  return asset?.bytes ? `data:${MIME[ext]};base64,${asset.bytes.toString('base64')}` : '';
}

function moduleText(file) {
  return textOf(readRendererAsset(file));
}

/** An imported binding's image: follow it into the module that exports it. */
function importedImage(imports, name) {
  const target = imports.get(name);
  if (!target) return '';
  const source = moduleText(target.file);
  const local = parseExports(source).get(target.name);
  return local ? localImage(source, local) : '';
}

/** The table `{"mimo-code":x,…,antigravity:_,…}`: agent -> image. */
function imageTable(source, imports) {
  const at = source.search(/[{,]antigravity:/);
  if (at < 0) return new Map();
  const start = source.lastIndexOf('={', at);
  const end = source.indexOf('}', at);
  if (start < 0 || end < 0) return new Map();
  const table = new Map();
  for (const [, rawKey, value] of source.slice(start + 2, end).matchAll(/("?[\w-]+"?):(`[^`]*`|[\w$]+)/g)) {
    const key = rawKey.replace(/"/g, '');
    let url = '';
    if (value.startsWith('`')) url = /^`(data:image\/[a-z+.-]+;base64,[A-Za-z0-9+/=]+)`$/.test(value) ? value.slice(1, -1) : '';
    else url = localImage(source, value) || importedImage(imports, value);
    if (url) table.set(key, { kind: 'img', url });
  }
  return table;
}

/** `if(g===`codex`)…jsx)(p,` -> agent -> local component name. */
function componentDispatch(source) {
  const map = new Map();
  for (const [, cond, component] of source.matchAll(/if\(((?:[\w$]+===`[\w-]+`(?:\|\|)?)+)\)\{let e;return[^]*?\.jsx\)\(([\w$]+),/g)) {
    for (const [, agent] of cond.matchAll(/===`([\w-]+)`/g)) map.set(agent, component);
  }
  return map;
}

/** The text of `function NAME(e){…}`, up to the next top-level component. */
function functionBody(source, name) {
  const id = name.replace(/\$/g, '\\$');
  const start = new RegExp(`function ${id}\\(e\\)\\{`).exec(source);
  if (!start) return '';
  const rest = source.slice(start.index + start[0].length);
  const next = rest.search(/function [\w$]+\(e\)\{/);
  return next < 0 ? rest : rest.slice(0, next);
}

/** A prop's value: a literal, or a variable set from one (the coloured branch of `x?`a`:`b``). */
function propValue(raw, body) {
  if (raw.startsWith('`') || raw.startsWith('"')) return raw.slice(1, -1);
  if (/^-?\d+(\.\d+)?$/.test(raw)) return raw;
  const id = raw.replace(/\$/g, '\\$');
  const ternary = new RegExp(`[,;\\s(]${id}=[^,;]*?\\?\`([^\`]*)\`:\`([^\`]*)\``).exec(body);
  if (ternary) return ternary[2];
  const literal = new RegExp(`[,;\\s(]${id}=\`([^\`]*)\``).exec(body);
  return literal ? literal[1] : null;
}

function attrs(props, body, keep) {
  const out = [];
  for (const [, key, raw] of props.matchAll(/([\w]+):(`[^`]*`|"[^"]*"|[\w$.]+)/g)) {
    if (!keep(key)) continue;
    const value = propValue(raw, body);
    if (value == null || value === '' || /url\(/.test(value)) continue;
    out.push(`${ATTRS.get(key)}="${escapeAttr(value)}"`);
  }
  return out.join(' ');
}

/** Rebuild a React icon component as a standalone SVG. */
function componentSvg(body) {
  const root = /jsxs?\)\(`svg`,\{([^{}]*)\}/.exec(body);
  if (!root) return '';
  const viewBox = /viewBox:`([\d.\s-]+)`/.exec(root[1])?.[1];
  if (!viewBox) return '';
  const shapes = [];
  for (const [, tag, props] of body.matchAll(/jsxs?\)\(`(\w+)`,\{([^{}]*)\}/g)) {
    if (!SHAPES.has(tag)) continue;
    const a = attrs(props, body, (key) => ATTRS.has(key));
    if (a) shapes.push(`<${tag} ${a}/>`);
  }
  if (!shapes.length) return '';
  const rootAttrs = attrs(root[1], body, (key) => ROOT_ATTRS.has(key));
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${escapeAttr(viewBox)}"${rootAttrs ? ` ${rootAttrs}` : ''}>${shapes.join('')}</svg>`;
}

function componentIcons(source, imports) {
  const icons = new Map();
  const modules = new Map();
  for (const [agent, component] of componentDispatch(source)) {
    const target = imports.get(component);
    if (!target) continue;
    if (!modules.has(target.file)) {
      const text = moduleText(target.file);
      modules.set(target.file, { text, exports: parseExports(text) });
    }
    const module = modules.get(target.file);
    const local = module.exports.get(target.name);
    const svg = local ? componentSvg(functionBody(module.text, local)) : '';
    if (!svg) continue;
    // A logo in currentColor (or one whose colors were gradients this can't
    // rebuild) takes the panel's ink, like Orca's sidebar.
    icons.set(agent, {
      kind: svg.includes('currentColor') || !/fill="/.test(svg) ? 'mask' : 'img',
      url: `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`
    });
  }
  return icons;
}

function loadIcons() {
  const module = readRendererAsset(/^AgentIcon-[\w-]+\.js$/);
  if (!module?.bytes) return { version: '', icons: new Map() };
  if (cache.version === `${module.version}:${module.name}`) return cache;
  const source = textOf(module);
  const imports = parseImports(source);
  const icons = new Map([...imageTable(source, imports), ...componentIcons(source, imports)]);
  cache = { version: `${module.version}:${module.name}`, icons };
  return cache;
}

/** Orca's names for the agents whose logs this plugin reads, where they differ. */
const AGENT_KEYS = { dsh: 'dsh', 'qwen-code': 'qwen-code', 'prime-agent': 'prime-agent' };

/** An agent's logo: { kind: 'img' | 'mask', url }, or null. */
export function agentIcon(source) {
  if (typeof source !== 'string' || !source) return null;
  try {
    return loadIcons().icons.get(AGENT_KEYS[source] || source) || null;
  } catch {
    return null;
  }
}

/** For tests: the parts, without an Orca install. */
export const _internal = { parseImports, parseExports, componentDispatch, functionBody, componentSvg, propValue };

export function resetAgentIconCache() {
  cache = { version: '', icons: new Map() };
}
