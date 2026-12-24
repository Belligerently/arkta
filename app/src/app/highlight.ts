// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

// Colours for code blocks: comments, strings, numbers, keywords and names being called, told apart
// by simple rules per family of languages. Not a parser: unusual code may be coloured a little wrong.

/** k keyword, s string, n number, c comment, f function or tag name, a attribute or key, + and - diff lines. */
export type Paint = 'k' | 's' | 'n' | 'c' | 'f' | 'a' | '+' | '-';
export interface Piece {
  text: string;
  p?: Paint;
}

const C_LIKE = 'if else for while do switch case default break continue return new delete try catch finally throw this super class extends static const void in of instanceof typeof null true false';
const JS = `${C_LIKE} let var function async await yield import export from as interface type enum implements readonly private public protected abstract declare namespace keyof undefined get set`;
const WORDS: Record<string, string> = {
  js: JS,
  rust: 'fn let mut const static struct enum impl trait for while loop if else match return break continue use mod pub crate super self Self where as ref move async await dyn unsafe extern type in true false Some None Ok Err',
  py: 'def class if elif else for while try except finally raise return yield import from as with lambda pass break continue global nonlocal and or not in is None True False async await match case self del assert',
  c: `${C_LIKE} int char float double long short unsigned signed struct union enum typedef sizeof auto extern register volatile inline include define ifdef ifndef endif pragma using namespace template typename virtual override public private protected bool nullptr NULL operator friend explicit constexpr string var foreach is get set async await internal sealed readonly out ref final package import implements interface throws synchronized boolean byte`,
  kt: 'fun val var class object interface if else for while do when return break continue try catch finally throw import package as is in null true false this super override private public protected internal open abstract sealed data companion init by lazy suspend inline reified lateinit const enum',
  swift: 'func let var class struct enum protocol extension if else guard for while repeat switch case default return break continue import as is in nil true false self Self super override private public internal fileprivate open static init deinit throws throw try catch async await where some any',
  go: 'func var const type struct interface map chan package import if else for range switch case default return break continue go defer select fallthrough nil true false iota make new len cap append',
  rb: 'def class module if elsif else unless for while until do end begin rescue ensure return yield break next redo require include extend attr_accessor attr_reader self super nil true false and or not then case when lambda proc puts',
  php: `${C_LIKE} function echo print array foreach as use namespace public private protected abstract interface implements trait global isset unset include require fn match elseif endif`,
  lua: 'function local if then elseif else end for while do repeat until return break in and or not nil true false',
  sh: 'if then elif else fi for while until do done case esac in function return exit export local echo cd sudo set unset source read shift true false',
  sql: 'select from where insert into values update set delete create table alter drop index view join left right inner outer full on group by order having limit offset union all distinct as and or not null is in like between exists case when then else end primary key foreign references default unique constraint begin commit rollback with returning asc desc count sum avg min max',
  data: 'true false null yes no on off',
  css: 'important from to',
};
/** The names people write after ``` for each family. */
const FAMILY: Record<string, string> = {
  js: 'js', jsx: 'js', ts: 'js', tsx: 'js', javascript: 'js', typescript: 'js', mjs: 'js', cjs: 'js',
  rs: 'rust', rust: 'rust', py: 'py', python: 'py', gd: 'py', gdscript: 'py',
  c: 'c', h: 'c', cpp: 'c', 'c++': 'c', cc: 'c', hpp: 'c', cs: 'c', csharp: 'c', 'c#': 'c', java: 'c', dart: 'c', glsl: 'c', arduino: 'c',
  kt: 'kt', kotlin: 'kt', kts: 'kt', swift: 'swift', go: 'go', golang: 'go', rb: 'rb', ruby: 'rb', php: 'php', lua: 'lua', luau: 'lua',
  sh: 'sh', bash: 'sh', zsh: 'sh', shell: 'sh', console: 'sh', fish: 'sh', dockerfile: 'sh', makefile: 'sh', ps1: 'sh', powershell: 'sh',
  sql: 'sql', mysql: 'sql', postgresql: 'sql', sqlite: 'sql',
  json: 'data', json5: 'data', jsonc: 'data', yaml: 'data', yml: 'data', toml: 'data', ini: 'data', conf: 'data', properties: 'data', env: 'data',
  css: 'css', scss: 'css', less: 'css',
  html: 'markup', xml: 'markup', svg: 'markup', vue: 'markup', xhtml: 'markup',
  diff: 'diff', patch: 'diff',
};
const HASH_COMMENTS = new Set(['py', 'rb', 'sh', 'data', 'php']);
const SLASH_COMMENTS = new Set(['js', 'rust', 'c', 'kt', 'swift', 'go', 'php', 'css', 'data']);

