import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { BarChart3, Building2, Loader2, AlertTriangle, Lightbulb, TrendingUp, Repeat } from 'lucide-react';
import {
  BarChart, Bar, LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
} from 'recharts';
import { useAppStore } from '@/store/appStore';
import { ProjectGuard } from '@/components/ProjectGuard';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { auditService } from '@/services/audit.service';
import { analyticsService } from '@/services/analytics.service';

export function QualityAnalyticsPage() {
  const currentProject = useAppStore((s) => s.currentProject);
  const [type, setType] = useState('ISO9001');

  const { data: checklistTypes = [] } = useQuery({
    queryKey: ['checklist-types'],
    queryFn: async () => (await auditService.getChecklistTypes()).data,
  });

  const { data, isLoading } = useQuery({
    queryKey: ['quality-analytics', type, currentProject?.id],
    queryFn: async () => (await analyticsService.getQualityAnalytics(type)).data,
  });

  const summary = data?.summary;
  const cards = [
    { label: 'Audits', value: summary?.audits ?? 0, icon: BarChart3, color: 'text-primary' },
    { label: 'Avg Conformance', value: summary?.avgConformance != null ? `${summary.avgConformance}%` : '—', icon: TrendingUp, color: 'text-green-600' },
    { label: 'Nonconformities', value: summary?.totalNC ?? 0, icon: AlertTriangle, color: 'text-red-600' },
    { label: 'Opportunities (OFI)', value: summary?.totalOFI ?? 0, icon: Lightbulb, color: 'text-sky-600' },
  ];

  return (
    <ProjectGuard>
      <div className="space-y-6">
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <div>
            <h1 className="text-2xl sm:text-3xl font-bold flex items-center gap-2">
              <BarChart3 className="h-6 w-6" /> Audit Analytics
            </h1>
            <p className="text-muted-foreground flex items-center gap-2">
              <Building2 className="h-4 w-4" />
              {currentProject?.name || 'Select a project'} — findings by clause, repeat issues & conformance trend
            </p>
          </div>
          <div className="w-56">
            <Select value={type} onValueChange={setType}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {checklistTypes.map((t) => (<SelectItem key={t.code} value={t.code}>{t.name}</SelectItem>))}
              </SelectContent>
            </Select>
          </div>
        </div>

        {isLoading ? (
          <div className="flex justify-center py-16"><Loader2 className="h-8 w-8 animate-spin text-primary" /></div>
        ) : (
          <>
            {/* Summary cards */}
            <div className="grid gap-4 grid-cols-2 lg:grid-cols-4">
              {cards.map((c) => (
                <Card key={c.label}>
                  <CardContent className="flex items-center gap-3 p-4">
                    <c.icon className={`h-8 w-8 ${c.color}`} />
                    <div>
                      <div className="text-2xl font-bold">{c.value}</div>
                      <div className="text-xs text-muted-foreground">{c.label}</div>
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>

            {/* NC / OFI by clause */}
            <Card>
              <CardHeader>
                <CardTitle>Findings by Clause</CardTitle>
                <CardDescription>Nonconformities and opportunities for improvement, grouped by clause.</CardDescription>
              </CardHeader>
              <CardContent>
                {(data?.byClause?.length ?? 0) === 0 ? (
                  <p className="py-8 text-center text-sm text-muted-foreground">No findings yet for this standard.</p>
                ) : (
                  <ResponsiveContainer width="100%" height={320}>
                    <BarChart data={data?.byClause || []} margin={{ top: 8, right: 8, bottom: 8, left: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" opacity={0.3} />
                      <XAxis dataKey="code" tick={{ fontSize: 12 }} />
                      <YAxis allowDecimals={false} tick={{ fontSize: 12 }} />
                      <Tooltip formatter={(v, n) => [v, n === 'nc' ? 'Nonconformity' : 'OFI']}
                        labelFormatter={(code) => { const c = data?.byClause?.find((x) => x.code === code); return c ? `${c.code}. ${c.name}` : code; }} />
                      <Bar dataKey="nc" name="Nonconformity" fill="#dc2626" radius={[3, 3, 0, 0]} />
                      <Bar dataKey="ofi" name="OFI" fill="#0284c7" radius={[3, 3, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                )}
              </CardContent>
            </Card>

            {/* Conformance trend */}
            <Card>
              <CardHeader>
                <CardTitle>Conformance Trend</CardTitle>
                <CardDescription>Conformance % per audit over time.</CardDescription>
              </CardHeader>
              <CardContent>
                {(data?.conformanceTrend?.length ?? 0) === 0 ? (
                  <p className="py-8 text-center text-sm text-muted-foreground">No conformance data yet.</p>
                ) : (
                  <ResponsiveContainer width="100%" height={280}>
                    <LineChart data={data?.conformanceTrend || []} margin={{ top: 8, right: 12, bottom: 8, left: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" opacity={0.3} />
                      <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                      <YAxis domain={[0, 100]} tick={{ fontSize: 12 }} unit="%" />
                      <Tooltip formatter={(v) => [`${v}%`, 'Conformance']}
                        labelFormatter={(d, p) => { const a = p?.[0]?.payload; return a ? `${a.auditNumber} (${a.packageCode}) — ${d}` : d; }} />
                      <Line type="monotone" dataKey="conformance" stroke="#16a34a" strokeWidth={2} dot={{ r: 3 }} />
                    </LineChart>
                  </ResponsiveContainer>
                )}
              </CardContent>
            </Card>

            {/* Repeat nonconformities */}
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2"><Repeat className="h-4 w-4" /> Repeat Nonconformities</CardTitle>
                <CardDescription>Checkpoints marked Nonconformity in more than one audit — recurring issues to prioritise.</CardDescription>
              </CardHeader>
              <CardContent>
                {(data?.repeatNCs?.length ?? 0) === 0 ? (
                  <p className="py-8 text-center text-sm text-muted-foreground">No repeat nonconformities. 👍</p>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Clause</TableHead>
                        <TableHead>Checkpoint</TableHead>
                        <TableHead className="text-center">Times NC</TableHead>
                        <TableHead className="text-center">Packages</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {data?.repeatNCs?.map((r) => (
                        <TableRow key={r.auditItemId}>
                          <TableCell className="whitespace-nowrap font-medium">{r.standardReference || r.clauseCode}</TableCell>
                          <TableCell><span className="text-xs text-muted-foreground">{r.clauseName}</span><div>{r.auditPoint}</div></TableCell>
                          <TableCell className="text-center font-bold text-red-600">{r.ncCount}</TableCell>
                          <TableCell className="text-center">{r.packageCount}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </CardContent>
            </Card>
          </>
        )}
      </div>
    </ProjectGuard>
  );
}
