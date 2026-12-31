import { describe, expect, it } from 'vitest';
import {
  computeAnnouncementStatusBreakdown,
  computeEventStatusBreakdown,
  computeGameStatusBreakdown,
  computeReportStatusBreakdown,
  parseCsvTags,
  slugifyIdentifier,
  truncateAuditSummary,
} from './adminMetrics';

describe('adminMetrics', () => {
  it('slugifies titles safely into lowercase kebab-case', () => {
    expect(slugifyIdentifier('Color Sorting Game!')).toBe('color-sorting-game');
    expect(slugifyIdentifier('  ---Slayer___Arena 2026---  ')).toBe('slayer-arena-2026');
    expect(slugifyIdentifier('a'.repeat(120), 40)).toBe('a'.repeat(40));
  });

  it('computes game status breakdowns accurately with empty and populated inputs', () => {
    expect(computeGameStatusBreakdown([])).toEqual({
      total: 0,
      byStatus: { published: 0, awaiting_url: 0, draft: 0, unpublished: 0, archived: 0 },
    });
    expect(
      computeGameStatusBreakdown([
        { status: 'published' },
        { status: 'awaiting_url' },
        { status: 'awaiting_url' },
        { status: 'draft' },
        { status: 'unpublished' },
      ]),
    ).toEqual({
      total: 5,
      byStatus: { published: 1, awaiting_url: 2, draft: 1, unpublished: 1, archived: 0 },
    });
  });

  it('computes report, announcement, and event status breakdowns', () => {
    expect(
      computeReportStatusBreakdown([
        { status: 'open' },
        { status: 'reviewing' },
        { status: 'resolved' },
      ]).byStatus.open,
    ).toBe(1);
    expect(
      computeAnnouncementStatusBreakdown([
        { status: 'published' },
        { status: 'draft' },
      ]).byStatus.published,
    ).toBe(1);
    expect(
      computeEventStatusBreakdown([{ status: 'live' }, { status: 'scheduled' }]).byStatus.live,
    ).toBe(1);
  });

  it('deduplicates and caps comma-separated tags', () => {
    expect(parseCsvTags('puzzle, Arcade, PUZZLE, , mobile, extra', 3)).toEqual([
      'puzzle',
      'Arcade',
      'mobile',
    ]);
  });

  it('truncates oversized audit summaries safely', () => {
    expect(truncateAuditSummary('Short note', 500)).toBe('Short note');
    const long = 'x'.repeat(600);
    const truncated = truncateAuditSummary(long, 500);
    expect(truncated.length).toBe(500);
    expect(truncated.endsWith('...')).toBe(true);
  });
});