/** Longer code stays one colour (a message holds at most 4,000 characters; this is for embeds). */
const MOST = 6000;

const sets = new Map<string, Set<string>>();
function wordsOf(family: string): Set<string> {
  let s = sets.get(family);
  if (!s) sets.set(family, (s = new Set((WORDS[family] ?? '').split(' '))));
  return s;
}

/** Whether a language's code gets colours. */
export const knownLang = (lang: string) => Object.prototype.hasOwnProperty.call(FAMILY, lang);

export function highlight(code: string, lang: string): Piece[] {
  const family = knownLang(lang) ? FAMILY[lang] : '';
  if (!family || code.length > MOST) return [{ text: code }];
  const out: Piece[] = [];
  const add = (text: string, p?: Paint) => {
    if (!text) return;
    const last = out[out.length - 1];
    if (last && last.p === p) last.text += text;
    else out.push(p ? { text, p } : { text });
  };
  if (family === 'diff') {
    const lines = code.split('\n');
    lines.forEach((l, i) => {
      const p: Paint | undefined = /^(\+\+\+|---|@@|diff |index )/.test(l) ? 'c' : l[0] === '+' ? '+' : l[0] === '-' ? '-' : undefined;
      add(l + (i < lines.length - 1 ? '\n' : ''), p);
    });
    return out;
  }
  if (family === 'markup') {
    const re = /<!--[\s\S]*?(?:-->|$)|<\/?[A-Za-z][\w:.-]*|"[^"\n]*"|'[^'\n]*'|\/?>|[\w:@.-]+(?==)/g;
    let at = 0;
    let inside = false;
    for (let m = re.exec(code); m; m = re.exec(code)) {
      const t = m[0];
      add(code.slice(at, m.index));
      at = m.index + t.length;
      if (t.startsWith('<!--')) add(t, 'c');
      else if (t[0] === '<') {
        inside = true;
        add(t, 'f');
      } else if (t.endsWith('>')) {
        add(t, inside ? 'f' : undefined);
        inside = false;
      } else add(t, !inside ? undefined : t[0] === '"' || t[0] === "'" ? 's' : 'a');
    }
    add(code.slice(at));
    return out;
  }
  const words = wordsOf(family);
  const parts = [
    ...(SLASH_COMMENTS.has(family) ? ['\\/\\*[\\s\\S]*?(?:\\*\\/|$)', ...(family === 'css' ? [] : ['\\/\\/[^\\n]*'])] : []),
    ...(HASH_COMMENTS.has(family) ? ['#[^\\n]*'] : []),
    ...(family === 'lua' || family === 'sql' ? ['--[^\\n]*'] : []),
  ];
  const strings = [
    ...(family === 'py' ? ['"""[\\s\\S]*?(?:"""|$)', "'''[\\s\\S]*?(?:'''|$)"] : []),
    '"(?:\\\\.|[^"\\\\\\n])*"?',
    // A Rust lifetime ('a) isn't a string.
    family === 'rust' ? "'(?:\\\\.[^']*|[^'\\\\\\n])'" : "'(?:\\\\.|[^'\\\\\\n])*'?",
    ...(family === 'js' || family === 'go' ? ['`(?:\\\\.|[^`\\\\])*`?'] : []),
  ];
  const re = new RegExp(
    `(${parts.length ? parts.join('|') : '(?!)'})|(${strings.join('|')})|((?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|\\d[\\d_]*(?:\\.\\d+)?(?:[eE][+-]?\\d+)?)\\w*%?)|([A-Za-z_$][\\w$]*${family === 'css' || family === 'data' ? '(?:-[\\w-]+)?' : ''})`,
    'g'
  );
  let at = 0;
  for (let m = re.exec(code); m; m = re.exec(code)) {
    const t = m[0];
    add(code.slice(at, m.index));
    at = m.index + t.length;
    // What follows, past spaces: "(" makes a name a call, ":" or "=" a key in data and CSS.
    const next = /^[ \t]*(.)?/.exec(code.slice(at, at + 24))?.[1] ?? '';
    const key = (family === 'data' || family === 'css') && (next === ':' || (family === 'data' && next === '='));
    if (m[1]) add(t, 'c');
    else if (m[2]) add(t, key ? 'a' : 's');
    else if (m[3]) add(t, 'n');
    else if (key) add(t, 'a');
    else if (words.has(family === 'sql' ? t.toLowerCase() : t)) add(t, 'k');
    else add(t, next === '(' && family !== 'data' ? 'f' : undefined);
  }
  add(code.slice(at));
  return out;
}
