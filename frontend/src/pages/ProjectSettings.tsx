import { useState, useEffect } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  Save,
  Users,
  Settings,
  UserPlus,
  Trash2,
  Star,
  Search,
  Package as PackageIcon,
  Plus,
  Edit,
  ListChecks,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import projectService, { UpdateProjectData, ProjectUser } from '@/services/project.service';
import settingsService from '@/services/settings.service';
import { auditService } from '@/services/audit.service';
import { sectionService, sectionLabel } from '@/services/section.service';
import { groupPackagesBySection } from '@/lib/sectionGroups';
import api from '@/services/api';
import type { Package, ApiResponse, ProjectSection } from '@/types';

interface PackageFormData {
  code: string;
  name: string;
  location?: string;
  description?: string;
  contractorName?: string;
  status?: 'Active' | 'Inactive';
  sectionId?: number | null;
  checklistTypes?: string[] | null; // null = follow the section's standards
  frequencies?: Record<string, string>; // per standard: Quarterly / Half-yearly / Yearly (migration 021)
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const FREQUENCY_OPTIONS = ['Quarterly', 'Half-yearly', 'Yearly'];

// Section form (migration 020): a part of the project (km stretch, tower, hall, platform …)
// owned by ONE contractor, with the
// default standards its contract requires (none ticked = all standards).
interface SectionFormData {
  code: string;
  name: string;
  contractorName: string;
  checklistTypes: string[];
}
const EMPTY_SECTION: SectionFormData = { code: '', name: '', contractorName: '', checklistTypes: [] };
const toSectionPayload = (f: SectionFormData) => ({
  code: f.code.trim(),
  name: f.name.trim(),
  contractorName: f.contractorName.trim() || null,
  checklistTypes: f.checklistTypes.length ? f.checklistTypes : null,
});

export function ProjectSettingsPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const projectId = parseInt(id || '0');

  // General settings state
  const [formData, setFormData] = useState<UpdateProjectData>({
    name: '',
    description: '',
    clientName: '',
    location: '',
    startDate: '',
    endDate: '',
    status: 'Active',
  });
  const [errors, setErrors] = useState<Record<string, string>>({});

  // User management state
  const [searchTerm, setSearchTerm] = useState('');
  const [showAddDialog, setShowAddDialog] = useState(false);
  const [showRemoveDialog, setShowRemoveDialog] = useState(false);
  const [selectedUserId, setSelectedUserId] = useState<string>('');
  const [userToRemove, setUserToRemove] = useState<ProjectUser | null>(null);
  const [userError, setUserError] = useState<string | null>(null);

  // Package management state
  const [showPackageDialog, setShowPackageDialog] = useState(false);
  const [editingPackage, setEditingPackage] = useState<Package | null>(null);
  const [packageFormData, setPackageFormData] = useState<PackageFormData>({
    code: '',
    name: '',
  });
  const [packageError, setPackageError] = useState<string | null>(null);
  const [packageSuccess, setPackageSuccess] = useState<string | null>(null);

  // Per-package preset checklist editor state
  const [checklistPackage, setChecklistPackage] = useState<Package | null>(null);
  const [checklistSelected, setChecklistSelected] = useState<Set<number>>(new Set());
  const [checklistError, setChecklistError] = useState<string | null>(null);

  // Fetch project data
  const { data: project, isLoading: projectLoading } = useQuery({
    queryKey: ['project', projectId],
    queryFn: () => projectService.getProject(projectId),
    enabled: projectId > 0,
  });

  // Fetch project users
  const { data: projectUsers, isLoading: usersLoading } = useQuery({
    queryKey: ['project-users', projectId],
    queryFn: () => projectService.getProjectUsers(projectId),
    enabled: projectId > 0,
  });

  // Fetch all users for the add dialog
  const { data: allUsersData } = useQuery({
    queryKey: ['users'],
    queryFn: () => settingsService.getUsers({ pageSize: 100 }),
  });

  // Fetch packages for this project
  const { data: packagesData, isLoading: packagesLoading } = useQuery({
    queryKey: ['packages', projectId],
    queryFn: async () => {
      const response = await api.get<ApiResponse<Package[]>>('/packages', {
        headers: { 'X-Project-Id': projectId.toString() },
      });
      return response.data.data;
    },
    enabled: projectId > 0,
  });

  // Sections for this project (optional grouping level for packages).
  const { data: sections = [] } = useQuery({
    queryKey: ['sections', projectId],
    queryFn: async () => (await sectionService.getSections(projectId)).data,
    enabled: projectId > 0,
  });

  // Section management dialog state
  const [showSectionDialog, setShowSectionDialog] = useState(false);
  const [editingSection, setEditingSection] = useState<ProjectSection | null>(null);
  const [sectionForm, setSectionForm] = useState<SectionFormData>(EMPTY_SECTION);

  // The audit standards (EHS / ISO 9001 / …) — for "standards required" pickers.
  const { data: checklistTypes = [] } = useQuery({
    queryKey: ['checklist-types'],
    queryFn: async () => (await auditService.getChecklistTypes()).data,
  });
  const typeName = (code: string) => checklistTypes.find((t) => t.code === code)?.name || code;
  const [sectionError, setSectionError] = useState<string | null>(null);

