import { ComicCardItem, ReadingHistoryItem } from './types';
import { parseDateScore } from './date';

const FAVORITES_KEY = 'kurokomi_favorites_v1';
const HISTORY_KEY = 'kurokomi_history_v1';
const READ_CHAPTERS_KEY = 'kurokomi_read_chapters_v1';
const LATEST_PAGE_KEY = 'kurokomi_latest_page_v1';
const TOP_PAGE_KEY = 'kurokomi_top_page_v1';
const CHAPTER_SCROLL_PREFIX = 'kurokomi_ch_scroll_';
const HOME_SCROLL_KEY = 'kurokomi_home_scroll_v1';
const HISTORY_SCROLL_KEY = 'kurokomi_history_scroll_v1';
const COMIC_COVERS_KEY = 'kurokomi_comic_covers_v1';

const MAX_HISTORY_ITEMS = 200;
const MAX_READ_CHAPTERS = 2000;

function stripProviderPrefix(id: string): string {
  return (id || '').replace(/^(?:komikindo|softkomik|komiku|mangadex|mangapill|qimanga)--/, '').toLowerCase();
}

function normalizeTitleKey(title?: string): string {
  return (title || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function isHistoryItemFavorited(item: ReadingHistoryItem, favorites: ComicCardItem[]): boolean {
  if (!favorites.length) return false;
  const itemCleanId = stripProviderPrefix(item.mangaId);
  const itemNormTitle = normalizeTitleKey(item.title);
  return favorites.some(fav => {
    if (fav.id === item.mangaId) return true;
    if (itemCleanId && stripProviderPrefix(fav.id) === itemCleanId) return true;
    if (itemNormTitle && normalizeTitleKey(fav.title) === itemNormTitle) return true;
    return false;
  });
}

function pruneHistoryPreservingFavorites(list: ReadingHistoryItem[]): ReadingHistoryItem[] {
  if (list.length <= MAX_HISTORY_ITEMS) return list;
  const favorites = getFavorites();
  return list.filter((entry, idx) => idx < MAX_HISTORY_ITEMS || isHistoryItemFavorited(entry, favorites));
}

function isBrowser(): boolean {
  return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
}

function notifyFavoritesChanged(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event('kurokomi_favorites_updated'));
  }
}

export function saveComicCoverCache(comicId: string, coverUrl: string): void {
  if (!isBrowser() || !comicId || !coverUrl) return;
  try {
    const raw = localStorage.getItem(COMIC_COVERS_KEY);
    const map: Record<string, string> = raw ? JSON.parse(raw) : {};
    map[comicId] = coverUrl;
    // Limit cache size to 300 entries
    const keys = Object.keys(map);
    if (keys.length > 300) {
      delete map[keys[0]];
    }
    localStorage.setItem(COMIC_COVERS_KEY, JSON.stringify(map));
  } catch {
    // ignore
  }
}

export function getCachedComicCover(comicId: string): string | null {
  if (!isBrowser() || !comicId) return null;
  try {
    const raw = localStorage.getItem(COMIC_COVERS_KEY);
    if (!raw) return null;
    const map: Record<string, string> = JSON.parse(raw);
    return map[comicId] || null;
  } catch {
    return null;
  }
}

