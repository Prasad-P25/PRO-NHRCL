import { useState, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Camera, CheckCircle2, Loader2, Lock } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Textarea } from '@/components/ui/textarea';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { ProjectGuard } from '@/components/ProjectGuard';
import { useToast } from '@/hooks/use-toast';
import { followupService, FollowupCorrection, FollowupOutcome } from '@/services/followup.service';
import { compressImageIfNeeded, uploadUrl } from '@/lib/image';

const OUTCOMES: { value: FollowupOutcome; label: string; cls: string; active: string }[] = [
  { value: 'Closed', label: 'Closed', cls: 'border-green-300 text-green-700 hover:bg-green-50', active: 'bg-green-600 text-white border-green-600' },
  { value: 'Partial', label: 'Partial', cls: 'border-amber-300 text-amber-700 hover:bg-amber-50', active: 'bg-amber-500 text-white border-amber-500' },
  { value: 'Still Open', label: 'Still Open', cls: 'border-red-300 text-red-700 hover:bg-red-50', active: 'bg-red-600 text-white border-red-600' },
];

function CorrectionCard({ roundId, c, locked, onChanged }: {
  roundId: number; c: FollowupCorrection; locked: boolean; onChanged: () => void;
}) {
  const { toast } = useToast();
  const [observation, setObservation] = useState(c.followupObservation || '');
  const [outcome, setOutcome] = useState<FollowupOutcome | null>(c.outcome ?? null);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const save = async (nextOutcome: FollowupOutcome, obs: string) => {
    setBusy(true);
    try {
      await followupService.recordOutcome(roundId, c.capaId, nextOutcome, obs);
      onChanged();
    } catch (e: any) {
      toast({ title: 'Save failed', description: e.response?.data?.message || 'Try again', variant: 'destructive' });
    } finally {
      setBusy(false);
    }
  };

  const pickOutcome = (o: FollowupOutcome) => {
    setOutcome(o);
    save(o, observation);
  };

  const onPhoto = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBusy(true);
    try {
      const compressed = await compressImageIfNeeded(file);
      await followupService.uploadPhoto(roundId, c.capaId, compressed);
      if (!outcome) setOutcome('Still Open');
      onChanged();
    } catch (err: any) {
      toast({ title: 'Upload failed', description: err.response?.data?.message || 'Try again', variant: 'destructive' });
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  return (
    <Card className={c.capaStatus === 'Closed' ? 'border-green-300' : undefined}>
      <CardContent className="space-y-3 py-4">
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="text-sm font-semibold">{c.sectionName} · Item {c.srNo}</div>
            <div className="text-xs text-muted-foreground">{c.capaNumber}{c.riskRating ? ` · ${c.riskRating}` : ''}</div>
          </div>
          {c.capaStatus === 'Closed' && <Badge className="bg-green-600 shrink-0"><CheckCircle2 className="mr-1 h-3 w-3" /> Closed</Badge>}
        </div>

        <div className="text-sm">{c.auditPoint}</div>
        {c.originalObservation && (
          <div className="rounded bg-muted/50 p-2 text-sm"><span className="font-medium">Finding: </span>{c.originalObservation}</div>
        )}

        {c.clientFixPhotos.length > 0 && (
          <div>
            <div className="mb-1 text-xs font-medium text-muted-foreground">Client's fix photo(s)</div>
            <div className="flex flex-wrap gap-2">
              {c.clientFixPhotos.map((p) => (
                <a key={p.id} href={uploadUrl(p.filePath)} target="_blank" rel="noreferrer">
                  <img src={uploadUrl(p.filePath)} alt="fix" className="h-16 w-16 rounded object-cover" />
                </a>
              ))}
            </div>
          </div>
        )}

        {/* Outcome */}
        <div className="flex gap-2">
          {OUTCOMES.map((o) => (
            <button
              key={o.value}
              disabled={locked || busy}
              onClick={() => pickOutcome(o.value)}
              className={`flex-1 rounded-md border px-2 py-1.5 text-xs font-semibold transition-colors disabled:opacity-60 ${outcome === o.value ? o.active : o.cls}`}
            >
              {o.label}
            </button>
          ))}
        </div>

        {/* Verification note + photo */}
        {!locked && (
          <>
            <Textarea
              value={observation}
              onChange={(e) => setObservation(e.target.value)}
              onBlur={() => { if (outcome) save(outcome, observation); }}
              placeholder="Verification note (what you observed on site)…"
              rows={2}
              className="text-sm"
            />
            <input ref={fileRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={onPhoto} />
            <Button variant="outline" size="sm" disabled={busy} onClick={() => fileRef.current?.click()}>
              {busy ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <Camera className="mr-1 h-3.5 w-3.5" />}
              Add verification photo
            </Button>
          </>
        )}

        {c.followupPhotos.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {c.followupPhotos.map((p) => (
              <a key={p.id} href={uploadUrl(p.filePath)} target="_blank" rel="noreferrer">
                <img src={uploadUrl(p.filePath)} alt="verify" className="h-16 w-16 rounded object-cover ring-1 ring-primary/40" />
              </a>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export function FollowupRoundPage() {
  const { roundId } = useParams<{ roundId: string }>();
  const id = Number(roundId);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [showComplete, setShowComplete] = useState(false);

  const { data: round, isLoading } = useQuery({
    queryKey: ['followup-round', id],
    queryFn: () => followupService.getRound(id).then((r) => r.data),
    enabled: !!id,
  });

  const refresh = () => queryClient.invalidateQueries({ queryKey: ['followup-round', id] });

  const completeMutation = useMutation({
    mutationFn: () => followupService.completeRound(id),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['followups'] });
      setShowComplete(false);
      toast({ title: 'Round completed', description: `${res.data.closedCount} correction(s) closed.` });
      navigate('/followups');
    },
    onError: (e: any) => toast({ title: 'Could not complete', description: e.response?.data?.message || 'Try again', variant: 'destructive' }),
  });

  const locked = round?.status === 'Completed';
  const closedToBe = (round?.corrections || []).filter((c) => c.outcome === 'Closed').length;

  return (
    <ProjectGuard>
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="icon" onClick={() => navigate('/followups')}><ArrowLeft className="h-4 w-4" /></Button>
          <div className="flex-1">
            <h1 className="text-xl font-bold tracking-tight">
              Follow-up {round?.roundNo} {round ? `· ${round.packageCode}` : ''}
            </h1>
            <p className="text-sm text-muted-foreground">
              {round?.packageName}
              {round ? ` · ${round.periodLabel || 'One-off audit'} · ${round.checklistType} · ${round.auditNumber}` : ''}
            </p>
          </div>
          {round && <Badge variant={locked ? 'default' : 'secondary'}>{locked ? <><Lock className="mr-1 h-3 w-3" />Completed</> : 'In Progress'}</Badge>}
        </div>

        {isLoading && <div className="flex justify-center py-10"><Loader2 className="h-6 w-6 animate-spin text-primary" /></div>}

        {round && round.corrections.length === 0 && (
          <p className="py-8 text-center text-sm text-muted-foreground">No open corrections to verify in this round.</p>
        )}

        <div className="space-y-3">
          {(round?.corrections || []).map((c) => (
            <CorrectionCard key={c.capaId} roundId={id} c={c} locked={!!locked} onChanged={refresh} />
          ))}
        </div>

        {round && !locked && round.corrections.length > 0 && (
          <div className="sticky bottom-0 -mx-4 border-t bg-background/95 px-4 py-3 backdrop-blur">
            <Button className="w-full" onClick={() => setShowComplete(true)}>Complete Round</Button>
          </div>
        )}
      </div>

      <Dialog open={showComplete} onOpenChange={setShowComplete}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Complete Follow-up {round?.roundNo}?</DialogTitle>
            <DialogDescription>
              {closedToBe} correction(s) marked <strong>Closed</strong> will be closed and locked. Partial / Still Open
              items stay open{round && round.roundNo < 2 ? ' and carry into Follow-up 2.' : '.'} This round can’t be edited after completing.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setShowComplete(false)} disabled={completeMutation.isPending}>Cancel</Button>
            <Button onClick={() => completeMutation.mutate()} disabled={completeMutation.isPending}>
              {completeMutation.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
              Complete Round
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </ProjectGuard>
  );
}
