import { useState, useEffect, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery, useMutation } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, Check, Loader2, RefreshCw, Building2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { groupPackagesBySection, packageOptionLabel } from '@/lib/sectionGroups';
import { periodFor, periodLabel, periodOptions, type Period } from '@/lib/periods';
import { useAppStore } from '@/store/appStore';
import { useAuthStore } from '@/store/authStore';
import { ProjectGuard } from '@/components/ProjectGuard';
import { auditService } from '@/services/audit.service';
import type { AuditType, CreateAuditForm } from '@/types';

export function NewAuditPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const currentProject = useAppStore((state) => state.currentProject);
  const currentUser = useAuthStore((state) => state.user);
  const isSuperAdmin =
    ((currentUser as any)?.role?.name || (currentUser as any)?.roleName) === 'Super Admin';
  const [step, setStep] = useState(1);
  const [formData, setFormData] = useState<CreateAuditForm>({
    packageId: 0,
    auditType: 'Full',
    checklistType: 'EHS',
    categoryIds: [],
    scheduledDate: new Date().toISOString().split('T')[0],
    contractorRep: '',
    objective: '',
    auditCriteria: '',
    auditee: '',
    department: '',
  });

  // The checklist standards the app can audit against (EHS, ISO 9001, …).
  const { data: checklistTypes = [] } = useQuery({
    queryKey: ['checklist-types'],
    queryFn: async () => (await auditService.getChecklistTypes()).data,
  });
  const activeType = checklistTypes.find((t) => t.code === formData.checklistType);

  // Prefill from an Audit Programme "Start audit" link (?packageId=&type=&programmeId=).
  useEffect(() => {
    const pid = searchParams.get('packageId');
    const type = searchParams.get('type');
    const prog = searchParams.get('programmeId');
    if (!pid && !type && !prog) return;
    setFormData((prev) => ({
      ...prev,
      ...(pid ? { packageId: parseInt(pid, 10) } : {}),
      ...(type ? { checklistType: type } : {}),
      ...(prog ? { programmeId: parseInt(prog, 10) } : {}),
      categoryIds: [],
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const { data: packages = [], isLoading: packagesLoading, isError: packagesError, refetch: refetchPackages } = useQuery({
    queryKey: ['packages', currentProject?.id],
    queryFn: async () => {
      const response = await auditService.getPackages();
      return response.data;
    },
  });

  // Categories for the CHOSEN standard only (re-fetches when the standard changes).
  const { data: categories = [], isLoading: categoriesLoading, isError: categoriesError, refetch: refetchCategories } = useQuery({
    queryKey: ['categories', formData.checklistType],
    queryFn: async () => {
      const response = await auditService.getCategories(false, undefined, formData.checklistType);
      return response.data;
    },
  });

  // The selected package's preset checklist (category ids). Empty = no template,
  // so the package falls back to "all categories" (old behavior).
  const { data: pkgTemplate } = useQuery({
    queryKey: ['package-categories', formData.packageId],
    queryFn: async () => {
      const response = await auditService.getPackageCategories(formData.packageId);
      return response.data;
    },
    enabled: formData.packageId > 0,
  });
  const templateIds = pkgTemplate?.categoryIds ?? [];

  // Detect an existing OPEN audit (Draft/In Progress) for the selected package, so
  // we can steer the auditor to resume it rather than start a duplicate.
  const { data: pkgAudits } = useQuery({
    queryKey: ['package-audits', formData.packageId],
    queryFn: async () => {
      const r = await auditService.getPackageAudits(formData.packageId);
      return r.data;
    },
    enabled: formData.packageId > 0,
  });
  // Only an open audit of the SAME standard blocks a new one (a package may have an
  // open EHS and an open ISO audit at the same time).
  const openAudit = (pkgAudits || []).find(
    (a) => (a.status === 'Draft' || a.status === 'In Progress') &&
      (a.checklistType || 'EHS') === formData.checklistType
  );

  // Apply the package's preset checklist as the smart default — once per
  // (package + standard), so it doesn't clobber the auditor's own edits afterward.
  // Only preset categories that belong to the CHOSEN standard are applied (a package's
  // EHS preset is irrelevant to an ISO audit and vice-versa).
  const appliedForPackage = useRef<string | null>(null);
  useEffect(() => {
    if (formData.packageId <= 0) {
      appliedForPackage.current = null;
      return;
    }
    // Wait until the template query has settled for THIS package.
    if (pkgTemplate === undefined) return;
    const key = `${formData.packageId}:${formData.checklistType}`;
    if (appliedForPackage.current === key) return;
    appliedForPackage.current = key;
    const cats = Array.isArray(categories) ? categories : [];
    const validPreset = (pkgTemplate?.categoryIds ?? []).filter((id) => cats.some((c) => c.id === id));
    setFormData((prev) => ({ ...prev, categoryIds: validPreset }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [formData.packageId, formData.checklistType, pkgTemplate, categories]);

  const isLoading = packagesLoading || categoriesLoading;
  const isError = packagesError || categoriesError;

  const [createError, setCreateError] = useState<string | null>(null);
  const createAuditMutation = useMutation({
    mutationFn: auditService.createAudit,
    onSuccess: (data) => {
      navigate(`/audits/${data.data.id}/execute`);
    },
    onError: (err: any) => {
      // Backstop for the duplicate-audit block (e.g. two tabs racing): show the
      // server's message and let them resume the existing audit.
      const resp = err?.response?.data;
      setCreateError(resp?.message || 'Failed to create audit. Please try again.');
      const existingId = resp?.existingAudit?.id;
      if (existingId) navigate(`/audits/${existingId}/execute`);
    },
  });

  const packagesArray = Array.isArray(packages) ? packages : [];
  const categoriesArray = Array.isArray(categories) ? categories : [];

  const selectedPackage = packagesArray.find((p) => p.id === formData.packageId);

  // Standards required for the chosen package (package override, else its section's
  // default — migration 020). null/empty = every standard is allowed.
  const requiredTypes = selectedPackage?.effectiveChecklistTypes?.length ? selectedPackage.effectiveChecklistTypes : null;
  const allowedTypes = requiredTypes ? checklistTypes.filter((t) => requiredTypes.includes(t.code)) : checklistTypes;
  const pickStandard = (value: string) => {
    const picked = checklistTypes.find((t) => t.code === value);
    setFormData((prev) => ({
      ...prev,
      checklistType: value,
      categoryIds: [],
      // Pre-fill the audit criteria with the standard name for ISO audits.
      auditCriteria: picked && picked.family === 'ISO' ? picked.name : '',
    }));
  };
  // Repeat audits (migration 021): if this package is audited on a frequency for the chosen
  // standard, the audit covers a period (Q2 …). Pre-filled from today; the auditor can change it.
  const frequency = selectedPackage?.frequencies?.[formData.checklistType || 'EHS'] || null;
  const fyStart = selectedPackage?.fyStartMonth ?? 4;
  const periodChoices = frequency ? periodOptions(frequency, fyStart) : [];
  const periodKey = (p: Period) => `${p.year}-${p.index}`;
  useEffect(() => {
    setFormData((prev) => ({ ...prev, period: frequency ? periodFor(new Date(), frequency, fyStart) : null }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [formData.packageId, formData.checklistType, frequency, fyStart]);

  // If the chosen package doesn't require the current standard, switch to one it does.
  useEffect(() => {
    if (requiredTypes && checklistTypes.length > 0 && !requiredTypes.includes(formData.checklistType || 'EHS')) {
      const first = checklistTypes.find((t) => requiredTypes.includes(t.code));
      if (first) pickStandard(first.code);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [formData.packageId, requiredTypes?.join(','), checklistTypes.length]);

  // A package's preset can span standards; only preset categories that belong to the
  // chosen standard count as "this standard's template".
  const templateIdsForType = templateIds.filter((id) => categoriesArray.some((c) => c.id === id));
  const hasTemplate = templateIdsForType.length > 0;

  // A "Full" audit means the package's PRESET checklist (its curated categories) for
  // this standard, or all of the standard's categories if the package has no template.
  const effectiveFullIds = hasTemplate ? templateIdsForType : categoriesArray.map((c) => c.id);
  const fullCategories = categoriesArray.filter((c) => effectiveFullIds.includes(c.id));

  const totalItems = formData.auditType === 'Full'
    ? fullCategories.reduce((sum, cat) => sum + (cat.itemCount || 0), 0)
    : categoriesArray
        .filter((cat) => formData.categoryIds.includes(cat.id))
        .reduce((sum, cat) => sum + (cat.itemCount || 0), 0);

  const handleCategoryToggle = (categoryId: number) => {
    setFormData((prev) => {
      // Focused audit = exactly one category: a new pick replaces the previous
      if (prev.auditType === 'Focused') {
        return {
          ...prev,
          categoryIds: prev.categoryIds.includes(categoryId) ? [] : [categoryId],
        };
      }
      return {
        ...prev,
        categoryIds: prev.categoryIds.includes(categoryId)
          ? prev.categoryIds.filter((id) => id !== categoryId)
          : [...prev.categoryIds, categoryId],
      };
    });
  };

  const handleSelectAll = () => {
    setFormData((prev) => ({
      ...prev,
      // Only the package's preset categories are selectable (or all, if no preset)
      categoryIds: fullCategories.map((cat) => cat.id),
    }));
  };

  const handleDeselectAll = () => {
    setFormData((prev) => ({
      ...prev,
      categoryIds: [],
    }));
  };

  const handleSubmit = () => {
    const submitData = {
      ...formData,
      categoryIds: formData.auditType === 'Full' ? effectiveFullIds : formData.categoryIds,
    };
    createAuditMutation.mutate(submitData);
  };

  // Only require package selection to proceed - date and contractor rep are optional
  const canProceedStep1 = formData.packageId > 0;
  // Enforce the scope rule per audit type
  const canProceedStep2 =
    formData.auditType === 'Full'
      ? true
      : formData.auditType === 'Focused'
      ? formData.categoryIds.length === 1
      : formData.categoryIds.length >= 2; // Partial
  const categoryRuleHint =
    formData.auditType === 'Focused'
      ? 'Pick exactly one category for a Focused audit.'
      : formData.auditType === 'Partial'
      ? 'Pick at least two categories for a Partial audit.'
      : '';

  // For Full audits, go directly to Review (skip category selection)
  const handleNextFromStep1 = () => {
    if (formData.auditType === 'Full') {
      setStep(3); // Skip to Review
    } else {
      setStep(2); // Go to category selection
    }
  };

  // Calculate total steps based on audit type
  const totalSteps = formData.auditType === 'Full' ? 2 : 3;
  const displayStep = formData.auditType === 'Full' && step === 3 ? 2 : step;

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-96">
        <div className="flex flex-col items-center gap-4">
          <Loader2 className="h-8 w-8 animate-spin text-primary" />
          <p className="text-muted-foreground">Loading...</p>
        </div>
      </div>
    );
  }

  if (isError) {
    return (
      <div className="flex items-center justify-center h-96">
        <Card className="w-full max-w-md">
          <CardHeader>
            <CardTitle className="text-destructive">Failed to load data</CardTitle>
            <CardDescription>
              Unable to load packages or categories from the server.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            <Button onClick={() => { refetchPackages(); refetchCategories(); }} variant="outline" className="w-full">
              <RefreshCw className="mr-2 h-4 w-4" />
              Try Again
            </Button>
            <Button onClick={() => navigate('/audits')} variant="ghost" className="w-full">
              Back to Audits
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <ProjectGuard>
    <div className="space-y-6">
      <div className="flex items-center gap-4">
        <Button variant="ghost" size="icon" onClick={() => navigate('/audits')}>
          <ArrowLeft className="h-4 w-4" />
        </Button>
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold">New Audit</h1>
          <p className="text-muted-foreground flex items-center gap-2">
            <Building2 className="h-4 w-4" />
            {currentProject?.name || 'Select a project'} | Step {displayStep} of {totalSteps}
          </p>
        </div>
      </div>

      {/* Progress indicator - simplified for Full audits */}
      <div className="flex items-center gap-2">
        {Array.from({ length: totalSteps }, (_, i) => i + 1).map((s) => (
          <div key={s} className="flex items-center">
            <div
              className={`flex h-8 w-8 items-center justify-center rounded-full text-sm font-medium ${
                s === displayStep
                  ? 'bg-primary text-primary-foreground'
                  : s < displayStep
                  ? 'bg-compliant text-white'
                  : 'bg-muted text-muted-foreground'
              }`}
            >
              {s < displayStep ? <Check className="h-4 w-4" /> : s}
            </div>
            {s < totalSteps && (
              <div
                className={`h-1 w-8 sm:w-16 ${s < displayStep ? 'bg-compliant' : 'bg-muted'}`}
              />
            )}
          </div>
        ))}
      </div>

      {/* Step 1: Package & Type */}
      {step === 1 && (
        <Card>
          <CardHeader>
            <CardTitle>Package & Audit Type</CardTitle>
            <CardDescription>
              Select the package and type of audit you want to conduct
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-6">
            {checklistTypes.length > 1 && (
              <div className="space-y-2">
                <Label>Checklist Standard *</Label>
                <Select
                  value={formData.checklistType}
                  onValueChange={pickStandard}
                  disabled={allowedTypes.length <= 1 && !!requiredTypes}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="Select a standard" />
                  </SelectTrigger>
                  <SelectContent>
                    {allowedTypes.map((t) => (
                      <SelectItem key={t.code} value={t.code}>
                        {t.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {requiredTypes && (
                  <p className="text-xs font-medium text-sky-700 dark:text-sky-300">
                    This package requires: {allowedTypes.map((t) => t.name).join(', ') || requiredTypes.join(', ')}
                  </p>
                )}
                <p className="text-xs text-muted-foreground">
                  {activeType?.family === 'ISO'
                    ? 'ISO / Quality audit — marked Conforming / Nonconformity / OFI / N/A.'
                    : 'EHS site audit — marked Compliant / Non-Compliant / N/A.'}
                </p>
              </div>
            )}

            <div className="space-y-2">
              <Label htmlFor="package">Package / Site *</Label>
              <Select
                value={formData.packageId.toString()}
                onValueChange={(value) =>
                  setFormData((prev) => ({ ...prev, packageId: parseInt(value) }))
                }
              >
                <SelectTrigger>
                  <SelectValue placeholder="Select a package" />
                </SelectTrigger>
                <SelectContent>
                  {groupPackagesBySection(packagesArray).groups.map((g) => (
                    g.label ? (
                      <SelectGroup key={g.key}>
                        <SelectLabel>{g.label}</SelectLabel>
                        {g.items.map((pkg) => (
                          <SelectItem key={pkg.id} value={pkg.id.toString()}>
                            {packageOptionLabel(pkg)}{pkg.location ? ` (${pkg.location})` : ''}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    ) : (
                      g.items.map((pkg) => (
                        <SelectItem key={pkg.id} value={pkg.id.toString()}>
                          {packageOptionLabel(pkg)}{pkg.location ? ` (${pkg.location})` : ''}
                        </SelectItem>
                      ))
                    )
                  ))}
                </SelectContent>
              </Select>
              {formData.packageId > 0 && (
                hasTemplate ? (
                  <p className="text-xs text-muted-foreground">
                    ✓ This package has a preset checklist ({fullCategories.length} categories). A Full
                    audit loads it automatically — you just follow it.
                  </p>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    No preset checklist for this package yet — a Full audit covers all categories.
                    (An admin can curate it in Project Settings → package → Checklist.)
                  </p>
                )
              )}
            </div>

            {frequency && formData.period && (
              <div className="space-y-2">
                <Label>Period *</Label>
                <Select
                  value={periodKey(formData.period)}
                  onValueChange={(v) => {
                    const p = periodChoices.find((c) => periodKey(c) === v);
                    if (p) setFormData((prev) => ({ ...prev, period: p }));
                  }}
                >
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {periodChoices.map((p) => (
                      <SelectItem key={periodKey(p)} value={periodKey(p)}>{periodLabel(p, fyStart)}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">
                  This package is audited {frequency.toLowerCase()} for {formData.checklistType || 'EHS'}. Filled from
                  today&apos;s date — change it if this audit is for a different period.
                </p>
              </div>
            )}

            {openAudit && (
              <div className="rounded-md border border-yellow-500/50 bg-yellow-500/10 px-4 py-3 text-sm">
                <p className="font-medium">⚠ This package already has an open audit</p>
                <p className="mt-1 text-muted-foreground">
                  {openAudit.auditNumber} ({openAudit.status})
                  {openAudit.auditorName ? ` — started by ${openAudit.auditorName}` : ''}.{' '}
                  {isSuperAdmin
                    ? 'Resume it, or create a parallel audit as Super Admin.'
                    : 'Resume it instead of starting a new one.'}
                </p>
                <Button
                  size="sm"
                  className="mt-2"
                  onClick={() => navigate(`/audits/${openAudit.id}/execute`)}
                >
                  Resume this audit
                </Button>
              </div>
            )}

            <div className="space-y-2">
              <Label>Audit Type *</Label>
              <div className="space-y-2">
                {[
                  { value: 'Full', label: 'Full Audit', desc: hasTemplate
                      ? `This package's preset checklist: ${fullCategories.length} categories (~${fullCategories.reduce((sum, cat) => sum + (cat.itemCount || 0), 0)} items)`
                      : `All ${categoriesArray.length} categories (~${categoriesArray.reduce((sum, cat) => sum + (cat.itemCount || 0), 0)} items) - Skip category selection` },
                  { value: 'Partial', label: 'Partial Audit', desc: 'Select 2 or more categories' },
                  { value: 'Focused', label: 'Focused Audit', desc: 'Exactly one category - deep dive' },
                ].map((type) => (
                  <label
                    key={type.value}
                    className={`flex items-start gap-3 rounded-lg border p-4 cursor-pointer transition-colors ${
                      formData.auditType === type.value
                        ? 'border-primary bg-primary/5'
                        : 'hover:bg-muted'
                    }`}
                  >
                    <input
                      type="radio"
                      name="auditType"
                      value={type.value}
                      checked={formData.auditType === type.value}
                      onChange={(e) =>
                        setFormData((prev) => ({
                          ...prev,
                          auditType: e.target.value as AuditType,
                          // Reset category selection: each type has different rules
                          categoryIds: [],
                        }))
                      }
                      className="mt-1"
                    />
                    <div>
                      <div className="font-medium">{type.label}</div>
                      <div className="text-sm text-muted-foreground">{type.desc}</div>
                    </div>
                  </label>
                ))}
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="date">Scheduled Date</Label>
                <Input
                  id="date"
                  type="date"
                  value={formData.scheduledDate}
                  onChange={(e) =>
                    setFormData((prev) => ({ ...prev, scheduledDate: e.target.value }))
                  }
                />
                <p className="text-xs text-muted-foreground">Optional - defaults to today</p>
              </div>
              <div className="space-y-2">
                <Label htmlFor="contractor">Contractor Representative</Label>
                <Input
                  id="contractor"
                  placeholder="Enter name (optional)"
                  value={formData.contractorRep}
                  onChange={(e) =>
                    setFormData((prev) => ({ ...prev, contractorRep: e.target.value }))
                  }
                />
                <p className="text-xs text-muted-foreground">Can be added later</p>
              </div>
            </div>

            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => navigate('/audits')}>
                Cancel
              </Button>
              <Button
                onClick={handleNextFromStep1}
                disabled={!canProceedStep1 || (!!openAudit && !isSuperAdmin)}
              >
                {formData.auditType === 'Full' ? 'Next: Review' : 'Next: Select Categories'}
                <ArrowRight className="ml-2 h-4 w-4" />
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Step 2: Category Selection (only for Partial/Focused) */}
      {step === 2 && (
        <Card>
          <CardHeader>
            <div className="flex items-center justify-between">
              <div>
                <CardTitle>Select Categories</CardTitle>
                <CardDescription>
                  Package: {selectedPackage ? packageOptionLabel(selectedPackage) : ''} | Type:{' '}
                  {formData.auditType}
                </CardDescription>
              </div>
              <div className="text-right">
                <div className="text-2xl font-bold">{totalItems}</div>
                <div className="text-sm text-muted-foreground">items selected</div>
              </div>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            {categoryRuleHint && (
              <div className="rounded-md bg-muted px-3 py-2 text-sm text-muted-foreground">
                {categoryRuleHint}
              </div>
            )}
            {hasTemplate && (
              <div className="rounded-md bg-primary/5 px-3 py-2 text-sm text-muted-foreground">
                Showing this package's preset checklist ({fullCategories.length} categories). Partial
                and Focused audits stay within it.
              </div>
            )}
            {/* "Select All" only makes sense for Partial (multi-category) */}
            {formData.auditType === 'Partial' && (
              <div className="flex gap-2">
                <Button variant="outline" size="sm" onClick={handleSelectAll}>
                  Select All
                </Button>
                <Button variant="outline" size="sm" onClick={handleDeselectAll}>
                  Deselect All
                </Button>
              </div>
            )}

            <div className="grid gap-2">
              {fullCategories.map((category) => (
                <label
                  key={category.id}
                  className={`flex items-center justify-between rounded-lg border p-4 cursor-pointer transition-colors ${
                    formData.categoryIds.includes(category.id)
                      ? 'border-primary bg-primary/5'
                      : 'hover:bg-muted'
                  }`}
                >
                  <div className="flex items-center gap-3">
                    <Checkbox
                      checked={formData.categoryIds.includes(category.id)}
                      onCheckedChange={() => handleCategoryToggle(category.id)}
                    />
                    <span>
                      {category.code}. {category.name}
                    </span>
                  </div>
                  <span className="text-sm text-muted-foreground">
                    ({category.itemCount} items)
                  </span>
                </label>
              ))}
            </div>

            <div className="flex justify-between gap-2">
              <Button variant="outline" onClick={() => setStep(1)}>
                <ArrowLeft className="mr-2 h-4 w-4" />
                Back
              </Button>
              <div className="flex gap-2">
                <Button variant="outline" onClick={() => navigate('/audits')}>
                  Cancel
                </Button>
                <Button onClick={() => setStep(3)} disabled={!canProceedStep2}>
                  Next: Review
                  <ArrowRight className="ml-2 h-4 w-4" />
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Step 3: Review */}
      {step === 3 && (
        <Card>
          <CardHeader>
            <CardTitle>Review & Create</CardTitle>
            <CardDescription>Review your audit setup before creating</CardDescription>
          </CardHeader>
          <CardContent className="space-y-6">
            <div className="rounded-lg border p-4 space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <div className="text-sm text-muted-foreground">Package</div>
                  <div className="font-medium">
                    {selectedPackage ? packageOptionLabel(selectedPackage) : ''}{selectedPackage?.contractorDisplay ? ` · ${selectedPackage.contractorDisplay}` : ''}
                  </div>
                  {formData.period && (
                    <div className="text-sm font-medium text-sky-700 dark:text-sky-300">
                      Period: {periodLabel(formData.period, fyStart)}
                    </div>
                  )}
                </div>
                <div>
                  <div className="text-sm text-muted-foreground">Audit Type</div>
                  <div className="font-medium">{formData.auditType}</div>
                </div>
                <div>
                  <div className="text-sm text-muted-foreground">Scheduled Date</div>
                  <div className="font-medium">{formData.scheduledDate || 'Today'}</div>
                </div>
                <div>
                  <div className="text-sm text-muted-foreground">Contractor Rep</div>
                  <div className="font-medium">{formData.contractorRep || 'Not specified'}</div>
                </div>
              </div>
              <div>
                <div className="text-sm text-muted-foreground mb-2">
                  Categories ({formData.auditType === 'Full' ? fullCategories.length : formData.categoryIds.length})
                </div>
                <div className="flex flex-wrap gap-2">
                  {formData.auditType === 'Full'
                    ? fullCategories.map((cat) => (
                        <span
                          key={cat.id}
                          className="rounded-full bg-primary/10 px-3 py-1 text-sm"
                        >
                          {cat.code}. {cat.name}
                        </span>
                      ))
                    : categoriesArray
                        .filter((cat) => formData.categoryIds.includes(cat.id))
                        .map((cat) => (
                          <span
                            key={cat.id}
                            className="rounded-full bg-primary/10 px-3 py-1 text-sm"
                          >
                            {cat.code}. {cat.name}
                          </span>
                        ))}
                </div>
              </div>
              <div className="flex items-center justify-between pt-4 border-t">
                <div className="text-sm text-muted-foreground">Total Items</div>
                <div className="text-2xl font-bold">{totalItems}</div>
              </div>
            </div>

            {activeType?.family === 'ISO' && (
              <div className="rounded-lg border p-4 space-y-3">
                <div className="text-sm font-medium">Audit Plan (ISO 19011)</div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <Label htmlFor="criteria">Audit Criteria</Label>
                    <Input id="criteria" value={formData.auditCriteria}
                      onChange={(e) => setFormData((p) => ({ ...p, auditCriteria: e.target.value }))}
                      placeholder="e.g. ISO 9001:2015" />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="auditee">Auditee / Management Rep</Label>
                    <Input id="auditee" value={formData.auditee}
                      onChange={(e) => setFormData((p) => ({ ...p, auditee: e.target.value }))}
                      placeholder="Name / organization" />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="department">Department / Process</Label>
                    <Input id="department" value={formData.department}
                      onChange={(e) => setFormData((p) => ({ ...p, department: e.target.value }))}
                      placeholder="Area in scope" />
                  </div>
                  <div className="space-y-1 sm:col-span-2">
                    <Label htmlFor="objective">Objective</Label>
                    <Input id="objective" value={formData.objective}
                      onChange={(e) => setFormData((p) => ({ ...p, objective: e.target.value }))}
                      placeholder="Purpose of this audit" />
                  </div>
                </div>
                <p className="text-xs text-muted-foreground">Optional — these appear in the Quality audit report header.</p>
              </div>
            )}

            {createError && (
              <div className="rounded-md border border-destructive/50 bg-destructive/10 px-4 py-3 text-sm text-destructive">
                {createError}
              </div>
            )}

            <div className="flex justify-between gap-2">
              <Button variant="outline" onClick={() => setStep(formData.auditType === 'Full' ? 1 : 2)}>
                <ArrowLeft className="mr-2 h-4 w-4" />
                Back
              </Button>
              <div className="flex gap-2">
                <Button variant="outline" onClick={() => navigate('/audits')}>
                  Cancel
                </Button>
                <Button
                  onClick={handleSubmit}
                  disabled={createAuditMutation.isPending}
                >
                  {createAuditMutation.isPending ? 'Creating...' : 'Create & Start Audit'}
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
    </ProjectGuard>
  );
}
