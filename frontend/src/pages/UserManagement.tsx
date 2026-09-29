import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { format as formatDate } from 'date-fns';
import {
  Plus,
  Search,
  Edit,
  UserCheck,
  UserX,
  Users,
  Trash2,
} from 'lucide-react';
import { toast } from '@/hooks/use-toast';

import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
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
import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

import settingsService, { type UserWithRole, type CreateUserData, type UpdateUserData } from '@/services/settings.service';
import type { Package } from '@/types';
import { groupPackagesBySection } from '@/lib/sectionGroups';
import { sectionService, sectionLabel } from '@/services/section.service';

export function UserManagementPage() {
  const queryClient = useQueryClient();

  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<string>('all');
  const [packageFilter, setPackageFilter] = useState<string>('all');
  const [page, setPage] = useState(1);

  const [showDialog, setShowDialog] = useState(false);
  const [editingUser, setEditingUser] = useState<UserWithRole | null>(null);
  const [formData, setFormData] = useState<Partial<CreateUserData>>({});
  const [deleteUserId, setDeleteUserId] = useState<number | null>(null);
  const [permanentDeleteUser, setPermanentDeleteUser] = useState<UserWithRole | null>(null);

  // Fetch users
  const { data: usersData, isLoading } = useQuery({
    queryKey: ['users', page, roleFilter, packageFilter, search],
    queryFn: () =>
      settingsService.getUsers({
        page,
        pageSize: 20,
        roleId: roleFilter !== 'all' ? parseInt(roleFilter) : undefined,
        packageId: packageFilter !== 'all' ? parseInt(packageFilter) : undefined,
        search: search || undefined,
      }),
  });

  // Fetch roles for filter and form
  const { data: rolesData } = useQuery({
    queryKey: ['roles'],
    queryFn: () => settingsService.getRoles(),
  });

  // Fetch packages for filter and form
  const { data: packagesData } = useQuery({
    queryKey: ['packages'],
    queryFn: () => settingsService.getPackages(),
  });

  // Sections of the current project — assigning a whole section grants all its packages,
  // including ones added later (migration 020).
  const { data: sectionsData } = useQuery({
    queryKey: ['sections'],
    queryFn: () => sectionService.getSections(),
  });
  const sections = sectionsData?.data || [];

  // Only surface the roles actually used in this deployment. The others
  // (PMC Head, Package Manager, Contractor, Viewer) still exist in the DB but
  // are hidden from the dropdowns to avoid picking the wrong one (e.g. the old
  // "Contractor" instead of "Client"). To re-enable one, add its name here.
  const VISIBLE_ROLE_NAMES = ['Super Admin', 'Auditor', 'Client'];
  const visibleRoles = (rolesData?.data || []).filter((r) => VISIBLE_ROLE_NAMES.includes(r.name));
  // When editing an existing user, keep their current role visible even if it
  // is normally hidden, so opening the form never silently changes their role.
  const formRoles = (rolesData?.data || []).filter(
    (r) => VISIBLE_ROLE_NAMES.includes(r.name) || r.id === formData.roleId
  );

  // Create mutation
  const createMutation = useMutation({
    mutationFn: (data: CreateUserData) => settingsService.createUser(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['users'] });
      setShowDialog(false);
      setFormData({});
    },
  });

  // Update mutation
  const updateMutation = useMutation({
    mutationFn: ({ id, data }: { id: number; data: UpdateUserData }) =>
      settingsService.updateUser(id, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['users'] });
      setShowDialog(false);
      setEditingUser(null);
      setFormData({});
    },
  });

  // Delete mutation
  const deleteMutation = useMutation({
    mutationFn: (id: number) => settingsService.deleteUser(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['users'] });
      setDeleteUserId(null);
    },
  });

  // Permanent delete mutation (only works for users with no audit history)
  const permanentDeleteMutation = useMutation({
    mutationFn: (id: number) => settingsService.deleteUserPermanent(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['users'] });
      setPermanentDeleteUser(null);
      toast({ title: 'User deleted', description: 'The user was permanently removed.' });
    },
    onError: (err: any) => {
      toast({
        title: 'Cannot delete permanently',
        description:
          err?.response?.data?.message ||
          'This user has activity history. Deactivate them instead.',
        variant: 'destructive',
      });
    },
  });

  const handleOpenCreate = () => {
    setEditingUser(null);
    setFormData({});
    setShowDialog(true);
  };

  const handleOpenEdit = (user: UserWithRole) => {
    setEditingUser(user);
    setFormData({
      name: user.name,
      roleId: user.role.id,
      packageIds:
        user.packageIds && user.packageIds.length
          ? user.packageIds
          : user.package
            ? [user.package.id]
            : [],
      sectionIds: user.sectionIds || [],
      phone: user.phone ?? undefined,
    });
    setShowDialog(true);
  };

  const selectedPackageIds = formData.packageIds || [];
  const selectedSectionIds = formData.sectionIds || [];
  const toggleSection = (id: number) => {
    const set = new Set(selectedSectionIds);
    if (set.has(id)) set.delete(id);
    else set.add(id);
    setFormData({ ...formData, sectionIds: Array.from(set) });
  };
  const togglePackage = (id: number) => {
    const set = new Set(selectedPackageIds);
    if (set.has(id)) set.delete(id);
    else set.add(id);
    setFormData({ ...formData, packageIds: Array.from(set) });
  };
  // Select/deselect every package in a section at once.
  const toggleSectionAll = (ids: number[]) => {
    const set = new Set(selectedPackageIds);
    const allSelected = ids.every((id) => set.has(id));
    if (allSelected) ids.forEach((id) => set.delete(id));
    else ids.forEach((id) => set.add(id));
    setFormData({ ...formData, packageIds: Array.from(set) });
  };

  const handleSubmit = () => {
    if (editingUser) {
      updateMutation.mutate({
        id: editingUser.id,
        data: {
          name: formData.name,
          roleId: formData.roleId,
          packageIds: formData.packageIds || [],
          sectionIds: formData.sectionIds || [],
          phone: formData.phone,
        },
      });
    } else {
      if (!formData.email || !formData.password || !formData.name || !formData.roleId) {
        return;
      }
      createMutation.mutate(formData as CreateUserData);
    }
  };

  const handleToggleActive = (user: UserWithRole) => {
    updateMutation.mutate({
      id: user.id,
      data: { isActive: !user.isActive },
    });
  };

  // Stats
  const stats = usersData
    ? {
        total: usersData.total,
        active: usersData.data?.filter((u) => u.isActive).length || 0,
        inactive: usersData.data?.filter((u) => !u.isActive).length || 0,
      }
    : null;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
        <div>
          <h1 className="text-2xl font-bold">User Management</h1>
          <p className="text-muted-foreground">Manage system users and their permissions</p>
        </div>
        <Button onClick={handleOpenCreate}>
          <Plus className="mr-2 h-4 w-4" />
          Add User
        </Button>
      </div>

      {/* Stats */}
      {stats && (
        <div className="grid gap-4 md:grid-cols-3">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="text-sm font-medium">Total Users</CardTitle>
              <Users className="h-4 w-4 text-muted-foreground" />
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold">{stats.total}</div>
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="text-sm font-medium">Active</CardTitle>
              <UserCheck className="h-4 w-4 text-green-500" />
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold text-green-600">{stats.active}</div>
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="text-sm font-medium">Inactive</CardTitle>
              <UserX className="h-4 w-4 text-red-500" />
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold text-red-600">{stats.inactive}</div>
            </CardContent>
          </Card>
        </div>
      )}

      {/* Filters */}
      <Card>
        <CardContent className="pt-6">
          <div className="grid gap-4 md:grid-cols-4">
            <div className="space-y-2">
              <Label>Search</Label>
              <div className="relative">
                <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  placeholder="Search by name or email..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="pl-9"
                />
              </div>
            </div>
            <div className="space-y-2">
              <Label>Role</Label>
              <Select value={roleFilter} onValueChange={setRoleFilter}>
                <SelectTrigger>
                  <SelectValue placeholder="All Roles" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Roles</SelectItem>
                  {visibleRoles.map((role) => (
                    <SelectItem key={role.id} value={role.id.toString()}>
                      {role.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>Package</Label>
              <Select value={packageFilter} onValueChange={setPackageFilter}>
                <SelectTrigger>
                  <SelectValue placeholder="All Packages" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Packages</SelectItem>
                  {packagesData?.data?.map((pkg: Package) => (
                    <SelectItem key={pkg.id} value={pkg.id.toString()}>
                      {pkg.code} - {pkg.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Users Table */}
      <Card>
        <CardHeader>
          <CardTitle>Users</CardTitle>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <div className="flex justify-center py-8">Loading...</div>
          ) : (
            <>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Name</TableHead>
                    <TableHead>Email</TableHead>
                    <TableHead>Role</TableHead>
                    <TableHead>Package</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Last Login</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {usersData?.data?.map((user) => (
                    <TableRow key={user.id}>
                      <TableCell className="font-medium">{user.name}</TableCell>
                      <TableCell>{user.email}</TableCell>
                      <TableCell>
                        <Badge variant="outline">{user.role.name}</Badge>
                      </TableCell>
                      <TableCell>
                        {[
                          ...(user.sections || []).map((s) => `Section ${s.code}${s.contractorName ? ` (${s.contractorName})` : ''}`),
                          ...(user.packages && user.packages.length
                            ? user.packages.map((p) => p.code)
                            : user.package?.code ? [user.package.code] : []),
                        ].join(', ') || '-'}
                      </TableCell>
                      <TableCell>
                        <Badge variant={user.isActive ? 'default' : 'secondary'}>
                          {user.isActive ? 'Active' : 'Inactive'}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        {user.lastLogin
                          ? formatDate(new Date(user.lastLogin), 'dd MMM yyyy HH:mm')
                          : 'Never'}
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex justify-end gap-2">
                          <Button
                            variant="ghost"
                            size="icon"
                            onClick={() => handleOpenEdit(user)}
                          >
                            <Edit className="h-4 w-4" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            onClick={() => handleToggleActive(user)}
                            title={user.isActive ? 'Deactivate' : 'Activate'}
                          >
                            {user.isActive ? (
                              <UserX className="h-4 w-4 text-red-500" />
                            ) : (
                              <UserCheck className="h-4 w-4 text-green-500" />
                            )}
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            onClick={() => setPermanentDeleteUser(user)}
                            title="Delete permanently"
                          >
                            <Trash2 className="h-4 w-4 text-destructive" />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                  {(!usersData?.data || usersData.data.length === 0) && (
                    <TableRow>
                      <TableCell colSpan={7} className="text-center py-8 text-muted-foreground">
                        No users found
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>

              {/* Pagination */}
              {usersData && usersData.totalPages > 1 && (
                <div className="flex justify-center gap-2 mt-4">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    disabled={page === 1}
                  >
                    Previous
                  </Button>
                  <span className="flex items-center px-4">
                    Page {page} of {usersData.totalPages}
                  </span>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setPage((p) => Math.min(usersData.totalPages, p + 1))}
                    disabled={page === usersData.totalPages}
                  >
                    Next
                  </Button>
                </div>
              )}
            </>
          )}
        </CardContent>
      </Card>

      {/* Create/Edit Dialog */}
      <Dialog open={showDialog} onOpenChange={setShowDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editingUser ? 'Edit User' : 'Add New User'}</DialogTitle>
            <DialogDescription>
              {editingUser ? 'Update user details' : 'Create a new user account'}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            {!editingUser && (
              <>
                <div className="space-y-2">
                  <Label>Email *</Label>
                  <Input
                    type="email"
                    value={formData.email || ''}
                    onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                    placeholder="user@example.com"
                  />
                </div>
                <div className="space-y-2">
                  <Label>Password *</Label>
                  <Input
                    type="password"
                    value={formData.password || ''}
                    onChange={(e) => setFormData({ ...formData, password: e.target.value })}
                    placeholder="Minimum 6 characters"
                  />
                </div>
              </>
            )}
            <div className="space-y-2">
              <Label>Name *</Label>
              <Input
                value={formData.name || ''}
                onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                placeholder="Full name"
              />
            </div>
            <div className="space-y-2">
              <Label>Role *</Label>
              <Select
                value={formData.roleId?.toString() || ''}
                onValueChange={(v) => setFormData({ ...formData, roleId: parseInt(v) })}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Select role" />
                </SelectTrigger>
                <SelectContent>
                  {formRoles.map((role) => (
                    <SelectItem key={role.id} value={role.id.toString()}>
                      {role.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {sections.length > 0 && (
              <div className="space-y-2">
                <Label>Sections</Label>
                <p className="text-xs text-muted-foreground">
                  Tick a section to give access to ALL its packages — including packages added later.
                  Use this for a contractor&apos;s Client login or a section auditor.
                </p>
                <div className="max-h-40 space-y-1 overflow-y-auto rounded-md border p-2">
                  {sections.map((s) => (
                    <label key={s.id} className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm hover:bg-muted">
                      <input type="checkbox" checked={selectedSectionIds.includes(s.id)} onChange={() => toggleSection(s.id)} className="h-4 w-4" />
                      <span>{sectionLabel(s)}</span>
                      <span className="ml-auto text-xs text-muted-foreground">{s.packageCount ?? 0} pkg</span>
                    </label>
                  ))}
                </div>
              </div>
            )}
            <div className="space-y-2">
              <Label>{sections.length > 0 ? 'Individual Packages' : 'Packages'}</Label>
              <p className="text-xs text-muted-foreground">
                Leave everything unchecked for full access to every package in the project. Check one or
                more to lock this user to just those.
              </p>
              <div className="max-h-48 space-y-1 overflow-y-auto rounded-md border p-2">
                {groupPackagesBySection((packagesData?.data as Package[]) || []).groups.map((g) => {
                  const ids = g.items.map((p) => p.id);
                  const allChecked = ids.length > 0 && ids.every((id) => selectedPackageIds.includes(id));
                  return (
                    <div key={g.key} className="mb-1">
                      {g.label && (
                        <div className="flex items-center justify-between px-2 py-1">
                          <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">{g.label}</span>
                          <button type="button" className="text-xs text-primary hover:underline" onClick={() => toggleSectionAll(ids)}>
                            {allChecked ? 'clear' : 'select all'}
                          </button>
                        </div>
                      )}
                      {g.items.map((pkg) => {
                        // Covered by a ticked section → shown checked + locked.
                        const viaSection = pkg.sectionId != null && selectedSectionIds.includes(pkg.sectionId);
                        return (
                          <label key={pkg.id} className={`flex items-center gap-2 rounded px-2 py-1.5 text-sm ${viaSection ? 'opacity-60' : 'cursor-pointer hover:bg-muted'}`}>
                            <input type="checkbox" checked={viaSection || selectedPackageIds.includes(pkg.id)} disabled={viaSection} onChange={() => togglePackage(pkg.id)} className="h-4 w-4" />
                            <span>{pkg.code} - {pkg.name}</span>
                            {viaSection && <span className="ml-auto text-xs text-muted-foreground">via section</span>}
                          </label>
                        );
                      })}
                    </div>
                  );
                })}
                {(!packagesData?.data || packagesData.data.length === 0) && (
                  <p className="px-2 py-1 text-sm text-muted-foreground">No packages</p>
                )}
              </div>
              {(selectedPackageIds.length > 0 || selectedSectionIds.length > 0) && (
                <p className="text-xs text-muted-foreground">
                  {selectedSectionIds.length > 0 && `${selectedSectionIds.length} section(s)`}
                  {selectedSectionIds.length > 0 && selectedPackageIds.length > 0 && ' + '}
                  {selectedPackageIds.length > 0 && `${selectedPackageIds.length} package(s)`} selected — locked to these.
                </p>
              )}
            </div>
            <div className="space-y-2">
              <Label>Phone</Label>
              <Input
                value={formData.phone || ''}
                onChange={(e) => setFormData({ ...formData, phone: e.target.value })}
                placeholder="Phone number"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowDialog(false)}>
              Cancel
            </Button>
            <Button
              onClick={handleSubmit}
              disabled={createMutation.isPending || updateMutation.isPending}
            >
              {createMutation.isPending || updateMutation.isPending
                ? 'Saving...'
                : editingUser
                  ? 'Update'
                  : 'Create'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete Confirmation Dialog */}
      <Dialog open={deleteUserId !== null} onOpenChange={() => setDeleteUserId(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Deactivate User</DialogTitle>
            <DialogDescription>
              Are you sure you want to deactivate this user? They will no longer be able to
              log in.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteUserId(null)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={() => deleteUserId && deleteMutation.mutate(deleteUserId)}
              disabled={deleteMutation.isPending}
            >
              {deleteMutation.isPending ? 'Deactivating...' : 'Deactivate'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Permanent Delete Confirmation Dialog */}
      <Dialog open={permanentDeleteUser !== null} onOpenChange={() => setPermanentDeleteUser(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete User Permanently</DialogTitle>
            <DialogDescription>
              This permanently removes <strong>{permanentDeleteUser?.name}</strong> and cannot be
              undone. It only works if the user has no audit history (audits, CAPAs, KPI entries,
              etc.). If they do, you'll be told to deactivate them instead.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPermanentDeleteUser(null)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={() => permanentDeleteUser && permanentDeleteMutation.mutate(permanentDeleteUser.id)}
              disabled={permanentDeleteMutation.isPending}
            >
              {permanentDeleteMutation.isPending ? 'Deleting...' : 'Delete Permanently'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export default UserManagementPage;
