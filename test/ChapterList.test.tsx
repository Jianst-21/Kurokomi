import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import { ChapterList } from '@/components/ChapterList';
import { ChapterItem } from '@/lib/types';

describe('ChapterList Component', () => {
  const mockChapters: ChapterItem[] = [
    { id: 'c1', chapter: '1', title: 'Awal Perjalanan', publishAt: '2023-01-01', pagesCount: 20 },
    { id: 'c2', chapter: '2', title: 'Musuh Muncul', publishAt: '2023-01-02', pagesCount: 22 },
    { id: 'c10', chapter: '10', title: 'Pertarungan Sengit', publishAt: '2023-01-03', pagesCount: 25 },
  ];

  it('renders chapters and toggles sorting order', () => {
    render(<ChapterList mangaId="m1" chapters={mockChapters} lastReadChapterId="c2" />);

    // By default desc order: 10, 2, 1
    const chapterLinks = screen.getAllByRole('link');
    expect(chapterLinks[0]).toHaveTextContent('Chapter 10');
    expect(chapterLinks[2]).toHaveTextContent('Chapter 1');

    // Click sort button
    const sortBtn = screen.getByRole('button', { name: /urutan/i });
    fireEvent.click(sortBtn);

    // Now asc order: 1, 2, 10
    const reorderedLinks = screen.getAllByRole('link');
    expect(reorderedLinks[0]).toHaveTextContent('Chapter 1');
    expect(reorderedLinks[2]).toHaveTextContent('Chapter 10');
  });

  it('highlights last read chapter', () => {
    render(<ChapterList mangaId="m1" chapters={mockChapters} lastReadChapterId="c2" />);
    expect(screen.getByText(/Terakhir Dibaca/i)).toBeInTheDocument();
  });

  it('highlights already read chapters in blue with Sudah Dibaca badge', () => {
    localStorage.setItem('kurokomi_read_chapters_v1', JSON.stringify(['c1']));
    render(<ChapterList mangaId="m1" chapters={mockChapters} />);
    expect(screen.getByText(/Sudah Dibaca/i)).toBeInTheDocument();
  });

  it('renders release date in DD/MM/YYYY format for chapters', () => {
    render(<ChapterList mangaId="m1" chapters={mockChapters} />);
    expect(screen.getByText('01/01/2023')).toBeInTheDocument();
    expect(screen.getByText('02/01/2023')).toBeInTheDocument();
    expect(screen.getByText('03/01/2023')).toBeInTheDocument();
  });

  it('still highlights Terakhir Dibaca when chapter provider ID changes but chapter number matches', () => {
    const providerChapters: ChapterItem[] = [
      { id: 'softkomik--solo-leveling__50', chapter: '50', title: 'Chapter 50', publishAt: '2026-01-03', pagesCount: 25 },
      { id: 'softkomik--solo-leveling__49', chapter: '49', title: 'Chapter 49', publishAt: '2026-01-02', pagesCount: 22 },
    ];

    render(
      <ChapterList
        mangaId="komiku--solo-leveling"
        chapters={providerChapters}
        lastReadChapterId="komiku--solo-leveling-chapter-50"
        lastReadChapterNumber="50"
      />
    );

    expect(screen.getByText(/Terakhir Dibaca/i)).toBeInTheDocument();
  });
});
