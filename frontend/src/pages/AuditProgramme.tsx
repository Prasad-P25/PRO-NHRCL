import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { CalendarClock, Plus, Play, Trash2, Ban, Loader2, Building2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import {
  Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { groupPackagesBySection, packageOptionLabel } from '@/lib/sectionGroups';
import { cn } from '@/lib/utils';
import { toast } from '@/hooks/use-toast';
import { ProjectGuard } from '@/components/ProjectGuard';
import { useAppStore } from '@/store/appStore';
import { auditService } from '@/services/audit.service';
import { settingsService } from '@/services/settings.service';
import { programmeService, type CreateProgrammeData } from '@/services/programme.service';

const STATUS_STYLE: Record<string, string> = {
  Planned: 'bg-muted text-foreground',
  Overdue: 'bg-red-600 text-white',
  'In Progress': 'bg-amber-500 text-white',
  Completed: 'bg-green-600 text-white',
  Cancelled: 'bg-muted text-muted-foreground line-through',
};

export function AuditProgrammePage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const currentProject = useAppStore((s) => s.currentProject);
  const [dialogOpen, setDialogOpen] = useState(false);
  const emptyForm: CreateProgrammeData = { packageId: 0, checklistType: 'EHS', plannedDate: new Date().toISOString().split('T')[0], leadAuditorId: undefined, notes: '' };
  const [form, setForm] = useState<CreateProgrammeData>(emptyForm);

  const { data: programmes = [], isLoading } = useQuery({
    queryKey: ['programmes', currentProject?.id],
    queryFn: async () => (await programmeService.getProgrammes()).data,
  });
  const { data: packages = [] } = useQuery({
    queryKey: ['packages', currentProject?.id],
    queryFn: async () => (await auditService.getPackages()).data,
  });
  const { data: checklistTypes = [] } = useQuery({
    queryKey: ['checklist-types'],
    queryFn: async () => (await auditService.getChecklistTypes()).data,
  });
  const { data: usersResp } = useQuery({
    queryKey: ['users-for-programme', currentProject?.id],
    queryFn: async () => (await settingsService.getUsers({ pageSize: 100 })),
  });
  const users = usersResp?.data ?? [];

  const createMut = useMutation({
    mutationFn: (d: CreateProgrammeData) => programmeService.createProgramme(d),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['programmes'] });
      setDialogOpen(false);
      setForm(emptyForm);
      toast({ title: 'Planned audit added' });
    },
    onError: (e: any) => toast({ title: 'Could not add', description: e?.response?.data?.message || 'Try again', variant: 'destructive' }),
  });
  const updateMut = useMutation({
    mutationFn: ({ id, data }: { id: number; data: any }) => programmeService.updateProgramme(id, data),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['programmes'] }); },
  });
  const deleteMut = useMutation({
    mutationFn: (id: number) => programmeService.deleteProgramme(id),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['programmes'] }); toast({ title: 'Removed' }); },
  });

  const startAudit = (p: { id: number; packageId: number; checklistType: string; auditId?: number }) => {
    if (p.auditId) { navigate(`/audits/${p.auditId}/execute`); return; }
    navigate(`/audits/new?packageId=${p.packageId}&type=${encodeURIComponent(p.checklistType)}&programmeId=${p.id}`);
  };

  const typeLabel = (code: string) => checklistTypes.find((t) => t.code === code)?.name || code;
  // Only the standards required for the chosen package (null/empty = all).
  const selectedPkg = packages.find((p) => p.id === form.packageId);
  const allowedTypes = selectedPkg?.effectiveChecklistTypes?.length
    ? checklistTypes.filter((t) => selectedPkg.effectiveChecklistTypes!.includes(t.code))
    : checklistTypes;
  const choosePackage = (id: number) => {
    const pkg = packages.find((p) => p.id === id);
    const allowed = pkg?.effectiveChecklistTypes;
    setForm((f) => ({
      ...f,
      packageId: id,
      checklistType: allowed?.length && !allowed.includes(f.checklistType || 'EHS') ? allowed[0] : f.checklistType,
    }));
  };

  return (
    <ProjectGuard>
      <div className="space-y-6">
        <div className="flex items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl sm:text-3xl font-bold flex items-center gap-2">
              <CalendarClock className="h-6 w-6" /> Audit Programme
            </h1>
            <p className="text-muted-foreground flex items-center gap-2">
              <Building2 className="h-4 w-4" />
              {currentProject?.name || 'Select a project'} — planned & scheduled audits
            </p>
          </div>
          <Button onClick={() => { setForm(emptyForm); setDialogOpen(true); }}>
            <Plus className="mr-2 h-4 w-4" /> Plan Audit
          </Button>
        </div>

        <Card>
          <CardHeader>
            <CardTitle>Schedule</CardTitle>
            <CardDescription>Overdue and upcoming audits. Start an audit directly from its plan.</CardDescription>
          </CardHeader>
          <CardContent>
            {isLoading ? (
              <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-primary" /></div>
            ) : programmes.length === 0 ? (
              <p className="py-10 text-center text-sm text-muted-foreground">No planned audits yet. Click “Plan Audit” to schedule one.</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Package</TableHead>
                    <TableHead>Standard</TableHead>
                    <TableHead>Planned Date</TableHead>
                    <TableHead>Lead Auditor</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {programmes.map((p) => (
                    <TableRow key={p.id}>
                      <TableCell>
                        <div className="font-medium">{p.sectionCode ? `${p.sectionCode} / ` : ''}{p.packageCode}</div>
                        <div className="text-xs text-muted-foreground">{p.packageName}</div>
                      </TableCell>
                      <TableCell>
                        <span className={cn('rounded px-1.5 py-0.5 text-xs font-medium', p.checklistType !== 'EHS' ? 'bg-sky-600/15 text-sky-700 dark:text-sky-300' : 'bg-muted')}>
                          {p.checklistType}
                        </span>
                      </TableCell>
                      <TableCell>{p.plannedDate}</TableCell>
                      <TableCell>{p.leadAuditorName || '—'}</TableCell>
                      <TableCell>
                        <span className={cn('rounded-full px-2 py-0.5 text-xs font-medium', STATUS_STYLE[p.status] || 'bg-muted')}>
                          {p.status}
                        </span>
                        {p.auditNumber && <div className="text-xs text-muted-foreground mt-0.5">{p.auditNumber}</div>}
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex justify-end gap-1">
                          {p.status !== 'Completed' && p.status !== 'Cancelled' && (
                            <Button size="sm" variant="outline" onClick={() => startAudit(p)}>
                              <Play className="h-3.5 w-3.5 mr-1" /> {p.auditId ? 'Resume' : 'Start'}
                            </Button>
                          )}
                          {p.storedStatus === 'Planned' && !p.auditId && (
                            <Button size="sm" variant="ghost" title="Cancel this planned audit"
                              onClick={() => updateMut.mutate({ id: p.id, data: { status: 'Cancelled' } })}>
                              <Ban className="h-3.5 w-3.5" />
                            </Button>
                          )}
                          <Button size="sm" variant="ghost" title="Delete"
                            onClick={() => { if (confirm('Delete this planned audit?')) deleteMut.mutate(p.id); }}>
                            <Trash2 className="h-3.5 w-3.5 text-destructive" />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>

        {/* Plan Audit dialog */}
        <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
          <DialogContent className="max-w-lg">
            <DialogHeader>
              <DialogTitle>Plan an Audit</DialogTitle>
              <DialogDescription>Schedule an audit for a package. You can start it from the schedule when it's due.</DialogDescription>
            </DialogHeader>
            <div className="space-y-4">
              <div className="space-y-1">
                <Label>Package / Site *</Label>
                <Select value={form.packageId ? String(form.packageId) : ''} onValueChange={(v) => choosePackage(parseInt(v))}>
                  <SelectTrigger><SelectValue placeholder="Select a package" /></SelectTrigger>
                  <SelectContent>
                    {groupPackagesBySection(packages).groups.map((g) => (
                      g.label ? (
                        <SelectGroup key={g.key}>
                          <SelectLabel>{g.label}</SelectLabel>
                          {g.items.map((pkg) => (<SelectItem key={pkg.id} value={String(pkg.id)}>{packageOptionLabel(pkg)}</SelectItem>))}
                        </SelectGroup>
                      ) : (
                        g.items.map((pkg) => (<SelectItem key={pkg.id} value={String(pkg.id)}>{packageOptionLabel(pkg)}</SelectItem>))
                      )
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label>Standard *</Label>
                  <Select value={form.checklistType} onValueChange={(v) => setForm((f) => ({ ...f, checklistType: v }))}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {allowedTypes.map((t) => (<SelectItem key={t.code} value={t.code}>{typeLabel(t.code)}</SelectItem>))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label>Planned Date *</Label>
                  <Input type="date" value={form.plannedDate} onChange={(e) => setForm((f) => ({ ...f, plannedDate: e.target.value }))} />
                </div>
              </div>
              <div className="space-y-1">
                <Label>Lead Auditor</Label>
                <Select value={form.leadAuditorId ? String(form.leadAuditorId) : ''} onValueChange={(v) => setForm((f) => ({ ...f, leadAuditorId: parseInt(v) }))}>
                  <SelectTrigger><SelectValue placeholder="Optional" /></SelectTrigger>
                  <SelectContent>
                    {users.map((u) => (<SelectItem key={u.id} value={String(u.id)}>{u.name}</SelectItem>))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label>Notes</Label>
                <Input value={form.notes} onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))} placeholder="Optional" />
              </div>
            </div>
            <DialogFooter>
              <Button variant="ghost" onClick={() => setDialogOpen(false)}>Cancel</Button>
              <Button onClick={() => createMut.mutate(form)} disabled={!form.packageId || !form.plannedDate || createMut.isPending}>
                {createMut.isPending ? 'Saving…' : 'Add to Schedule'}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    </ProjectGuard>
  );
}
