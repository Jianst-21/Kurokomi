'use client';

import React, { useState, useEffect } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  ArrowLeft,
  Bookmark,
  BookOpen,
  Play,
  Palette,
  User,
  Calendar,
  AlertCircle,
  RefreshCw,
  Languages,
} from 'lucide-react';
import { ComicDetail, ChapterItem } from '@/lib/types';
import { fetchUnifiedComicDetail, fetchUnifiedChapters, clearUnifiedComicCache } from '@/lib/aggregator';
import { toggleFavorite, isFavorite, getComicLastRead, saveComicCoverCache, updateFavoriteComic } from '@/lib/storage';
import { filterSafeGenres } from '@/lib/security';
import { ChapterList } from '@/components/ChapterList';
import { BottomNav } from '@/components/BottomNav';
import { DesktopNavbar } from '@/components/DesktopNavbar';

function DetailCoverImage({ coverUrl, title }: { coverUrl: string; title: string }) {
  const [imgSrc, setImgSrc] = useState(coverUrl);
  const [hasTriedProxy, setHasTriedProxy] = useState(false);
  const [error, setError] = useState(false);

  useEffect(() => {
    setImgSrc(coverUrl);
    setHasTriedProxy(false);
    setError(false);
  }, [coverUrl]);

  const handleImgError = () => {
    if (!hasTriedProxy && coverUrl && !imgSrc.startsWith('/api/image-proxy')) {
      setHasTriedProxy(true);
      setImgSrc(`/api/image-proxy?url=${encodeURIComponent(coverUrl)}`);
    } else {
      setError(true);
    }
  };

  if (!imgSrc || error) {
    return (
      <div className="w-full h-full flex items-center justify-center text-zinc-600">
        <BookOpen className="w-8 h-8 opacity-40" />
      </div>
    );
  }

  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={imgSrc}
      alt={title}
      referrerPolicy="no-referrer"
      onError={handleImgError}
      className="w-full h-full object-cover"
    />
  );
}

