import { ChapterItem, ComicCardItem, ComicDetail, FilterOptions } from './types';
import * as mangadex from './mangadex';
import * as komiku from './komiku';
import * as komikindo from './komikindo';
import * as softkomik from './softkomik';
import { sortChapters } from './mangadex';
import { normalizeTitle, searchKomiku, scoreTitleMatch, generateSearchQueries } from './komiku';
import { searchKomikindo } from './komikindo';
import { searchSoftkomik } from './softkomik';
import { searchQimanga } from './qimanga';
import { parseDateScore } from './date';
import { isSafeContent, filterSafeGenres } from './security';

function isClientBrowser(): boolean {
  return typeof window !== 'undefined' && !process.env.VITEST;
}

function getProviderPriority(id: string): number {
  if (id.startsWith('komiku--')) return 1;
  if (id.startsWith('komikindo--')) return 2;
  if (id.startsWith('softkomik--')) return 3;
  if (id.startsWith('qimanga--')) return 4;
  if (id.startsWith('mangapill--')) return 5;
  return 6; // MangaDex or other
}

function getChapterProviderPriority(id: string): number {
  if (id.startsWith('softkomik--')) return 1;
  if (id.startsWith('komikindo--')) return 2;
  if (id.startsWith('qimanga--')) return 3;
  if (id.startsWith('komiku--')) return 4;
  if (id.startsWith('mangapill--')) return 5;
  return 6; // MangaDex or other
}

/**
 * Evaluates the quality and aesthetic completeness of a cover poster.
 * Komiku full poster thumbnails and Komikindo full posters are full-body/comic-cover compositions,
 * whereas cropped webp heads (like some softkomik crops) score lower.
 */
function getCoverQualityScore(coverUrl?: string, providerId?: string): number {
  if (!coverUrl) return 0;
  let score = 10;
  const lower = coverUrl.toLowerCase();

  // Severe penalty for landscape/horizontal banners (e.g. manga_img_horizontal, 450x235)
  // These look terribly zoomed when placed into vertical portrait 3:4 cards.
  if (
    lower.includes('horizontal') ||
    lower.includes('resize=450,235') ||
    lower.includes('manga_img_horizontal') ||
    lower.includes('resize=30,18')
  ) {
    return 1;
  }

  // Komiku high-resolution vertical poster (manga_thumbnail or detail covers)
  if (
    (lower.includes('thumbnail.komiku') || lower.includes('komiku.to') || lower.includes('komiku.org')) &&
    (lower.includes('manga_thumbnail') || lower.includes('/new/img/') || lower.includes('img_68'))
  ) {
    score += 50;
  }
  // Komikindo vertical series masterimage (usually 236x316 or full portrait)
  else if (lower.includes('komikindo') || lower.includes('masterimage-series')) {
    score += 40;
  }
  // Softkomik full cover image
  else if (lower.includes('softdevices.my.id') || lower.includes('softkomik-cover')) {
    if (lower.includes('image-cover')) {
      score += 35;
    } else {
      score += 20;
    }
  }

  // Bonus if provider matches high priority
  if (providerId) {
    const priority = getProviderPriority(providerId);
    score += (5 - priority) * 5;
  }

  return score;
}

function pickPreferredCover(
  coverA: string | undefined,
  idA: string | undefined,
  coverB: string | undefined,
  idB: string | undefined
): string {
  if (!coverA && !coverB) return '';
  if (!coverA) return coverB!;
  if (!coverB) return coverA;

  const scoreA = getCoverQualityScore(coverA, idA);
  const scoreB = getCoverQualityScore(coverB, idB);

  return scoreB > scoreA ? coverB : coverA;
}

export function normalizeChapterKey(ch: string): string {
  let clean = (ch || '').trim().replace(/^ch(?:\.|apter)?\s*/i, '');
  // If it has format like "24-2" (subchapter with dash), convert to "24.2"
  clean = clean.replace(/^(\d+)-(\d+)$/, '$1.$2');
  const num = parseFloat(clean);
  if (!isNaN(num)) {
    return String(num);
  }
  return clean.toLowerCase().replace(/^0+/, '') || '0';
}

export function extractChapterNumFromTextOrSlug(titleText?: string, slugOrUrl?: string): string {
  // 1. Try from title text first (e.g. "Chapter 24.2", "Ch. 24.2", "Chapter 24 - 2", "Ch. 103", "24.2")
  if (titleText) {
    const cleanText = titleText.replace(/<[^>]+>/g, '').trim();
    // Match "Chapter 24.2", "Ch. 24.2", "Ch 24.2", "Chapter 24-2", "Chapter 24 - 2"
    const textMatch = cleanText.match(/(?:chapter|ch|chap)\.?\s*([0-9]+(?:\s*[-.]\s*[0-9]+)?)/i);
    if (textMatch) {
      const numStr = textMatch[1].replace(/\s+/g, '').replace('-', '.');
      return numStr;
    }
    // Match lone number or decimal in title (e.g. "24.2" or "24")
    const pureNumMatch = cleanText.match(/\b([0-9]+(?:\.[0-9]+)?)\b/);
    if (pureNumMatch) {
      return pureNumMatch[1];
    }
  }

  // 2. Fallback to slug/url: e.g. /...-chapter-24-2/, /...-chapter-24.2/, /...-chapter-24/
  if (slugOrUrl) {
    const slugMatch = slugOrUrl.match(/(?:^|[-_/])(?:chapter|ch|chap)[-.]?([0-9]+(?:[-.][0-9]+)?)/i);
    if (slugMatch) {
      return slugMatch[1].replace('-', '.');
    }
    // Match c-24-2 or c-24.2 or c-24
    const cMatch = slugOrUrl.match(/(?:^|[-_/])c-([0-9]+(?:[-.][0-9]+)?)/i);
    if (cMatch) {
      return cMatch[1].replace('-', '.');
    }
  }

  return '0';
}

