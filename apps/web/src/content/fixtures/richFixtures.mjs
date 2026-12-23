// Deterministic, mock-only fixtures for rich content (no network, no provider). Used by the unit tests and scripts/rich-content-check.mjs.
export const MERMAID = 'flowchart TD\n  A[Start] --> B{Ok?}\n  B -->|yes| C[Done]\n  B -->|no| A';
export const DOT = 'digraph G { rankdir=LR; a -> b; b -> c; a -> c; }';
export const VEGA = JSON.stringify({ $schema: 'https://vega.github.io/schema/vega-lite/v5.json', data: { values: [{ k: 'A', v: 3 }, { k: 'B', v: 7 }, { k: 'C', v: 5 }] }, mark: 'bar', encoding: { x: { field: 'k', type: 'nominal' }, y: { field: 'v', type: 'quantitative' } } });
export const VEGA_REMOTE = JSON.stringify({ data: { url: 'https://example.com/data.csv' }, mark: 'bar' });
export const DIFF = 'diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,3 +1,3 @@\n const a = 1;\n-const b = 2;\n+const b = 3;\n const c = 4;\n';
export const ABC = 'X:1\nT:Scale\nM:4/4\nL:1/4\nK:C\nCDEF|GABc|';
export const JSON_OK = '{"name":"mads","list":[1,2,{"deep":true}],"n":null}';
export const YAML_OK = 'name: mads\nitems:\n  - a\n  - b\n';
export const TOML_OK = 'title = "x"\n[owner]\nname = "y"\n';
export const CSV_OK = 'name,score\nann,3\nbob,=1+1\n';
export const PALETTE = '#E87942 Claude\n#5B8DEF Codex\n#2a2a2a Dark';
export const MATH = 'E = mc^2';
export const TEXT_DOLLARS = ['The price is $20 and shipping is $5.', 'It costs $39.99 today.', 'Path is $HOME/bin and $env:PATH.', 'Variable $variable stays.'];
export const CALLOUTS = ['NOTE', 'TIP', 'IMPORTANT', 'WARNING', 'CAUTION'].map(k => `> [!${k}]\n> Text for ${k.toLowerCase()}.`).join('\n\n');
export const TABLE = '| Name | Score |\n| --- | --- |\n| Ann | 3 |\n| Bob | 10 |\n| Cy | 7 |\n| Di | 1 |\n';
export const BIG_CODE = Array.from({ length: 80 }, (_, i) => `const v${i} = ${i};`).join('\n');
export const FULL = [
  '# Rich content', '', CALLOUTS, '', `\`\`\`mermaid\n${MERMAID}\n\`\`\``, '', `\`\`\`dot\n${DOT}\n\`\`\``, '', `\`\`\`vega-lite\n${VEGA}\n\`\`\``, '',
  `\`\`\`diff\n${DIFF}\`\`\``, '', `\`\`\`abc\n${ABC}\n\`\`\``, '', `\`\`\`json\n${JSON_OK}\n\`\`\``, '', `\`\`\`yaml\n${YAML_OK}\`\`\``, '', `\`\`\`toml\n${TOML_OK}\`\`\``, '',
  `\`\`\`csv\n${CSV_OK}\`\`\``, '', `\`\`\`palette\n${PALETTE}\n\`\`\``, '', `\`\`\`math\n${MATH}\n\`\`\``, '', 'Inline $x^2 + y^2 = z^2$ and block:', '', '$$\\int_0^1 x\\,dx = \\tfrac12$$', '',
  ...TEXT_DOLLARS, '', TABLE, '', '```ts\nconst x: number = 1;\n```', '', '```mermaid\nflowchart TD\n  A[Start --> ???\n```', '', 'File `apps/web/src/App.tsx:42` and color `#E87942`.', '',
].join('\n');
