export type GameStatus = 'published' | 'awaiting_url' | 'draft' | 'unpublished' | 'archived';

export type GameViewMode = 'grid' | 'large' | 'small' | 'list';

export type GameSortMode = 'name-asc' | 'name-desc' | 'category' | 'status';

export interface GameRecord {
  id: string;
  slug: string;
  title: string;
  shortDescription: string;
  description: string;
  categories: readonly string[];
  tags: readonly string[];
  coverUrl: string | null;
  coverPublicId?: string | null;
  screenshots?: readonly string[];
  screenshotPublicIds?: readonly string[];
  launchUrl: string | null;
  status: GameStatus;
  featured: boolean;
  staffPick: boolean;
  isNew: boolean;
  supportsMobile: boolean;
  supportsDesktop: boolean;
  accentGradient: string;
  version: string | null;
  /** Optional real aggregate rating; omitted when no verified reviews exist. */
  rating?: number | null;
  /** Optional real play count; omitted when no verified telemetry exists. */
  playCount?: number | null;
}

export interface CatalogFilterOptions {
  search: string;
  category: string;
  sort: GameSortMode;
  favoritesOnly?: boolean;
  favoriteIds?: readonly string[];
  featuredOnly?: boolean;
  newOnly?: boolean;
  mobileOnly?: boolean;
  desktopOnly?: boolean;
  status?: GameStatus | 'all';
}

export interface PaginatedResult<T> {
  items: T[];
  page: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
}