  const invalidateSections = () => {
    queryClient.invalidateQueries({ queryKey: ['sections', projectId] });
    queryClient.invalidateQueries({ queryKey: ['packages', projectId] });
  };
  const createSectionMutation = useMutation({
    mutationFn: (data: SectionFormData) => sectionService.createSection({ ...toSectionPayload(data), projectId }),
    onSuccess: () => { invalidateSections(); setSectionForm(EMPTY_SECTION); setSectionError(null); },
    onError: (e: any) => setSectionError(e?.response?.data?.message || 'Failed to save section'),
  });
  const updateSectionMutation = useMutation({
    mutationFn: ({ id, data }: { id: number; data: SectionFormData }) => sectionService.updateSection(id, { ...toSectionPayload(data), projectId }),
    onSuccess: () => { invalidateSections(); setEditingSection(null); setSectionForm(EMPTY_SECTION); setSectionError(null); },
    onError: (e: any) => setSectionError(e?.response?.data?.message || 'Failed to update section'),
  });
  const deleteSectionMutation = useMutation({
    mutationFn: (id: number) => sectionService.deleteSection(id, projectId),
    onSuccess: () => { invalidateSections(); setSectionError(null); },
    onError: (e: any) => setSectionError(e?.response?.data?.message || 'Failed to delete section'),
  });

  // All audit categories (for the per-package checklist editor)
  const { data: allCategories } = useQuery({
    queryKey: ['audit-categories'],
    queryFn: async () => {
      const response = await auditService.getCategories();
      return response.data;
    },
  });

  // The package currently being edited: load its existing preset checklist
  const { data: checklistTemplate } = useQuery({
    queryKey: ['package-categories', checklistPackage?.id],
    queryFn: async () => {
      const response = await auditService.getPackageCategories(checklistPackage!.id);
      return response.data;
    },
    enabled: !!checklistPackage,
  });
  useEffect(() => {
    if (checklistPackage && checklistTemplate) {
      setChecklistSelected(new Set(checklistTemplate.categoryIds));
    }
  }, [checklistPackage, checklistTemplate]);

