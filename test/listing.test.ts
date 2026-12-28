import { describe, expect, it } from 'vitest';
import { extractFromHtml } from '../src/emails/extract.ts';
import { countItemLinks } from '../src/emails/listing.ts';

const page = (body: string, head = '') => `<html><head>${head}</head><body>${body}</body></html>`;
const URL_ = 'https://acmetrailers.com/';

describe('logo', () => {
  it('prefers JSON-LD logo', () => {
    const ex = extractFromHtml(
      page('<header><img src="/img/hdr.png" class="logo"></header>', '<script type="application/ld+json">{"@type":"LocalBusiness","logo":{"url":"/brand.png"}}</script>'),
      URL_,
    );
    expect(ex.logo).toEqual({ url: 'https://acmetrailers.com/brand.png', source: 'jsonld' });
  });

  it('finds a header logo image and skips partner badges', () => {
    const ex = extractFromHtml(
      page('<footer><img src="/bbb-logo.png" alt="BBB logo"></footer><header><a href="/"><img data-src="/wp-content/acme-logo.webp" alt="Acme"></a></header>'),
      URL_,
    );
    expect(ex.logo).toEqual({ url: 'https://acmetrailers.com/wp-content/acme-logo.webp', source: 'img' });
  });

  it('falls back to icons', () => {
    expect(extractFromHtml(page('<p>hi</p>', '<link rel="icon" href="/favicon.ico">'), URL_).logo?.source).toBe('favicon');
    expect(extractFromHtml(page('<p>hi</p>', '<link rel="apple-touch-icon" href="/t.png"><link rel="icon" href="/f.ico">'), URL_).logo?.source).toBe(
      'apple_touch_icon',
    );
  });
});

describe('listed items', () => {
  it('reads a WooCommerce results total', () => {
    expect(extractFromHtml(page('<p class="woocommerce-result-count">Showing 1–12 of 34 results</p>'), URL_).listing).toEqual({
      count: 34,
      source: 'results_text',
    });
  });

  it('counts repeated listing cards', () => {
    const card = (i: number) => `<div class="trailer-card"><img src="/t${i}.jpg"><h3>6x12 Cargo ${i}</h3><p>$65/day</p><a href="/t/${i}">Reserve</a></div>`;
    const ex = extractFromHtml(page(`<div class="fleet-grid">${[1, 2, 3, 4, 5].map(card).join('')}</div>`), URL_);
    expect(ex.listing).toEqual({ count: 5, source: 'cards' });
  });

  it('ignores menus and testimonials', () => {
    const li = (i: number) => `<li class="menu-item"><img src="/i${i}.png"><a href="/x${i}">Book ${i}</a></li>`;
    const rv = (i: number) => `<div class="testimonial-item"><img src="/p${i}.jpg"><p>Great rental, $50 well spent</p></div>`;
    const ex = extractFromHtml(page(`<nav><ul class="menu">${[1, 2, 3, 4].map(li).join('')}</ul></nav><div class="reviews">${[1, 2, 3].map(rv).join('')}</div>`), URL_);
    expect(ex.listing).toBeNull();
  });

  it('counts item page links, dropping category folders and blog posts', () => {
    const links = [
      '/inventory', '/inventory/kitchens', '/inventory/kitchens/24ft-kitchen', '/inventory/kitchens/40ft-kitchen', '/inventory/reefers/12ft-reefer',
      '/22-ft-flatbed/', '/tow-dolly', '/trailer-rentals', '/blog/how-to-tow-a-trailer', '/contact', 'https://other.com/inventory/x/y',
    ];
    const ex = extractFromHtml(page(links.map((h) => `<a href="${h}">x</a>`).join('')), URL_);
    expect(countItemLinks(ex.itemLinks)).toEqual({ count: 5, source: 'item_links' });
  });

  it('counts JSON-LD products', () => {
    const ld = JSON.stringify({ '@graph': [{ '@type': 'Product', name: 'A' }, { '@type': 'Product', name: 'B' }, { '@type': 'Product', name: 'C' }] });
    expect(extractFromHtml(page('<p>x</p>', `<script type="application/ld+json">${ld}</script>`), URL_).listing).toEqual({ count: 3, source: 'jsonld' });
  });
});
