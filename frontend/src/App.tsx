import { lazy } from 'react';
import { Routes, Route, Navigate } from 'react-router-dom';
import { MainLayout } from '@/components/layout/MainLayout';
import { RoleGuard } from '@/components/layout/RoleGuard';
import { useAuthStore } from '@/store/authStore';

// Login/ResetPassword stay eager — they're the logged-out entry points, so we want
// them in the initial bundle for the fastest first paint. Everything else is
// code-split (React.lazy): each page ships as its own chunk, loaded on demand, so
// a phone only downloads the screen it's opening. Suspense boundary is in MainLayout.
import { LoginPage } from '@/pages/Login';
import { ResetPasswordPage } from '@/pages/ResetPassword';

// After a deploy, the hashed chunk filenames change and the old ones are purged
// from the server. A user whose tab is still on the PRE-deploy bundle will fail to
// lazy-load a route chunk ("Failed to fetch dynamically imported module") the first
// time they navigate to a not-yet-loaded page. We recover automatically: on a failed
// import, force ONE hard reload to pull the new index.html + chunks. A sessionStorage
// guard prevents an infinite reload loop if a chunk is genuinely missing (e.g. offline)
// — it's cleared on any successful chunk load, so it only ever costs one reload.
const CHUNK_RELOAD_FLAG = 'chunkReloaded';
const lazyPage = <T extends Record<string, any>>(
  loader: () => Promise<T>,
  name: keyof T
) =>
  lazy(async () => {
    try {
      const m = await loader();
      sessionStorage.removeItem(CHUNK_RELOAD_FLAG);
      return { default: m[name] };
    } catch (err) {
      if (!sessionStorage.getItem(CHUNK_RELOAD_FLAG)) {
        sessionStorage.setItem(CHUNK_RELOAD_FLAG, '1');
        window.location.reload();
        // Keep Suspense in its loading state (spinner) until the reload happens,
        // so the user never sees an error flash.
        return await new Promise<{ default: T[keyof T] }>(() => {});
      }
      throw err;
    }
  });

const DashboardPage = lazyPage(() => import('@/pages/Dashboard'), 'DashboardPage');
const AuditListPage = lazyPage(() => import('@/pages/AuditList'), 'AuditListPage');
const NewAuditPage = lazyPage(() => import('@/pages/NewAudit'), 'NewAuditPage');
const AuditExecutionPage = lazyPage(() => import('@/pages/AuditExecution'), 'AuditExecutionPage');
const CAPAListPage = lazyPage(() => import('@/pages/CAPAList'), 'CAPAListPage');
const ClientCorrectionsPage = lazyPage(() => import('@/pages/ClientCorrections'), 'ClientCorrectionsPage');
const RectificationReviewPage = lazyPage(() => import('@/pages/RectificationReview'), 'RectificationReviewPage');
const FollowupsPage = lazyPage(() => import('@/pages/Followups'), 'FollowupsPage');
const FollowupRoundPage = lazyPage(() => import('@/pages/FollowupRound'), 'FollowupRoundPage');
const ReportsPage = lazyPage(() => import('@/pages/Reports'), 'ReportsPage');
const UserManagementPage = lazyPage(() => import('@/pages/UserManagement'), 'UserManagementPage');
const RoleManagementPage = lazyPage(() => import('@/pages/RoleManagement'), 'RoleManagementPage');
const ChecklistManagementPage = lazyPage(() => import('@/pages/ChecklistManagement'), 'ChecklistManagementPage');
const ActivityLogPage = lazyPage(() => import('@/pages/ActivityLog'), 'ActivityLogPage');
const AuditProgrammePage = lazyPage(() => import('@/pages/AuditProgramme'), 'AuditProgrammePage');
const QualityAnalyticsPage = lazyPage(() => import('@/pages/QualityAnalytics'), 'QualityAnalyticsPage');
const ErrorLogPage = lazyPage(() => import('@/pages/ErrorLog'), 'ErrorLogPage');
const ProfilePage = lazyPage(() => import('@/pages/Profile'), 'ProfilePage');
const ProjectListPage = lazyPage(() => import('@/pages/ProjectList'), 'ProjectListPage');
const ProjectCreatePage = lazyPage(() => import('@/pages/ProjectCreate'), 'ProjectCreatePage');
const ProjectSettingsPage = lazyPage(() => import('@/pages/ProjectSettings'), 'ProjectSettingsPage');
const CAPAAnalyticsPage = lazyPage(() => import('@/pages/CAPAAnalytics'), 'CAPAAnalyticsPage');

