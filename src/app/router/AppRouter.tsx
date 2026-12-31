import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { AdminLayout } from '../layouts/AdminLayout';
import { PlayerLayout } from '../layouts/PlayerLayout';
import { PublicLayout } from '../layouts/PublicLayout';
import { RequireAdmin, RequireAuth } from './ProtectedRoute';
import { AnnouncementsPage } from '../../pages/AnnouncementsPage';
import { AuthPage } from '../../pages/AuthPage';
import { EventsPage } from '../../pages/EventsPage';
import { ExplorePage } from '../../pages/ExplorePage';
import { GameDetailsPage } from '../../pages/GameDetailsPage';
import { GamePlayerPage } from '../../pages/GamePlayerPage';
import { HomePage } from '../../pages/HomePage';
import { InfoPage } from '../../pages/InfoPage';
import { LeaderboardsPage } from '../../pages/LeaderboardsPage';
import { NotFoundPage } from '../../pages/NotFoundPage';
import { PublicProfilePage } from '../../pages/PublicProfilePage';
import { AdminAchievementsPage } from '../../pages/admin/AdminAchievementsPage';
import { AdminAnalyticsPage } from '../../pages/admin/AdminAnalyticsPage';
import { AdminAnnouncementsPage } from '../../pages/admin/AdminAnnouncementsPage';
import { AdminAuditLogsPage } from '../../pages/admin/AdminAuditLogsPage';
import { AdminCategoriesPage } from '../../pages/admin/AdminCategoriesPage';
import { AdminEventsPage } from '../../pages/admin/AdminEventsPage';
import { AdminGamesPage } from '../../pages/admin/AdminGamesPage';
import { AdminHomepagePage } from '../../pages/admin/AdminHomepagePage';
import { AdminLeaderboardsPage } from '../../pages/admin/AdminLeaderboardsPage';
import { AdminOverviewPage } from '../../pages/admin/AdminOverviewPage';
import { AdminPlayersPage } from '../../pages/admin/AdminPlayersPage';
import { AdminReportsPage } from '../../pages/admin/AdminReportsPage';
import { AdminSettingsPage } from '../../pages/admin/AdminSettingsPage';
import { AchievementsPage } from '../../pages/player/AchievementsPage';
import { ChallengesPage } from '../../pages/player/ChallengesPage';
import { DashboardPage } from '../../pages/player/DashboardPage';
import { FavoritesPage } from '../../pages/player/FavoritesPage';
import { LibraryPage } from '../../pages/player/LibraryPage';
import { NotificationsPage } from '../../pages/player/NotificationsPage';
import { ProfilePage } from '../../pages/player/ProfilePage';
import { RecentPage } from '../../pages/player/RecentPage';
import { SettingsPage } from '../../pages/player/SettingsPage';

