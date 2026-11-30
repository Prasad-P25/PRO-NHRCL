import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { format as formatDate, formatDistanceToNow } from 'date-fns';
import { Activity as ActivityIcon } from 'lucide-react';
import api from '@/services/api';
import projectService from '@/services/project.service';
import type { ApiResponse, Package } from '@/types';

import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';

import activityService from '@/services/activity.service';
import settingsService from '@/services/settings.service';

const ACTIONS = [
  'checkpoint created',
  'checkpoint updated',
  'audit created',
  'audit submitted',
  'audit approved',
  'audit rejected',
];

// Colour the action chip so the feed is scannable at a glance.
function actionVariant(action: string): 'default' | 'secondary' | 'destructive' | 'outline' {
  if (action.startsWith('audit')) {
    if (action.endsWith('rejected')) return 'destructive';
    if (action.endsWith('approved')) return 'default';
    return 'secondary';
  }
  return 'outline';
}

export function ActivityLogPage() {
  const [page, setPage] = useState(1);
  const [userId, setUserId] = useState<string>('all');
  const [action, setAction] = useState<string>('all');
  const [projectId, setProjectId] = useState<string>('all');
  const [packageId, setPackageId] = useState<string>('all');
  const [from, setFrom] = useState<string>('');
  const [to, setTo] = useState<string>('');

  const { data: usersData } = useQuery({
    queryKey: ['users', 'for-activity'],
    queryFn: () => settingsService.getUsers({ pageSize: 100 }),
  });

  // Per-auditor summary strip
  const { data: summaryData } = useQuery({
    queryKey: ['activity-summary'],
    queryFn: () => activityService.getSummary(),
  });

  // Projects for the filter (Super Admin sees all)
  const { data: projects } = useQuery({
    queryKey: ['projects', 'for-activity'],
    queryFn: () => projectService.getUserProjects(),
  });

  // Packages of the selected project (for the package filter)
  const { data: packages } = useQuery({
    queryKey: ['packages', 'for-activity', projectId],
    enabled: projectId !== 'all',
    queryFn: async () => {
      const res = await api.get<ApiResponse<Package[]>>('/packages', {
        headers: { 'X-Project-Id': projectId },
      });
      return res.data.data;
    },
  });

  // Time spent per audit (work sessions) — follows the user + project filters.
  const { data: timeData } = useQuery({
    queryKey: ['activity-time', userId, projectId],
    queryFn: () =>
      activityService.getTimeByAudit({
        userId: userId !== 'all' ? parseInt(userId) : undefined,
        projectId: projectId !== 'all' ? parseInt(projectId) : undefined,
      }),
  });
  const hrs = (h: number) => (h < 0.1 ? '<0.1h' : `${h}h`);

  const { data, isLoading } = useQuery({
    queryKey: ['activity', page, userId, action, projectId, packageId, from, to],
    queryFn: () =>
      activityService.getActivity({
        page,
        pageSize: 30,
        userId: userId !== 'all' ? parseInt(userId) : undefined,
        action: action !== 'all' ? action : undefined,
        projectId: projectId !== 'all' ? parseInt(projectId) : undefined,
        packageId: packageId !== 'all' ? parseInt(packageId) : undefined,
        from: from || undefined,
        // include the whole "to" day
        to: to ? `${to}T23:59:59` : undefined,
      }),
  });

  const resetPageAnd =
    <T,>(setter: (v: T) => void) =>
    (v: T) => {
      setPage(1);
      setter(v);
    };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="flex items-center gap-2 text-2xl font-bold">
          <ActivityIcon className="h-6 w-6" />
          Activity Log
        </h1>
        <p className="text-muted-foreground">
          Who did what — every checkpoint edit and audit action across the system.
        </p>
      </div>

      {/* Auditor summary strip — click a card to filter the feed by that auditor */}
      {summaryData?.data && summaryData.data.length > 0 && (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {summaryData.data.map((a) => {
            const selected = userId === a.id.toString();
            return (
              <button
                key={a.id}
                type="button"
                onClick={() => {
                  setPage(1);
                  setUserId(selected ? 'all' : a.id.toString());
                }}
                className={`rounded-lg border p-3 text-left transition-colors ${
                  selected ? 'border-primary bg-primary/5' : 'hover:bg-muted'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="font-medium">{a.name}</span>
                  {a.auditsInProgress > 0 && (
                    <Badge variant="secondary">{a.auditsInProgress} in progress</Badge>
                  )}
                </div>
                <div className="mt-1 text-xs text-muted-foreground">
                  {a.lastActive
                    ? `Active ${formatDistanceToNow(new Date(a.lastActive), { addSuffix: true })}`
                    : 'No activity yet'}
                </div>
                <div className="mt-2 flex gap-4 text-sm">
                  <span>
                    <span className="font-semibold">{a.editsToday}</span>{' '}
                    <span className="text-muted-foreground">today</span>
                  </span>
                  <span>
                    <span className="font-semibold">{a.editsWeek}</span>{' '}
                    <span className="text-muted-foreground">this week</span>
                  </span>
                </div>
                <div className="mt-1 text-xs text-muted-foreground">
                  Time worked: <span className="font-semibold text-foreground">{hrs(a.hoursWeek)}</span> this week ·{' '}
                  <span className="font-semibold text-foreground">{hrs(a.hoursMonth)}</span> this month
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* Time spent per audit — from work sessions (saves less than 30 min apart) */}
      {timeData?.data && timeData.data.length > 0 && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Time spent per audit</CardTitle>
            <p className="text-xs text-muted-foreground">
              Active time = first to last save of each work session (a gap over 30 minutes starts a new session).
              {userId !== 'all' ? ' Showing the selected auditor only.' : ''}
            </p>
          </CardHeader>
          <CardContent>
            <div className="max-h-80 overflow-y-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Audit</TableHead>
                    <TableHead>Package</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">Time</TableHead>
                    <TableHead className="text-right">Sessions</TableHead>
                    <TableHead className="text-right">Days</TableHead>
                    <TableHead>Worked by</TableHead>
                    <TableHead>Last worked</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {timeData.data.map((t) => (
                    <TableRow key={t.auditId}>
                      <TableCell className="font-medium">{t.auditNumber}</TableCell>
                      <TableCell>{t.packageCode}</TableCell>
                      <TableCell><Badge variant="outline">{t.status}</Badge></TableCell>
                      <TableCell className="text-right font-semibold">{hrs(t.hours)}</TableCell>
                      <TableCell className="text-right">{t.sessions}</TableCell>
                      <TableCell className="text-right">{t.days}</TableCell>
                      <TableCell className="text-sm">{t.people}</TableCell>
                      <TableCell className="text-sm text-muted-foreground">
                        {formatDate(new Date(t.lastAt), 'dd MMM yyyy HH:mm')}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Filters */}
      <Card>
        <CardContent className="pt-6">
          <div className="grid gap-4 md:grid-cols-3 lg:grid-cols-6">
            <div className="space-y-2">
              <Label>User</Label>
              <Select value={userId} onValueChange={resetPageAnd(setUserId)}>
                <SelectTrigger>
                  <SelectValue placeholder="All users" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All users</SelectItem>
                  {usersData?.data?.map((u) => (
                    <SelectItem key={u.id} value={u.id.toString()}>
                      {u.name} ({u.role.name})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>Project</Label>
              <Select
                value={projectId}
                onValueChange={(v) => {
                  setPage(1);
                  setProjectId(v);
                  setPackageId('all'); // package depends on project
                }}
              >
                <SelectTrigger>
                  <SelectValue placeholder="All projects" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All projects</SelectItem>
                  {projects?.map((p) => (
                    <SelectItem key={p.id} value={p.id.toString()}>
                      {p.code || p.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>Package</Label>
              <Select
                value={packageId}
                onValueChange={resetPageAnd(setPackageId)}
                disabled={projectId === 'all'}
              >
                <SelectTrigger>
                  <SelectValue placeholder={projectId === 'all' ? 'Pick a project first' : 'All packages'} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All packages</SelectItem>
                  {packages?.map((pkg) => (
                    <SelectItem key={pkg.id} value={pkg.id.toString()}>
                      {pkg.code}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>Action</Label>
              <Select value={action} onValueChange={resetPageAnd(setAction)}>
                <SelectTrigger>
                  <SelectValue placeholder="All actions" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All actions</SelectItem>
                  {ACTIONS.map((a) => (
                    <SelectItem key={a} value={a}>
                      {a}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>From</Label>
              <Input type="date" value={from} onChange={(e) => resetPageAnd(setFrom)(e.target.value)} />
            </div>
            <div className="space-y-2">
              <Label>To</Label>
              <Input type="date" value={to} onChange={(e) => resetPageAnd(setTo)(e.target.value)} />
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Feed */}
      <Card>
        <CardHeader>
          <CardTitle>
            {data ? `${data.total} activities` : 'Activity'}
          </CardTitle>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <div className="flex justify-center py-8">Loading...</div>
          ) : (
            <>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>When</TableHead>
                    <TableHead>User</TableHead>
                    <TableHead>Action</TableHead>
                    <TableHead>Package / Audit</TableHead>
                    <TableHead>Detail</TableHead>
                    <TableHead>IP</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data?.data?.map((a, i) => (
                    <TableRow key={i}>
                      <TableCell className="whitespace-nowrap text-sm text-muted-foreground">
                        {a.timestamp ? formatDate(new Date(a.timestamp), 'dd MMM yyyy HH:mm') : '-'}
                      </TableCell>
                      <TableCell className="font-medium">{a.actorName}</TableCell>
                      <TableCell>
                        <Badge variant={actionVariant(a.action)}>{a.action}</Badge>
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-sm">
                        {a.packageCode || '-'}
                        {a.auditNumber ? (
                          <span className="block text-xs text-muted-foreground">{a.auditNumber}</span>
                        ) : null}
                      </TableCell>
                      <TableCell className="max-w-md text-sm">{a.detail || '-'}</TableCell>
                      <TableCell className="text-xs text-muted-foreground">{a.ipAddress || '-'}</TableCell>
                    </TableRow>
                  ))}
                  {(!data?.data || data.data.length === 0) && (
                    <TableRow>
                      <TableCell colSpan={6} className="py-8 text-center text-muted-foreground">
                        No activity for these filters
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>

              {data && data.totalPages > 1 && (
                <div className="mt-4 flex items-center justify-center gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    disabled={page === 1}
                  >
                    Previous
                  </Button>
                  <span className="px-4">
                    Page {page} of {data.totalPages}
                  </span>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setPage((p) => Math.min(data.totalPages, p + 1))}
                    disabled={page === data.totalPages}
                  >
                    Next
                  </Button>
                </div>
              )}
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

export default ActivityLogPage;
