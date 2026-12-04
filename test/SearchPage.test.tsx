import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import React from 'react';
import SearchPage from '@/app/search/page';
import * as aggregator from '@/lib/aggregator';
import { ComicCardItem } from '@/lib/types';

let mockSearchParams = new URLSearchParams();

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    prefetch: vi.fn(),
    back: vi.fn(),
  }),
  usePathname: () => '/search',
  useSearchParams: () => mockSearchParams,
}));

function makeDeferred<T>() {
  let resolve!: (val: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('SearchPage behavior & reliability', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mockSearchParams = new URLSearchParams();
  });

  it('reads initial ?q= query param from URL (DesktopNavbar search)', async () => {
    mockSearchParams = new URLSearchParams('q=One+Piece');
    const searchSpy = vi.spyOn(aggregator, 'searchComicsUnified').mockResolvedValue([
      { id: 'komiku--one-piece', title: 'One Piece', coverUrl: 'https://example.com/op.jpg', type: 'manga' },
    ]);

    render(<SearchPage />);

    await waitFor(() => {
      expect(searchSpy).toHaveBeenCalledWith(
        'One Piece',
        expect.objectContaining({ type: 'all', isColor: false, genre: '' })
      );
    });

    expect(await screen.findByRole('heading', { name: 'One Piece' })).toBeInTheDocument();
  });

  it('ignores stale out-of-order responses (race condition protection)', async () => {
    const firstReq = makeDeferred<ComicCardItem[]>();
    const secondReq = makeDeferred<ComicCardItem[]>();

    let callCount = 0;
    vi.spyOn(aggregator, 'searchComicsUnified').mockImplementation(() => {
      callCount++;
      return callCount === 1 ? firstReq.promise : secondReq.promise;
    });

    render(<SearchPage />);

    // Wait for initial browse request (call 1) to start
    await waitFor(() => expect(callCount).toBe(1));

    // User types a query (triggers call 2 after 400ms debounce)
    const inputs = screen.getAllByPlaceholderText('Cari komik...');
    fireEvent.change(inputs[1], { target: { value: 'Solo' } });

    await waitFor(() => expect(callCount).toBe(2), { timeout: 1500 });

    // Second (newer) request finishes FIRST
    await act(async () => {
      secondReq.resolve([
        { id: 'komiku--solo', title: 'Solo Leveling', coverUrl: 'https://example.com/solo.jpg', type: 'manhwa' },
      ]);
    });

    expect(await screen.findByRole('heading', { name: 'Solo Leveling' })).toBeInTheDocument();

    // First (stale) request finishes LATER — must NOT overwrite "Solo Leveling"
    await act(async () => {
      firstReq.resolve([
        { id: 'md-stale', title: 'Stale Browse Result', coverUrl: 'https://example.com/stale.jpg', type: 'manga' },
      ]);
    });

    expect(screen.getByRole('heading', { name: 'Solo Leveling' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Stale Browse Result' })).not.toBeInTheDocument();
  });

  it('batches filter changes inside SearchFilterModal until "Terapkan Filter" is clicked', async () => {
    const searchSpy = vi.spyOn(aggregator, 'searchComicsUnified').mockResolvedValue([
      { id: 'md-1', title: 'Initial Comic', coverUrl: 'https://example.com/init.jpg', type: 'manhwa' },
    ]);

    render(<SearchPage />);
    await waitFor(() => expect(searchSpy).toHaveBeenCalledTimes(1));

    // Open filter modal
    const filterBtn = screen.getByRole('button', { name: /buka filter pencarian/i });
    fireEvent.click(filterBtn);

    // Click Manhwa, Full Color, Action inside modal — should NOT fire requests yet
    fireEvent.click(screen.getByRole('button', { name: 'Manhwa' }));
    fireEvent.click(screen.getByText(/Hanya Tampilkan Berwarna/i));
    fireEvent.click(screen.getByRole('button', { name: 'Action' }));

    // Give a brief tick to ensure no premature fetches fired
    await new Promise(r => setTimeout(r, 50));
    expect(searchSpy).toHaveBeenCalledTimes(1);

    // Click "Terapkan Filter" — should fire exactly ONE combined fetch
    fireEvent.click(screen.getByRole('button', { name: /Terapkan Filter/i }));

    await waitFor(() => {
      expect(searchSpy).toHaveBeenCalledTimes(2);
      expect(searchSpy).toHaveBeenLastCalledWith(
        '',
        expect.objectContaining({
          type: 'manhwa',
          isColor: true,
          genre: 'action',
        })
      );
    });
  });

  it('does not cache empty results permanently when returning to the same query/filter', async () => {
    const searchSpy = vi
      .spyOn(aggregator, 'searchComicsUnified')
      .mockResolvedValueOnce([]) // 1st call: all -> returns empty []
      .mockResolvedValueOnce([
        { id: 'komiku--manga-1', title: 'Manga One', coverUrl: 'https://example.com/m1.jpg', type: 'manga' },
      ]) // 2nd call: manga
      .mockResolvedValueOnce([
        { id: 'komiku--naruto', title: 'Naruto', coverUrl: 'https://example.com/naruto.jpg', type: 'manga' },
      ]); // 3rd call: back to all -> must NOT serve cached []

    render(<SearchPage />);
    await waitFor(() => expect(searchSpy).toHaveBeenCalledTimes(1));
    expect(await screen.findByText(/Tidak ada komik yang ditemukan/i)).toBeInTheDocument();

    // Switch to Manga
    fireEvent.click(screen.getByRole('button', { name: /buka filter pencarian/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Manga' }));
    fireEvent.click(screen.getByRole('button', { name: /Terapkan Filter/i }));
    await waitFor(() => expect(searchSpy).toHaveBeenCalledTimes(2));

    // Switch back to Semua (same cacheKey as 1st call) — must refetch instead of returning cached []
    fireEvent.click(screen.getByRole('button', { name: /buka filter pencarian/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Semua' }));
    fireEvent.click(screen.getByRole('button', { name: /Terapkan Filter/i }));
    await waitFor(() => expect(searchSpy).toHaveBeenCalledTimes(3));

    expect(await screen.findByRole('heading', { name: 'Naruto' })).toBeInTheDocument();
  });

  it('clears stale comics when a new search fails with an error', async () => {
    vi.spyOn(aggregator, 'searchComicsUnified')
      .mockResolvedValueOnce([
        { id: 'md-1', title: 'Old Comic', coverUrl: 'https://example.com/old.jpg', type: 'manga' },
      ])
      .mockRejectedValueOnce(new Error('429'));

    render(<SearchPage />);
    expect(await screen.findByRole('heading', { name: 'Old Comic' })).toBeInTheDocument();

    const inputs = screen.getAllByPlaceholderText('Cari komik...');
    fireEvent.change(inputs[1], { target: { value: 'TriggerError' } });

    expect(await screen.findByText(/Gagal memuat hasil pencarian/i, {}, { timeout: 1500 })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Old Comic' })).not.toBeInTheDocument();
  });
});