export function getReadChapterIds(): string[] {
  if (!isBrowser()) return [];
  try {
    const raw = localStorage.getItem(READ_CHAPTERS_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export function isChapterRead(chapterId: string): boolean {
  if (!isBrowser() || !chapterId) return false;
  const ids = getReadChapterIds();
  return ids.includes(chapterId);
}

export function markChapterAsRead(chapterId: string): void {
  if (!isBrowser() || !chapterId) return;
  try {
    const ids = getReadChapterIds();
    const existingIdx = ids.indexOf(chapterId);
    if (existingIdx >= 0) {
      // Refresh recency (LRU) so recently re-read chapters stay protected
      ids.splice(existingIdx, 1);
      ids.push(chapterId);
      localStorage.setItem(READ_CHAPTERS_KEY, JSON.stringify(ids));
      return;
    }
    ids.push(chapterId);
    if (ids.length > MAX_READ_CHAPTERS) {
      ids.splice(0, ids.length - MAX_READ_CHAPTERS);
    }
    localStorage.setItem(READ_CHAPTERS_KEY, JSON.stringify(ids));
    notifyFavoritesChanged();
  } catch (err) {
    console.error('Failed to mark chapter as read:', err);
  }
}

export function getFavorites(): ComicCardItem[] {
  if (!isBrowser()) return [];
  try {
    const raw = localStorage.getItem(FAVORITES_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export function findFavoriteComic(mangaId: string, comicTitle?: string): ComicCardItem | undefined {
  const list = getFavorites();
  if (!list.length) return undefined;

  const exact = list.find(c => c.id === mangaId);
  if (exact) return exact;

  const cleanId = stripProviderPrefix(mangaId);
  if (cleanId) {
    const slugMatch = list.find(c => stripProviderPrefix(c.id) === cleanId);
    if (slugMatch) return slugMatch;
  }

  if (comicTitle) {
    const norm = normalizeTitleKey(comicTitle);
    if (norm) {
      const titleMatch = list.find(c => normalizeTitleKey(c.title) === norm);
      if (titleMatch) return titleMatch;
    }
  }

  return undefined;
}

export function isFavorite(comicId: string): boolean {
  const list = getFavorites();
  return list.some(c => c.id === comicId);
}

export function toggleFavorite(comic: ComicCardItem): boolean {
  if (!isBrowser()) return false;
  try {
    const list = getFavorites();
    const index = list.findIndex(c => c.id === comic.id);

    if (index >= 0) {
      list.splice(index, 1);
      localStorage.setItem(FAVORITES_KEY, JSON.stringify(list));
      notifyFavoritesChanged();
      return false;
    } else {
      list.unshift(comic);
      localStorage.setItem(FAVORITES_KEY, JSON.stringify(list));
      notifyFavoritesChanged();
      return true;
    }
  } catch {
    return false;
  }
}

export function getHistory(): ReadingHistoryItem[] {
  if (!isBrowser()) return [];
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export function getComicLastRead(mangaId: string, comicTitle?: string): ReadingHistoryItem | undefined {
  const list = getHistory();
  if (!list.length) return undefined;

  // 1. Exact match on mangaId
  const exact = list.find(h => h.mangaId === mangaId);
  if (exact) return exact;

  // 2. Slug match without provider prefix
  const cleanId = mangaId.replace(/^(?:komikindo|softkomik|komiku|mangadex|mangapill|qimanga)--/, '').toLowerCase();
  const slugMatch = list.find(h => {
    const hClean = h.mangaId.replace(/^(?:komikindo|softkomik|komiku|mangadex|mangapill|qimanga)--/, '').toLowerCase();
    return hClean === cleanId;
  });
  if (slugMatch) return slugMatch;

  // 3. Normalized title match if title provided
  if (comicTitle) {
    const norm = comicTitle.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (norm) {
      const titleMatch = list.find(h => {
        const hNorm = (h.title || '').toLowerCase().replace(/[^a-z0-9]/g, '');
        return hNorm === norm;
      });
      if (titleMatch) return titleMatch;
    }
  }

  return undefined;
}

export function saveHistory(item: ReadingHistoryItem): void {
  if (!isBrowser()) return;
  try {
    if (item.chapterId) {
      markChapterAsRead(item.chapterId);
    }

    let list = getHistory();
    // Remove if manga already in history so we can move it to front
    list = list.filter(h => h.mangaId !== item.mangaId);
    list.unshift(item);

    // Keep at most MAX_HISTORY_ITEMS recent non-favorite entries while preserving all favorited comics
    list = pruneHistoryPreservingFavorites(list);

    localStorage.setItem(HISTORY_KEY, JSON.stringify(list));
    notifyFavoritesChanged();
  } catch (err) {
    console.error('Failed to save reading history:', err);
  }
}

export function clearHistory(): void {
  if (!isBrowser()) return;
  try {
    localStorage.removeItem(HISTORY_KEY);
  } catch {
    // ignore
  }
}

export function removeFromHistory(mangaId: string): void {
  if (!isBrowser() || !mangaId) return;
  try {
    const list = getHistory().filter(h => h.mangaId !== mangaId);
    localStorage.setItem(HISTORY_KEY, JSON.stringify(list));
  } catch (err) {
    console.error('Failed to remove item from history:', err);
  }
}

export interface BackupData {
  version: number;
  exportedAt: string;
  favorites: ComicCardItem[];
  history: ReadingHistoryItem[];
  readChapters: string[];
}

export function exportUserData(): string {
  if (!isBrowser()) return JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), favorites: [], history: [], readChapters: [] });
  const data: BackupData = {
    version: 1,
    exportedAt: new Date().toISOString(),
    favorites: getFavorites(),
    history: getHistory(),
    readChapters: getReadChapterIds(),
  };
  return JSON.stringify(data, null, 2);
}

export function importUserData(jsonString: string): { success: boolean; count: number; error?: string } {
  if (!isBrowser()) return { success: false, count: 0, error: 'Browser environment required' };
  try {
    const parsed = JSON.parse(jsonString);
    if (!parsed || typeof parsed !== 'object') {
      return { success: false, count: 0, error: 'Format file tidak valid' };
    }

    let restoredCount = 0;

    // 1. Restore & Merge Favorites
    if (Array.isArray(parsed.favorites)) {
      const currentFavs = getFavorites();
      const favMap = new Map<string, ComicCardItem>();
      for (const item of currentFavs) {
        if (item && item.id) favMap.set(item.id, item);
      }
      for (const item of parsed.favorites) {
        if (item && item.id && !favMap.has(item.id)) {
          favMap.set(item.id, item);
          restoredCount++;
        }
      }
      localStorage.setItem(FAVORITES_KEY, JSON.stringify(Array.from(favMap.values())));
    }

    // 2. Restore & Merge History
    if (Array.isArray(parsed.history)) {
      const currentHistory = getHistory();
      const historyMap = new Map<string, ReadingHistoryItem>();
      for (const item of currentHistory) {
        if (item && item.mangaId) historyMap.set(item.mangaId, item);
      }
      for (const item of parsed.history) {
        if (item && item.mangaId) {
          const existing = historyMap.get(item.mangaId);
          if (!existing) {
            historyMap.set(item.mangaId, item);
            restoredCount++;
          } else {
            // Pick newest readAt
            const existingTime = existing.readAt ? new Date(existing.readAt).getTime() : 0;
            const itemTime = item.readAt ? new Date(item.readAt).getTime() : 0;
            if (itemTime > existingTime) {
              historyMap.set(item.mangaId, item);
            }
          }
        }
      }
      // Sort history descending by readAt and preserve favorited comics
      const sortedHistory = pruneHistoryPreservingFavorites(
        Array.from(historyMap.values()).sort((a, b) => {
          const timeA = a.readAt ? new Date(a.readAt).getTime() : 0;
          const timeB = b.readAt ? new Date(b.readAt).getTime() : 0;
          return timeB - timeA;
        })
      );
      localStorage.setItem(HISTORY_KEY, JSON.stringify(sortedHistory));
    }

    // 3. Restore & Merge Read Chapters
    if (Array.isArray(parsed.readChapters)) {
      const currentChapters = new Set(getReadChapterIds());
      for (const chId of parsed.readChapters) {
        if (typeof chId === 'string' && chId.trim()) {
          if (!currentChapters.has(chId)) {
            currentChapters.add(chId);
            restoredCount++;
          }
        }
      }
      localStorage.setItem(READ_CHAPTERS_KEY, JSON.stringify(Array.from(currentChapters).slice(-MAX_READ_CHAPTERS)));
    }

    return { success: true, count: restoredCount };
  } catch {
    return { success: false, count: 0, error: 'Gagal memproses file cadangan' };
  }
}

// ---------------------------------------------------------
// Navigation & Pagination State Persistence (SessionStorage)
// ---------------------------------------------------------

export function getSavedLatestSectionState(): { type: 'all' | 'manhwa' | 'manga' | 'manhua'; page: number } {
  if (typeof window === 'undefined') return { type: 'all', page: 1 };
  try {
    const raw = sessionStorage.getItem(LATEST_PAGE_KEY);
    if (!raw) return { type: 'all', page: 1 };
    const parsed = JSON.parse(raw);
    return {
      type: ['all', 'manhwa', 'manga', 'manhua'].includes(parsed.type) ? parsed.type : 'all',
      page: typeof parsed.page === 'number' && parsed.page > 0 ? parsed.page : 1,
    };
  } catch {
    return { type: 'all', page: 1 };
  }
}

export function saveLatestSectionState(type: 'all' | 'manhwa' | 'manga' | 'manhua', page: number): void {
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.setItem(LATEST_PAGE_KEY, JSON.stringify({ type, page }));
  } catch {
    // ignore
  }
}

export function getSavedTopSectionState(): { category: string; page: number } {
  if (typeof window === 'undefined') return { category: 'all', page: 1 };
  try {
    const raw = sessionStorage.getItem(TOP_PAGE_KEY);
    if (!raw) return { category: 'all', page: 1 };
    const parsed = JSON.parse(raw);
    return {
      category: parsed.category || 'all',
      page: typeof parsed.page === 'number' && parsed.page > 0 ? parsed.page : 1,
    };
  } catch {
    return { category: 'all', page: 1 };
  }
}

export function saveTopSectionState(category: string, page: number): void {
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.setItem(TOP_PAGE_KEY, JSON.stringify({ category, page }));
  } catch {
    // ignore
  }
}

// ---------------------------------------------------------
// Scroll Position Persistence (SessionStorage & LocalStorage)
// ---------------------------------------------------------

export function saveHomeScrollPosition(y: number): void {
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.setItem(HOME_SCROLL_KEY, String(Math.max(0, Math.round(y))));
  } catch {
    // ignore
  }
}

export function getSavedHomeScrollPosition(): number {
  if (typeof window === 'undefined') return 0;
  try {
    const raw = sessionStorage.getItem(HOME_SCROLL_KEY);
    return raw ? Number(raw) || 0 : 0;
  } catch {
    return 0;
  }
}

export function saveHistoryScrollPosition(y: number): void {
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.setItem(HISTORY_SCROLL_KEY, String(Math.max(0, Math.round(y))));
  } catch {
    // ignore
  }
}

