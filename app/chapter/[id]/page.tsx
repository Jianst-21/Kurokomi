'use client';

import React, { useState, useEffect, useRef } from 'react';
import { useParams, useSearchParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  RefreshCw,
  AlertCircle,
  ArrowLeft,
  X,
  ChevronRight,
  Check,
  ExternalLink,
} from 'lucide-react';
import { ChapterItem, ChapterPageItem, ComicDetail } from '@/lib/types';
import {
  fetchChapterPages,
  fetchComicChapters,
  fetchComicDetail,
  fetchMangaIdFromChapter,
  sortChapters,
} from '@/lib/mangadex';
import {
  fetchUnifiedComicDetail,
  fetchUnifiedChapters,
  extractChapterNumber,
  findChapterMatch,
  resolveActiveChapters,
} from '@/lib/aggregator';
import {
  saveHistory,
  markChapterAsRead,
  findFavoriteComic,
  saveChapterScrollPosition,
  getSavedChapterScrollPosition,
  getComicLastRead,
} from '@/lib/storage';
import {
  ReaderMode,
  getPagedTouchZone,
  getSwipeDirection,
  getNextPageIndex,
  getPrevPageIndex,
  getStoredReaderMode,
  setStoredReaderMode,
} from '@/lib/paged-reader';
import { ReaderHUD } from '@/components/ReaderHUD';
import { ReaderImage } from '@/components/ReaderImage';
import { PullUpNextChapter } from '@/components/PullUpNextChapter';

