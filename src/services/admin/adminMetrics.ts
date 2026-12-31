import type { AnnouncementStatus, ReportStatus } from '../../types/community';
import type { StudioEventStatus } from '../../types/competition';
import type { GameStatus } from '../../types/game';

export interface StatusCountBreakdown<T extends string> {
  total: number;
  byStatus: Record<T, number>;
}

export interface AdminOverviewStats {
  gamesTotal: number;
  gamesPublished: number;
  gamesAwaitingUrl: number;
  categoriesTotal: number;
  playersTotal: number;
  openReports: number;
  reportsTotal: number;
  achievementsTotal: number;
  leaderboardsTotal: number;
  announcementsTotal: number;
  announcementsPublished: number;
  eventsTotal: number;
  eventsLive: number;
  auditLogsTotal: number;
}

export function slugifyIdentifier(raw: string, maxLength = 80): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLength)
    .replace(/-+$/g, '');
  return cleaned;
}

export function computeGameStatusBreakdown(
  games: readonly { status: GameStatus }[],
): StatusCountBreakdown<GameStatus> {
  const byStatus: Record<GameStatus, number> = {
    published: 0,
    awaiting_url: 0,
    draft: 0,
    unpublished: 0,
    archived: 0,
  };
  for (const game of games) {
    byStatus[game.status] += 1;
  }
  return { total: games.length, byStatus };
}

export function computeReportStatusBreakdown(
  reports: readonly { status: ReportStatus }[],
): StatusCountBreakdown<ReportStatus> {
  const byStatus: Record<ReportStatus, number> = {
    open: 0,
    reviewing: 0,
    resolved: 0,
    dismissed: 0,
  };
  for (const report of reports) {
    byStatus[report.status] += 1;
  }
  return { total: reports.length, byStatus };
}

export function computeAnnouncementStatusBreakdown(
  announcements: readonly { status: AnnouncementStatus }[],
): StatusCountBreakdown<AnnouncementStatus> {
  const byStatus: Record<AnnouncementStatus, number> = {
    draft: 0,
    published: 0,
    archived: 0,
  };
  for (const item of announcements) {
    byStatus[item.status] += 1;
  }
  return { total: announcements.length, byStatus };
}

export function computeEventStatusBreakdown(
  events: readonly { status: StudioEventStatus }[],
): StatusCountBreakdown<StudioEventStatus> {
  const byStatus: Record<StudioEventStatus, number> = {
    scheduled: 0,
    live: 0,
    ended: 0,
    archived: 0,
  };
  for (const event of events) {
    byStatus[event.status] += 1;
  }
  return { total: events.length, byStatus };
}

export function truncateAuditSummary(raw: string, maxLength = 500): string {
  const trimmed = raw.trim();
  if (trimmed.length <= maxLength) {
    return trimmed;
  }
  return `${trimmed.slice(0, Math.max(0, maxLength - 3))}...`;
}

export function parseCsvTags(raw: string, maxItems: number): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const part of raw.split(',')) {
    const item = part.trim();
    if (!item || seen.has(item.toLowerCase())) continue;
    seen.add(item.toLowerCase());
    result.push(item.slice(0, 60));
    if (result.length >= maxItems) break;
  }
  return result;
}
