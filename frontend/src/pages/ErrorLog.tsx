import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { format as formatDate } from 'date-fns';
import { Bug } from 'lucide-react';

import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

import errorService, { type ErrorLogItem } from '@/services/error.service';

export function ErrorLogPage() {
  const [page, setPage] = useState(1);
  const [source, setSource] = useState<string>('all');
  const [expanded, setExpanded] = useState<number | null>(null);

  const { data, isLoading } = useQuery({
    queryKey: ['errors', page, source],
    queryFn: () =>
      errorService.getErrors({
        page,
        pageSize: 30,
        source: source !== 'all' ? source : undefined,
      }),
  });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="flex items-center gap-2 text-2xl font-bold">
          <Bug className="h-6 w-6" />
          Error Log
        </h1>
        <p className="text-muted-foreground">
          Automatically recorded backend errors and app crashes. Newest first.
        </p>
      </div>

      <Card>
        <CardContent className="pt-6">
          <div className="grid max-w-xs gap-2">
            <Label>Source</Label>
            <Select
              value={source}
              onValueChange={(v) => {
                setPage(1);
                setSource(v);
              }}
            >
              <SelectTrigger>
                <SelectValue placeholder="All" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All sources</SelectItem>
                <SelectItem value="backend">Backend (server)</SelectItem>
                <SelectItem value="frontend">Frontend (app crash)</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{data ? `${data.total} errors` : 'Errors'}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {isLoading ? (
            <div className="flex justify-center py-8">Loading...</div>
          ) : data && data.data.length > 0 ? (
            <>
              {data.data.map((e: ErrorLogItem) => (
                <div key={e.id} className="rounded-lg border p-3 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant={e.source === 'backend' ? 'destructive' : 'secondary'}>
                      {e.source}
                    </Badge>
                    {e.statusCode ? <Badge variant="outline">{e.statusCode}</Badge> : null}
                    {e.method ? <span className="text-xs text-muted-foreground">{e.method}</span> : null}
                    <span className="text-xs text-muted-foreground">
                      {formatDate(new Date(e.createdAt), 'dd MMM yyyy HH:mm:ss')}
                    </span>
                    {e.userName ? (
                      <span className="text-xs text-muted-foreground">· {e.userName}</span>
                    ) : null}
                  </div>
                  <div className="mt-1 font-medium">{e.message || '(no message)'}</div>
                  {e.url ? <div className="mt-1 break-all text-xs text-muted-foreground">{e.url}</div> : null}
                  {e.stack ? (
                    <>
                      <button
                        type="button"
                        className="mt-2 text-xs text-primary underline"
                        onClick={() => setExpanded(expanded === e.id ? null : e.id)}
                      >
                        {expanded === e.id ? 'Hide' : 'Show'} stack trace
                      </button>
                      {expanded === e.id && (
                        <pre className="mt-2 max-h-64 overflow-auto rounded bg-muted p-2 text-xs">
                          {e.stack}
                        </pre>
                      )}
                    </>
                  ) : null}
                </div>
              ))}

              {data.totalPages > 1 && (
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
          ) : (
            <div className="py-8 text-center text-muted-foreground">
              No errors recorded 🎉
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

export default ErrorLogPage;
