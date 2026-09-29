import { NavLink } from 'react-router-dom';
import {
  LayoutDashboard,
  ClipboardCheck,
  AlertTriangle,
  FileText,
  Settings,
  ChevronDown,
  Building2,
  CalendarClock,
  BarChart3,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { useAuthStore } from '@/store/authStore';
import { useAppStore } from '@/store/appStore';
import { Badge } from '@/components/ui/badge';
import { useState } from 'react';

interface NavItem {
  title: string;
  href?: string;
  icon: React.ElementType;
  children?: { title: string; href: string }[];
  roles?: string[];
}

const navItems: NavItem[] = [
  {
    title: 'Dashboard',
    href: '/',
    icon: LayoutDashboard,
  },
  {
    title: 'Audits',
    icon: ClipboardCheck,
    children: [
      { title: 'New Audit', href: '/audits/new' },
      { title: 'My Audits', href: '/audits/my' },
      { title: 'Pending Review', href: '/audits/pending' },
      { title: 'All Audits', href: '/audits' },
    ],
  },
  {
    title: 'Corrections',
    icon: AlertTriangle,
    children: [
      { title: 'All Corrections', href: '/capa' },
      { title: 'Open', href: '/capa/open' },
      { title: 'Overdue', href: '/capa/overdue' },
      { title: 'Client Submissions', href: '/rectifications' },
      { title: 'Follow-up Audits', href: '/followups' },
    ],
  },
  {
    title: 'Reports',
    href: '/reports',
    icon: FileText,
  },
  {
    title: 'Audit Programme',
    href: '/programme',
    icon: CalendarClock,
    roles: ['Super Admin', 'PMC Head'],
  },
  {
    title: 'Audit Analytics',
    href: '/analytics',
    icon: BarChart3,
    roles: ['Super Admin', 'PMC Head'],
  },
  {
    title: 'Projects',
    icon: Building2,
    roles: ['Super Admin'],
    children: [
      { title: 'Manage Projects', href: '/projects' },
    ],
  },
  {
    title: 'Settings',
    icon: Settings,
    roles: ['Super Admin'],
    children: [
      { title: 'Users', href: '/settings/users' },
      { title: 'Roles', href: '/settings/roles' },
      { title: 'Audit Checklist', href: '/settings/checklist' },
      { title: 'Activity Log', href: '/settings/activity' },
      { title: 'Error Log', href: '/settings/errors' },
    ],
  },
];

export function Sidebar() {
  const { sidebarOpen, availableProjects, setSidebarOpen } = useAppStore();
  const { user } = useAuthStore();
  const [expandedItems, setExpandedItems] = useState<string[]>(['Audits']);
  const projectCount = availableProjects.length;

  // After navigating on a phone, close the overlay sidebar
  const closeOnMobile = () => {
    if (typeof window !== 'undefined' && window.innerWidth < 1024) {
      setSidebarOpen(false);
    }
  };

  const toggleExpanded = (title: string) => {
    setExpandedItems((prev) =>
      prev.includes(title)
        ? prev.filter((item) => item !== title)
        : [...prev, title]
    );
  };

  // Get role name - handle both nested role object and direct roleName property
  const userRoleName = user?.role?.name || (user as any)?.roleName || '';

  // Clients get a stripped-down menu: only their rectification portal.
  const clientNavItems: NavItem[] = [
    { title: 'Items to Fix', href: '/my-corrections', icon: ClipboardCheck },
  ];

  const filteredNavItems =
    userRoleName === 'Client'
      ? clientNavItems
      : navItems.filter((item) => {
          if (!item.roles) return true;
          return item.roles.includes(userRoleName);
        });

  return (
    <aside
      className={cn(
        'fixed left-0 top-16 z-40 h-[calc(100vh-4rem)] w-64 border-r bg-background transition-transform duration-300',
        sidebarOpen ? 'translate-x-0' : '-translate-x-full'
      )}
    >
      <nav className="h-full overflow-y-auto p-4">
        <ul className="space-y-2">
          {filteredNavItems.map((item) => (
            <li key={item.title}>
              {item.children ? (
                <div>
                  <button
                    onClick={() => toggleExpanded(item.title)}
                    className={cn(
                      'flex w-full items-center justify-between rounded-md px-3 py-2 text-sm font-medium transition-colors hover:bg-accent hover:text-accent-foreground'
                    )}
                  >
                    <span className="flex items-center gap-3">
                      <item.icon className="h-4 w-4" />
                      {item.title}
                      {item.title === 'Projects' && projectCount > 0 && (
                        <Badge variant="secondary" className="h-5 min-w-[20px] px-1.5 text-xs">
                          {projectCount}
                        </Badge>
                      )}
                    </span>
                    <ChevronDown
                      className={cn(
                        'h-4 w-4 transition-transform',
                        expandedItems.includes(item.title) && 'rotate-180'
                      )}
                    />
                  </button>
                  {expandedItems.includes(item.title) && (
                    <ul className="ml-6 mt-1 space-y-1">
                      {item.children.map((child) => (
                        <li key={child.href}>
                          <NavLink
                            to={child.href}
                            onClick={closeOnMobile}
                            className={({ isActive }) =>
                              cn(
                                'block rounded-md px-3 py-2 text-sm transition-colors hover:bg-accent hover:text-accent-foreground',
                                isActive && 'bg-accent text-accent-foreground'
                              )
                            }
                          >
                            {child.title}
                          </NavLink>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              ) : (
                <NavLink
                  to={item.href!}
                  onClick={closeOnMobile}
                  className={({ isActive }) =>
                    cn(
                      'flex items-center justify-between rounded-md px-3 py-2 text-sm font-medium transition-colors hover:bg-accent hover:text-accent-foreground',
                      isActive && 'bg-accent text-accent-foreground'
                    )
                  }
                >
                  <span className="flex items-center gap-3">
                    <item.icon className="h-4 w-4" />
                    {item.title}
                  </span>
                  {item.title === 'Projects' && projectCount > 0 && (
                    <Badge variant="secondary" className="h-5 min-w-[20px] px-1.5 text-xs">
                      {projectCount}
                    </Badge>
                  )}
                </NavLink>
              )}
            </li>
          ))}
        </ul>
      </nav>
    </aside>
  );
}
