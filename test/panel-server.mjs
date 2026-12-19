import { createReadStream, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const contentTypes = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8'
};

// What Orca puts in a panel page: the scheme as the class of <html> and its
// design tokens as --orca-* on a <style id="orca-design-tokens">. Pick a
// set with ?orca-theme=dark|light.
export const ORCA_TOKENS = {
  dark: {
    background: '#0e0e10', foreground: '#e6e6ea', card: '#25252b', 'card-foreground': '#e6e6ea',
    primary: '#7c9cff', 'primary-foreground': '#0e0e10', secondary: '#2f2f36', 'secondary-foreground': '#d4d4d8',
    'muted-foreground': '#a1a1aa', border: '#3a3a40', input: '#3a3a40', ring: '#7c9cff',
    'font-sans': '"Orca Test Sans", Georgia, serif'
  },
  light: {
    background: '#fbfaf7', foreground: '#1b1b1f', card: '#ffffff', 'card-foreground': '#1b1b1f',
    primary: '#a43f00', 'primary-foreground': '#ffffff', secondary: '#eeeae2', 'secondary-foreground': '#33302b',
    'muted-foreground': '#625d55', border: '#dcd6cb', input: '#dcd6cb', ring: '#a43f00',
    'font-sans': '"Orca Test Sans", Georgia, serif'
  }
};

export function orcaTokenCss(scheme) {
  return Object.entries(ORCA_TOKENS[scheme]).map(([name, value]) => `--orca-${name}:${value}`).join(';');
}

function orcaPage(html, scheme) {
  return html
    .replace(/<html([^>]*)>/, `<html$1 class="${scheme}">`)
    .replace('<head>', `<head>\n<style id="orca-design-tokens">:root{${orcaTokenCss(scheme)}}</style>`);
}

const server = createServer((request, response) => {
  const url = new URL(request.url, 'http://localhost');
  const pathname = url.pathname;
  const relativePath = normalize(decodeURIComponent(pathname).replace(/^\/+/, ''));
  const path = join(root, relativePath);
  if (!path.startsWith(root) || request.method !== 'GET') {
    response.writeHead(404).end();
    return;
  }

  try {
    if (!statSync(path).isFile()) {
      response.writeHead(404).end();
      return;
    }
  } catch {
    response.writeHead(404).end();
    return;
  }

  response.writeHead(200, {
    'Content-Type': contentTypes[extname(path)] || 'application/octet-stream',
    'Cache-Control': 'no-store'
  });
  const scheme = url.searchParams.get('orca-theme');
  if (extname(path) === '.html' && Object.hasOwn(ORCA_TOKENS, scheme || '')) {
    response.end(orcaPage(readFileSync(path, 'utf8'), scheme));
    return;
  }
  createReadStream(path).pipe(response);
});

if (process.argv[1] === fileURLToPath(import.meta.url)) server.listen(4173, '127.0.0.1');