export function getSavedHistoryScrollPosition(): number {
  if (typeof window === 'undefined') return 0;
  try {
    const raw = sessionStorage.getItem(HISTORY_SCROLL_KEY);
    return raw ? Number(raw) || 0 : 0;
  } catch {
    return 0;
  }
}

export function saveChapterScrollPosition(
  chapterId: string,
  scrollY: number,
  pageIndex: number = 0,
  progressRatio?: number
): void {
  if (!isBrowser() || !chapterId) return;
  try {
    const key = `${CHAPTER_SCROLL_PREFIX}${chapterId}`;
    // If user has read to the very end (>= 92%), reset saved scroll so reopening begins at top
    const isCompleted = typeof progressRatio === 'number' && progressRatio >= 0.92;
    localStorage.setItem(
      key,
      JSON.stringify({
        y: isCompleted ? 0 : Math.max(0, Math.round(scrollY)),
        pageIndex: isCompleted ? 0 : pageIndex,
        savedAt: Date.now(),
      })
    );
  } catch {
    // ignore
  }
}

export function getSavedChapterScrollPosition(chapterId: string): { y: number; pageIndex: number } | null {
  if (!isBrowser() || !chapterId) return null;
  try {
    const key = `${CHAPTER_SCROLL_PREFIX}${chapterId}`;
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return {
      y: typeof parsed.y === 'number' ? parsed.y : 0,
      pageIndex: typeof parsed.pageIndex === 'number' ? parsed.pageIndex : 0,
    };
  } catch {
    return null;
  }
}

