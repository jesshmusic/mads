// Does inline code look like a path to a file? Recognition only: it grants nothing (the broker decides what may be opened).
const CODE_EXT = /\.(?:ts|tsx|js|jsx|mjs|cjs|json|jsonc|md|css|html|cs|cpp|c|h|hpp|py|rs|go|java|kt|sql|yml|yaml|toml|ini|cfg|log|txt|csv|tsv|xml|ps1|sh|bat|uproject|uplugin|usf|ush|png|jpe?g|gif|webp|svg|pdf|patch|diff)(?::\d+(?::\d+)?)?$/i;
const SHAPE = /^(?:[A-Za-z]:[\\/])?[\w.@~-]+(?:[\\/][\w.@~ -]+)*\.[A-Za-z0-9]{1,8}(?::\d+(?::\d+)?)?$/;
/** Looks like a path to a file: a separator, or a known source/doc extension. Versions (v1.2), e.g., and Node.js do not qualify. */
export function looksLikeFileRef(text: string): boolean {
  if (text.length > 260 || /\s{2,}|^https?:|^\.{2}$/i.test(text) || !SHAPE.test(text)) return false;
  if (/^(?:node|next|vue|react|three|d3|chart|p5|ember|nuxt|express|socket|backbone)\.js$/i.test(text)) return false;
  if (/^\d+(?:\.\d+)+$/.test(text) || /^v?\d/.test(text) && !/[\\/]/.test(text)) return false;
  return /[\\/]/.test(text) ? CODE_EXT.test(text) || /\.[A-Za-z0-9]{1,8}$/.test(text) : CODE_EXT.test(text);
}