// Home ("/") depends on role: Clients get their fix list, everyone else the dashboard.
function HomeRoute() {
  const { user } = useAuthStore();
  const roleName = user?.role?.name || (user as any)?.roleName || '';
  if (roleName === 'Client') {
    return <Navigate to="/my-corrections" replace />;
  }
  return <DashboardPage />;
}

function App() {
  const { isAuthenticated } = useAuthStore();

  return (
    <Routes>
      {/* Public routes */}
      <Route
        path="/login"
        element={
          isAuthenticated ? <Navigate to="/" replace /> : <LoginPage />
        }
      />
      {/* Password reset from the email link — public (user is logged out) */}
      <Route path="/reset-password" element={<ResetPasswordPage />} />

      {/* Protected routes */}
      <Route element={<MainLayout />}>
        {/* Clients have no dashboard — send them straight to their fix list */}
        <Route path="/" element={<HomeRoute />} />

        {/* Client rectification portal (Client role only) */}
        <Route
          path="/my-corrections"
          element={<RoleGuard roles={['Client']}><ClientCorrectionsPage /></RoleGuard>}
        />
        {/* Auditor-side review of client submissions */}
        <Route
          path="/rectifications"
          element={
            <RoleGuard roles={['Super Admin', 'PMC Head', 'Package Manager', 'Auditor']}>
              <RectificationReviewPage />
            </RoleGuard>
          }
        />
        {/* Follow-up audits (Phase 2) */}
        <Route
          path="/followups"
          element={
            <RoleGuard roles={['Super Admin', 'PMC Head', 'Package Manager', 'Auditor']}>
              <FollowupsPage />
            </RoleGuard>
          }
        />
        <Route
          path="/followups/round/:roundId"
          element={
            <RoleGuard roles={['Super Admin', 'PMC Head', 'Package Manager', 'Auditor']}>
              <FollowupRoundPage />
            </RoleGuard>
          }
        />

        {/* Audit routes */}
        <Route path="/audits" element={<AuditListPage />} />
        <Route path="/audits/new" element={<NewAuditPage />} />
        <Route path="/audits/my" element={<AuditListPage />} />
        <Route path="/audits/pending" element={<AuditListPage />} />
        <Route path="/audits/:id" element={<AuditExecutionPage />} />
        <Route path="/audits/:id/execute" element={<AuditExecutionPage />} />

        {/* CAPA routes */}
        <Route path="/capa" element={<CAPAListPage />} />
        <Route path="/capa/analytics" element={<CAPAAnalyticsPage />} />
        <Route path="/capa/open" element={<CAPAListPage />} />
        <Route path="/capa/my" element={<CAPAListPage />} />
        <Route path="/capa/overdue" element={<CAPAListPage />} />

        {/* Reports */}
        <Route path="/reports" element={<ReportsPage />} />

        {/* Audit programme / annual schedule (Super Admin + PMC Head) */}
        <Route
          path="/programme"
          element={<RoleGuard roles={['Super Admin', 'PMC Head']}><AuditProgrammePage /></RoleGuard>}
        />
        {/* Audit analytics dashboard (Super Admin + PMC Head) */}
        <Route
          path="/analytics"
          element={<RoleGuard roles={['Super Admin', 'PMC Head']}><QualityAnalyticsPage /></RoleGuard>}
        />

        {/* Projects (Super Admin only) */}
        <Route path="/projects" element={<RoleGuard roles={['Super Admin']}><ProjectListPage /></RoleGuard>} />
        <Route path="/projects/new" element={<RoleGuard roles={['Super Admin']}><ProjectCreatePage /></RoleGuard>} />
        <Route path="/projects/:id/settings" element={<RoleGuard roles={['Super Admin']}><ProjectSettingsPage /></RoleGuard>} />

        {/* Settings (Super Admin only) */}
        <Route path="/settings/users" element={<RoleGuard roles={['Super Admin']}><UserManagementPage /></RoleGuard>} />
        <Route path="/settings/roles" element={<RoleGuard roles={['Super Admin']}><RoleManagementPage /></RoleGuard>} />
        <Route path="/settings/checklist" element={<RoleGuard roles={['Super Admin']}><ChecklistManagementPage /></RoleGuard>} />
        <Route path="/settings/activity" element={<RoleGuard roles={['Super Admin']}><ActivityLogPage /></RoleGuard>} />
        <Route path="/settings/errors" element={<RoleGuard roles={['Super Admin']}><ErrorLogPage /></RoleGuard>} />

        {/* Profile */}
        <Route path="/profile" element={<ProfilePage />} />
      </Route>

      {/* Catch all */}
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

export default App;
