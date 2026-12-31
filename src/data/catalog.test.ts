import { describe, expect, it } from 'vitest';
import {
  filterAndSortGames,
  getCatalogCategories,
  getGameBySlug,
  getRelatedGames,
  getStatusLabel,
  paginateItems,
  SLAYER_CATALOG,
} from './catalog';

describe('Slayer Studios starter catalog', () => {
  it('excludes all third-party template games and keeps only approved roster records', () => {
    expect(SLAYER_CATALOG.map((g) => g.id)).toEqual([
      'color-sorting-game',
      'snake-game',
      'candy-puzzle-game',
      'business-empire',
    ]);
    for (const game of SLAYER_CATALOG) {
      expect(game.launchUrl).toBeNull();
      expect(game.rating).toBeUndefined();
      expect(game.playCount).toBeUndefined();
    }
  });

  it('derives sorted unique categories from active records', () => {
    const categories = getCatalogCategories(SLAYER_CATALOG);
    expect(categories).toEqual([
      'Arcade',
      'Casual',
      'Classic',
      'Incremental',
      'Logic',
      'Puzzle',
      'Simulation',
      'Strategy',
    ]);
  });

  it('filters by category, search query, and favorites', () => {
    const puzzles = filterAndSortGames(SLAYER_CATALOG, {
      search: '',
      category: 'Puzzle',
      sort: 'name-asc',
    });
    expect(puzzles.map((g) => g.id)).toEqual(['candy-puzzle-game', 'color-sorting-game']);

    const searchSnake = filterAndSortGames(SLAYER_CATALOG, {
      search: 'reflex',
      category: 'all',
      sort: 'name-asc',
    });
    expect(searchSnake.map((g) => g.id)).toEqual(['snake-game']);

    const favs = filterAndSortGames(SLAYER_CATALOG, {
      search: '',
      category: 'all',
      sort: 'name-desc',
      favoritesOnly: true,
      favoriteIds: ['snake-game', 'business-empire'],
    });
    expect(favs.map((g) => g.id)).toEqual(['snake-game', 'business-empire']);
  });

  it('supports featured, new release, device, and status filters', () => {
    const featured = filterAndSortGames(SLAYER_CATALOG, {
      search: '',
      category: 'all',
      sort: 'name-asc',
      featuredOnly: true,
    });
    expect(featured.map((g) => g.id)).toEqual(['color-sorting-game']);

    const drafts = filterAndSortGames(SLAYER_CATALOG, {
      search: '',
      category: 'all',
      sort: 'name-asc',
      status: 'draft',
    });
    expect(drafts.map((g) => g.id)).toEqual(['business-empire', 'candy-puzzle-game']);

    const newReleases = filterAndSortGames(SLAYER_CATALOG, {
      search: '',
      category: 'all',
      sort: 'name-asc',
      newOnly: true,
    });
    expect(newReleases.map((g) => g.id)).toEqual(['color-sorting-game', 'snake-game']);
  });

  it('sorts by status placing awaiting_url before draft', () => {
    const sorted = filterAndSortGames(SLAYER_CATALOG, {
      search: '',
      category: 'all',
      sort: 'status',
    });
    expect(sorted.map((g) => g.status)).toEqual([
      'awaiting_url',
      'awaiting_url',
      'draft',
      'draft',
    ]);
    expect(getStatusLabel('awaiting_url')).toBe('Awaiting Build');
    expect(getStatusLabel('draft')).toBe('Draft');
    expect(getStatusLabel('unpublished')).toBe('Unpublished');
    expect(getStatusLabel('archived')).toBe('Archived');

    const withUnpublished = filterAndSortGames(
      [
        { ...SLAYER_CATALOG[0]!, id: 'arch', slug: 'arch', title: 'Arch', status: 'archived' },
        { ...SLAYER_CATALOG[0]!, id: 'unpub', slug: 'unpub', title: 'Unpub', status: 'unpublished' },
        { ...SLAYER_CATALOG[0]!, id: 'drf', slug: 'drf', title: 'Drf', status: 'draft' },
      ],
      { search: '', category: 'all', sort: 'status' },
    );
    expect(withUnpublished.map((g) => g.status)).toEqual(['draft', 'unpublished', 'archived']);
  });

  it('looks up games by slug and returns related titles without self-reference', () => {
    const game = getGameBySlug('color-sorting-game');
    expect(game?.title).toBe('Color Sorting Game');
    expect(getGameBySlug('does-not-exist')).toBeUndefined();

    const related = getRelatedGames(game!);
    expect(related.some((g) => g.id === 'color-sorting-game')).toBe(false);
    expect(related.map((g) => g.id)).toEqual(['candy-puzzle-game', 'snake-game']);
  });

  it('paginates safely and clamps out-of-range page numbers', () => {
    const p1 = paginateItems(SLAYER_CATALOG, 1, 2);
    expect(p1.totalPages).toBe(2);
    expect(p1.items.length).toBe(2);

    const pOverflow = paginateItems(SLAYER_CATALOG, 99, 2);
    expect(pOverflow.page).toBe(2);
    expect(pOverflow.items.length).toBe(2);

    const pUnderflow = paginateItems(SLAYER_CATALOG, -3, 2);
    expect(pUnderflow.page).toBe(1);
  });
});
