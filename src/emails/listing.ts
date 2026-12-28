/**
 * Pure extraction of a site's logo and how many items (trailers, equipment, products) it lists.
 * Both are best-effort: every result carries a `source` so the export can be filtered by how
 * the value was found.
 */
import type { CheerioAPI } from 'cheerio';

export type LogoSource = 'jsonld' | 'img' | 'og_image' | 'apple_touch_icon' | 'favicon';
export interface FoundLogo {
  url: string;
  source: LogoSource;
}

export type ListingSource = 'results_text' | 'jsonld' | 'cards' | 'shopify' | 'item_links';
export interface FoundListing {
  count: number;
  source: ListingSource;
}

/** Lower is better. */
export const LOGO_RANK: Record<LogoSource, number> = { jsonld: 0, img: 1, og_image: 2, apple_touch_icon: 3, favicon: 4 };
/** Exact totals; anything else is an estimate and the largest estimate wins. */
const EXACT: ReadonlySet<ListingSource> = new Set(['shopify', 'results_text']);

/** Badges, payment marks and partner logos that are not the business's own logo. */
const NOT_OWN_LOGO = /facebook|instagram|twitter|youtube|tiktok|linkedin|pinterest|yelp|google|bbb|better-?business|visa|mastercard|amex|discover|paypal|stripe|powered|badge|chamber|trustpilot|angi\b|homeadvisor|nextdoor|u-?haul|payment|apple-pay|app-?store|play-?store/i;
/** Booking vendors' own logos shown inside an embedded shop. */
const VENDOR_LOGO_URL = /(^|\.)booqable\.com\/logo|fareharbor\.com\/.*logo|checkfront\.com\/.*logo|lockii\.(com|app)\/(logo|brand)/i;
/** Filename of a URL, so CDN host names (squarespace, googleusercontent…) don't trip NOT_OWN_LOGO. */
const fileName = (u: string) => u.split(/[?#]/)[0].split('/').pop() ?? '';

function absUrl(raw: string | undefined, base: URL): string | null {
  if (!raw) return null;
  const s = raw.trim().split(/\s+/)[0]; // first srcset candidate
  if (!s || /^(data:|javascript:|#)/i.test(s)) return null;
  try {
    const u = new URL(s, base);
    return /^https?:$/.test(u.protocol) ? u.toString().slice(0, 1000) : null;
  } catch {
    return null;
  }
}

function walkJson(v: unknown, visit: (o: Record<string, unknown>) => void, depth = 0) {
  if (depth > 12 || v == null) return;
  if (Array.isArray(v)) return v.forEach((x) => walkJson(x, visit, depth + 1));
  if (typeof v === 'object') {
    visit(v as Record<string, unknown>);
    for (const x of Object.values(v as Record<string, unknown>)) walkJson(x, visit, depth + 1);
  }
}

function jsonLdBlocks($: CheerioAPI): unknown[] {
  return $('script[type="application/ld+json"]')
    .map((_, el) => {
      try {
        return [JSON.parse($(el).text())];
      } catch {
        return [];
      }
    })
    .get();
}

const typeOf = (o: Record<string, unknown>) => [o['@type']].flat().map((t) => String(t ?? '').toLowerCase());

/** Finds the business's logo. Call before nav/header elements are removed from `$`. */
export function extractLogo($: CheerioAPI, base: URL): FoundLogo | null {
  // 1. Structured data: Organization / LocalBusiness .logo
  for (const block of jsonLdBlocks($)) {
    let found: string | null = null;
    walkJson(block, (o) => {
      if (found || o.logo == null) return;
      const l = o.logo as unknown;
      const raw = typeof l === 'string' ? l : typeof l === 'object' && l ? ((l as any).url ?? (l as any).contentUrl) : undefined;
      const u = absUrl(typeof raw === 'string' ? raw : undefined, base);
      if (u && !NOT_OWN_LOGO.test(fileName(u)) && !VENDOR_LOGO_URL.test(u)) found = u;
    });
    if (found) return { url: found, source: 'jsonld' };
  }

  // 2. An <img> that calls itself a logo; header/nav images and ones linking home rank first.
  let best: { url: string; score: number } | null = null;
  $('img').each((_, el) => {
    const img = $(el);
    const src =
      absUrl(img.attr('src'), base) ??
      absUrl(img.attr('data-src') ?? img.attr('data-lazy-src') ?? img.attr('data-original'), base) ??
      absUrl(img.attr('srcset') ?? img.attr('data-srcset'), base);
    if (!src) return;
    const parentA = img.closest('a');
    if (VENDOR_LOGO_URL.test(src)) return;
    const ownAttrs = `${img.attr('class') ?? ''} ${img.attr('id') ?? ''} ${img.attr('alt') ?? ''} ${fileName(src)}`;
    const ancestorAttrs = img
      .parents()
      .slice(0, 4)
      .map((_, p) => `${$(p).attr('class') ?? ''} ${$(p).attr('id') ?? ''}`)
      .get()
      .join(' ');
    const selfLogo = /logo/i.test(ownAttrs);
    const ancestorLogo = /logo|brand/i.test(ancestorAttrs);
    if (!selfLogo && !ancestorLogo) return;
    if (NOT_OWN_LOGO.test(ownAttrs) || NOT_OWN_LOGO.test(parentA.attr('href') ?? '')) return;
    let score = selfLogo ? 10 : 5;
    if (img.closest('header, nav, [role="banner"], #header, .header, .site-header').length) score += 5;
    const href = parentA.attr('href');
    if (href) {
      try {
        const u = new URL(href, base);
        if (u.hostname.replace(/^www\./, '') === base.hostname.replace(/^www\./, '') && /^\/?(index\.\w+)?$/.test(u.pathname)) score += 4;
      } catch {
        /* bad href */
      }
    }
    if (img.closest('footer').length) score -= 3;
    if (!best || score > best.score) best = { url: src, score };
  });
  if (best) return { url: (best as { url: string }).url, source: 'img' };

  // 3. og:image only when it is plainly a logo (it is usually a hero photo).
  const og = absUrl($('meta[property="og:image" i]').attr('content'), base);
  if (og && /logo/i.test(og)) return { url: og, source: 'og_image' };

  // 4. Icons: apple-touch-icon is usually a square logo; a favicon is the last resort.
  const touch = absUrl($('link[rel~="apple-touch-icon" i]').attr('href') ?? $('link[rel~="apple-touch-icon-precomposed" i]').attr('href'), base);
  if (touch) return { url: touch, source: 'apple_touch_icon' };
  const icon = absUrl($('link[rel~="icon" i]').attr('href'), base);
  if (icon) return { url: icon, source: 'favicon' };
  return null;
}

/** "Showing 1–12 of 34 results", "34 trailers available", "Results: 34". */
const RESULTS_PATTERNS = [
  /\bshowing\s+(?:all\s+)?\d{1,4}\s*[-–—]\s*\d{1,4}\s+of\s+(\d{1,5})\s+(?:results|items|products|listings|units|trailers|vehicles)?/i,
  /\bshowing\s+all\s+(\d{1,5})\s+(?:results|items|products|listings|units|trailers)/i,
  /\b(\d{1,5})\s+(?:results|listings|units|trailers|vehicles|items|products)\s+(?:found|available|in stock|match)/i,
  /\b(?:results|inventory|listings)\s*[:(]\s*(\d{1,5})\s*\)?/i,
];

export function listingFromText(text: string): FoundListing | null {
  for (const re of RESULTS_PATTERNS) {
    const m = text.match(re);
    if (m) {
      const n = Number(m[1]);
      if (n > 0 && n < 50_000) return { count: n, source: 'results_text' };
    }
  }
  return null;
}

const CARD_CLASS = /product|listing|inventory|vehicle|unit|item|card|equipment|trailer|rental|fleet|post|grid-item|tile/i;
const CARD_SIGNAL = /\$\s?\d|\/\s?(day|week|month|hr|hour|night)|per\s+(day|week)|daily|weekly|book|reserve|rent|details|view|stock\s*#|vin|gvwr|length|\d+\s?(ft|')\s?x/i;

/**
 * Counts repeated listing cards: the largest group of 3+ siblings that share a tag and class,
 * look like listings by class name, and each carry an image plus a price / CTA / spec.
 * Call before nav/header/footer are removed (but menus are excluded here).
 */
export function listingFromCards($: CheerioAPI): FoundListing | null {
  let best = 0;
  const seenParents = new Set<unknown>();
  $('[class]').each((_, el) => {
    const parent = (el as any).parent;
    if (!parent || seenParents.has(parent)) return;
    seenParents.add(parent);
    const groups = new Map<string, any[]>();
    for (const child of parent.children ?? []) {
      if (child.type !== 'tag') continue;
      const cls = String(child.attribs?.class ?? '')
        .split(/\s+/)
        .filter((c: string) => c && !/^(active|first|last|odd|even|col-|is-|has-|post-\d|product-\d|type-|status-|instock|outofstock|sale|featured)/i.test(c))
        .sort()
        .join(' ');
      if (!cls) continue;
      const key = `${child.name}|${cls}`;
      (groups.get(key) ?? groups.set(key, []).get(key)!).push(child);
    }
    for (const [key, members] of groups) {
      if (members.length < 3 || members.length <= best) continue;
      const parentCls = String(parent.attribs?.class ?? '') + ' ' + String(parent.attribs?.id ?? '');
      if (!CARD_CLASS.test(key) && !CARD_CLASS.test(parentCls)) continue;
      const $p = $(parent);
      if ($p.closest('nav, header, footer, [role="navigation"], .menu, .nav, .slick-dots, .carousel-indicators').length) continue;
      if (/menu|nav|breadcrumb|pagination|testimonial|review|faq|social|footer|gallery|logo|partner|team|slick-cloned/i.test(key + ' ' + parentCls)) continue;
      const qualifying = members.filter((m) => {
        const $m = $(m);
        if ((m.attribs?.class ?? '').includes('slick-cloned')) return false;
        const hasImg = $m.find('img, [style*="background-image"], picture').length > 0;
        const text = $m.text().replace(/\s+/g, ' ');
        return hasImg && text.length > 3 && text.length < 2_000 && CARD_SIGNAL.test(text);
      });
      if (qualifying.length >= 3 && qualifying.length >= members.length * 0.6 && qualifying.length > best) best = qualifying.length;
    }
  });
  return best ? { count: best, source: 'cards' } : null;
}

/** JSON-LD ItemList / OfferCatalog sizes, or the number of distinct Product nodes. */
export function listingFromJsonLd($: CheerioAPI): FoundListing | null {
  let listMax = 0;
  const products = new Set<string>();
  for (const block of jsonLdBlocks($)) {
    walkJson(block, (o) => {
      const types = typeOf(o);
      if (types.some((t) => t === 'itemlist' || t === 'offercatalog')) {
        const n = Number(o.numberOfItems) || (Array.isArray(o.itemListElement) ? o.itemListElement.length : 0);
        if (n > listMax) listMax = n;
      }
      if (types.some((t) => t === 'product' || t === 'vehicle' || t === 'car')) {
        products.add(String(o.name ?? o.sku ?? o['@id'] ?? o.url ?? JSON.stringify(o).slice(0, 200)));
      }
    });
  }
  const n = Math.max(listMax, products.size);
  return n >= 2 ? { count: n, source: 'jsonld' } : null;
}

export function betterListing<T extends FoundListing>(a: T | null, b: T | null): T | null {
  if (!a) return b;
  if (!b) return a;
  const ea = EXACT.has(a.source);
  const eb = EXACT.has(b.source);
  if (ea !== eb) return ea ? a : b;
  return a.count >= b.count ? a : b;
}

/** Parent folders whose children are individual items ("/trailers/dump-trailer/", "/inventory/cargo/7x14"). */
const ITEM_PARENT = /^(inventory|rentals?|trailers?|equipment|equipment-rentals?|trailer-rentals?|fleet|products?|units|machines|vehicles|listings?|shop|store|rent|our-trailers|our-fleet|catalog)$/i;
/** A single-segment slug that names a specific item ("22ft-tilt-deck", "tow-dolly", "7x14-utility-trailer"). */
const ITEM_SLUG = /(\d+\s?x\s?\d+|\d+-?(ft|foot)\b|\b(flatbed|tilt|dolly|car-?hauler|dump|cargo|enclosed|utility|toy-?hauler|gooseneck|deckover|excavator|loader|skid-?steer|lift|camper|teardrop|horse|livestock|boat|atv|utv|trencher|auger|mower|kitchen)\b)/i;
/** Pages that are never single items. */
const NOT_ITEM = /^(blog|news|posts?|tips|guides?|how|what|why|best|faq|tag|tags|category|categories|author|page|wp-|cart|checkout|account|my-account|login|search|contact|about|privacy|terms|policies|policy|locations?|service-areas?|reviews?|gallery|careers|financ|apply|feed|sitemap)/i;

/** Same-site links that look like individual item pages; crawl.ts unions them across pages. */
export function itemLinks($: CheerioAPI, base: URL): string[] {
  const host = base.hostname.replace(/^www\d?\./, '').toLowerCase();
  const paths = new Set<string>();
  $('a[href]').each((_, el) => {
    try {
      const u = new URL($(el).attr('href') ?? '', base);
      if (u.hostname.replace(/^www\d?\./, '').toLowerCase() !== host || !/^https?:$/.test(u.protocol)) return;
      if (/\.(pdf|jpe?g|png|gif|webp|zip|docx?)$/i.test(u.pathname)) return;
      const segs = decodeURIComponent(u.pathname).toLowerCase().split('/').filter(Boolean);
      if (!segs.length || segs.some((s) => NOT_ITEM.test(s))) return;
      const isItem = (segs.length >= 2 && segs.slice(0, -1).some((s) => ITEM_PARENT.test(s))) || (segs.length === 1 && ITEM_SLUG.test(segs[0]) && !/rentals?$|services?$/.test(segs[0]));
      if (isItem) paths.add('/' + segs.join('/'));
    } catch {
      /* bad href */
    }
  });
  return [...paths];
}

/** Counts item pages, dropping ones that are only folders of other found items (category pages). */
export function countItemLinks(paths: Iterable<string>): FoundListing | null {
  const all = [...new Set(paths)];
  const leaves = all.filter((p) => !all.some((q) => q !== p && q.startsWith(p + '/')));
  return leaves.length >= 2 ? { count: leaves.length, source: 'item_links' } : null;
}

export function betterLogo(a: FoundLogo | null, b: FoundLogo | null): FoundLogo | null {
  if (!a) return b;
  if (!b) return a;
  return LOGO_RANK[b.source] < LOGO_RANK[a.source] ? b : a;
}