export function AppRouter() {
  return (
    <BrowserRouter basename={import.meta.env.BASE_URL}>
      <Routes>
        <Route element={<PublicLayout />}>
          <Route index element={<HomePage />} />
          <Route path="explore" element={<ExplorePage />} />
          <Route path="games/:slug" element={<GameDetailsPage />} />
          <Route path="play/:slug" element={<GamePlayerPage />} />
          <Route path="players/:uid" element={<PublicProfilePage />} />
          <Route path="leaderboards" element={<LeaderboardsPage />} />
          <Route path="events" element={<EventsPage />} />
          <Route path="announcements" element={<AnnouncementsPage />} />
          <Route path="login" element={<AuthPage mode="login" />} />
          <Route path="register" element={<AuthPage mode="register" />} />
          <Route
            path="about"
            element={
              <InfoPage
                title="About Slayer Studios"
                subtitle="Slayer Arcade — Play. Compete. Conquer."
                sections={[
                  {
                    heading: 'Our Mission',
                    body: 'Slayer Arcade is the official online gaming platform of Slayer Studios, designed for fast browser play, fair player progression, and clean cross-device usability.',
                  },
                  {
                    heading: 'Template Attribution & License',
                    body: 'The UI foundation of this application was adapted from the Okay Arcade Main Edition template (MIT License, Copyright © 2026 Andreas Agouridis). The original license notice is preserved in LICENSE and the original unmodified template is archived under reference/okay-arcade-original/. Third-party games and external artwork from the original template are excluded from Slayer Arcade.',
                  },
                ]}
              />
            }
          />
          <Route
            path="contact"
            element={
              <InfoPage
                title="Contact Slayer Studios"
                subtitle="Support, feedback, and game inquiries."
                sections={[
                  {
                    heading: 'Get in Touch',
                    body: 'A verified Slayer Studios support email and contact submission workflow will be wired here prior to production launch.',
                  },
                ]}
              />
            }
          />
          <Route
            path="faq"
            element={
              <InfoPage
                title="Frequently Asked Questions"
                subtitle="Common questions about Slayer Arcade."
                sections={[
                  {
                    heading: 'Do I need an account to play?',
                    body: 'No. Guest browsing and gameplay will remain available without registration, with optional accounts in M3 for synced favorites, profiles, and progression.',
                  },
                  {
                    heading: 'Where are the games?',
                    body: 'Third-party embeds from the imported template were removed intentionally. Official Slayer Studios titles will be published once approved build URLs are supplied in M2.',
                  },
                ]}
              />
            }
          />
          <Route
            path="privacy"
            element={
              <InfoPage
                title="Privacy Policy"
                subtitle="Draft policy pending legal review prior to public release."
                isDraftLegal
                sections={[
                  {
                    heading: 'Authentication & Account Information',
                    body: 'If you sign in with Google, Slayer Arcade uses Firebase Authentication to manage your session in your browser and stores account metadata such as your user ID, email address, email verification status, display name, and optional profile image URL.',
                  },
                  {
                    heading: 'Cloud-Synchronized Player Data',
                    body: 'For signed-in accounts, Cloud Firestore stores your private settings, optional public profile, saved favorites, game play history, notifications, and progression records (such as achievements and challenge progress). Your private email address is excluded from public profiles.',
                  },
                  {
                    heading: 'Local Browser Storage & Preferences',
                    body: 'Slayer Arcade uses browser storage for local theme preferences, guest-only favorites (which are never uploaded automatically on sign-in), session-scoped play deduplication, and Firebase Authentication persistence so your browser can keep you signed in.',
                  },
                  {
                    heading: 'Profile Media & Draft Notice',
                    body: 'When profile picture uploads are enabled, uploaded images are processed through the configured media storage service. This policy is a draft summary of implemented features only; formal legal review, retention policies, and regional compliance notices remain required before broad public release.',
                  },
                ]}
              />
            }
          />
          <Route
            path="terms"
            element={
              <InfoPage
                title="Terms of Service"
                subtitle="Draft terms pending review prior to production."
                isDraftLegal
                sections={[
                  {
                    heading: 'Platform Use',
                    body: 'By using Slayer Arcade, you agree to use the service lawfully and respect intellectual property belonging to Slayer Studios and third-party contributors.',
                  },
                  {
                    heading: 'Draft Status',
                    body: 'Final governing terms, moderation policies, and age eligibility notices must be reviewed and approved before public release.',
                  },
                ]}
              />
            }
          />
          <Route path="*" element={<NotFoundPage />} />
        </Route>

        <Route element={<RequireAuth />}>
          <Route element={<PlayerLayout />}>
          <Route path="dashboard" element={<DashboardPage />} />
          <Route path="library" element={<LibraryPage />} />
          <Route path="favorites" element={<FavoritesPage />} />
          <Route path="recent" element={<RecentPage />} />
          <Route path="achievements" element={<AchievementsPage />} />
          <Route path="challenges" element={<ChallengesPage />} />
          <Route path="profile" element={<ProfilePage />} />
          <Route path="notifications" element={<NotificationsPage />} />
          <Route path="settings" element={<SettingsPage />} />
          </Route>
        </Route>

        <Route element={<RequireAdmin />}>
          <Route path="admin" element={<AdminLayout />}>
            <Route index element={<AdminOverviewPage />} />
            <Route path="games" element={<AdminGamesPage />} />
            <Route path="categories" element={<AdminCategoriesPage />} />
            <Route path="players" element={<AdminPlayersPage />} />
            <Route path="reports" element={<AdminReportsPage />} />
            <Route path="achievements" element={<AdminAchievementsPage />} />
            <Route path="leaderboards" element={<AdminLeaderboardsPage />} />
            <Route path="announcements" element={<AdminAnnouncementsPage />} />
            <Route path="events" element={<AdminEventsPage />} />
            <Route path="homepage" element={<AdminHomepagePage />} />
            <Route path="analytics" element={<AdminAnalyticsPage />} />
            <Route path="audit-logs" element={<AdminAuditLogsPage />} />
            <Route path="settings" element={<AdminSettingsPage />} />
            <Route path="*" element={<AdminOverviewPage />} />
          </Route>
        </Route>
      </Routes>
    </BrowserRouter>
  );
}