export function clearChapterScrollPosition(chapterId: string): void {
  if (!isBrowser() || !chapterId) return;
  try {
    localStorage.removeItem(`${CHAPTER_SCROLL_PREFIX}${chapterId}`);
  } catch {
    // ignore
  }
}

// ---------------------------------------------------------
// Favorite Update Detection
// ---------------------------------------------------------

export function parseChapterNumberValue(chStr?: string): number | null {
  if (!chStr) return null;
  const match = chStr.match(/(?:chapter|ch|chap)?\.?\s*([0-9]+(?:\.[0-9]+)?)/i);
  if (match) {
    const num = parseFloat(match[1]);
    return isNaN(num) ? null : num;
  }
  return null;
}

export function hasComicUpdate(comic: ComicCardItem): boolean {
  if (!comic || !isFavorite(comic.id)) return false;
  if (!comic.latestChapter && !comic.latestChapterId) return false;

  // 1. If latestChapterId is provided and already marked read
  if (comic.latestChapterId && isChapterRead(comic.latestChapterId)) {
    return false;
  }

  // 2. Check history entry (with title matching fallback)
  const lastRead = getComicLastRead(comic.id, comic.title);
  if (!lastRead) {
    // In favorites with a latestChapter, but never read -> consider it has unread update
    return true;
  }

  // 3. If lastRead matches latestChapterId
  if (comic.latestChapterId && lastRead.chapterId === comic.latestChapterId) {
    return false;
  }

  // 4. Robust numeric chapter comparison
  const readNum = parseChapterNumberValue(lastRead.chapterNumber);
  const latestNum = parseChapterNumberValue(comic.latestChapter);

  if (readNum !== null && latestNum !== null) {
    // If the chapter user has read is >= the latest chapter, they've already read it (or ahead)!
    if (readNum >= latestNum) {
      return false;
    }
    return true;
  }

  // 5. Fallback string comparison for non-numeric chapters (e.g. "Prologue", "End")
  if (comic.latestChapter && lastRead.chapterNumber) {
    const cleanRead = lastRead.chapterNumber.toLowerCase().replace(/^(?:chapter|ch|chap)\.?\s*/i, '').trim();
    const cleanLatest = comic.latestChapter.toLowerCase().replace(/^(?:chapter|ch|chap)\.?\s*/i, '').trim();
    if (cleanRead && cleanRead === cleanLatest) {
      return false;
    }
  }

  return true;
}

