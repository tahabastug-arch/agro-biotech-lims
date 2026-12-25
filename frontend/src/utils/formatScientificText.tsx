import React from 'react';

const KNOWN_SCIENTIFIC_GENERA = [
  'Agrobacterium',
  'Allium',
  'Alternaria',
  'Arabidopsis',
  'Aspergillus',
  'Avena',
  'Bacillus',
  'Beta',
  'Bipolaris',
  'Botrytis',
  'Brassica',
  'Cannabis',
  'Capsicum',
  'Carthamus',
  'Cicer',
  'Citrullus',
  'Citrus',
  'Clavibacter',
  'Colletotrichum',
  'Corylus',
  'Cucumis',
  'Cucurbita',
  'Daucus',
  'Erwinia',
  'Escherichia',
  'Ficus',
  'Fragaria',
  'Fusarium',
  'Glycine',
  'Gossypium',
  'Helianthus',
  'Hordeum',
  'Juglans',
  'Lactuca',
  'Lavandula',
  'Lens',
  'Linum',
  'Magnaporthe',
  'Malus',
  'Medicago',
  'Mentha',
  'Nicotiana',
  'Ocimum',
  'Olea',
  'Origanum',
  'Oryza',
  'Papaver',
  'Penicillium',
  'Phaseolus',
  'Phytophthora',
  'Pinus',
  'Pistacia',
  'Pisum',
  'Populus',
  'Prunus',
  'Pseudomonas',
  'Puccinia',
  'Pyrus',
  'Pythium',
  'Quercus',
  'Ralstonia',
  'Raphanus',
  'Rhizobium',
  'Rhizoctonia',
  'Rosa',
  'Saccharomyces',
  'Salvia',
  'Sclerotinia',
  'Secale',
  'Septoria',
  'Sesamum',
  'Solanum',
  'Sorghum',
  'Spinacia',
  'Streptomyces',
  'Thymus',
  'Trichoderma',
  'Trifolium',
  'Triticum',
  'Ustilago',
  'Verticillium',
  'Vicia',
  'Vitis',
  'Xanthomonas',
  'Zea',
] as const;

const GENERA_ALTERNATION = KNOWN_SCIENTIFIC_GENERA.join('|');

// Single-pass tokenizer for Latin experimental phrases and scientific taxon names.
// Author abbreviations (e.g. "L.") and taxonomic rank qualifiers ("sp.", "spp.", "var.", "subsp.")
// remain upright outside the <i lang="la"> element.
const SCIENTIFIC_TOKEN_RE = new RegExp(
  [
    // 1: Latin experimental phrases (handles Turkish capital dotted İ at sentence start)
    `(?<![\\p{L}\\p{N}_])([iİI]n\\s+(?:vitro|vivo|situ)|[eE]x\\s+(?:vitro|situ))(?![\\p{L}\\p{N}_])`,
    // 2: Binomial taxon name (Genus + lowercase species epithet, excluding rank abbreviations)
    `(?<![\\p{L}\\p{N}_])((?:${GENERA_ALTERNATION})\\s+(?!(?:sp|spp|var|subsp|ssp|cv|f|aff|cf)(?![\\p{L}\\p{N}_]))[a-z]{3,})(?![\\p{L}\\p{N}_])`,
    // 3: Infraspecific rank (upright) + infraspecific epithet (italic)
    `(?<![\\p{L}\\p{N}_])((?:var|subsp|ssp)\\.\\s+)([a-z]{3,})(?![\\p{L}\\p{N}_])`,
    // 4: Genus (italic) + sp./spp. (upright)
    `(?<![\\p{L}\\p{N}_])(${GENERA_ALTERNATION})(\\s+spp?\\.)`,
  ].join('|'),
  'gu'
);

function normalizeLatinPhrase(phrase: string): string {
  return phrase
    .replace(/^İ/u, 'i')
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

/**
 * Safely formats visible UI text by italicizing recognized scientific taxon names
 * and Latin experimental phrases (`in vitro`, `in vivo`, `ex vitro`, `in situ`, `ex situ`)
 * with `<i lang="la">...</i>`, while keeping author/rank qualifiers (`L.`, `sp.`, `spp.`,
 * `var.`, `subsp.`) upright. Never parses HTML (XSS-safe).
 */
export function formatScientificText(text: string | null | undefined): React.ReactNode {
  if (!text) {
    return text ?? null;
  }

  SCIENTIFIC_TOKEN_RE.lastIndex = 0;
  const nodes: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let keyCounter = 0;

  while ((match = SCIENTIFIC_TOKEN_RE.exec(text)) !== null) {
    const matchIndex = match.index;
    if (matchIndex > lastIndex) {
      nodes.push(text.slice(lastIndex, matchIndex));
    }

    const latinPhrase = match[1];
    const binomial = match[2];
    const infraRankPrefix = match[3];
    const infraEpithet = match[4];
    const genusForSp = match[5];
    const spSuffix = match[6];

    if (latinPhrase) {
      nodes.push(
        <i key={`sci-${keyCounter++}`} lang="la">
          {normalizeLatinPhrase(latinPhrase)}
        </i>
      );
    } else if (binomial) {
      nodes.push(
        <i key={`sci-${keyCounter++}`} lang="la">
          {binomial}
        </i>
      );
    } else if (infraRankPrefix && infraEpithet) {
      nodes.push(infraRankPrefix);
      nodes.push(
        <i key={`sci-${keyCounter++}`} lang="la">
          {infraEpithet}
        </i>
      );
    } else if (genusForSp && spSuffix) {
      nodes.push(
        <i key={`sci-${keyCounter++}`} lang="la">
          {genusForSp}
        </i>
      );
      nodes.push(spSuffix);
    }

    lastIndex = matchIndex + match[0].length;
  }

  if (lastIndex === 0) {
    return text;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }

  return nodes;
}