export default function MangaDetailPage() {
  const params = useParams();
  const router = useRouter();
  const mangaId = params?.id as string;

  const [comic, setComic] = useState<ComicDetail | null>(null);
  const [idChapters, setIdChapters] = useState<ChapterItem[]>([]);
  const [enChapters, setEnChapters] = useState<ChapterItem[]>([]);
  const [selectedLang, setSelectedLang] = useState<'id' | 'en'>('id');
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [favorited, setFavorited] = useState(false);
  const [lastReadChapter, setLastReadChapter] = useState<{ chapterId: string; chapterNumber: string } | null>(null);
  const [synopsisExpanded, setSynopsisExpanded] = useState(false);

  // Pull to refresh states
  const [pullY, setPullY] = useState(0);
  const [isPulling, setIsPulling] = useState(false);
  const touchStartY = React.useRef(0);
  const isPullingRef = React.useRef(false);

  const loadData = async (force = false) => {
    if (!mangaId) return;
    if (force) {
      setIsRefreshing(true);
      clearUnifiedComicCache(mangaId);
    } else {
      setIsLoading(true);
    }
    setError(null);

    try {
      const detailData = await fetchUnifiedComicDetail(mangaId, force);
      if (!detailData) {
        setError('Komik tidak ditemukan atau telah dihapus.');
        setIsLoading(false);
        setIsRefreshing(false);
        return;
      }

      setComic(detailData);
      setFavorited(isFavorite(mangaId));

      if (detailData.coverUrl) {
        saveComicCoverCache(mangaId, detailData.coverUrl);
        if (detailData.id && detailData.id !== mangaId) {
          saveComicCoverCache(detailData.id, detailData.coverUrl);
        }
      }

      const historyItem = getComicLastRead(mangaId, detailData.title);
      if (historyItem) {
        setLastReadChapter({
          chapterId: historyItem.chapterId,
          chapterNumber: historyItem.chapterNumber,
        });
      }

      // Fetch unified Indonesian chapters (merged Komiku + Komikindo + MangaDex) and English chapters
      const { idChapters: mergedIdChapters, enChapters: mdEnChaps } = await fetchUnifiedChapters(detailData, force);

      setIdChapters(mergedIdChapters);
      setEnChapters(mdEnChaps);

      // Prioritize Indonesian if chapters exist; otherwise fallback to English
      if (mergedIdChapters.length > 0) {
        setSelectedLang('id');
      } else if (mdEnChaps.length > 0) {
        setSelectedLang('en');
      }

      // Sync latest chapter to favorites if already favorited
      const primaryChapters = mergedIdChapters.length > 0 ? mergedIdChapters : mdEnChaps;
      if (primaryChapters.length > 0 && isFavorite(mangaId)) {
        const latest = primaryChapters[0];
        updateFavoriteComic(mangaId, {
          latestChapter: latest.chapter ? `Ch. ${latest.chapter}` : latest.title,
          latestChapterId: latest.id,
          updatedAt: latest.publishAt || undefined,
        });
      }
    } catch {
      setError('Gagal memuat detail komik. Silakan coba kembali.');
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
      setPullY(0);
    }
  };

  const handleRefresh = () => {
    loadData(true);
  };

  // Pull-to-refresh swipe touch handler
  useEffect(() => {
    const handleTouchStart = (e: TouchEvent) => {
      if (typeof window !== 'undefined' && window.scrollY <= 0 && !isRefreshing) {
        touchStartY.current = e.touches[0].clientY;
        isPullingRef.current = true;
      } else {
        isPullingRef.current = false;
      }
    };

    const handleTouchMove = (e: TouchEvent) => {
      if (!isPullingRef.current || isRefreshing) return;
      const currentY = e.touches[0].clientY;
      const diff = currentY - touchStartY.current;
      if (diff > 0 && typeof window !== 'undefined' && window.scrollY <= 0) {
        const pull = Math.min(diff * 0.45, 80);
        setPullY(pull);
        setIsPulling(true);
      } else {
        setPullY(0);
        setIsPulling(false);
      }
    };

    const handleTouchEnd = () => {
      if (isPullingRef.current && pullY >= 45 && !isRefreshing) {
        setPullY(45);
        loadData(true);
      } else {
        setPullY(0);
      }
      isPullingRef.current = false;
      setIsPulling(false);
    };

    window.addEventListener('touchstart', handleTouchStart, { passive: true });
    window.addEventListener('touchmove', handleTouchMove, { passive: true });
    window.addEventListener('touchend', handleTouchEnd);

    return () => {
      window.removeEventListener('touchstart', handleTouchStart);
      window.removeEventListener('touchmove', handleTouchMove);
      window.removeEventListener('touchend', handleTouchEnd);
    };
  }, [isRefreshing, pullY]);

  useEffect(() => {
    loadData(false);
  }, [mangaId]);

  const handleToggleFavorite = () => {
    if (!comic) return;
    const latest = activeChapters[0];
    const newState = toggleFavorite({
      id: comic.id,
      title: comic.title,
      coverUrl: comic.coverUrl,
      type: comic.type,
      isFullColor: comic.isFullColor,
      latestChapter: latest ? (latest.chapter ? `Ch. ${latest.chapter}` : latest.title) : undefined,
      latestChapterId: latest?.id,
      updatedAt: latest?.publishAt || undefined,
    });
    setFavorited(newState);
  };

  const handleBack = () => {
    if (typeof window !== 'undefined' && document.referrer && document.referrer.includes('/search')) {
      router.push('/search');
    } else {
      router.push('/');
    }
  };

  if (isLoading) {
    return (
      <div className="min-h-screen bg-zinc-950 text-zinc-100 flex flex-col pb-28">
        <DesktopNavbar />

        <header className="sticky top-0 z-30 bg-zinc-950/95 backdrop-blur-md px-4 pt-[max(0.75rem,env(safe-area-inset-top))] pb-3 flex items-center justify-between border-b border-zinc-900 md:hidden">
          <div className="w-8 h-8 rounded-lg bg-zinc-900 animate-pulse" />
          <div className="w-32 h-4 rounded bg-zinc-900 animate-pulse" />
          <div className="w-8 h-8 rounded-lg bg-zinc-900 animate-pulse" />
        </header>

        <main className="max-w-6xl mx-auto w-full px-4 pt-4 md:pt-6 flex flex-col gap-5 animate-pulse">
          {/* Skeleton grid on desktop */}
          <div className="grid grid-cols-1 md:grid-cols-[280px_1fr] gap-6 md:gap-8 items-start">
            {/* Left column skeleton */}
            <div className="flex flex-col gap-4">
              <div className="w-full aspect-[3/4] rounded-2xl bg-zinc-900 border border-zinc-850" />
              <div className="h-11 w-full bg-zinc-900 rounded-xl" />
              <div className="h-10 w-full bg-zinc-900 rounded-xl" />
            </div>

            {/* Right column skeleton */}
            <div className="flex flex-col gap-5">
              <div className="flex flex-col gap-2.5">
                <div className="h-7 bg-zinc-800 rounded w-2/3" />
                <div className="h-4 bg-zinc-850 rounded w-1/3" />
                <div className="flex gap-2 mt-1">
                  <div className="h-6 bg-zinc-900 rounded w-16" />
                  <div className="h-6 bg-zinc-900 rounded w-20" />
                </div>
              </div>

              {/* Genres skeleton */}
              <div className="flex gap-2 items-center">
                <div className="w-12 h-3 bg-zinc-900 rounded" />
                <div className="flex gap-1.5">
                  <div className="w-14 h-5 bg-zinc-900 rounded-md" />
                  <div className="w-16 h-5 bg-zinc-900 rounded-md" />
                  <div className="w-12 h-5 bg-zinc-900 rounded-md" />
                </div>
              </div>

              {/* Synopsis skeleton */}
              <div className="p-4 rounded-xl bg-zinc-900/60 border border-zinc-850 flex flex-col gap-2">
                <div className="w-20 h-4 bg-zinc-800 rounded" />
                <div className="w-full h-3 bg-zinc-900 rounded" />
                <div className="w-5/6 h-3 bg-zinc-900 rounded" />
                <div className="w-3/4 h-3 bg-zinc-900 rounded" />
              </div>

              {/* Chapter list skeleton */}
              <div className="flex flex-col gap-2 mt-2">
                <div className="w-28 h-4 bg-zinc-800 rounded mb-1" />
                {[...Array(5)].map((_, i) => (
                  <div key={i} className="h-12 w-full bg-zinc-900/50 rounded-xl border border-zinc-850/60" />
                ))}
              </div>
            </div>
          </div>
        </main>
      </div>
    );
  }

  if (error || !comic) {
    return (
      <div className="min-h-screen bg-zinc-950 flex flex-col items-center justify-center p-6 gap-4 text-center">
        <AlertCircle className="w-10 h-10 text-rose-500" />
        <p className="text-sm text-zinc-300 max-w-xs">{error || 'Komik tidak ditemukan'}</p>
        <div className="flex items-center gap-2">
          <button
            onClick={handleBack}
            className="flex items-center gap-1.5 px-4 py-2 bg-zinc-900 border border-zinc-800 text-xs font-medium rounded-lg hover:bg-zinc-800 transition-colors"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Kembali</span>
          </button>
          <button
            onClick={() => loadData()}
            className="flex items-center gap-1.5 px-4 py-2 bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold rounded-lg transition-colors"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Coba Lagi</span>
          </button>
        </div>
      </div>
    );
  }

  const activeChapters = selectedLang === 'id' ? idChapters : enChapters;
  const firstChapter = activeChapters.length > 0 ? activeChapters[activeChapters.length - 1] : null;

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100 flex flex-col pb-28 relative">
      {/* Pull To Refresh Floating Banner */}
      <div
        style={{
          transform: `translateY(${isRefreshing ? 52 : pullY}px)`,
          opacity: pullY > 10 || isRefreshing ? 1 : 0,
          transition: isPulling ? 'none' : 'transform 0.25s cubic-bezier(0.2, 0.8, 0.2, 1), opacity 0.2s ease',
        }}
        className="fixed top-0 left-0 right-0 z-50 flex items-center justify-center pointer-events-none"
      >
        <div className="flex items-center gap-2 bg-zinc-900/95 border border-zinc-750 text-zinc-200 px-4 py-2 rounded-full shadow-2xl backdrop-blur-md text-xs font-semibold mt-2">
          <RefreshCw className={`w-3.5 h-3.5 text-blue-400 ${isRefreshing || pullY >= 45 ? 'animate-spin' : ''}`} />
          <span>
            {isRefreshing
              ? 'Memperbarui data...'
              : pullY >= 45
              ? 'Lepaskan untuk memperbarui'
              : 'Tarik ke bawah untuk memperbarui'}
          </span>
        </div>
      </div>

      {/* Desktop Navigation */}
      <DesktopNavbar />

      {/* Top Floating App Bar (Mobile Only) */}
      <header className="sticky top-0 z-30 bg-zinc-950/95 backdrop-blur-md px-4 pt-[max(0.75rem,env(safe-area-inset-top))] pb-3 flex items-center justify-between md:hidden">
        <button
          onClick={handleBack}
          aria-label="Kembali"
          className="p-1.5 rounded-lg bg-zinc-900 border border-zinc-800 text-zinc-300 hover:text-white transition-colors"
        >
          <ArrowLeft className="w-4 h-4" />
        </button>
        <h1 className="text-xs font-bold text-zinc-200 line-clamp-1 max-w-[180px] text-center">
          {comic.title}
        </h1>
        <div className="flex items-center gap-1.5">
          <button
            onClick={handleRefresh}
            disabled={isRefreshing}
            aria-label="Segarkan Chapter"
            title="Segarkan Chapter"
            className="p-1.5 rounded-lg bg-zinc-900 border border-zinc-800 text-zinc-400 hover:text-white transition-colors"
          >
            <RefreshCw className={`w-4 h-4 ${isRefreshing ? 'animate-spin text-blue-400' : ''}`} />
          </button>
          <button
            onClick={handleToggleFavorite}
            aria-label="Favorit"
            className={`p-1.5 rounded-lg border transition-colors ${
              favorited
                ? 'bg-blue-600 border-blue-500 text-white'
                : 'bg-zinc-900 border-zinc-800 text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <Bookmark className={`w-4 h-4 ${favorited ? 'fill-current' : ''}`} />
          </button>
        </div>
      </header>

      {/* Main Container */}
      <main className="max-w-6xl mx-auto w-full px-4 pt-4 md:pt-6">
        <div className="grid grid-cols-1 md:grid-cols-[280px_1fr] gap-6 md:gap-8 items-start">
          {/* Left Column (Desktop) / Top Card Area (Mobile) */}
          <div className="flex flex-col gap-4">
            {/* Mobile layout for comic card presentation */}
            <div className="flex md:hidden gap-4 items-start">
              <div className="w-28 shrink-0 aspect-[3/4] rounded-xl overflow-hidden bg-zinc-900 border border-zinc-800 shadow-lg relative">
                <DetailCoverImage coverUrl={comic.coverUrl} title={comic.title} />
              </div>
              <div className="flex flex-col flex-1 min-w-0 gap-1.5">
                <h2 className="text-base font-bold text-zinc-100 leading-snug">
                  {comic.title}
                </h2>
                {comic.altTitles && comic.altTitles.filter(t => t !== comic.title).length > 0 && (
                  <p className="text-[11px] text-zinc-400 line-clamp-2 italic">
                    <span className="text-zinc-500 font-medium not-italic">Alt: </span>
                    {comic.altTitles.filter(t => t !== comic.title).slice(0, 3).join(', ')}
                  </p>
                )}

                {/* Type & Status Badges */}
                <div className="flex items-center gap-1.5 flex-wrap mt-0.5">
                  <span
                    className={`text-[10px] uppercase font-bold px-2 py-0.5 rounded border ${
                      comic.type === 'manhwa'
                        ? 'bg-blue-950 text-blue-400 border-blue-900'
                        : comic.type === 'manhua'
                        ? 'bg-amber-950 text-amber-400 border-amber-900'
                        : comic.type === 'manga'
                        ? 'bg-rose-950 text-rose-400 border-rose-900'
                        : 'bg-zinc-900 text-zinc-400 border-zinc-800'
                    }`}
                  >
                    {comic.type}
                  </span>
                  <span className="text-[10px] font-medium px-2 py-0.5 rounded bg-zinc-900 text-zinc-400 border border-zinc-800">
                    {comic.status === 'completed' ? 'Tamat' : 'Ongoing'}
                  </span>
                  {comic.isFullColor && (
                    <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-400 border border-amber-500/40 flex items-center gap-1">
                      <Palette className="w-2.5 h-2.5" />
                      <span>Warna</span>
                    </span>
                  )}
                </div>

                {/* Author / Year */}
                <div className="flex flex-col gap-0.5 text-[11px] text-zinc-400 mt-1">
                  {comic.author && (
                    <div className="flex items-center gap-1 line-clamp-1">
                      <User className="w-3 h-3 text-zinc-500 shrink-0" />
                      <span>{comic.author}</span>
                    </div>
                  )}
                  {comic.year && (
                    <div className="flex items-center gap-1">
                      <Calendar className="w-3 h-3 text-zinc-500 shrink-0" />
                      <span>{comic.year}</span>
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Desktop Cover Poster */}
            <div className="hidden md:block w-full aspect-[3/4] rounded-2xl overflow-hidden bg-zinc-900 border border-zinc-800 shadow-xl relative">
              <DetailCoverImage coverUrl={comic.coverUrl} title={comic.title} />
            </div>

            {/* Action Buttons: Mulai/Lanjut Baca & Favorit */}
            <div className="flex flex-col gap-2.5">
              {lastReadChapter ? (
                <Link
                  href={`/chapter/${lastReadChapter.chapterId}?mangaId=${comic.id}`}
                  className="flex items-center justify-center gap-2 w-full py-2.5 px-4 rounded-xl bg-blue-600 hover:bg-blue-500 font-semibold text-xs text-white shadow-md shadow-blue-600/30 transition-all"
                >
                  <Play className="w-3.5 h-3.5 fill-current" />
                  <span>Lanjut Baca Chapter {lastReadChapter.chapterNumber}</span>
                </Link>
              ) : firstChapter ? (
                <Link
                  href={`/chapter/${firstChapter.id}?mangaId=${comic.id}&lang=${selectedLang}`}
                  className="flex items-center justify-center gap-2 w-full py-2.5 px-4 rounded-xl bg-blue-600 hover:bg-blue-500 font-semibold text-xs text-white shadow-md shadow-blue-600/30 transition-all"
                >
                  <Play className="w-3.5 h-3.5 fill-current" />
                  <span>Mulai Baca Chapter {firstChapter.chapter}</span>
                </Link>
              ) : null}

              {/* Desktop Favorite Button */}
              <button
                onClick={handleToggleFavorite}
                className={`hidden md:flex items-center justify-center gap-2 w-full py-2.5 px-4 rounded-xl border text-xs font-semibold transition-all ${
                  favorited
                    ? 'bg-blue-600/20 border-blue-500/50 text-blue-300 hover:bg-blue-600/30'
                    : 'bg-zinc-900 border-zinc-800 text-zinc-300 hover:bg-zinc-850 hover:text-white'
                }`}
              >
                <Bookmark className={`w-4 h-4 ${favorited ? 'fill-current text-blue-400' : ''}`} />
                <span>{favorited ? 'Tersimpan di Favorit' : 'Tambah ke Favorit'}</span>
              </button>

              {/* Desktop Refresh Button */}
              <button
                onClick={handleRefresh}
                disabled={isRefreshing}
                className="hidden md:flex items-center justify-center gap-2 w-full py-2.5 px-4 rounded-xl border border-zinc-800 bg-zinc-900 text-zinc-300 hover:bg-zinc-850 hover:text-white text-xs font-semibold transition-all"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin text-blue-400' : ''}`} />
                <span>{isRefreshing ? 'Memperbarui Chapter...' : 'Segarkan Chapter Terbaru'}</span>
              </button>
            </div>

            {/* Desktop Left Column Metadata Badges */}
            <div className="hidden md:flex flex-col gap-3 p-4 rounded-xl bg-zinc-900/40 border border-zinc-850 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-zinc-500 font-medium">Status</span>
                <span className="font-semibold text-zinc-300">
                  {comic.status === 'completed' ? 'Tamat' : 'Ongoing'}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-zinc-500 font-medium">Tipe</span>
                <span
                  className={`uppercase font-bold text-[11px] px-2 py-0.5 rounded border ${
                    comic.type === 'manhwa'
                      ? 'bg-blue-950 text-blue-400 border-blue-900'
                      : comic.type === 'manhua'
                      ? 'bg-amber-950 text-amber-400 border-amber-900'
                      : comic.type === 'manga'
                      ? 'bg-rose-950 text-rose-400 border-rose-900'
                      : 'bg-zinc-900 text-zinc-400 border-zinc-800'
                  }`}
                >
                  {comic.type}
                </span>
              </div>
              {comic.author && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-zinc-500 font-medium shrink-0">Author</span>
                  <span className="font-medium text-zinc-300 text-right truncate">
                    {comic.author}
                  </span>
                </div>
              )}
              {comic.year && (
                <div className="flex items-center justify-between">
                  <span className="text-zinc-500 font-medium">Rilis</span>
                  <span className="font-medium text-zinc-300">{comic.year}</span>
                </div>
              )}
              {comic.isFullColor && (
                <div className="flex items-center justify-between">
                  <span className="text-zinc-500 font-medium">Format</span>
                  <span className="text-[11px] font-bold px-2 py-0.5 rounded bg-amber-500/20 text-amber-400 border border-amber-500/40 flex items-center gap-1">
                    <Palette className="w-2.5 h-2.5" />
                    <span>Warna</span>
                  </span>
                </div>
              )}
            </div>
          </div>

          {/* Right Column (Desktop) */}
          <div className="flex flex-col gap-5">
            {/* Desktop Header Info */}
            <div className="hidden md:flex flex-col gap-2">
              <h1 className="text-2xl lg:text-3xl font-extrabold text-zinc-100 tracking-tight leading-tight">
                {comic.title}
              </h1>
              {comic.altTitles && comic.altTitles.filter(t => t !== comic.title).length > 0 && (
                <p className="text-xs text-zinc-400 leading-relaxed">
                  <span className="text-zinc-500 font-medium">Judul alternatif: </span>
                  {comic.altTitles.filter(t => t !== comic.title).join(', ')}
                </p>
              )}
            </div>

            {/* Genres Chips */}
            {(() => {
              const safeGenres = filterSafeGenres(comic.genres);
              return (
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-[11px] font-semibold text-zinc-400">Genre:</span>
                  <div className="flex flex-wrap gap-1.5 items-center">
                    {safeGenres.length > 0 ? (
                      safeGenres.map(g => (
                        <Link
                          key={g}
                          href={`/search?genre=${encodeURIComponent(g.toLowerCase())}`}
                          className="text-[10px] font-medium px-2 py-0.5 rounded-md bg-zinc-900 hover:bg-zinc-850 border border-zinc-800 text-zinc-400 hover:text-zinc-200 transition-colors"
                        >
                          {g}
                        </Link>
                      ))
                    ) : (
                      <span className="text-[10px] font-medium px-2 py-0.5 rounded-md bg-zinc-900/60 border border-zinc-850 text-zinc-500 italic">
                        Belum Dikategorikan
                      </span>
                    )}
                  </div>
                </div>
              );
            })()}

            {/* Synopsis Section */}
            {comic.description && (
              <div className="flex flex-col gap-1.5 p-3.5 md:p-4 rounded-xl bg-zinc-900/60 border border-zinc-800/80">
                <span className="text-xs font-bold text-zinc-300">Sinopsis</span>
                <p
                  className={`text-xs text-zinc-400 leading-relaxed ${
                    synopsisExpanded ? '' : 'line-clamp-3 md:line-clamp-4'
                  }`}
                >
                  {comic.description}
                </p>
                {comic.description.length > 150 && (
                  <button
                    onClick={() => setSynopsisExpanded(!synopsisExpanded)}
                    className="text-[11px] text-blue-400 hover:text-blue-300 font-medium self-start mt-0.5"
                  >
                    {synopsisExpanded ? 'Sembunyikan' : 'Baca Selengkapnya...'}
                  </button>
                )}
              </div>
            )}

            {/* Language Selection Tabs */}
            <div className="flex items-center gap-1.5 p-1 bg-zinc-900/90 rounded-xl border border-zinc-800 self-start">
              <button
                onClick={() => setSelectedLang('id')}
                className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-all ${
                  selectedLang === 'id'
                    ? 'bg-blue-600 text-white shadow-sm shadow-blue-600/30'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <Languages className="w-3.5 h-3.5" />
                <span>Indonesia {idChapters.length > 0 ? `(${idChapters.length})` : ''}</span>
              </button>
              <button
                onClick={() => setSelectedLang('en')}
                className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-all ${
                  selectedLang === 'en'
                    ? 'bg-blue-600 text-white shadow-sm shadow-blue-600/30'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <Languages className="w-3.5 h-3.5" />
                <span>English {enChapters.length > 0 ? `(${enChapters.length})` : ''}</span>
              </button>
            </div>

            {/* Chapter List Section */}
            {activeChapters.length > 0 ? (
              <ChapterList
                mangaId={comic.id}
                chapters={activeChapters}
                lastReadChapterId={lastReadChapter?.chapterId}
                lastReadChapterNumber={lastReadChapter?.chapterNumber}
                lang={selectedLang}
                onRefresh={handleRefresh}
                isRefreshing={isRefreshing}
              />
            ) : (
              <div className="p-6 rounded-xl bg-zinc-900/40 border border-zinc-800 text-center flex flex-col items-center gap-2">
                <p className="text-xs text-zinc-400">
                  {selectedLang === 'id'
                    ? 'Belum ada chapter Bahasa Indonesia untuk judul ini.'
                    : 'Belum ada chapter Bahasa Inggris untuk judul ini.'}
                </p>
                {selectedLang === 'id' && enChapters.length > 0 && (
                  <button
                    onClick={() => setSelectedLang('en')}
                    className="mt-1 text-xs text-blue-400 hover:underline font-semibold"
                  >
                    Beralih ke English ({enChapters.length} chapter tersedia)
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      </main>

      {/* Persistent Bottom Navigation (Home, Search, Favorit, History) */}
      <BottomNav />
    </div>
  );
}