export function hasAnyFavoriteUpdate(): boolean {
  const favorites = getFavorites();
  if (!favorites.length) return false;
  return favorites.some(comic => hasComicUpdate(comic));
}

export function updateFavoriteComic(id: string, updates: Partial<ComicCardItem>): void {
  if (!isBrowser() || !id) return;
  try {
    const list = getFavorites();
    const index = list.findIndex(c => c.id === id);
    if (index >= 0) {
      const existing = list[index];
      const hasChapterChanged = updates.latestChapter && updates.latestChapter !== existing.latestChapter;
      const hasDateChanged = updates.updatedAt && updates.updatedAt !== existing.updatedAt;
      const updated = { ...existing, ...updates };

      // If comic received a newer chapter or updated date, move it to the front (top-left) of favorites
      if (hasChapterChanged || hasDateChanged) {
        list.splice(index, 1);
        list.unshift(updated);
      } else {
        list[index] = updated;
      }

      localStorage.setItem(FAVORITES_KEY, JSON.stringify(list));
      notifyFavoritesChanged();
    }
  } catch {
    // ignore
  }
}

export function sortFavoritesByLatestUpdate(favorites: ComicCardItem[]): ComicCardItem[] {
  if (!Array.isArray(favorites) || favorites.length <= 1) return favorites || [];

  return [...favorites].sort((a, b) => {
    // 1. Comics that have an unread update (red dot) come first
    const updateA = hasComicUpdate(a);
    const updateB = hasComicUpdate(b);
    if (updateA && !updateB) return -1;
    if (!updateA && updateB) return 1;

    // 2. Newest updatedAt timestamp score (descending)
    const scoreA = parseDateScore(a.updatedAt);
    const scoreB = parseDateScore(b.updatedAt);
    if (scoreA !== scoreB) {
      return scoreB - scoreA;
    }

    // 3. Fallback: highest latest chapter number (descending)
    const chapA = parseChapterNumberValue(a.latestChapter);
    const chapB = parseChapterNumberValue(b.latestChapter);
    if (chapA !== null && chapB !== null && chapA !== chapB) {
      return chapB - chapA;
    }

    return 0;
  });
}



