import test from 'node:test';
import assert from 'node:assert/strict';
import { _internal } from '../worker/orca-agent-icons.mjs';

const { parseImports, parseExports, componentDispatch, functionBody, componentSvg } = _internal;

// Shaped like Orca's minified AgentIcon and agent-catalog modules.
const CATALOG = 'var f=a();function D(e){let t=(0,f.c)(6),{size:n,className:r,monochrome:i}=e,a=n===void 0?14:n,o=i!==void 0&&i?`currentColor`:`#D97757`,s;'
  + 's=(0,m.jsx)(`path`,{d:`M1 1h2v2z`,fill:o,fillRule:`nonzero`});return (0,m.jsx)(`svg`,{className:r,height:a,width:a,viewBox:`0 0 24 24`,children:s})}'
  + 'function w(e){let a=(0,m.jsx)(`path`,{d:`M2 2h3"<>`});return (0,m.jsx)(`svg`,{className:r,fill:`currentColor`,fillRule:`evenodd`,viewBox:`0 0 24 24`,children:a})}'
  + 'function g(e){let v=(0,m.jsx)(`path`,{fill:`url(#x)`,d:`M3 3h1`}),k=(0,m.jsx)(`script`,{d:`alert(1)`});return (0,m.jsxs)(`svg`,{viewBox:`0 0 64 64`,children:[v,k]})}'
  + 'export{D as i,w as s,g as m};';
const ICON = 'import{i as c,s as p,m as u}from"./agent-catalog-X.js";function L(e){'
  + 'if(g===`claude`||g===`claude-agent-teams`){let e;return t[6]!==v?(e=(0,I.jsx)(c,{size:x}),t[9]=e):e=t[9],e}'
  + 'if(g===`codex`){let e;return t[10]!==v?(e=(0,I.jsx)(p,{size:x}),t[12]=e):e=t[12],e}'
  + 'if(g===`omp`){let e;return (e=(0,I.jsx)(u,{size:x})),e}}';

test('maps each agent to the component that draws it', () => {
  const imports = parseImports(ICON);
  assert.deepEqual(imports.get('p'), { file: 'agent-catalog-X.js', name: 's' });
  const dispatch = componentDispatch(ICON);
  assert.deepEqual([...dispatch], [['claude', 'c'], ['claude-agent-teams', 'c'], ['codex', 'p'], ['omp', 'u']]);
  assert.equal(parseExports(CATALOG).get('s'), 'w');
});

test('rebuilds a colored logo from its literal and variable props', () => {
  const svg = componentSvg(functionBody(CATALOG, 'D'));
  assert.equal(svg, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M1 1h2v2z" fill="#D97757" fill-rule="nonzero"/></svg>');
});

test('keeps a one-color logo in currentColor and escapes attribute text', () => {
  const svg = componentSvg(functionBody(CATALOG, 'w'));
  assert.equal(svg, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fill-rule="evenodd"><path d="M2 2h3&quot;&lt;&gt;"/></svg>');
});

test('drops elements and paint it cannot rebuild', () => {
  const svg = componentSvg(functionBody(CATALOG, 'g'));
  assert.equal(svg, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><path d="M3 3h1"/></svg>');
  assert.equal(componentSvg('no svg here'), '');
});
