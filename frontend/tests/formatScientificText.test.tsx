import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { formatScientificText } from '../src/utils/formatScientificText.js';

function renderFormatted(input: string): string {
  return renderToStaticMarkup(<span>{formatScientificText(input)}</span>);
}

describe('formatScientificText', () => {
  it('italicizes Zea mays while keeping author abbreviation L. and common name upright', () => {
    const html = renderFormatted('Zea mays L. (Mısır)');
    expect(html).toBe('<span><i lang="la">Zea mays</i> L. (Mısır)</span>');
  });

  it('keeps sp., spp., var., and subsp. upright while italicizing taxon epithets', () => {
    expect(renderFormatted('Triticum sp.')).toBe('<span><i lang="la">Triticum</i> sp.</span>');
    expect(renderFormatted('Solanum spp.')).toBe('<span><i lang="la">Solanum</i> spp.</span>');
    expect(renderFormatted('Zea mays L. subsp. mays')).toBe(
      '<span><i lang="la">Zea mays</i> L. subsp. <i lang="la">mays</i></span>'
    );
    expect(renderFormatted('Brassica oleracea var. capitata')).toBe(
      '<span><i lang="la">Brassica oleracea</i> var. <i lang="la">capitata</i></span>'
    );
  });

  it('italicizes Latin experimental phrases including Turkish sentence-initial İn vitro', () => {
    expect(renderFormatted('İn vitro kültür, eksplant, rejenerasyon ve sentetik tohum')).toBe(
      '<span><i lang="la">in vitro</i> kültür, eksplant, rejenerasyon ve sentetik tohum</span>'
    );
    expect(
      renderFormatted('Germplazm erişimleri, eksplantlar, in vitro kültürler ve in vivo denemeler')
    ).toBe(
      '<span>Germplazm erişimleri, eksplantlar, <i lang="la">in vitro</i> kültürler ve <i lang="la">in vivo</i> denemeler</span>'
    );
    expect(renderFormatted('Ex vitro alıştırma, in situ gözlem ve ex situ koruma')).toBe(
      '<span><i lang="la">ex vitro</i> alıştırma, <i lang="la">in situ</i> gözlem ve <i lang="la">ex situ</i> koruma</span>'
    );
  });

  it('does not italicize ordinary Turkish/English prose', () => {
    const text = 'Bitki genetik kaynakları ve biyoteknoloji araştırmaları';
    expect(renderFormatted(text)).toBe(`<span>${text}</span>`);
  });

  it('escapes arbitrary HTML strings as plain text (XSS-safe)', () => {
    const html = renderFormatted('<script>alert("xss")</script> Zea mays L. <img src=x onerror=alert(1)>');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
    expect(html).toContain('<i lang="la">Zea mays</i> L.');
  });
});