export function extractChapterNumber(chapterId: string): string | null {
  if (!chapterId) return null;
  const decoded = decodeURIComponent(chapterId).trim();

  // Guard: standard UUID format is an opaque ID (e.g. MangaDex), not a chapter slug
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(decoded)) {
    return null;
  }

  // Softkomik pattern: softkomik--slug__<chapter>
  const softkomikMatch = decoded.match(/__([0-9]+(?:\.[0-9]+)?)(?:[?&#]|$)/);
  if (softkomikMatch) {
    return normalizeChapterKey(softkomikMatch[1]);
  }

  // Common pattern: chapter-123, ch-123, ch.123, c-123 (with optional suffix like -bahasa-indonesia or -indo)
  // Handles decimal and hyphenated sub-chapters like chapter-24-2, chapter-24.2, chapter-24
  const chMatch = decoded.match(/(?:^|[-_/])(?:chapter|ch|chap)[-.]?([0-9]+(?:[-.][0-9]+)?)/i);
  if (chMatch) {
    return normalizeChapterKey(chMatch[1]);
  }

  // Fallback pattern: -c-123 or /c-123
  const cDashMatch = decoded.match(/(?:^|[-_/])c-([0-9]+(?:[-.][0-9]+)?)/i);
  if (cDashMatch) {
    return normalizeChapterKey(cDashMatch[1]);
  }

  // Trailing digits pattern: e.g. slug-123 or slug_123 or slug-24-2
  const endNumMatch = decoded.match(/[-_]([0-9]+(?:[-.][0-9]+)?)$/);
  if (endNumMatch) {
    return normalizeChapterKey(endNumMatch[1]);
  }

  return null;
}

export function findChapterMatch(chapters: ChapterItem[], chapterId: string): ChapterItem | null {
  if (!chapters || chapters.length === 0 || !chapterId) return null;
  const decodedId = decodeURIComponent(chapterId);

  // 1. Exact ID match (raw or decoded)
  const exact = chapters.find(c => c.id === chapterId || decodeURIComponent(c.id) === decodedId);
  if (exact) return exact;

  // 2. Number-based match
  const extractedNum = extractChapterNumber(chapterId);
  if (extractedNum) {
    const normTarget = normalizeChapterKey(extractedNum);
    const byNum = chapters.find(c => normalizeChapterKey(c.chapter) === normTarget);
    if (byNum) return byNum;
  }

  return null;
}

/**
 * Resolves whether the reader should display Indonesian or English chapters based on the current chapterId,
 * available chapter lists, and explicit user preference.
 * Guarantees that Indonesian chapters (Komikindo, Komiku, Softkomik, MD Indonesian) never accidentally switch to English.
 */
export function resolveActiveChapters(
  chapterId: string,
  idChapters: ChapterItem[] = [],
  enChapters: ChapterItem[] = [],
  preferredLang?: string | null
): ChapterItem[] {
  if (idChapters.length > 0 && enChapters.length === 0) return idChapters;
  if (enChapters.length > 0 && idChapters.length === 0) return enChapters;
  if (idChapters.length === 0 && enChapters.length === 0) return [];

  const decodedId = decodeURIComponent(chapterId || '');

  // 1. Known provider prefixes (hard guarantee based on provider language)
  const isIdProvider =
    decodedId.startsWith('komiku--') ||
    decodedId.startsWith('komiku:') ||
    decodedId.startsWith('komikindo--') ||
    decodedId.startsWith('softkomik--');
  if (isIdProvider && idChapters.length > 0) {
    return idChapters;
  }

  const isEnProvider =
    decodedId.startsWith('mangapill--') ||
    decodedId.startsWith('qimanga--');
  if (isEnProvider && enChapters.length > 0) {
    return enChapters;
  }

  // 2. Exact match in either list (e.g. MangaDex UUIDs)
  const exactInId = idChapters.some(c => c.id === chapterId || decodeURIComponent(c.id) === decodedId);
  const exactInEn = enChapters.some(c => c.id === chapterId || decodeURIComponent(c.id) === decodedId);

  if (exactInId && !exactInEn) return idChapters;
  if (exactInEn && !exactInId) return enChapters;

  // 3. User preferred language parameter from searchParams (?lang=id or ?lang=en)
  if (preferredLang === 'en' && enChapters.length > 0 && !isIdProvider) {
    return enChapters;
  }
  if (preferredLang === 'id' && idChapters.length > 0 && !isEnProvider) {
    return idChapters;
  }

  // 4. Fallback: Fuzzy number match ONLY if uniquely matching one language list
  const matchesId = Boolean(findChapterMatch(idChapters, chapterId));
  const matchesEn = Boolean(findChapterMatch(enChapters, chapterId));

  if (matchesId && !matchesEn) return idChapters;
  if (matchesEn && !matchesId) return enChapters;

  // 5. Default to Indonesian for Kurokomi
  return idChapters.length > 0 ? idChapters : enChapters;
}

export function mergeAndSortChapters(
  ...chapterArrays: ChapterItem[][]
): ChapterItem[] {
  const all = chapterArrays.flat();
  const map = new Map<string, ChapterItem>();

  for (const item of all) {
    const key = normalizeChapterKey(item.chapter);
    const existing = map.get(key);

    if (!existing) {
      map.set(key, { ...item, chapter: key });
      continue;
    }

    const itemDate = parseDateScore(item.publishAt);
    const existingDate = parseDateScore(existing.publishAt);

    if (itemDate > 0 && existingDate > 0) {
      if (itemDate > existingDate) {
        map.set(key, { ...item, chapter: key });
      } else if (itemDate === existingDate) {
        // Tie-break by chapter provider priority: Softkomik (1) > Komikindo (2) > Komiku (3) > MangaDex (4)
        if (getChapterProviderPriority(item.id) < getChapterProviderPriority(existing.id)) {
          map.set(key, { ...item, chapter: key });
        }
      }
    } else if (itemDate > 0 && existingDate === 0) {
      map.set(key, { ...item, chapter: key });
    } else if (itemDate === 0 && existingDate === 0) {
      // Tie-break by chapter provider priority
      if (getChapterProviderPriority(item.id) < getChapterProviderPriority(existing.id)) {
        map.set(key, { ...item, chapter: key });
      }
    }
  }

  return sortChapters(Array.from(map.values()), false);
}

function cleanComicAlias(t: string): string {
  const norm = normalizeTitle(t);
  return norm
    .replace(/^komik\s+/i, '')
    .replace(/^manga\s+/i, '')
    .replace(/^manhwa\s+/i, '')
    .replace(/^manhua\s+/i, '')
    .replace(/\s*(?:bahasa\s+indonesia|sub\s+indo|indonesia|indo)$/i, '')
    .replace(/\s*(?:colored|fan\s+colored|full\s+color|color\s+version|berwarna)$/i, '')
    .replace(/\s*(?:tamat|end|batch)$/i, '')
    .replace(/\s*(?:season\s+\d+|s\d+)$/i, '')
    .trim();
}

function getSlugAlias(id: string): string | null {
  if (id.startsWith('komiku--') || id.startsWith('komikindo--') || id.startsWith('softkomik--')) {
    const raw = id.replace(/^(komiku|komikindo|softkomik)--/, '');
    const cleanSlug = raw
      .replace(/-(?:bahasa-indonesia|sub-indo)$/i, '')
      .replace(/__.*$/, '')
      .replace(/-/g, ' ');
    return cleanComicAlias(cleanSlug);
  }
  return null;
}

function mergeTwoComicItems(existing: ComicCardItem, incoming: ComicCardItem): ComicCardItem {
  const normExistingTitle = normalizeTitle(existing.title);
  const normIncomingTitle = normalizeTitle(incoming.title);
  const normExistingAlt = existing.altTitle ? normalizeTitle(existing.altTitle) : '';
  const normIncomingAlt = incoming.altTitle ? normalizeTitle(incoming.altTitle) : '';

  let preferredTitle = existing.title;
  let preferredAltTitle = existing.altTitle || incoming.altTitle;

  // If existing's title matched incoming's altTitle, incoming.title is the primary English/popular title
  if (normIncomingAlt && normExistingTitle === normIncomingAlt && incoming.title) {
    preferredTitle = incoming.title;
    preferredAltTitle = existing.title;
  } else if (normIncomingTitle && normExistingAlt === normIncomingTitle) {
    preferredTitle = existing.title;
    preferredAltTitle = incoming.title;
  } else if (incoming.altTitle && !existing.altTitle) {
    preferredAltTitle = incoming.altTitle;
  } else if (!existing.altTitle && incoming.title !== existing.title && normIncomingTitle !== normExistingTitle) {
    preferredAltTitle = incoming.title;
  }

  // Provider priority: Komiku (1) > Komikindo (2) > Softkomik (3) > MangaDex (4)
  let resultId = existing.id;
  let resultCover = pickPreferredCover(existing.coverUrl, existing.id, incoming.coverUrl, incoming.id);
  let resultType = existing.type;
  let resultLatestChapter = existing.latestChapter;
  const resultIsFullColor = Boolean(existing.isFullColor || incoming.isFullColor);
  let resultUpdatedAt = existing.updatedAt;

  if (getProviderPriority(incoming.id) < getProviderPriority(existing.id)) {
    resultId = incoming.id;
    if (incoming.type && incoming.type !== 'other') resultType = incoming.type;
    if (incoming.latestChapter) resultLatestChapter = incoming.latestChapter;
    if (incoming.updatedAt) resultUpdatedAt = incoming.updatedAt;
  } else if ((!resultType || resultType === 'other') && incoming.type && incoming.type !== 'other') {
    resultType = incoming.type;
  }

  // If altTitle equals title after normalization, omit it
  if (preferredAltTitle && normalizeTitle(preferredAltTitle) === normalizeTitle(preferredTitle)) {
    preferredAltTitle = undefined;
  }

  // Combine unique altTitles
  const combinedAltTitles = Array.from(new Set([
    ...(existing.altTitles || []),
    ...(incoming.altTitles || []),
  ].filter(Boolean)));

  const combinedGenres = Array.from(new Set([
    ...(existing.genres || []),
    ...(incoming.genres || []),
  ].filter(Boolean)));

  return {
    id: resultId,
    title: preferredTitle,
    altTitle: preferredAltTitle,
    altTitles: combinedAltTitles.length > 0 ? combinedAltTitles : undefined,
    coverUrl: resultCover,
    type: resultType,
    latestChapter: resultLatestChapter,
    updatedAt: resultUpdatedAt,
    isFullColor: resultIsFullColor,
    genres: filterSafeGenres(combinedGenres),
  };
}

function parseChapterNumber(chStr?: string): number {
  if (!chStr) return 0;
  const clean = chStr.replace(/[^0-9.]/g, '');
  const num = parseFloat(clean);
  return isNaN(num) ? 0 : num;
}

export function mergeLatestComics(
  sources: ComicCardItem[][],
  userFavorites: ComicCardItem[] = []
): ComicCardItem[] {
  const allItems = sources.flat().filter(isSafeContent);

  // Group by alias
  interface Cluster {
    item: ComicCardItem;
    aliases: Set<string>;
  }

  const clusters: Cluster[] = [];

  for (const c of allItems) {
    const rawAliases = [c.title, c.altTitle, ...(c.altTitles || [])].filter(Boolean) as string[];
    const slugAlias = getSlugAlias(c.id);
    if (slugAlias) rawAliases.push(slugAlias);

    const normAliases = new Set<string>();
    for (const a of rawAliases) {
      const norm = normalizeTitle(a);
      if (norm) {
        normAliases.add(norm);
        normAliases.add(norm.replace(/\s+/g, ''));
        normAliases.add(norm.replace(/([a-z])\1+/g, '$1').replace(/\s+/g, ''));
      }
      const clean = cleanComicAlias(a);
      if (clean) {
        normAliases.add(clean);
        normAliases.add(clean.replace(/\s+/g, ''));
        normAliases.add(clean.replace(/([a-z])\1+/g, '$1').replace(/\s+/g, ''));
      }
    }

    const matchingClusters: Cluster[] = [];
    const nonMatchingClusters: Cluster[] = [];

    for (const cluster of clusters) {
      let matched = false;
      for (const alias of normAliases) {
        if (cluster.aliases.has(alias)) {
          matched = true;
          break;
        }
      }
      if (matched) {
        matchingClusters.push(cluster);
      } else {
        nonMatchingClusters.push(cluster);
      }
    }

    if (matchingClusters.length === 0) {
      clusters.push({
        item: { ...c },
        aliases: normAliases,
      });
    } else {
      let base = matchingClusters[0].item;
      const combinedAliases = new Set<string>(normAliases);
      matchingClusters.forEach(mc => mc.aliases.forEach(a => combinedAliases.add(a)));

      // Compare base vs current item 'c'
      const baseChNum = parseChapterNumber(base.latestChapter);
      const incomingChNum = parseChapterNumber(c.latestChapter);
      const baseDateScore = parseDateScore(base.updatedAt);
      const incomingDateScore = parseDateScore(c.updatedAt);

      // We want to pick whichever has the higher chapter or newer update
      let winner = base;
      let loser = c;

      if (incomingChNum > baseChNum) {
        winner = c;
        loser = base;
      } else if (incomingChNum === baseChNum && incomingDateScore > baseDateScore) {
        winner = c;
        loser = base;
      }

      // Title cleanup: avoid titles ending with "Sub Indo" or raw hyphens
      let cleanTitle = winner.title;
      if (cleanTitle.toLowerCase().includes('sub indo') && loser.title && !loser.title.toLowerCase().includes('sub indo')) {
        cleanTitle = loser.title;
      }

      const mergedItem: ComicCardItem = {
        ...winner,
        title: cleanTitle,
        coverUrl: pickPreferredCover(winner.coverUrl, winner.id, loser.coverUrl, loser.id),
        altTitle: winner.altTitle || loser.altTitle,
        isFullColor: winner.isFullColor || loser.isFullColor,
        genres: filterSafeGenres(winner.genres || loser.genres),
      };

      clusters.length = 0;
      clusters.push(...nonMatchingClusters, {
        item: mergedItem,
        aliases: combinedAliases,
      });
    }
  }

  // Preserve user favorite IDs if available
  const result = clusters.map(cl => {
    const item = cl.item;
    if (userFavorites && userFavorites.length > 0) {
      const matchFav = userFavorites.find(f => {
        if (f.id === item.id) return true;
        const fNorm = cleanComicAlias(f.title);
        const itemNorm = cleanComicAlias(item.title);
        return fNorm && itemNorm && fNorm === itemNorm;
      });
      if (matchFav) {
        return {
          ...item,
          id: matchFav.id,
        };
      }
    }
    return item;
  });

  // Sort chronologically descending
  return result.sort((a, b) => {
    const scoreA = parseDateScore(a.updatedAt);
    const scoreB = parseDateScore(b.updatedAt);
    if (scoreA > 0 && scoreB > 0) {
      if (scoreA !== scoreB) return scoreB - scoreA;
    } else if (scoreA > 0) {
      return -1;
    } else if (scoreB > 0) {
      return 1;
    }
    return 0;
  });
}

export function deduplicateComics(comics: ComicCardItem[]): ComicCardItem[] {
  interface Cluster {
    item: ComicCardItem;
    aliases: Set<string>;
  }

  const clusters: Cluster[] = [];

  for (const c of comics.filter(isSafeContent)) {
    const rawAliases = [c.title, c.altTitle, ...(c.altTitles || [])].filter(Boolean) as string[];
    const slugAlias = getSlugAlias(c.id);
    if (slugAlias) rawAliases.push(slugAlias);

    const normAliases = new Set<string>();
    for (const a of rawAliases) {
      const norm = normalizeTitle(a);
      if (norm) {
        normAliases.add(norm);
        normAliases.add(norm.replace(/\s+/g, ''));
        normAliases.add(norm.replace(/([a-z])\1+/g, '$1').replace(/\s+/g, ''));
      }
      const clean = cleanComicAlias(a);
      if (clean) {
        normAliases.add(clean);
        normAliases.add(clean.replace(/\s+/g, ''));
        normAliases.add(clean.replace(/([a-z])\1+/g, '$1').replace(/\s+/g, ''));
      }
    }

    const matchingClusters: Cluster[] = [];
    const nonMatchingClusters: Cluster[] = [];

    for (const cluster of clusters) {
      let matched = false;
      for (const alias of normAliases) {
        if (cluster.aliases.has(alias)) {
          matched = true;
          break;
        }
      }
      if (matched) {
        matchingClusters.push(cluster);
      } else {
        nonMatchingClusters.push(cluster);
      }
    }

    if (matchingClusters.length === 0) {
      clusters.push({
        item: { ...c },
        aliases: normAliases,
      });
    } else {
      let mergedItem = c;
      const combinedAliases = new Set<string>(normAliases);

      for (const mc of matchingClusters) {
        mergedItem = mergeTwoComicItems(mc.item, mergedItem);
        mc.aliases.forEach(a => combinedAliases.add(a));
      }

      const finalNormTitle = normalizeTitle(mergedItem.title);
      if (finalNormTitle) combinedAliases.add(finalNormTitle);
      const finalCleanTitle = cleanComicAlias(mergedItem.title);
      if (finalCleanTitle) combinedAliases.add(finalCleanTitle);

      if (mergedItem.altTitle) {
        const finalNormAlt = normalizeTitle(mergedItem.altTitle);
        if (finalNormAlt) combinedAliases.add(finalNormAlt);
      }

      clusters.length = 0;
      clusters.push(...nonMatchingClusters, {
        item: mergedItem,
        aliases: combinedAliases,
      });
    }
  }

  return clusters.map(cl => cl.item).filter(isSafeContent);
}

function normalizeGenreKey(genre: string): string {
  return (genre || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

async function fetchProviderSearchJson(url: string): Promise<ComicCardItem[]> {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Search provider failed with status ${res.status}`);
  }
  const data = await res.json();
  return data.comics || [];
}

export async function searchComicsUnified(
  query: string,
  options?: FilterOptions
): Promise<ComicCardItem[]> {
  const cleanQuery = (query || '').trim();

  // If query is empty, browse using MangaDex with tag/genre filters
  if (!cleanQuery) {
    return await mangadex.searchComics('', options);
  }

  // Local providers do not support offset pagination; only paginate via MangaDex on subsequent pages
  if (options?.offset && options.offset > 0) {
    return await mangadex.searchComics(cleanQuery, options);
  }

  const isBrowser = typeof window !== 'undefined' && !process.env.VITEST;

  const komikuPromise = isBrowser
    ? fetchProviderSearchJson(`/api/komiku?action=search&q=${encodeURIComponent(cleanQuery)}`)
    : searchKomiku(cleanQuery);

  const komikindoPromise = isBrowser
    ? fetchProviderSearchJson(`/api/komikindo?action=search&q=${encodeURIComponent(cleanQuery)}`)
    : searchKomikindo(cleanQuery);

  const softkomikPromise = isBrowser
    ? fetchProviderSearchJson(`/api/softkomik?action=search&q=${encodeURIComponent(cleanQuery)}`)
    : searchSoftkomik(cleanQuery);

  const qimangaPromise = isBrowser
    ? fetchProviderSearchJson(`/api/qimanga?action=search&q=${encodeURIComponent(cleanQuery)}`)
    : searchQimanga(cleanQuery);

  const mdPromise = mangadex.searchComics(cleanQuery, options);

  const settled = await Promise.allSettled([
    komikuPromise,
    komikindoPromise,
    softkomikPromise,
    qimangaPromise,
    mdPromise,
  ]);

  if (settled.every(r => r.status === 'rejected')) {
    throw new Error('Gagal memuat hasil pencarian dari semua sumber.');
  }

  const combined = settled
    .flatMap(r => (r.status === 'fulfilled' && Array.isArray(r.value) ? r.value : []))
    .filter(isSafeContent);

  // Deduplicate first so merged entries inherit genres, isFullColor, and type across providers
  let results = deduplicateComics(combined);

  // Apply comic type filtering if specified
  if (options?.type && options.type !== 'all') {
    results = results.filter(c => c.type === options.type);
  }

  // Apply full-color filtering if specified
  if (options?.isColor) {
    results = results.filter(c => Boolean(c.isFullColor));
  }

  // Apply genre filtering if specified
  if (options?.genre) {
    const targetGenre = normalizeGenreKey(options.genre);
    results = results.filter(c =>
      Array.isArray(c.genres) &&
      c.genres.some(g => normalizeGenreKey(g) === targetGenre)
    );
  }

  // Sort results by relevance to search query (exact match on main title or altTitle)
  return results.sort((a, b) => {
    const scoreA = Math.max(
      scoreTitleMatch(cleanQuery, a.title),
      a.altTitle ? scoreTitleMatch(cleanQuery, a.altTitle) : 0
    );
    const scoreB = Math.max(
      scoreTitleMatch(cleanQuery, b.title),
      b.altTitle ? scoreTitleMatch(cleanQuery, b.altTitle) : 0
    );
    return scoreB - scoreA;
  });
}

export async function enrichDetailGenres(detail: ComicDetail | null): Promise<ComicDetail | null> {
  if (!detail) return null;
  if (!detail.genres || detail.genres.length === 0) {
    try {
      // Gather search candidates: primary title first, followed by clean altTitles
      const candidates: string[] = [];
      if (detail.title && detail.title.trim()) {
        candidates.push(detail.title.trim());
      }
      if (detail.altTitles && Array.isArray(detail.altTitles)) {
        for (const alt of detail.altTitles) {
          const cleanAlt = (alt || '').trim();
          if (cleanAlt && !candidates.includes(cleanAlt)) {
            candidates.push(cleanAlt);
          }
        }
      }

      for (const query of candidates.slice(0, 4)) {
        const mdMatches = await mangadex.searchComics(query, { limit: 3 }).catch(() => []);
        const matched = mdMatches.find(m => m.genres && m.genres.length > 0);
        if (matched && matched.genres && matched.genres.length > 0) {
          detail.genres = filterSafeGenres(matched.genres);
          if (detail.genres.length > 0) break;
        }
      }
    } catch {
      // ignore
    }
  } else {
    detail.genres = filterSafeGenres(detail.genres);
  }
  return isSafeContent(detail) ? detail : null;
}

async function resolveBaseComicDetail(id: string): Promise<ComicDetail | null> {
  const decodedId = decodeURIComponent(id);
  const isBrowser = isClientBrowser();

  if (decodedId.startsWith('komiku--')) {
    const slug = decodedId.replace(/^komiku--/, '');
    let detail: ComicDetail | null = null;
    if (isBrowser) {
      const res = await fetch(`/api/komiku?action=detail&slug=${encodeURIComponent(slug)}`);
      if (res.ok) {
        const json = await res.json();
        detail = json.detail || null;
      }
    } else {
      const { fetchKomikuDetail } = await import('./komiku');
      detail = await fetchKomikuDetail(slug);
    }

    if (detail) return detail;

    // Fallback if Komiku 404s (e.g. Komiku removed the comic, fallback to Komikindo)
    try {
      let kiSlug: string | null = null;
      if (isBrowser) {
        const sr = await fetch(`/api/komikindo?action=slug&title=${encodeURIComponent(slug)}`);
        if (sr.ok) {
          const sjson = await sr.json();
          kiSlug = sjson.slug || null;
        }
      } else {
        const { findKomikindoSlug } = await import('./komikindo');
        kiSlug = await findKomikindoSlug(slug);
      }
      if (kiSlug) {
        detail = isBrowser
          ? await fetch(`/api/komikindo?action=detail&slug=${encodeURIComponent(kiSlug)}`)
              .then(r => r.ok ? r.json() : null)
              .then(d => d ? d.detail : null)
              .catch(() => null)
          : await (await import('./komikindo')).fetchKomikindoDetail(kiSlug);
        if (detail) return detail;
      }
    } catch {
      // ignore
    }

    return null;
  }

  if (decodedId.startsWith('komikindo--')) {
    const slug = decodedId.replace(/^komikindo--/, '');
    let detail: ComicDetail | null = null;
    if (isBrowser) {
      const res = await fetch(`/api/komikindo?action=detail&slug=${encodeURIComponent(slug)}`);
      if (res.ok) {
        const json = await res.json();
        detail = json.detail || null;
      }
    } else {
      const { fetchKomikindoDetail } = await import('./komikindo');
      detail = await fetchKomikindoDetail(slug);
    }
    if (detail) return detail;

    // Resilient fallback if Komikindo 404s/fails: fallback to Softkomik or Komiku
    try {
      let skSlug: string | null = null;
      if (isBrowser) {
        const sr = await fetch(`/api/softkomik?action=slug&title=${encodeURIComponent(slug)}`);
        if (sr.ok) {
          const sjson = await sr.json();
          skSlug = sjson.slug || null;
        }
      } else {
        const { findSoftkomikSlug } = await import('./softkomik');
        skSlug = await findSoftkomikSlug(slug);
      }
      if (skSlug) {
        detail = isBrowser
          ? await fetch(`/api/softkomik?action=detail&slug=${encodeURIComponent(skSlug)}`)
              .then(r => r.ok ? r.json() : null)
              .then(d => d ? d.detail : null)
              .catch(() => null)
          : await (await import('./softkomik')).fetchSoftkomikDetail(skSlug);
        if (detail) return detail;
      }
    } catch {
      // ignore
    }

    try {
      let kuSlug: string | null = null;
      if (isBrowser) {
        const sr = await fetch(`/api/komiku?action=search&title=${encodeURIComponent(slug)}&slugOnly=true`);
        if (sr.ok) {
          const sjson = await sr.json();
          kuSlug = sjson.slug || null;
        }
      } else {
        const { findKomikuSlug } = await import('./komiku');
        kuSlug = await findKomikuSlug(slug);
      }
      if (kuSlug) {
        detail = isBrowser
          ? await fetch(`/api/komiku?action=detail&slug=${encodeURIComponent(kuSlug)}`)
              .then(r => r.ok ? r.json() : null)
              .then(d => d ? d.detail : null)
              .catch(() => null)
          : await (await import('./komiku')).fetchKomikuDetail(kuSlug);
        if (detail) return detail;
      }
    } catch {
      // ignore
    }

    return null;
  }

  if (decodedId.startsWith('softkomik--')) {
    const slug = decodedId.replace(/^softkomik--/, '');
    let detail: ComicDetail | null = null;
    if (isBrowser) {
      const res = await fetch(`/api/softkomik?action=detail&slug=${encodeURIComponent(slug)}`);
      if (res.ok) {
        const json = await res.json();
        detail = json.detail || null;
      }
    } else {
      const { fetchSoftkomikDetail } = await import('./softkomik');
      detail = await fetchSoftkomikDetail(slug);
    }
    if (detail) return detail;

    // Resilient fallback if Softkomik 404s/fails: fallback to Komikindo
    try {
      let kiSlug: string | null = null;
      if (isBrowser) {
        const sr = await fetch(`/api/komikindo?action=slug&title=${encodeURIComponent(slug)}`);
        if (sr.ok) {
          const sjson = await sr.json();
          kiSlug = sjson.slug || null;
        }
      } else {
        const { findKomikindoSlug } = await import('./komikindo');
        kiSlug = await findKomikindoSlug(slug);
      }
      if (kiSlug) {
        detail = isBrowser
          ? await fetch(`/api/komikindo?action=detail&slug=${encodeURIComponent(kiSlug)}`)
              .then(r => r.ok ? r.json() : null)
              .then(d => d ? d.detail : null)
              .catch(() => null)
          : await (await import('./komikindo')).fetchKomikindoDetail(kiSlug);
        if (detail) return detail;
      }
    } catch {
      // ignore
    }

    return null;
  }

  // 4. QiManga provider
  if (decodedId.startsWith('qimanga--')) {
    const slug = decodedId.replace(/^qimanga--/, '');
    let detail: ComicDetail | null = null;
    if (isBrowser) {
      const res = await fetch(`/api/qimanga?action=detail&slug=${encodeURIComponent(slug)}`);
      if (res.ok) {
        const json = await res.json();
        detail = json.detail || null;
      }
    } else {
      const { fetchQimangaDetail } = await import('./qimanga');
      detail = await fetchQimangaDetail(slug);
    }
    if (detail) return detail;
    return null;
  }

  // 5. MangaPill provider
  if (decodedId.startsWith('mangapill--')) {
    const raw = decodedId.replace(/^mangapill--/, '');
    const cleanPath = '/' + raw.replace(/___/g, '/');
    let detail: ComicDetail | null = null;
    if (isBrowser) {
      // In browser, try resolving detail or search
      const res = await fetch(`/api/mangapill?action=detail&path=${encodeURIComponent(cleanPath)}`);
      if (res.ok) {
        const json = await res.json();
        detail = json.detail || null;
      }
    } else {
      const { fetchMangaPillDetail } = await import('./mangapill');
      detail = await fetchMangaPillDetail(cleanPath);
    }
    if (detail) return detail;
    return null;
  }

  // MangaDex UUID
  const { fetchComicDetail } = await import('./mangadex');
  return await fetchComicDetail(decodedId);
}

const detailMemoryCache = new Map<string, { data: ComicDetail; exp: number }>();
const chaptersMemoryCache = new Map<string, { data: { idChapters: ChapterItem[]; enChapters: ChapterItem[] }; exp: number }>();
const CACHE_TTL_MS = 60 * 1000; // 1 minute shortened cache

export function clearUnifiedComicCache(id?: string): void {
  if (id) {
    detailMemoryCache.delete(id);
    chaptersMemoryCache.delete(id);
  } else {
    detailMemoryCache.clear();
    chaptersMemoryCache.clear();
  }
}

export async function fetchUnifiedComicDetail(id: string, forceRefresh = false): Promise<ComicDetail | null> {
  const isBrowser = isClientBrowser();
  if (isBrowser && !forceRefresh) {
    const cached = detailMemoryCache.get(id);
    if (cached && cached.exp > Date.now()) {
      return cached.data;
    }
  }

  const detail = await resolveBaseComicDetail(id);
  const enriched = await enrichDetailGenres(detail);

  if (isBrowser && enriched) {
    detailMemoryCache.set(id, { data: enriched, exp: Date.now() + CACHE_TTL_MS });
  }

  return enriched;
}

export async function fetchUnifiedChapters(comic: ComicDetail, forceRefresh = false): Promise<{
  idChapters: ChapterItem[];
  enChapters: ChapterItem[];
}> {
  const isBrowser = isClientBrowser();
  const id = comic.id;

  if (isBrowser && !forceRefresh) {
    const cached = chaptersMemoryCache.get(id);
    if (cached && cached.exp > Date.now()) {
      return cached.data;
    }
  }

  const refreshParam = forceRefresh ? '&refresh=true' : '';
  const fetchOpts: RequestInit | undefined = forceRefresh ? { cache: 'no-store' } : undefined;

  let komikuPromise: Promise<ChapterItem[]> = Promise.resolve([]);
  let komikindoPromise: Promise<ChapterItem[]> = Promise.resolve([]);
  let softkomikPromise: Promise<ChapterItem[]> = Promise.resolve([]);
  let qimangaPromise: Promise<ChapterItem[]> = Promise.resolve([]);
  let mdIdPromise: Promise<ChapterItem[]> = Promise.resolve([]);
  let mdEnPromise: Promise<ChapterItem[]> = Promise.resolve([]);

  // 1. If it's a Komiku comic directly
  if (id.startsWith('komiku--')) {
    const slug = id.replace(/^komiku--/, '');
    komikuPromise = isBrowser
      ? fetch(`/api/komiku?action=chapters&slug=${encodeURIComponent(slug)}${refreshParam}`, fetchOpts)
          .then(r => r.ok ? r.json() : { chapters: [] })
          .then(d => d.chapters || [])
          .catch(() => [])
      : komiku.fetchKomikuChapters(slug).catch(() => []);
  } else {
    // Search Komiku by title + altTitles
    const altParam = (comic.altTitles || []).slice(0, 10).join('|');
    komikuPromise = isBrowser
      ? fetch(`/api/komiku?action=search&title=${encodeURIComponent(comic.title)}&altTitles=${encodeURIComponent(altParam)}&slugOnly=true${refreshParam}`, fetchOpts)
          .then(r => r.ok ? r.json() : { slug: null })
          .then(async d => {
            if (!d.slug) return [];
            const cr = await fetch(`/api/komiku?action=chapters&slug=${encodeURIComponent(d.slug)}${refreshParam}`, fetchOpts);
            if (!cr.ok) return [];
            const cjson = await cr.json();
            return cjson.chapters || [];
          })
          .catch(() => [])
      : (async () => {
          const s = await komiku.findKomikuSlug(comic.title, comic.altTitles);
          return s ? await komiku.fetchKomikuChapters(s).catch(() => []) : [];
        })();
  }

  // 2. If it's a Komikindo comic directly
  if (id.startsWith('komikindo--')) {
    const slug = id.replace(/^komikindo--/, '');
    komikindoPromise = isBrowser
      ? fetch(`/api/komikindo?action=chapters&slug=${encodeURIComponent(slug)}${refreshParam}`, fetchOpts)
          .then(r => r.ok ? r.json() : { chapters: [] })
          .then(d => d.chapters || [])
          .catch(() => [])
      : komikindo.fetchKomikindoChapters(slug).catch(() => []);
  } else {
    // Search Komikindo by title + altTitles
    const altParam = (comic.altTitles || []).slice(0, 10).join('|');
    komikindoPromise = isBrowser
      ? fetch(`/api/komikindo?action=search&title=${encodeURIComponent(comic.title)}&altTitles=${encodeURIComponent(altParam)}&slugOnly=true${refreshParam}`, fetchOpts)
          .then(r => r.ok ? r.json() : { slug: null })
          .then(async d => {
            if (!d.slug) return [];
            const cr = await fetch(`/api/komikindo?action=chapters&slug=${encodeURIComponent(d.slug)}${refreshParam}`, fetchOpts);
            if (!cr.ok) return [];
            const cjson = await cr.json();
            return cjson.chapters || [];
          })
          .catch(() => [])
      : (async () => {
          const s = await komikindo.findKomikindoSlug(comic.title, comic.altTitles);
          return s ? await komikindo.fetchKomikindoChapters(s).catch(() => []) : [];
        })();
  }

  // 3. If it's a Softkomik comic directly
  if (id.startsWith('softkomik--')) {
    const slug = id.replace(/^softkomik--/, '');
    softkomikPromise = isBrowser
      ? fetch(`/api/softkomik?action=chapters&slug=${encodeURIComponent(slug)}${refreshParam}`, fetchOpts)
          .then(r => r.ok ? r.json() : { chapters: [] })
          .then(d => d.chapters || [])
          .catch(() => [])
      : softkomik.fetchSoftkomikChapters(slug).catch(() => []);
  } else {
    // Search Softkomik by title + altTitles
    const altParam = (comic.altTitles || []).slice(0, 10).join('|');
    softkomikPromise = isBrowser
      ? fetch(`/api/softkomik?action=search&title=${encodeURIComponent(comic.title)}&altTitles=${encodeURIComponent(altParam)}&slugOnly=true${refreshParam}`, fetchOpts)
          .then(r => r.ok ? r.json() : { slug: null })
          .then(async d => {
            if (!d.slug) return [];
            const cr = await fetch(`/api/softkomik?action=chapters&slug=${encodeURIComponent(d.slug)}${refreshParam}`, fetchOpts);
            if (!cr.ok) return [];
            const cjson = await cr.json();
            return cjson.chapters || [];
          })
          .catch(() => [])
      : (async () => {
          const s = await softkomik.findSoftkomikSlug(comic.title, comic.altTitles);
          return s ? await softkomik.fetchSoftkomikChapters(s).catch(() => []) : [];
        })();
  }

  // 4. QiManga: fetch chapters directly or resolve slug by title + altTitles
  if (id.startsWith('qimanga--')) {
    const slug = id.replace(/^qimanga--/, '');
    qimangaPromise = isBrowser
      ? fetch(`/api/qimanga?action=chapters&slug=${encodeURIComponent(slug)}`)
          .then(r => r.ok ? r.json() : { chapters: [] })
          .then(d => d.chapters || [])
          .catch(() => [])
      : import('./qimanga').then(m => m.fetchQimangaChapters(slug)).catch(() => []);
  } else {
    const altParam = (comic.altTitles || []).slice(0, 10).join('|');
    qimangaPromise = isBrowser
      ? fetch(`/api/qimanga?action=slug&title=${encodeURIComponent(comic.title)}&altTitles=${encodeURIComponent(altParam)}&slugOnly=true`)
          .then(r => r.ok ? r.json() : { slug: null })
          .then(async d => {
            if (!d.slug) return [];
            const cr = await fetch(`/api/qimanga?action=chapters&slug=${encodeURIComponent(d.slug)}`);
            if (!cr.ok) return [];
            const cjson = await cr.json();
            return cjson.chapters || [];
          })
          .catch(() => [])
      : (async () => {
          const { findQimangaSlug, fetchQimangaChapters } = await import('./qimanga');
          const s = await findQimangaSlug(comic.title, comic.altTitles);
          return s ? await fetchQimangaChapters(s).catch(() => []) : [];
        })();
  }

  // 5. MangaDex: fetch chapters directly if MangaDex UUID, or resolve MangaDex ID by title
  const isDirectMangaDex = !id.startsWith('komiku--') && !id.startsWith('komikindo--') && !id.startsWith('softkomik--') && !id.startsWith('qimanga--');
  if (isDirectMangaDex) {
    mdIdPromise = mangadex.fetchComicChapters(id, 'id').catch(() => []);
    mdEnPromise = mangadex.fetchComicChapters(id, 'en').catch(() => []);
  } else {
    // Attempt to discover MangaDex UUID by title + altTitles to provide English chapters
    mdEnPromise = (async () => {
      try {
        const titlesToTry = generateSearchQueries(comic.title, comic.altTitles);
        const allTargets = [comic.title, ...(comic.altTitles || [])].filter(Boolean);

        let bestMatch: ComicCardItem | null = null;
        let highestScore = 0;

        for (const q of titlesToTry.slice(0, 4)) {
          const matches = await mangadex.searchComics(q, { limit: 5 }).catch(() => []);
          for (const m of matches) {
            if (m.id.includes('--')) continue;

            for (const target of allTargets) {
              const s1 = scoreTitleMatch(target, m.title);
              const s2 = m.altTitle ? scoreTitleMatch(target, m.altTitle) : 0;
              let s3 = 0;
              for (const at of (m.altTitles || [])) {
                s3 = Math.max(s3, scoreTitleMatch(target, at));
              }
              const s = Math.max(s1, s2, s3);
              if (s > highestScore) {
                highestScore = s;
                bestMatch = m;
              }
            }
          }
          if (highestScore >= 80) break;
        }

        if (bestMatch && highestScore >= 60) {
          return await mangadex.fetchComicChapters(bestMatch.id, 'en').catch(() => []);
        }
      } catch {
        // ignore
      }
      return [];
    })();
  }

  // 5. MangaPill: Fetch English chapters from MangaPill for complete manga scanlations
  const mpEnPromise = (async (): Promise<ChapterItem[]> => {
    try {
      const altParam = (comic.altTitles || []).slice(0, 10).join('|');
      let mpPath: string | null = null;
      if (isBrowser) {
        const pathRes = await fetch(
          `/api/mangapill?action=slug&title=${encodeURIComponent(comic.title)}&altTitles=${encodeURIComponent(altParam)}&slugOnly=true`
        );
        if (pathRes.ok) {
          const pathData = await pathRes.json();
          mpPath = pathData.path || null;
        }
      } else {
        const { findMangaPillPath } = await import('./mangapill');
        mpPath = await findMangaPillPath(comic.title, comic.altTitles);
      }

      if (mpPath) {
        if (isBrowser) {
          const res = await fetch(`/api/mangapill?action=chapters&path=${encodeURIComponent(mpPath)}`);
          if (res.ok) {
            const data = await res.json();
            return data.chapters || [];
          }
        } else {
          const { fetchMangaPillChapters } = await import('./mangapill');
          return await fetchMangaPillChapters(mpPath);
        }
      }
    } catch {
      // ignore
    }
    return [];
  })();

  const [komikuChaps, komikindoChaps, softkomikChaps, qimangaChaps, mdIdChaps, mdEnChaps, mpEnChaps] = await Promise.all([
    komikuPromise,
    komikindoPromise,
    softkomikPromise,
    qimangaPromise,
    mdIdPromise,
    mdEnPromise,
    mpEnPromise,
  ]);

  const idChapters = mergeAndSortChapters(komikuChaps, komikindoChaps, softkomikChaps, mdIdChaps);
  const enChapters = mergeAndSortChapters(qimangaChaps, mpEnChaps, mdEnChaps);

  const result = {
    idChapters,
    enChapters,
  };

  if (isBrowser && (idChapters.length > 0 || enChapters.length > 0)) {
    chaptersMemoryCache.set(id, { data: result, exp: Date.now() + CACHE_TTL_MS });
  }

  return result;
}
