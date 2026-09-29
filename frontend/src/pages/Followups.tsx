import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { ClipboardCheck, Play, ArrowRight, CheckCircle2, Loader2, FileDown } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { groupPackagesBySection, packageOptionLabel } from '@/lib/sectionGroups';
import { ProjectGuard } from '@/components/ProjectGuard';
import { useToast } from '@/hooks/use-toast';
import api from '@/services/api';
import { followupService } from '@/services/followup.service';
import type { ApiResponse, Package } from '@/types';

export function FollowupsPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [packageId, setPackageId] = useState<number | null>(null);
  // Follow-ups run per AUDIT (one per period, e.g. Q2) — migration 021.
  const [auditId, setAuditId] = useState<number | null>(null);

  // Packages in the currently-selected project (X-Project-Id handled by interceptor).
  const { data: packages } = useQuery({
    queryKey: ['packages'],
    queryFn: async () => (await api.get<ApiResponse<Package[]>>('/packages')).data.data,
  });

  useEffect(() => {
    if (packageId == null && packages && packages.length > 0) setPackageId(packages[0].id);
  }, [packages, packageId]);

  // The package's audits (periods) that raised corrections — newest period first.
  const { data: audits, isLoading: auditsLoading } = useQuery({
    queryKey: ['followup-audits', packageId],
    queryFn: () => followupService.listFollowupAudits(packageId!).then((r) => r.data),
    enabled: packageId != null,
  });

  // Default to the newest audit that still has open corrections, else the newest one.
  useEffect(() => {
    if (!audits) return;
    if (auditId != null && audits.some((a) => a.auditId === auditId)) return;
    const pick = audits.find((a) => a.openCorrections > 0) || audits[0];
    setAuditId(pick ? pick.auditId : null);
  }, [audits, auditId]);

  const { data: overview, isLoading: roundsLoading } = useQuery({
    queryKey: ['followups', auditId],
    queryFn: () => followupService.listRounds(auditId!).then((r) => r.data),
    enabled: auditId != null,
  });
  const isLoading = auditsLoading || roundsLoading;

  const auditLabel = (a: { periodLabel: string | null; checklistType: string; auditNumber: string }) =>
    [a.periodLabel || 'One-off audit', a.checklistType, a.auditNumber].join(' · ');

  const startMutation = useMutation({
    mutationFn: () => followupService.startRound(auditId!),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['followups', auditId] });
      queryClient.invalidateQueries({ queryKey: ['followup-audits', packageId] });
      navigate(`/followups/round/${res.data.id}`);
    },
    onError: (e: any) => toast({ title: 'Could not start round', description: e.response?.data?.message || 'Try again', variant: 'destructive' }),
  });

  const nextRoundNo = (overview?.rounds.length || 0) + 1;
  const selectedPackage = (packages || []).find((p) => p.id === packageId);
  const [downloading, setDownloading] = useState(false);
  const downloadReport = async () => {
    if (!auditId || !selectedPackage) return;
    setDownloading(true);
    try {
      await followupService.downloadCloseOutReport(auditId, overview?.auditNumber || selectedPackage.code);
    } catch (e: any) {
      toast({ title: 'Could not generate report', description: e.response?.data?.message || 'Try again', variant: 'destructive' });
    } finally {
      setDownloading(false);
    }
  };

  return (
    <ProjectGuard>
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <ClipboardCheck className="h-6 w-6 text-primary" />
            <div>
              <h1 className="text-2xl font-bold tracking-tight">Follow-up Audits</h1>
              <p className="text-muted-foreground">Verify and close the open NC points on site, round by round (max 2).</p>
            </div>
          </div>
          {overview && overview.totalCorrections > 0 && (
            <Button variant="outline" onClick={downloadReport} disabled={downloading}>
              {downloading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <FileDown className="mr-2 h-4 w-4" />}
              Close-Out Report
            </Button>
          )}
        </div>

        {/* Package picker */}
        <div className="max-w-sm">
          <label className="text-sm font-medium">Package</label>
          <Select value={packageId ? String(packageId) : ''} onValueChange={(v) => { setPackageId(Number(v)); setAuditId(null); }}>
            <SelectTrigger><SelectValue placeholder="Select a package" /></SelectTrigger>
            <SelectContent>
              {groupPackagesBySection(packages || []).groups.map((g) => (
                g.label ? (
                  <SelectGroup key={g.key}>
                    <SelectLabel>{g.label}</SelectLabel>
                    {g.items.map((p) => (<SelectItem key={p.id} value={String(p.id)}>{packageOptionLabel(p, '—')}</SelectItem>))}
                  </SelectGroup>
                ) : (
                  g.items.map((p) => (<SelectItem key={p.id} value={String(p.id)}>{packageOptionLabel(p, '—')}</SelectItem>))
                )
              ))}
            </SelectContent>
          </Select>
        </div>

        {/* Audit / period picker — each period has its own follow-up rounds + close-out */}
        {packageId != null && audits && (
          audits.length === 0 ? (
            <p className="text-sm text-muted-foreground">This package has no audit with NC points yet.</p>
          ) : (
            <div className="max-w-md">
              <label className="text-sm font-medium">Audit / Period</label>
              <Select value={auditId ? String(auditId) : ''} onValueChange={(v) => setAuditId(Number(v))}>
                <SelectTrigger><SelectValue placeholder="Select an audit" /></SelectTrigger>
                <SelectContent>
                  {audits.map((a) => (
                    <SelectItem key={a.auditId} value={String(a.auditId)}>
                      {auditLabel(a)} — {a.openCorrections}/{a.totalCorrections} open
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )
        )}

        {isLoading && <div className="flex justify-center py-10"><Loader2 className="h-6 w-6 animate-spin text-primary" /></div>}

        {overview && (
          <>
            {/* Summary */}
            <Card>
              <CardContent className="flex flex-wrap items-center justify-between gap-4 py-4">
                <div>
                  <div className="text-sm text-muted-foreground">Corrections still open</div>
                  <div className="text-2xl font-bold">
                    {overview.openCorrections}
                    <span className="text-base font-normal text-muted-foreground"> / {overview.totalCorrections}</span>
                  </div>
                </div>
                {overview.openCorrections === 0 ? (
                  <Badge className="bg-green-600"><CheckCircle2 className="mr-1 h-3.5 w-3.5" /> All corrections closed</Badge>
                ) : overview.canStartNewRound ? (
                  <Button onClick={() => startMutation.mutate()} disabled={startMutation.isPending}>
                    {startMutation.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Play className="mr-2 h-4 w-4" />}
                    Start Follow-up {nextRoundNo}
                  </Button>
                ) : overview.rounds.length >= overview.maxRounds ? (
                  <Badge variant="secondary">Both follow-up rounds done · {overview.openCorrections} still unresolved</Badge>
                ) : null}
              </CardContent>
            </Card>

            {/* Rounds */}
            {overview.rounds.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">
                No follow-up rounds yet. Start Follow-up 1 once the client has submitted their fixes.
              </p>
            ) : (
              <div className="space-y-3">
                {overview.rounds.map((r) => (
                  <Card key={r.id}>
                    <CardHeader className="py-3">
                      <div className="flex items-center justify-between">
                        <CardTitle className="text-base">Follow-up {r.roundNo}</CardTitle>
                        <Badge variant={r.status === 'Completed' ? 'default' : 'secondary'}>{r.status}</Badge>
                      </div>
                    </CardHeader>
                    <CardContent className="flex flex-wrap items-center justify-between gap-4 py-0 pb-4">
                      <div className="flex gap-4 text-sm">
                        <span className="text-green-600 font-medium">{r.closed} closed</span>
                        <span className="text-amber-600 font-medium">{r.partial} partial</span>
                        <span className="text-red-600 font-medium">{r.stillOpen} still open</span>
                        {r.conductedDate && <span className="text-muted-foreground">· {new Date(r.conductedDate).toLocaleDateString()}</span>}
                      </div>
                      <Button variant="outline" size="sm" onClick={() => navigate(`/followups/round/${r.id}`)}>
                        {r.status === 'In Progress' ? 'Continue' : 'View'} <ArrowRight className="ml-1 h-3.5 w-3.5" />
                      </Button>
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </ProjectGuard>
  );
}
