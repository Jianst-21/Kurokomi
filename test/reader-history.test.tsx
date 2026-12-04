import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import React from 'react';
import ReaderPage from '@/app/chapter/[id]/page';
import { toggleFavorite, getComicLastRead, isChapterRead, hasComicUpdate } from '@/lib/storage';

let mockChapterId = 'softkomik--solo-leveling__50';
let mockMangaId = 'softkomik--solo-leveling';

vi.mock('next/navigation', () => ({
  useParams: () => ({ id: mockChapterId }),
  useSearchParams: () => new URLSearchParams(`mangaId=${mockMangaId}`),
  useRouter: () => ({ push: vi.fn(), back: vi.fn() }),
}));

const mockFetchChapterPages = vi.fn();
const mockFetchUnifiedComicDetail = vi.fn();
const mockFetchUnifiedChapters = vi.fn();

vi.mock('@/lib/mangadex', () => ({
  fetchChapterPages: (...args: unknown[]) => mockFetchChapterPages(...args),
  fetchComicChapters: vi.fn().mockResolvedValue([]),
  fetchComicDetail: vi.fn().mockResolvedValue(null),
  fetchMangaIdFromChapter: vi.fn().mockResolvedValue(null),
  sortChapters: vi.fn().mockImplementation((chs: unknown[]) => chs),
}));

vi.mock('@/lib/aggregator', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/aggregator')>();
  return {
    ...actual,
    fetchUnifiedComicDetail: (...args: unknown[]) => mockFetchUnifiedComicDetail(...args),
    fetchUnifiedChapters: (...args: unknown[]) => mockFetchUnifiedChapters(...args),
  };
});

describe('ReaderPage History Persistence', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    mockChapterId = 'softkomik--solo-leveling__50';
    mockMangaId = 'softkomik--solo-leveling';
  });

  it('saves reading history immediately after pages load even if fetchUnifiedChapters never resolves', async () => {
    const favComic = {
      id: 'softkomik--solo-leveling',
      title: 'Solo Leveling',
      coverUrl: 'https://example.com/sl.jpg',
      type: 'manhwa' as const,
      latestChapter: 'Ch. 50',
      latestChapterId: 'softkomik--solo-leveling__50',
    };
    toggleFavorite(favComic);

    mockFetchChapterPages.mockResolvedValue([
      { url: 'https://example.com/page1.jpg' },
    ]);
    // Simulate hanging provider calls (never resolves before user navigates away)
    mockFetchUnifiedComicDetail.mockReturnValue(new Promise(() => {}));
    mockFetchUnifiedChapters.mockReturnValue(new Promise(() => {}));

    render(<ReaderPage />);

    await waitFor(() => {
      expect(isChapterRead('softkomik--solo-leveling__50')).toBe(true);
      const lastRead = getComicLastRead('softkomik--solo-leveling', 'Solo Leveling');
      expect(lastRead).toBeDefined();
      expect(lastRead?.chapterNumber).toBe('50');
      expect(hasComicUpdate(favComic)).toBe(false);
    });
  });

  it('prevents stale chapter request from overwriting newer chapter history when switching chapters quickly', async () => {
    const favComic = {
      id: 'softkomik--solo-leveling',
      title: 'Solo Leveling',
      coverUrl: 'https://example.com/sl.jpg',
      type: 'manhwa' as const,
      latestChapter: 'Ch. 51',
      latestChapterId: 'softkomik--solo-leveling__51',
    };
    toggleFavorite(favComic);

    let resolveCh50Chapters!: (val: { idChapters: unknown[]; enChapters: unknown[] }) => void;
    const ch50ChaptersPromise = new Promise<{ idChapters: unknown[]; enChapters: unknown[] }>(res => {
      resolveCh50Chapters = res;
    });

    mockFetchChapterPages.mockResolvedValue([{ url: 'https://example.com/page1.jpg' }]);
    mockFetchUnifiedComicDetail.mockResolvedValue({
      id: 'softkomik--solo-leveling',
      title: 'Solo Leveling',
      coverUrl: 'https://example.com/sl.jpg',
      type: 'manhwa',
      status: 'ongoing',
      genres: [],
    });

    mockFetchUnifiedChapters
      .mockReturnValueOnce(ch50ChaptersPromise)
      .mockResolvedValueOnce({
        idChapters: [
          { id: 'softkomik--solo-leveling__51', chapter: '51', title: 'Ch 51', publishAt: '', pagesCount: 10 },
          { id: 'softkomik--solo-leveling__50', chapter: '50', title: 'Ch 50', publishAt: '', pagesCount: 10 },
        ],
        enChapters: [],
      });

    // Open Chapter 50
    mockChapterId = 'softkomik--solo-leveling__50';
    const { rerender } = render(<ReaderPage />);

    await waitFor(() => {
      expect(mockFetchUnifiedChapters).toHaveBeenCalledTimes(1);
    });

    // Quickly switch to Chapter 51 before Chapter 50's fetchUnifiedChapters finishes
    mockChapterId = 'softkomik--solo-leveling__51';
    rerender(<ReaderPage />);

    await waitFor(() => {
      expect(getComicLastRead('softkomik--solo-leveling')?.chapterNumber).toBe('51');
    });

    // Now the stale Chapter 50 request resolves late
    resolveCh50Chapters({
      idChapters: [
        { id: 'softkomik--solo-leveling__51', chapter: '51', title: 'Ch 51', publishAt: '', pagesCount: 10 },
        { id: 'softkomik--solo-leveling__50', chapter: '50', title: 'Ch 50', publishAt: '', pagesCount: 10 },
      ],
      enChapters: [],
    });

    // Give microtasks time to flush
    await new Promise(r => setTimeout(r, 30));

    // Chapter 51 must NOT be overwritten back to Chapter 50!
    expect(getComicLastRead('softkomik--solo-leveling')?.chapterNumber).toBe('51');
    expect(hasComicUpdate(favComic)).toBe(false);
  });
});