export default function ReaderPage() {
  const params = useParams();
  const searchParams = useSearchParams();
  const router = useRouter();

  const rawChapterId = params?.id as string;
  const chapterId = decodeURIComponent(rawChapterId || '');
  const initialMangaId = searchParams.get('mangaId') || '';
  const langParam = searchParams.get('lang');

  const [mangaId, setMangaId] = useState(initialMangaId);
  const [pages, setPages] = useState<ChapterPageItem[]>([]);
  const [comic, setComic] = useState<ComicDetail | null>(null);
  const [chapters, setChapters] = useState<ChapterItem[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [hudVisible, setHudVisible] = useState(true);
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [readProgress, setReadProgress] = useState(0);

  // Manga Paged Mode States
  const [readerMode, setReaderMode] = useState<ReaderMode>('webtoon');
  const [currentPageIndex, setCurrentPageIndex] = useState<number>(0);
  const touchStartX = useRef<number | null>(null);
  const touchStartY = useRef<number | null>(null);

  // Global Image Retry for Offline -> Online Recovery
  const [globalRetryKey, setGlobalRetryKey] = useState(0);
  const [errorPages, setErrorPages] = useState<Set<number>>(new Set());

  const handlePageErrorChange = React.useCallback((pageIndex: number, hasError: boolean) => {
    setErrorPages(prev => {
      const next = new Set(prev);
      if (hasError) {
        next.add(pageIndex);
      } else {
        next.delete(pageIndex);
      }
      return next;
    });
  }, []);

  const handleRetryAll = React.useCallback(() => {
    setErrorPages(new Set());
    setGlobalRetryKey(k => k + 1);
  }, []);

  const minErrorIndex = React.useMemo(() => {
    if (errorPages.size === 0) return null;
    return Math.min(...Array.from(errorPages));
  }, [errorPages]);

  useEffect(() => {
    setReaderMode(getStoredReaderMode());
  }, []);

  const loadChapter = async (isCancelled: () => boolean = () => false) => {
    if (!chapterId) return;
    setIsLoading(true);
    setError(null);

    try {
      const pageUrls = await fetchChapterPages(chapterId);
      if (isCancelled()) return;
      if (!pageUrls.length) {
        throw new Error('Halaman chapter tidak dapat dimuat.');
      }
      setPages(pageUrls);
      setIsLoading(false);

      // Immediately mark chapter as read so quick exits still record progress
      markChapterAsRead(chapterId);

      // Restore saved reading position as soon as pages are ready
      const saved = getSavedChapterScrollPosition(chapterId);
      if (saved && saved.y > 0) {
        requestAnimationFrame(() => {
          window.scrollTo({ top: saved.y, behavior: 'instant' });
        });
      } else {
        window.scrollTo({ top: 0, behavior: 'instant' });
      }

      // Resolve comic metadata and chapters in the background without blocking the reader view
      let targetMangaId = initialMangaId || mangaId;
      if (!targetMangaId) {
        if (chapterId.startsWith('softkomik--')) {
          const raw = chapterId.replace(/^softkomik--/, '');
          const slug = raw.split('__')[0];
          if (slug) {
            targetMangaId = `softkomik--${slug}`;
            setMangaId(targetMangaId);
          }
        } else if (chapterId.startsWith('komiku--')) {
          const raw = chapterId.replace(/^komiku--/, '');
          const slug = raw.replace(/-chapter-[0-9]+.*$/i, '');
          if (slug) {
            targetMangaId = `komiku--${slug}`;
            setMangaId(targetMangaId);
          }
        } else if (chapterId.startsWith('komikindo--')) {
          const raw = chapterId.replace(/^komikindo--/, '');
          const slug = raw.replace(/-chapter-[0-9]+.*$/i, '');
          if (slug) {
            targetMangaId = `komikindo--${slug}`;
            setMangaId(targetMangaId);
          }
        } else if (chapterId.startsWith('qimanga--')) {
          const raw = chapterId.replace(/^qimanga--/, '');
          const slug = raw.split('__')[0];
          if (slug) {
            targetMangaId = `qimanga--${slug}`;
            setMangaId(targetMangaId);
          }
        } else if (chapterId.startsWith('mangapill--')) {
          const raw = chapterId.replace(/^mangapill--/, '');
          const parts = raw.split('___');
          const slugPart = parts[parts.length - 1] || '';
          const cleanSlug = slugPart.replace(/-chapter-[0-9]+.*$/i, '');
          if (cleanSlug) {
            targetMangaId = `mangapill--${cleanSlug}`;
            setMangaId(targetMangaId);
          }
        } else {
          const resolved = await fetchMangaIdFromChapter(chapterId);
          if (isCancelled()) return;
          if (resolved) {
            targetMangaId = resolved;
            setMangaId(resolved);
          }
        }
      }

      if (targetMangaId) {
        const extractedNum = extractChapterNumber(chapterId);
        const existingFav = findFavoriteComic(targetMangaId);
        const existingHistory = getComicLastRead(targetMangaId, comic?.title || existingFav?.title);

        // Save history immediately using local metadata (favorites / previous history / loaded comic)
        // so reading progress is never lost if provider fetches are slow or fail
        const immediateMeta = comic || existingFav || existingHistory;
        if (immediateMeta && !isCancelled()) {
          const immediateChNum =
            extractedNum ||
            (existingHistory?.chapterId === chapterId ? existingHistory.chapterNumber : undefined);
          if (immediateChNum) {
            saveHistory({
              mangaId: targetMangaId,
              title: immediateMeta.title,
              coverUrl: immediateMeta.coverUrl,
              type: immediateMeta.type,
              chapterId: chapterId,
              chapterNumber: immediateChNum,
              readAt: new Date().toISOString(),
            });
          }
        }

        const detailData = comic || (await fetchUnifiedComicDetail(targetMangaId));
        if (isCancelled()) return;

        if (detailData) {
          setComic(detailData);

          const anchorMangaId = targetMangaId || detailData.id;
          // Persist history as soon as detailData is available (before slow multi-provider chapter fetch)
          if (extractedNum) {
            saveHistory({
              mangaId: anchorMangaId,
              title: detailData.title,
              coverUrl: detailData.coverUrl,
              type: detailData.type,
              chapterId: chapterId,
              chapterNumber: extractedNum,
              readAt: new Date().toISOString(),
            });
          }

          const { idChapters, enChapters } = await fetchUnifiedChapters(detailData);
          if (isCancelled()) return;

          const activeList = resolveActiveChapters(chapterId, idChapters, enChapters, langParam);
          if (activeList.length > 0) {
            setChapters(activeList);
          }

          // Extract chapter number for history robustly across all providers
          const matchedCh = findChapterMatch(activeList, chapterId);
          const latestExisting = getComicLastRead(anchorMangaId, detailData.title);
          const chNum =
            matchedCh?.chapter ||
            extractedNum ||
            (latestExisting?.chapterId === chapterId ? latestExisting.chapterNumber : undefined) ||
            '1';

          saveHistory({
            mangaId: anchorMangaId,
            title: detailData.title,
            coverUrl: detailData.coverUrl,
            type: detailData.type,
            chapterId: chapterId,
            chapterNumber: chNum,
            readAt: new Date().toISOString(),
          });
        }
      }
    } catch {
      if (!isCancelled()) {
        setError('Gagal memuat halaman chapter. Silakan periksa koneksi Anda.');
      }
    } finally {
      if (!isCancelled()) {
        setIsLoading(false);
      }
    }
  };

  useEffect(() => {
    let cancelled = false;
    loadChapter(() => cancelled);
    const saved = getSavedChapterScrollPosition(chapterId);
    if (saved && typeof saved.pageIndex === 'number' && saved.pageIndex > 0) {
      setCurrentPageIndex(saved.pageIndex);
    } else {
      setCurrentPageIndex(0);
    }
    return () => {
      cancelled = true;
    };
  }, [chapterId]);

  const isManga = comic?.type === 'manga';
  const effectiveMode: ReaderMode = isManga ? readerMode : 'webtoon';

  // Sort chapters ascending for sequential reading
  const ascChapters = sortChapters(chapters, true);

  const currentChapter = findChapterMatch(ascChapters, chapterId);
  const currentIndex = currentChapter
    ? ascChapters.findIndex(c => c.id === currentChapter.id)
    : ascChapters.findIndex(c => c.id === chapterId);

  const prevChapter = currentIndex > 0 ? ascChapters[currentIndex - 1] : null;
  const nextChapter = currentIndex >= 0 && currentIndex < ascChapters.length - 1
    ? ascChapters[currentIndex + 1]
    : null;

  const currentLang =
    langParam ||
    (chapterId.startsWith('mangapill--') || chapterId.startsWith('qimanga--') ? 'en' : 'id');
  const langQuery = currentLang ? `&lang=${currentLang}` : '';

  const toggleHUD = () => {
    setHudVisible(prev => !prev);
  };

  const handleNextPage = () => {
    const next = getNextPageIndex(currentPageIndex, pages.length);
    if (next === 'next-chapter') {
      if (nextChapter) {
        router.push(`/chapter/${nextChapter.id}?mangaId=${mangaId}${langQuery}`);
      }
    } else {
      setCurrentPageIndex(next);
      saveChapterScrollPosition(chapterId, 0, next);
      window.scrollTo({ top: 0, behavior: 'instant' });
    }
  };

  const handlePrevPage = () => {
    const prev = getPrevPageIndex(currentPageIndex);
    if (prev === 'prev-chapter') {
      if (prevChapter) {
        router.push(`/chapter/${prevChapter.id}?mangaId=${mangaId}${langQuery}`);
      }
    } else {
      setCurrentPageIndex(prev);
      saveChapterScrollPosition(chapterId, 0, prev);
      window.scrollTo({ top: 0, behavior: 'instant' });
    }
  };

  const handleModeChange = (mode: ReaderMode) => {
    setReaderMode(mode);
    setStoredReaderMode(mode);
    setCurrentPageIndex(0);
    window.scrollTo({ top: 0, behavior: 'instant' });
  };

  const handlePagedClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const clickX = e.clientX - rect.left;
    const zone = getPagedTouchZone(clickX, rect.width);
    if (zone === 'left') {
      handlePrevPage();
    } else if (zone === 'right') {
      handleNextPage();
    } else {
      toggleHUD();
    }
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    touchStartX.current = e.touches[0].clientX;
    touchStartY.current = e.touches[0].clientY;
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    if (touchStartX.current === null || touchStartY.current === null) return;
    const endX = e.changedTouches[0].clientX;
    const endY = e.changedTouches[0].clientY;
    const diffY = Math.abs(endY - touchStartY.current);

    if (diffY < 60) {
      const dir = getSwipeDirection(touchStartX.current, endX);
      if (dir === 'next') {
        handleNextPage();
      } else if (dir === 'prev') {
        handlePrevPage();
      }
    }
    touchStartX.current = null;
    touchStartY.current = null;
  };

  const handleWebtoonTap = () => {
    toggleHUD();
  };

  const handleScrollToTop = () => {
    if (effectiveMode === 'paged') {
      setCurrentPageIndex(0);
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // Prevent background scroll bleed-through when chapter drawer is open on iOS
  useEffect(() => {
    if (!isDrawerOpen) return;
    const originalOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = originalOverflow;
    };
  }, [isDrawerOpen]);

  // Auto-hide HUD after 2.5s on initial chapter load
  useEffect(() => {
    if (!isLoading && pages.length > 0) {
      const timer = setTimeout(() => {
        setHudVisible(false);
      }, 2500);
      return () => clearTimeout(timer);
    }
  }, [isLoading, pages.length]);

  // Auto-hide HUD smoothly whenever user scrolls (rAF throttled for 120Hz ProMotion iOS)
  useEffect(() => {
    let lastScrollY = typeof window !== 'undefined' ? window.scrollY : 0;
    let ticking = false;
    let lastReportedProgress = -1;

    const updateScrollMetrics = () => {
      const currentScrollY = window.scrollY;
      if (Math.abs(currentScrollY - lastScrollY) > 10) {
        setHudVisible(false);
        lastScrollY = currentScrollY;
      }
      const scrollHeight = document.documentElement.scrollHeight - window.innerHeight;
      const progressRatio = scrollHeight > 0 ? currentScrollY / scrollHeight : 0;

      // Save scroll position for returning later or after browser close
      if (currentScrollY > 50) {
        saveChapterScrollPosition(chapterId, currentScrollY, currentPageIndex, progressRatio);
      }

      if (scrollHeight > 0) {
        const pct = Math.round(progressRatio * 100);
        const clampedPct = Math.min(100, Math.max(0, pct));
        if (Math.abs(clampedPct - lastReportedProgress) >= 2 || clampedPct === 0 || clampedPct === 100) {
          lastReportedProgress = clampedPct;
          setReadProgress(clampedPct);
        }
      }
      ticking = false;
    };

    const handleScroll = () => {
      if (!ticking) {
        window.requestAnimationFrame(updateScrollMetrics);
        ticking = true;
      }
    };

    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', handleScroll);
    };
  }, []);

  // Keyboard navigation for chapter and page reading
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (['INPUT', 'TEXTAREA'].includes((e.target as HTMLElement)?.tagName)) return;

      if (e.key === 'ArrowLeft' || e.key === '[') {
        if (effectiveMode === 'paged') {
          handlePrevPage();
        } else if (prevChapter) {
          router.push(`/chapter/${prevChapter.id}?mangaId=${mangaId}${langQuery}`);
        }
      } else if (e.key === 'ArrowRight' || e.key === ']') {
        if (effectiveMode === 'paged') {
          handleNextPage();
        } else if (nextChapter) {
          router.push(`/chapter/${nextChapter.id}?mangaId=${mangaId}${langQuery}`);
        }
      } else if (e.key === 'm' || e.key === 'M') {
        setIsDrawerOpen(prev => !prev);
      } else if (e.key === 'h' || e.key === 'H') {
        setHudVisible(prev => !prev);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [effectiveMode, currentPageIndex, pages.length, prevChapter, nextChapter, mangaId, router]);

  if (isLoading) {
    return (
      <div className="min-h-screen bg-zinc-950 text-zinc-100 flex flex-col">
        {/* Top reader HUD skeleton */}
        <div className="h-12 w-full bg-zinc-950/90 border-b border-zinc-900 px-4 flex items-center justify-between animate-pulse">
          <div className="w-8 h-8 rounded-lg bg-zinc-900" />
          <div className="w-36 h-4 rounded bg-zinc-900" />
          <div className="w-8 h-8 rounded-lg bg-zinc-900" />
        </div>

        {/* Vertical reading pages skeleton */}
        <div className="flex-1 max-w-lg mx-auto w-full flex flex-col items-center gap-3 p-4 animate-pulse">
          <div className="w-full aspect-[2/3] bg-zinc-900/70 rounded-xl" />
          <div className="w-full aspect-[2/3] bg-zinc-900/50 rounded-xl" />
          <div className="w-full aspect-[2/3] bg-zinc-900/30 rounded-xl" />
        </div>
      </div>
    );
  }

  if (error || !pages.length) {
    const isCloudflareBlocked = chapterId.startsWith('komiku--');
    const chNum = currentChapter?.chapter || extractChapterNumber(chapterId) || '';

    return (
      <div className="min-h-screen bg-zinc-950 flex flex-col items-center justify-center p-6 gap-5 text-center">
        <div className="w-14 h-14 rounded-2xl bg-amber-500/10 border border-amber-500/20 flex items-center justify-center">
          <AlertCircle className="w-7 h-7 text-amber-500" />
        </div>

        <div className="flex flex-col gap-1.5 max-w-sm">
          <h2 className="text-sm font-semibold text-zinc-100">
            {isCloudflareBlocked
              ? `Chapter ${chNum ? chNum : ''} Sedang Dalam Proses`
              : 'Chapter Belum Dapat Dimuat'}
          </h2>
          <p className="text-xs text-zinc-400 leading-relaxed">
            {isCloudflareBlocked
              ? `Chapter ini baru saja dirilis dan sedang diproses oleh server mirror bebas iklan. Gambar akan otomatis muncul di sini segera setelah sinkronisasi selesai.`
              : (error || 'Halaman chapter tidak dapat dimuat. Silakan periksa koneksi internet Anda.')}
          </p>
        </div>

        <div className="flex flex-col sm:flex-row items-center gap-2 mt-2 w-full max-w-xs">
          {prevChapter && (
            <Link
              href={`/chapter/${prevChapter.id}?mangaId=${mangaId}${langQuery}`}
              className="w-full flex items-center justify-center gap-2 px-4 py-2.5 bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold rounded-xl shadow-lg shadow-blue-500/20 transition-all transform active:scale-95"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Baca Chapter Sebelumnya (Ch {prevChapter.chapter})</span>
            </Link>
          )}

          <div className="flex items-center gap-2 w-full">
            <button
              onClick={() => router.back()}
              className="flex-1 flex items-center justify-center gap-1.5 px-4 py-2 bg-zinc-900 border border-zinc-800 text-zinc-300 text-xs font-medium rounded-xl hover:bg-zinc-850 transition-colors"
            >
              <span>Kembali</span>
            </button>
            <button
              onClick={() => loadChapter()}
              className="flex-1 flex items-center justify-center gap-1.5 px-4 py-2 bg-zinc-850 hover:bg-zinc-800 border border-zinc-750 text-zinc-300 text-xs font-medium rounded-xl transition-colors"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Coba Lagi</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100 flex flex-col relative">
      {/* Floating HUD */}
      <ReaderHUD
        visible={hudVisible}
        comicTitle={comic?.title || 'Komik'}
        currentChapter={currentChapter?.chapter || extractChapterNumber(chapterId) || '?'}
        mangaId={mangaId}
        lang={currentLang}
        readProgress={readProgress}
        isManga={isManga}
        readerMode={effectiveMode}
        currentPage={currentPageIndex + 1}
        totalPages={pages.length}
        onModeChange={handleModeChange}
        prevChapterId={prevChapter?.id}
        prevChapterNumber={prevChapter?.chapter}
        nextChapterId={nextChapter?.id}
        nextChapterNumber={nextChapter?.chapter}
        onOpenDrawer={() => setIsDrawerOpen(true)}
        onScrollToTop={handleScrollToTop}
      />

      {/* Reader View: Paged (Single Image Fit) vs Webtoon (Continuous Vertical Scroll) */}
      {effectiveMode === 'paged' ? (
        <main
          onClick={handlePagedClick}
          onTouchStart={handleTouchStart}
          onTouchEnd={handleTouchEnd}
          className="relative flex-1 w-full h-[100dvh] flex items-center justify-center bg-black cursor-pointer select-none overflow-hidden touch-manipulation overscroll-none"
        >
          {pages[currentPageIndex] && (
            <ReaderImage
              key={pages[currentPageIndex].url}
              src={pages[currentPageIndex].url}
              fallbackSrc={pages[currentPageIndex].fallbackUrl}
              pageIndex={currentPageIndex}
              fitContain={true}
              globalRetryKey={globalRetryKey}
              onErrorChange={handlePageErrorChange}
              isTopError={true}
              onRetryAll={handleRetryAll}
            />
          )}

          {/* Minimalist Floating Page Badge in corner */}
          <div className="absolute bottom-4 right-4 px-2.5 py-1 bg-zinc-900/80 backdrop-blur-sm rounded-md border border-zinc-800 text-[11px] text-zinc-300 font-medium tabular-nums pointer-events-none z-20">
            {currentPageIndex + 1} / {pages.length}
          </div>
        </main>
      ) : (
        <main
          onClick={handleWebtoonTap}
          className="reader-container flex-1 max-w-2xl mx-auto w-full flex flex-col items-center bg-black cursor-pointer pt-0"
        >
          {pages.map((item, idx) => (
            <ReaderImage
              key={item.url}
              src={item.url}
              fallbackSrc={item.fallbackUrl}
              pageIndex={idx}
              globalRetryKey={globalRetryKey}
              onErrorChange={handlePageErrorChange}
              isTopError={minErrorIndex === idx}
              onRetryAll={handleRetryAll}
            />
          ))}

          {/* End of Chapter Section with Pull-Up Circular Loader */}
          <PullUpNextChapter
            nextChapter={nextChapter ? { id: nextChapter.id, chapter: nextChapter.chapter } : undefined}
            mangaId={mangaId}
            onTriggerNext={() => {
              if (nextChapter) {
                router.push(`/chapter/${nextChapter.id}?mangaId=${mangaId}${langQuery}`);
              }
            }}
          />
        </main>
      )}

      {/* Slide-over Chapter Drawer Modal */}
      {isDrawerOpen && (
        <div
          onClick={() => setIsDrawerOpen(false)}
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex justify-end"
        >
          <div
            onClick={e => e.stopPropagation()}
            className="w-full max-w-xs h-[100dvh] bg-zinc-950 border-l border-zinc-800 flex flex-col shadow-2xl"
          >
            <div className="flex items-center justify-between p-4 pt-[max(1rem,env(safe-area-inset-top))] border-b border-zinc-800">
              <span className="text-xs font-bold text-zinc-200">Pilih Chapter</span>
              <button
                onClick={() => setIsDrawerOpen(false)}
                className="p-1 rounded-md text-zinc-400 hover:text-zinc-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-3 pb-[max(1.5rem,env(safe-area-inset-bottom))] flex flex-col gap-1.5 no-scrollbar">
              {ascChapters.map(ch => {
                const isCurrent = currentChapter ? ch.id === currentChapter.id : ch.id === chapterId;
                return (
                  <Link
                    key={ch.id}
                    href={`/chapter/${ch.id}?mangaId=${mangaId}${langQuery}`}
                    onClick={() => setIsDrawerOpen(false)}
                    className={`flex items-center justify-between p-2.5 rounded-lg text-xs font-medium transition-colors ${
                      isCurrent
                        ? 'bg-blue-600 text-white font-bold'
                        : 'bg-zinc-900/60 text-zinc-300 hover:bg-zinc-850'
                    }`}
                  >
                    <span>Chapter {ch.chapter}</span>
                    {isCurrent && <Check className="w-3.5 h-3.5" />}
                  </Link>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
