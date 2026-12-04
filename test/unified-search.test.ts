import { describe, it, expect, vi, beforeEach } from 'vitest';
import { searchComicsUnified } from '@/lib/aggregator';
import * as komikuModule from '@/lib/komiku';
import * as komikindoModule from '@/lib/komikindo';
import * as softkomikModule from '@/lib/softkomik';
import * as qimangaModule from '@/lib/qimanga';
import * as mangadexModule from '@/lib/mangadex';

describe('searchComicsUnified', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('queries all providers and prioritizes Komiku over Komikindo and MangaDex', async () => {
    vi.spyOn(komikuModule, 'searchKomiku').mockResolvedValue([
      { id: 'komiku--solo-leveling-id', title: 'Solo Leveling', coverUrl: 'k-img.jpg', type: 'manhwa' },
    ]);

    vi.spyOn(komikindoModule, 'searchKomikindo').mockResolvedValue([
      { id: 'komikindo--solo-leveling', title: 'Solo Leveling', coverUrl: 'ki-img.jpg', type: 'manhwa' },
      { id: 'komikindo--eleceed', title: 'Eleceed', coverUrl: 'ele-img.jpg', type: 'manhwa' },
    ]);

    vi.spyOn(softkomikModule, 'searchSoftkomik').mockResolvedValue([]);
    vi.spyOn(qimangaModule, 'searchQimanga').mockResolvedValue([]);

    vi.spyOn(mangadexModule, 'searchComics').mockResolvedValue([
      { id: 'md-solo', title: 'Solo Leveling', coverUrl: 'md-img.jpg', type: 'manhwa' },
      { id: 'md-naruto', title: 'Naruto', coverUrl: 'naruto-img.jpg', type: 'manga' },
    ]);

    const results = await searchComicsUnified('Solo');

    // Should have Solo Leveling (from Komiku), Eleceed (from Komikindo), and Naruto (from MangaDex)
    expect(results).toHaveLength(3);

    const solo = results.find(r => r.title === 'Solo Leveling');
    expect(solo?.id).toBe('komiku--solo-leveling-id');

    const eleceed = results.find(r => r.title === 'Eleceed');
    expect(eleceed?.id).toBe('komikindo--eleceed');

    const naruto = results.find(r => r.title === 'Naruto');
    expect(naruto?.id).toBe('md-naruto');
  });

  it('respects comic type filtering when searching', async () => {
    vi.spyOn(komikuModule, 'searchKomiku').mockResolvedValue([
      { id: 'komiku--solo', title: 'Solo Leveling', coverUrl: 'k.jpg', type: 'manhwa' },
      { id: 'komiku--naruto', title: 'Naruto', coverUrl: 'n.jpg', type: 'manga' },
    ]);
    vi.spyOn(komikindoModule, 'searchKomikindo').mockResolvedValue([]);
    vi.spyOn(softkomikModule, 'searchSoftkomik').mockResolvedValue([]);
    vi.spyOn(qimangaModule, 'searchQimanga').mockResolvedValue([]);
    vi.spyOn(mangadexModule, 'searchComics').mockResolvedValue([]);

    const results = await searchComicsUnified('Solo', { type: 'manhwa' });
    expect(results).toHaveLength(1);
    expect(results.every(r => r.type === 'manhwa')).toBe(true);
  });

  it('applies isColor filter across all providers and preserves isFullColor when deduplicating', async () => {
    vi.spyOn(komikuModule, 'searchKomiku').mockResolvedValue([
      { id: 'komiku--solo', title: 'Solo Leveling', coverUrl: 'k.jpg', type: 'manhwa', isFullColor: false },
      { id: 'komiku--bw-manga', title: 'BW Manga', coverUrl: 'bw.jpg', type: 'manga', isFullColor: false },
    ]);
    vi.spyOn(komikindoModule, 'searchKomikindo').mockResolvedValue([]);
    vi.spyOn(softkomikModule, 'searchSoftkomik').mockResolvedValue([]);
    vi.spyOn(qimangaModule, 'searchQimanga').mockResolvedValue([]);
    vi.spyOn(mangadexModule, 'searchComics').mockResolvedValue([
      { id: 'md-solo', title: 'Solo Leveling', coverUrl: 'md.jpg', type: 'manhwa', isFullColor: true },
    ]);

    const results = await searchComicsUnified('Solo', { isColor: true });
    expect(results.map(r => r.title)).toEqual(['Solo Leveling']);
    expect(results[0].isFullColor).toBe(true);
  });

  it('applies genre filter across all providers and preserves genres when merging duplicates', async () => {
    vi.spyOn(komikuModule, 'searchKomiku').mockResolvedValue([
      { id: 'komiku--nano', title: 'Nano Machine', coverUrl: 'k.jpg', type: 'manhwa', genres: [] },
      { id: 'komiku--romance', title: 'Sweet Romance', coverUrl: 'r.jpg', type: 'manhwa', genres: ['Romance'] },
    ]);
    vi.spyOn(komikindoModule, 'searchKomikindo').mockResolvedValue([]);
    vi.spyOn(softkomikModule, 'searchSoftkomik').mockResolvedValue([]);
    vi.spyOn(qimangaModule, 'searchQimanga').mockResolvedValue([]);
    vi.spyOn(mangadexModule, 'searchComics').mockResolvedValue([
      { id: 'md-nano', title: 'Nano Machine', coverUrl: 'md.jpg', type: 'manhwa', genres: ['Action', 'Martial Arts'] },
    ]);

    const results = await searchComicsUnified('Nano', { genre: 'martialarts' });
    expect(results.map(r => r.title)).toEqual(['Nano Machine']);
  });

  it('skips non-paginated local providers when offset > 0', async () => {
    const komikuSpy = vi.spyOn(komikuModule, 'searchKomiku').mockResolvedValue([
      { id: 'komiku--solo', title: 'Solo Leveling', coverUrl: 'k.jpg', type: 'manhwa' },
    ]);
    const komikindoSpy = vi.spyOn(komikindoModule, 'searchKomikindo').mockResolvedValue([]);
    const softkomikSpy = vi.spyOn(softkomikModule, 'searchSoftkomik').mockResolvedValue([]);
    const qimangaSpy = vi.spyOn(qimangaModule, 'searchQimanga').mockResolvedValue([]);
    const mdSpy = vi.spyOn(mangadexModule, 'searchComics').mockResolvedValue([
      { id: 'md-page2', title: 'Solo Page 2', coverUrl: 'md2.jpg', type: 'manhwa' },
    ]);

    const results = await searchComicsUnified('Solo', { offset: 30, limit: 30 });
    expect(komikuSpy).not.toHaveBeenCalled();
    expect(komikindoSpy).not.toHaveBeenCalled();
    expect(softkomikSpy).not.toHaveBeenCalled();
    expect(qimangaSpy).not.toHaveBeenCalled();
    expect(mdSpy).toHaveBeenCalledTimes(1);
    expect(results.map(r => r.id)).toEqual(['md-page2']);
  });

  it('throws an error when all search providers fail', async () => {
    vi.spyOn(komikuModule, 'searchKomiku').mockRejectedValue(new Error('timeout'));
    vi.spyOn(komikindoModule, 'searchKomikindo').mockRejectedValue(new Error('timeout'));
    vi.spyOn(softkomikModule, 'searchSoftkomik').mockRejectedValue(new Error('timeout'));
    vi.spyOn(qimangaModule, 'searchQimanga').mockRejectedValue(new Error('timeout'));
    vi.spyOn(mangadexModule, 'searchComics').mockRejectedValue(new Error('429'));

    await expect(searchComicsUnified('Solo')).rejects.toThrow();
  });
});