  const saveChecklistMutation = useMutation({
    mutationFn: ({ packageId, categoryIds }: { packageId: number; categoryIds: number[] }) =>
      auditService.setPackageCategories(packageId, categoryIds),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['package-categories'] });
      setChecklistPackage(null);
      setChecklistError(null);
      setPackageSuccess('Package checklist saved');
      setTimeout(() => setPackageSuccess(null), 3000);
    },
    onError: (err: any) => {
      setChecklistError(err?.response?.data?.message || 'Failed to save checklist');
    },
  });

  const toggleChecklistCategory = (categoryId: number) => {
    setChecklistSelected((prev) => {
      const next = new Set(prev);
      if (next.has(categoryId)) next.delete(categoryId);
      else next.add(categoryId);
      return next;
    });
  };

  // Update form when project loads
  useEffect(() => {
    if (project) {
      const status = project.status === 'Deleted' ? 'Inactive' : project.status;
      setFormData({
        name: project.name,
        description: project.description || '',
        clientName: project.clientName || '',
        location: project.location || '',
        startDate: project.startDate ? project.startDate.split('T')[0] : '',
        endDate: project.endDate ? project.endDate.split('T')[0] : '',
        status: status as 'Active' | 'Inactive' | 'Completed',
        fyStartMonth: project.fyStartMonth ?? 4,
      });
    }
  }, [project]);

  // Get users not already assigned to this project
  const availableUsers = allUsersData?.data?.filter(
    (user) => !projectUsers?.some((pu) => pu.userId === user.id)
  ) || [];

  // Filter users by search term
  const filteredUsers = projectUsers?.filter(
    (user) =>
      user.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
      user.email.toLowerCase().includes(searchTerm.toLowerCase()) ||
      user.roleName.toLowerCase().includes(searchTerm.toLowerCase())
  ) || [];

  // Update project mutation
  const updateMutation = useMutation({
    mutationFn: (data: UpdateProjectData) => projectService.updateProject(projectId, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['projects'] });
      queryClient.invalidateQueries({ queryKey: ['project', projectId] });
      setErrors({ _success: 'Project updated successfully' });
      setTimeout(() => setErrors({}), 3000);
    },
    onError: (error: any) => {
      if (error.response?.data?.errors) {
        const fieldErrors: Record<string, string> = {};
        error.response.data.errors.forEach((err: any) => {
          fieldErrors[err.path] = err.msg;
        });
        setErrors(fieldErrors);
      } else {
        setErrors({ _general: error.response?.data?.message || 'Failed to update project' });
      }
    },
  });

  // User mutations
  const assignMutation = useMutation({
    mutationFn: (userId: number) => projectService.assignUser(projectId, userId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['project-users', projectId] });
      queryClient.invalidateQueries({ queryKey: ['project', projectId] });
      setShowAddDialog(false);
      setSelectedUserId('');
      setUserError(null);
    },
    onError: (err: any) => {
      setUserError(err.response?.data?.message || 'Failed to assign user');
    },
  });

  const removeMutation = useMutation({
    mutationFn: (userId: number) => projectService.removeUser(projectId, userId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['project-users', projectId] });
      queryClient.invalidateQueries({ queryKey: ['project', projectId] });
      setShowRemoveDialog(false);
      setUserToRemove(null);
      setUserError(null);
    },
    onError: (err: any) => {
      setUserError(err.response?.data?.message || 'Failed to remove user');
    },
  });

  const setDefaultMutation = useMutation({
    mutationFn: (userId: number) => projectService.setDefaultProject(projectId, userId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['project-users', projectId] });
    },
  });

  // Package mutations
  const createPackageMutation = useMutation({
    mutationFn: async (data: PackageFormData) => {
      // Belt-and-suspenders: pin the project in the BODY (backend prefers
      // body.projectId over the X-Project-Id header) AND set the header. Either
      // alone is enough; together the package can't be filed under the wrong
      // project even if the header logic ever regresses.
      const response = await api.post<ApiResponse<Package>>(
        '/packages',
        { ...data, projectId },
        { headers: { 'X-Project-Id': projectId.toString() } }
      );
      return response.data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['packages', projectId] });
      queryClient.invalidateQueries({ queryKey: ['project', projectId] });
      setShowPackageDialog(false);
      setPackageFormData({ code: '', name: '' });
      setPackageError(null);
      setPackageSuccess('Package created successfully');
      setTimeout(() => setPackageSuccess(null), 3000);
    },
    onError: (err: any) => {
      setPackageError(err.response?.data?.message || 'Failed to create package');
    },
  });

  const updatePackageMutation = useMutation({
    mutationFn: async ({ id, data }: { id: number; data: Partial<PackageFormData> }) => {
      await api.put(`/packages/${id}`, data);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['packages', projectId] });
      setShowPackageDialog(false);
      setEditingPackage(null);
      setPackageFormData({ code: '', name: '' });
      setPackageError(null);
      setPackageSuccess('Package updated successfully');
      setTimeout(() => setPackageSuccess(null), 3000);
    },
    onError: (err: any) => {
      setPackageError(err.response?.data?.message || 'Failed to update package');
    },
  });

  // Handlers
  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    const { name, value } = e.target;
    setFormData((prev) => ({ ...prev, [name]: value }));
    if (errors[name]) {
      setErrors((prev) => ({ ...prev, [name]: '' }));
    }
  };

  const handleStatusChange = (value: string) => {
    setFormData((prev) => ({ ...prev, status: value as 'Active' | 'Inactive' | 'Completed' }));
  };

  const validate = (): boolean => {
    const newErrors: Record<string, string> = {};
    if (!formData.name?.trim()) {
      newErrors.name = 'Project name is required';
    }
    if (formData.startDate && formData.endDate) {
      if (new Date(formData.endDate) < new Date(formData.startDate)) {
        newErrors.endDate = 'End date must be after start date';
      }
    }
    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (validate()) {
      const dataToSubmit: UpdateProjectData = {
        ...formData,
        description: formData.description || undefined,
        clientName: formData.clientName || undefined,
        location: formData.location || undefined,
        startDate: formData.startDate || undefined,
        endDate: formData.endDate || undefined,
      };
      updateMutation.mutate(dataToSubmit);
    }
  };

  const handleAddUser = () => {
    if (selectedUserId) {
      assignMutation.mutate(parseInt(selectedUserId));
    }
  };

  const handleRemoveUser = (user: ProjectUser) => {
    setUserToRemove(user);
    setShowRemoveDialog(true);
    setUserError(null);
  };

  const confirmRemove = () => {
    if (userToRemove) {
      removeMutation.mutate(userToRemove.userId);
    }
  };

  const handleSetDefault = (userId: number) => {
    setDefaultMutation.mutate(userId);
  };

  // Package handlers
  const handleOpenCreatePackage = () => {
    setEditingPackage(null);
    setPackageFormData({ code: '', name: '', sectionId: null });
    setPackageError(null);
    setShowPackageDialog(true);
  };

  const handleOpenEditPackage = (pkg: Package) => {
    setEditingPackage(pkg);
    setPackageFormData({
      code: pkg.code,
      name: pkg.name,
      location: pkg.location ?? undefined,
      description: pkg.description ?? undefined,
      contractorName: pkg.contractorName ?? undefined,
      status: pkg.status,
      sectionId: pkg.sectionId ?? null,
      checklistTypes: pkg.checklistTypes?.length ? pkg.checklistTypes : null,
      frequencies: { ...(pkg.frequencies || {}) },
    });
    setPackageError(null);
    setShowPackageDialog(true);
  };

  const selectedPkgSection = sections.find((s) => s.id === packageFormData.sectionId) || null;
  // Standards this package can be audited against (own override → section default → all).
  const pkgStandardCodes = packageFormData.checklistTypes?.length
    ? packageFormData.checklistTypes
    : selectedPkgSection?.checklistTypes?.length ? selectedPkgSection.checklistTypes : null;
  const pkgStandards = pkgStandardCodes ? checklistTypes.filter((t) => pkgStandardCodes.includes(t.code)) : checklistTypes;

  const handlePackageFormChange = (
    e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>
  ) => {
    const { name, value } = e.target;
    setPackageFormData((prev) => ({ ...prev, [name]: value }));
  };

  const handlePackageSubmit = () => {
    if (!packageFormData.code || !packageFormData.name) {
      setPackageError('Code and Name are required');
      return;
    }

    if (editingPackage) {
      updatePackageMutation.mutate({
        id: editingPackage.id,
        data: packageFormData,
      });
    } else {
      createPackageMutation.mutate(packageFormData);
    }
  };

  const handleTogglePackageStatus = (pkg: Package) => {
    updatePackageMutation.mutate({
      id: pkg.id,
      data: { status: pkg.status === 'Active' ? 'Inactive' : 'Active' },
    });
  };

  const isLoading = projectLoading || usersLoading;

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary"></div>
      </div>
    );
  }

  if (!project) {
    return (
      <div className="space-y-6">
        <div className="flex items-center gap-4">
          <Button variant="ghost" size="icon" onClick={() => navigate('/projects')}>
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <div>
            <h1 className="text-2xl font-bold tracking-tight">Project Not Found</h1>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center gap-4">
        <Button variant="ghost" size="icon" onClick={() => navigate('/projects')}>
          <ArrowLeft className="h-4 w-4" />
        </Button>
        <div className="flex-1">
          <h1 className="text-2xl font-bold tracking-tight">Project Settings</h1>
          <p className="text-muted-foreground">
            {project.name} ({project.code})
          </p>
        </div>
        <Badge variant={project.status === 'Active' ? 'default' : 'secondary'}>
          {project.status}
        </Badge>
      </div>

      {/* Tabs */}
      <Tabs defaultValue="general" className="space-y-4">
        <TabsList className="grid w-full grid-cols-3 sm:inline-flex sm:w-auto">
          <TabsTrigger value="general" className="gap-2">
            <Settings className="h-4 w-4" />
            General
          </TabsTrigger>
          <TabsTrigger value="packages" className="gap-2">
            <PackageIcon className="h-4 w-4" />
            Packages ({packagesData?.length || 0})
          </TabsTrigger>
          <TabsTrigger value="users" className="gap-2">
            <Users className="h-4 w-4" />
            Users ({projectUsers?.length || 0})
          </TabsTrigger>
        </TabsList>

        {/* General Settings Tab */}
        <TabsContent value="general">
          <form onSubmit={handleSubmit}>
            <Card>
              <CardHeader>
                <CardTitle>Project Details</CardTitle>
                <CardDescription>
                  Update the project information
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-6">
                {errors._general && (
                  <div className="text-sm text-destructive bg-destructive/10 p-3 rounded-md">
                    {errors._general}
                  </div>
                )}
                {errors._success && (
                  <div className="text-sm text-green-700 bg-green-100 p-3 rounded-md">
                    {errors._success}
                  </div>
                )}

                <div className="grid gap-6 md:grid-cols-2">
                  <div className="space-y-2">
                    <Label htmlFor="code">Project Code</Label>
                    <Input id="code" value={project.code} disabled className="bg-muted" />
                    <p className="text-xs text-muted-foreground">Code cannot be changed</p>
                  </div>

                  <div className="space-y-2">
                    <Label htmlFor="status">Status</Label>
                    <Select value={formData.status} onValueChange={handleStatusChange}>
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="Active">Active</SelectItem>
                        <SelectItem value="Inactive">Inactive</SelectItem>
                        <SelectItem value="Completed">Completed</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                <div className="space-y-2">
                  <Label htmlFor="name">
                    Project Name <span className="text-destructive">*</span>
                  </Label>
                  <Input
                    id="name"
                    name="name"
                    value={formData.name}
                    onChange={handleChange}
                    className={errors.name ? 'border-destructive' : ''}
                  />
                  {errors.name && <p className="text-sm text-destructive">{errors.name}</p>}
                </div>

                <div className="space-y-2">
                  <Label htmlFor="description">Description</Label>
                  <Textarea
                    id="description"
                    name="description"
                    value={formData.description}
                    onChange={handleChange}
                    rows={3}
                  />
                </div>

                <div className="grid gap-6 md:grid-cols-2">
                  <div className="space-y-2">
                    <Label htmlFor="clientName">Client Name</Label>
                    <Input
                      id="clientName"
                      name="clientName"
                      value={formData.clientName}
                      onChange={handleChange}
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="location">Location</Label>
                    <Input
                      id="location"
                      name="location"
                      value={formData.location}
                      onChange={handleChange}
                    />
                  </div>
                </div>

                <div className="grid gap-6 md:grid-cols-2">
                  <div className="space-y-2">
                    <Label>Year starts in</Label>
                    <Select
                      value={String(formData.fyStartMonth ?? 4)}
                      onValueChange={(v) => setFormData((prev) => ({ ...prev, fyStartMonth: parseInt(v) }))}
                    >
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {MONTHS.map((m, i) => (
                          <SelectItem key={m} value={String(i + 1)}>
                            {m}{i === 3 ? ' (financial year Apr–Mar)' : i === 0 ? ' (calendar year)' : ''}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <p className="text-xs text-muted-foreground">
                      Used for audit periods: with April, Q1 = Apr–Jun; with January, Q1 = Jan–Mar.
                    </p>
                  </div>
                </div>

                <div className="grid gap-6 md:grid-cols-2">
                  <div className="space-y-2">
                    <Label htmlFor="startDate">Start Date</Label>
                    <Input
                      id="startDate"
                      name="startDate"
                      type="date"
                      value={formData.startDate}
                      onChange={handleChange}
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="endDate">End Date</Label>
                    <Input
                      id="endDate"
                      name="endDate"
                      type="date"
                      value={formData.endDate}
                      onChange={handleChange}
                      className={errors.endDate ? 'border-destructive' : ''}
                    />
                    {errors.endDate && <p className="text-sm text-destructive">{errors.endDate}</p>}
                  </div>
                </div>

                <div className="flex justify-end pt-4">
                  <Button type="submit" disabled={updateMutation.isPending}>
                    <Save className="h-4 w-4 mr-2" />
                    {updateMutation.isPending ? 'Saving...' : 'Save Changes'}
                  </Button>
                </div>
              </CardContent>
            </Card>
          </form>
        </TabsContent>

        {/* Packages Tab */}
        <TabsContent value="packages">
          <Card>
            <CardHeader>
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <CardTitle>Project Packages</CardTitle>
                  <CardDescription>
                    Packages (sites) of this project. Split a project into Sections — each a part of the job (a stretch, tower, block, hall, platform …) given to one contractor. The same package codes can repeat in every section.
                  </CardDescription>
                </div>
                <div className="flex gap-2">
                  <Button variant="outline" onClick={() => { setEditingSection(null); setSectionForm(EMPTY_SECTION); setSectionError(null); setShowSectionDialog(true); }}>
                    <Plus className="h-4 w-4 mr-2" />
                    Manage Sections
                  </Button>
                  <Button onClick={handleOpenCreatePackage}>
                    <Plus className="h-4 w-4 mr-2" />
                    Add Package
                  </Button>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              {packageSuccess && (
                <div className="text-sm text-green-700 bg-green-100 p-3 rounded-md mb-4">
                  {packageSuccess}
                </div>
              )}
              {packagesLoading ? (
                <div className="flex justify-center py-8">Loading...</div>
              ) : !packagesData || packagesData.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-12">
                  <PackageIcon className="h-12 w-12 text-muted-foreground mb-4" />
                  <h3 className="text-lg font-medium">No packages yet</h3>
                  <p className="text-muted-foreground mb-4">
                    Add construction packages to this project
                  </p>
                  <Button onClick={handleOpenCreatePackage}>
                    <Plus className="h-4 w-4 mr-2" />
                    Add Package
                  </Button>
                </div>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Code</TableHead>
                      <TableHead>Name</TableHead>
                      <TableHead>Location</TableHead>
                      <TableHead>Contractor</TableHead>
                      <TableHead>Standards</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead className="text-right">Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {groupPackagesBySection(packagesData).groups.flatMap((g) => [
                      ...(g.label ? [
                        <TableRow key={`hdr-${g.key}`} className="bg-muted/50 hover:bg-muted/50">
                          <TableCell colSpan={7} className="py-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                            {g.label}
                          </TableCell>
                        </TableRow>,
                      ] : []),
                      ...g.items.map((pkg) => (
                      <TableRow key={pkg.id}>
                        <TableCell className="font-medium">{pkg.code}</TableCell>
                        <TableCell>{pkg.name}</TableCell>
                        <TableCell>{pkg.location || '-'}</TableCell>
                        <TableCell>
                          {pkg.contractorDisplay || '-'}
                          {pkg.contractorName && pkg.sectionContractor && pkg.contractorName.trim() !== pkg.sectionContractor.trim() && (
                            <span className="ml-1 text-xs text-muted-foreground">(own)</span>
                          )}
                        </TableCell>
                        <TableCell className="text-xs">
                          {pkg.effectiveChecklistTypes?.length
                            ? pkg.effectiveChecklistTypes.map((c) => (pkg.frequencies?.[c] ? `${c} (${pkg.frequencies[c]})` : c)).join(', ')
                            : <span className="text-muted-foreground">All</span>}
                          {!pkg.effectiveChecklistTypes?.length && Object.keys(pkg.frequencies || {}).length > 0 && (
                            <div className="text-muted-foreground">
                              {Object.entries(pkg.frequencies || {}).map(([c, f]) => `${c} ${f}`).join(', ')}
                            </div>
                          )}
                          {pkg.checklistTypes?.length ? <span className="ml-1 text-muted-foreground">(custom)</span> : null}
                        </TableCell>
                        <TableCell>
                          <Badge
                            variant={pkg.status === 'Active' ? 'default' : 'secondary'}
                            className="cursor-pointer"
                            onClick={() => handleTogglePackageStatus(pkg)}
                          >
                            {pkg.status}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-right">
                          <Button
                            variant="ghost"
                            size="icon"
                            title="Edit checklist (categories for this package)"
                            onClick={() => { setChecklistError(null); setChecklistPackage(pkg); }}
                          >
                            <ListChecks className="h-4 w-4" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            title="Edit package details"
                            onClick={() => handleOpenEditPackage(pkg)}
                          >
                            <Edit className="h-4 w-4" />
                          </Button>
                        </TableCell>
                      </TableRow>
                    )),
                    ])}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* Users Tab */}
        <TabsContent value="users">
          <Card>
            <CardHeader>
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <CardTitle>Project Users</CardTitle>
                  <CardDescription>
                    Manage who has access to this project
                  </CardDescription>
                </div>
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-4 w-full sm:w-auto">
                  <div className="relative w-full sm:w-64">
                    <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                    <Input
                      placeholder="Search users..."
                      value={searchTerm}
                      onChange={(e) => setSearchTerm(e.target.value)}
                      className="pl-8"
                    />
                  </div>
                  <Button onClick={() => { setShowAddDialog(true); setUserError(null); }}>
                    <UserPlus className="h-4 w-4 mr-2" />
                    Add User
                  </Button>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              {filteredUsers.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-12">
                  <Users className="h-12 w-12 text-muted-foreground mb-4" />
                  <h3 className="text-lg font-medium">No users assigned</h3>
                  <p className="text-muted-foreground mb-4">
                    Add users to give them access to this project
                  </p>
                  <Button onClick={() => setShowAddDialog(true)}>
                    <UserPlus className="h-4 w-4 mr-2" />
                    Add User
                  </Button>
                </div>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>User</TableHead>
                      <TableHead>Role</TableHead>
                      <TableHead className="text-center">Default Project</TableHead>
                      <TableHead className="text-right">Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filteredUsers.map((user) => (
                      <TableRow key={user.id}>
                        <TableCell>
                          <div>
                            <div className="font-medium">{user.name}</div>
                            <div className="text-sm text-muted-foreground">{user.email}</div>
                          </div>
                        </TableCell>
                        <TableCell>
                          <Badge variant="outline">{user.roleName}</Badge>
                        </TableCell>
                        <TableCell className="text-center">
                          {user.isDefault ? (
                            <Badge variant="default" className="bg-amber-500">
                              <Star className="h-3 w-3 mr-1" />
                              Default
                            </Badge>
                          ) : (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => handleSetDefault(user.userId)}
                              disabled={setDefaultMutation.isPending}
                            >
                              Set as Default
                            </Button>
                          )}
                        </TableCell>
                        <TableCell className="text-right">
                          <Button
                            variant="ghost"
                            size="icon"
                            onClick={() => handleRemoveUser(user)}
                            className="text-destructive hover:text-destructive"
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {/* Add User Dialog */}
      <Dialog open={showAddDialog} onOpenChange={setShowAddDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add User to Project</DialogTitle>
            <DialogDescription>
              Select a user to give them access to {project.name}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            {userError && (
              <div className="text-sm text-destructive bg-destructive/10 p-3 rounded-md">
                {userError}
              </div>
            )}
            <div className="space-y-2">
              <Label>Select User</Label>
              {availableUsers.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  All users are already assigned to this project
                </p>
              ) : (
                <Select value={selectedUserId} onValueChange={setSelectedUserId}>
                  <SelectTrigger>
                    <SelectValue placeholder="Choose a user..." />
                  </SelectTrigger>
                  <SelectContent>
                    {availableUsers.map((user) => (
                      <SelectItem key={user.id} value={user.id.toString()}>
                        <div className="flex items-center gap-2">
                          <span>{user.name}</span>
                          <span className="text-muted-foreground">({user.role.name})</span>
                        </div>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowAddDialog(false)}>
              Cancel
            </Button>
            <Button
              onClick={handleAddUser}
              disabled={!selectedUserId || assignMutation.isPending}
            >
              {assignMutation.isPending ? 'Adding...' : 'Add User'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Remove User Dialog */}
      <Dialog open={showRemoveDialog} onOpenChange={setShowRemoveDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Remove User</DialogTitle>
            <DialogDescription>
              Are you sure you want to remove {userToRemove?.name} from {project.name}?
              They will lose access to all project data.
            </DialogDescription>
          </DialogHeader>
          {userError && (
            <div className="text-sm text-destructive bg-destructive/10 p-3 rounded-md">
              {userError}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowRemoveDialog(false)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={confirmRemove}
              disabled={removeMutation.isPending}
            >
              {removeMutation.isPending ? 'Removing...' : 'Remove User'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Create/Edit Package Dialog */}
      <Dialog open={showPackageDialog} onOpenChange={setShowPackageDialog}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {editingPackage ? 'Edit Package' : 'Add New Package'}
            </DialogTitle>
            <DialogDescription>
              {editingPackage
                ? 'Update package details'
                : `Create a new construction package for ${project.name}`}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            {packageError && (
              <div className="text-sm text-destructive bg-destructive/10 p-3 rounded-md">
                {packageError}
              </div>
            )}
            {sections.length > 0 && (
              <div className="space-y-2">
                <Label>Section</Label>
                <Select
                  value={packageFormData.sectionId ? String(packageFormData.sectionId) : 'none'}
                  onValueChange={(v) =>
                    setPackageFormData((prev) => ({ ...prev, sectionId: v === 'none' ? null : parseInt(v) }))
                  }
                >
                  <SelectTrigger>
                    <SelectValue placeholder="No section" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">— No section —</SelectItem>
                    {sections.map((s) => (
                      <SelectItem key={s.id} value={String(s.id)}>{sectionLabel(s)}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">
                  The package code only has to be unique inside its section (Package 1 can exist in every section).
                </p>
              </div>
            )}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label>Package Code *</Label>
                <Input
                  name="code"
                  value={packageFormData.code}
                  onChange={handlePackageFormChange}
                  placeholder="e.g., C1"
                  disabled={!!editingPackage}
                />
              </div>
              <div className="space-y-2">
                <Label>Status</Label>
                <Select
                  value={packageFormData.status || 'Active'}
                  onValueChange={(v) =>
                    setPackageFormData((prev) => ({
                      ...prev,
                      status: v as 'Active' | 'Inactive',
                    }))
                  }
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="Active">Active</SelectItem>
                    <SelectItem value="Inactive">Inactive</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="space-y-2">
              <Label>Package Name *</Label>
              <Input
                name="name"
                value={packageFormData.name}
                onChange={handlePackageFormChange}
                placeholder="e.g., Vadodara Corridor"
              />
            </div>
            <div className="space-y-2">
              <Label>Location</Label>
              <Input
                name="location"
                value={packageFormData.location || ''}
                onChange={handlePackageFormChange}
                placeholder="e.g., Vadodara, Gujarat"
              />
            </div>
            <div className="space-y-2">
              <Label>Contractor Name</Label>
              <Input
                name="contractorName"
                value={packageFormData.contractorName || ''}
                onChange={handlePackageFormChange}
                placeholder={selectedPkgSection?.contractorName
                  ? `Leave blank to use the section's contractor (${selectedPkgSection.contractorName})`
                  : 'e.g., L&T Construction'}
              />
            </div>
            <div className="space-y-2">
              <Label>Standards to audit</Label>
              <div className="flex flex-wrap gap-4 text-sm">
                <label className="flex items-center gap-2">
                  <input type="radio" className="h-4 w-4" checked={!packageFormData.checklistTypes}
                    onChange={() => setPackageFormData((prev) => ({ ...prev, checklistTypes: null }))} />
                  {selectedPkgSection
                    ? `Follow section (${selectedPkgSection.checklistTypes?.length ? selectedPkgSection.checklistTypes.join(', ') : 'all'})`
                    : 'All standards'}
                </label>
                <label className="flex items-center gap-2">
                  <input type="radio" className="h-4 w-4" checked={!!packageFormData.checklistTypes}
                    onChange={() => setPackageFormData((prev) => ({
                      ...prev,
                      checklistTypes: prev.checklistTypes ?? (selectedPkgSection?.checklistTypes?.length ? [...selectedPkgSection.checklistTypes] : ['EHS']),
                    }))} />
                  Custom for this package
                </label>
              </div>
              {packageFormData.checklistTypes && (
                <div className="flex flex-wrap gap-3 rounded-md border p-2">
                  {checklistTypes.map((t) => (
                    <label key={t.code} className="flex items-center gap-2 text-sm">
                      <input type="checkbox" className="h-4 w-4"
                        checked={packageFormData.checklistTypes!.includes(t.code)}
                        onChange={() => setPackageFormData((prev) => {
                          const cur = new Set(prev.checklistTypes || []);
                          if (cur.has(t.code)) cur.delete(t.code); else cur.add(t.code);
                          return { ...prev, checklistTypes: Array.from(cur) };
                        })} />
                      {t.name}
                    </label>
                  ))}
                </div>
              )}
            </div>
            <div className="space-y-2">
              <Label>How often is it audited?</Label>
              <div className="space-y-2 rounded-md border p-2">
                {pkgStandards.map((t) => (
                  <div key={t.code} className="flex items-center justify-between gap-3 text-sm">
                    <span>{t.name}</span>
                    <Select
                      value={packageFormData.frequencies?.[t.code] || 'none'}
                      onValueChange={(v) => setPackageFormData((prev) => {
                        const next = { ...(prev.frequencies || {}) };
                        if (v === 'none') delete next[t.code]; else next[t.code] = v;
                        return { ...prev, frequencies: next };
                      })}
                    >
                      <SelectTrigger className="h-8 w-40"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none">Not repeated</SelectItem>
                        {FREQUENCY_OPTIONS.map((f) => (<SelectItem key={f} value={f}>{f}</SelectItem>))}
                      </SelectContent>
                    </Select>
                  </div>
                ))}
              </div>
              <p className="text-xs text-muted-foreground">
                Repeated audits stay on this ONE package — each audit is labelled with its period (e.g. Q2) and
                gets its own follow-ups and close-out report. No need to create a new package per quarter.
              </p>
            </div>
            <div className="space-y-2">
              <Label>Description</Label>
              <Textarea
                name="description"
                value={packageFormData.description || ''}
                onChange={handlePackageFormChange}
                placeholder="Package description..."
                rows={3}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowPackageDialog(false)}>
              Cancel
            </Button>
            <Button
              onClick={handlePackageSubmit}
              disabled={createPackageMutation.isPending || updatePackageMutation.isPending}
            >
              {createPackageMutation.isPending || updatePackageMutation.isPending
                ? 'Saving...'
                : editingPackage
                  ? 'Update'
                  : 'Create'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Section management dialog */}
      <Dialog open={showSectionDialog} onOpenChange={setShowSectionDialog}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Sections — {project.name}</DialogTitle>
            <DialogDescription>
              Split this project into sections — each a part of the job (a stretch, tower, block, hall, platform …) given to ONE contractor, with
              the standards its contract requires. Packages are then added inside each section, and users
              can be given a whole section in User Management.
            </DialogDescription>
          </DialogHeader>
          {sectionError && (
            <div className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">{sectionError}</div>
          )}
          {/* Existing sections */}
          <div className="space-y-2 max-h-56 overflow-y-auto">
            {sections.length === 0 ? (
              <p className="py-4 text-center text-sm text-muted-foreground">No sections yet.</p>
            ) : (
              sections.map((s) => (
                <div key={s.id} className="flex items-center justify-between rounded border p-2">
                  <div className="min-w-0">
                    <div className="text-sm font-medium">{sectionLabel(s)}</div>
                    <div className="text-xs text-muted-foreground">
                      {s.packageCount || 0} packages · Standards:{' '}
                      {s.checklistTypes?.length ? s.checklistTypes.map(typeName).join(', ') : 'all'}
                    </div>
                  </div>
                  <div className="flex gap-1">
                    <Button variant="ghost" size="icon" title="Edit"
                      onClick={() => {
                        setEditingSection(s);
                        setSectionForm({
                          code: s.code, name: s.name,
                          contractorName: s.contractorName || '',
                          checklistTypes: s.checklistTypes || [],
                        });
                        setSectionError(null);
                      }}>
                      <Edit className="h-4 w-4" />
                    </Button>
                    <Button variant="ghost" size="icon" title="Delete" disabled={(s.packageCount || 0) > 0}
                      onClick={() => { if (confirm(`Delete section "${s.name}"?`)) deleteSectionMutation.mutate(s.id); }}>
                      <Trash2 className="h-4 w-4 text-destructive" />
                    </Button>
                  </div>
                </div>
              ))
            )}
          </div>
          {/* Add / edit form */}
          <div className="rounded-md border p-3 space-y-3">
            <div className="text-sm font-medium">{editingSection ? `Edit "${editingSection.code}"` : 'Add a section'}</div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="space-y-1">
                <Label>Code *</Label>
                <Input value={sectionForm.code} onChange={(e) => setSectionForm((f) => ({ ...f, code: e.target.value }))} placeholder="e.g. S1" />
              </div>
              <div className="space-y-1 sm:col-span-2">
                <Label>Name *</Label>
                <Input value={sectionForm.name} onChange={(e) => setSectionForm((f) => ({ ...f, name: e.target.value }))} placeholder="e.g. Section 1" />
              </div>
              <div className="space-y-1 sm:col-span-3">
                <Label>Contractor</Label>
                <Input value={sectionForm.contractorName} onChange={(e) => setSectionForm((f) => ({ ...f, contractorName: e.target.value }))} placeholder="The contractor this section is given to" />
              </div>
            </div>
            <div className="space-y-1">
              <Label>Standards required</Label>
              <div className="flex flex-wrap gap-3">
                {checklistTypes.map((t) => (
                  <label key={t.code} className="flex items-center gap-2 text-sm">
                    <input type="checkbox" className="h-4 w-4"
                      checked={sectionForm.checklistTypes.includes(t.code)}
                      onChange={() => setSectionForm((f) => ({
                        ...f,
                        checklistTypes: f.checklistTypes.includes(t.code)
                          ? f.checklistTypes.filter((c) => c !== t.code)
                          : [...f.checklistTypes, t.code],
                      }))} />
                    {t.name}
                  </label>
                ))}
              </div>
              <p className="text-xs text-muted-foreground">
                Default for all packages in this section (a package can be changed on its own). None ticked = all standards allowed.
              </p>
            </div>
            <div className="flex justify-end gap-2">
              {editingSection && (
                <Button variant="ghost" size="sm" onClick={() => { setEditingSection(null); setSectionForm(EMPTY_SECTION); }}>Cancel edit</Button>
              )}
              <Button size="sm"
                disabled={!sectionForm.code.trim() || !sectionForm.name.trim() || createSectionMutation.isPending || updateSectionMutation.isPending}
                onClick={() => {
                  if (editingSection) updateSectionMutation.mutate({ id: editingSection.id, data: sectionForm });
                  else createSectionMutation.mutate(sectionForm);
                }}>
                {editingSection ? 'Save' : 'Add section'}
              </Button>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowSectionDialog(false)}>Done</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Per-package preset checklist editor */}
      <Dialog open={!!checklistPackage} onOpenChange={(open) => !open && setChecklistPackage(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>
              Checklist — {checklistPackage?.code} {checklistPackage?.name}
            </DialogTitle>
            <DialogDescription>
              Pick the categories that apply to this package. A Full audit on it will load exactly
              these. Leave all unchecked to use every category (no preset).
            </DialogDescription>
          </DialogHeader>

          {checklistError && (
            <div className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
              {checklistError}
            </div>
          )}

          <div className="flex items-center justify-between text-sm">
            <span className="text-muted-foreground">{checklistSelected.size} selected</span>
            <div className="flex gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setChecklistSelected(new Set((allCategories || []).map((c) => c.id)))}
              >
                Select all
              </Button>
              <Button variant="outline" size="sm" onClick={() => setChecklistSelected(new Set())}>
                Clear
              </Button>
            </div>
          </div>

          <div className="max-h-80 space-y-1 overflow-y-auto rounded-md border p-2">
            {(allCategories || []).map((cat) => {
              const checked = checklistSelected.has(cat.id);
              return (
                <label
                  key={cat.id}
                  className="flex cursor-pointer items-center justify-between gap-2 rounded px-2 py-1.5 text-sm hover:bg-muted"
                >
                  <span className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleChecklistCategory(cat.id)}
                      className="h-4 w-4"
                    />
                    <span>
                      {cat.code}. {cat.name}
                    </span>
                  </span>
                  <span className="text-xs text-muted-foreground">({cat.itemCount ?? 0})</span>
                </label>
              );
            })}
            {(!allCategories || allCategories.length === 0) && (
              <p className="px-2 py-1 text-sm text-muted-foreground">No categories loaded</p>
            )}
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setChecklistPackage(null)}>
              Cancel
            </Button>
            <Button
              onClick={() =>
                checklistPackage &&
                saveChecklistMutation.mutate({
                  packageId: checklistPackage.id,
                  categoryIds: Array.from(checklistSelected),
                })
              }
              disabled={saveChecklistMutation.isPending}
            >
              {saveChecklistMutation.isPending ? 'Saving...' : 'Save Checklist'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
