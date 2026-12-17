import { useEffect, useMemo, useState } from "react";
import { api, useAction, useMutation, useQuery, type Id } from "../../lib/backend";
import {
  Activity,
  Brain,
  CalendarClock,
  Check,
  ChevronRight,
  Database,
  Image as ImageIcon,
  Loader2,
  LockKeyhole,
  Plus,
  Mail,
  RefreshCcw,
  Search,
  Shield,
  ShieldAlert,
  ShieldCheck,
  KeyRound,
  Trash2,
  UserCog,
  Users,
  Wallet,
  X,
} from "lucide-react";
import { ApiAccessPanel } from "./ApiAccessPanel";
import { RechargeRequests } from "./RechargeRequests";
import { useWorkspace } from "../../lib/WorkspaceContext";
import { getErrorMessage } from "../../lib/errors";
import { coerceAdminAiPolicy, modelsForProviderPurpose, preferredConfiguredProvider, preferredModelId } from "./aiRouting";


type AdminRole = Record<string, any> & { _id: Id<"roles">; name: string; slug: string; description?: string; permissions: string[] };
type AdminMember = Record<string, any> & { _id: string; status: string; user: { displayName: string; email: string } | null; roles: AdminRole[] };
type AdminTeamMembership = Record<string, any> & { _id: string; member_id: string; membership_role: "lead" | "member"; member: AdminMember | null };
type AdminTeam = Record<string, any> & { _id: string; name: string; slug: string; description: string; team_type: "planning" | "generation" | "review" | "listing" | "general"; active: boolean; is_system: boolean; memberships: AdminTeamMembership[] };
type AdminPermission = Record<string, any> & { key: string; module: string; description?: string };
type AiPolicyPurpose = "product_truth" | "qa" | "image_generation";
type AiModelPolicy = {
  purpose: AiPolicyPurpose;
  primaryProvider: string;
  primaryModel: string;
  primaryThinking: string;
  fallbackEnabled: boolean;
  fallbackProvider?: string;
  fallbackModel?: string;
  fallbackThinking?: string;
  revision?: number;
  repairRequired?: boolean;
  repairMessage?: string;
};
type AiModelRegistryEntry = {
  provider: string;
  configured: boolean;
  models: Array<{
    id: string;
    label: string;
    purposes: string[];
    thinkingLevels: string[];
    help?: string;
  }>;
};
type AdminOverview = {
  capabilities: Record<string, boolean>;
  health: Record<string, any>;
  members: AdminMember[];
  roles: AdminRole[];
  teams: AdminTeam[];
  permissions: AdminPermission[];
  recentAuditLogs: any[];
  automationSettings?: Record<string, any> | null;
  recentEventDeliveries?: any[];
  openaiUsage?: { images: number; requests: number; costUsd: number; lastSyncedAt?: string | null };
  recentAiRuns?: any[];
  aiModelPolicies?: AiModelPolicy[];
  aiModelRegistry?: AiModelRegistryEntry[];
};
type Tab = "users" | "teams" | "roles" | "automation" | "ai" | "system" | "flow" | "costs" | "recharges" | "api";

const managedAiPurposes: Array<{ purpose: AiPolicyPurpose; label: string; description: string }> = [
  {
    purpose: "product_truth",
    label: "Product truth & pose planning",
    description: "Analyzes the authoritative product references and builds the six-pose plan before paid image generation.",
  },
  {
    purpose: "qa",
    label: "Image QA",
    description: "Checks each generated pose against its authoritative product references. It never regenerates or deletes a paid output.",
  },
  {
    purpose: "image_generation",
    label: "Image Generation",
    description: "Generates the final image outputs. This uses specialized models; fallbacks are not supported.",
  },
];

function providerLabel(provider: string) {
  const labels: Record<string, string> = {
    gemini: "Google Gemini",
    openai: "OpenAI",
    zai: "Z.ai (GLM)",
    qwen: "Qwen",
    meta: "Meta Muse Spark",
    reve: "Reve",
  };
  return labels[provider] || provider;
}

function thinkingLabel(value: string) {
  if (value === "none") return "Thinking off";
  return value ? `${value[0].toUpperCase()}${value.slice(1)}` : "Default";
}

function HealthCard({
  label,
  ok,
  icon: Icon,
  detail,
}: {
  label: string;
  ok: boolean;
  icon: typeof Database;
  detail: string;
}) {
  return (
    <div className="flex min-h-28 flex-col rounded-2xl border border-outline-variant/40 bg-white p-4 shadow-sm">
      <div className="flex items-start justify-between">
        <span className="text-[12px] font-semibold text-secondary">
          {label}
        </span>
        <Icon className="h-4 w-4 text-secondary" />
      </div>
      <div className="mt-auto flex items-center gap-2 pt-5">
        <span
          className={`h-2 w-2 rounded-full ${ok ? "bg-success" : "bg-warning"}`}
        />
        <span
          className={`rounded-full px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider ${ok ? "bg-success-surface text-success" : "bg-warning-surface text-warning"}`}
        >
          {ok ? "Ready" : "Needs setup"}
        </span>
        <span className="ml-auto text-[10px] text-secondary">{detail}</span>
      </div>
    </div>
  );
}

function MemberEditor({
  member,
  roles,
  saving,
  onClose,
  onSave,
  onDelete,
}: {
  member: AdminMember;
  roles: AdminRole[];
  saving: boolean;
  onClose: () => void;
  onSave: (
    roleIds: Id<"roles">[],
    status: "active" | "disabled",
    displayName?: string
  ) => Promise<void>;
  onDelete: (member: AdminMember) => Promise<void>;
}) {
  const [roleIds, setRoleIds] = useState<Set<Id<"roles">>>(
    new Set(member.roles.map((role) => role._id)),
  );
  const [status, setStatus] = useState<"active" | "disabled">(
    member.status === "disabled" ? "disabled" : "active",
  );
  const [displayName, setDisplayName] = useState(member.user?.displayName || "");
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [error, setError] = useState("");
  const toggle = (roleId: Id<"roles">) =>
    setRoleIds((current) => {
      const next = new Set(current);
      if (next.has(roleId)) next.delete(roleId);
      else next.add(roleId);
      return next;
    });

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-[#20161b]/45 p-4 backdrop-blur-sm">
      <div className="w-full max-w-lg rounded-3xl bg-white p-7 shadow-2xl">
        <div className="flex items-start justify-between">
          <div>
            <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-primary">
              Access control
            </p>
            <h3 className="mt-2 font-manrope text-2xl font-bold tracking-tight text-on-surface">
              Edit member access
            </h3>
            <p className="mt-1 text-sm text-secondary">
              {member.user?.displayName || member.user?.email || "Member"} · {member.user?.email || "No email"}
            </p>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-2 text-secondary hover:bg-surface-container"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        <div className="mt-6 space-y-4">
          <label className="block text-xs font-bold uppercase tracking-wider text-secondary">
            Full Name
            <input
              type="text"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              className="mt-2 h-11 w-full rounded-xl border border-outline-variant bg-white px-3 text-sm font-semibold text-on-surface outline-none focus:border-primary"
              placeholder="e.g. Jane Doe"
            />
          </label>
          <label className="block text-xs font-bold uppercase tracking-wider text-secondary">
            Account status
            <select
              value={status}
              onChange={(event) =>
                setStatus(event.target.value as "active" | "disabled")
              }
              className="mt-2 h-11 w-full rounded-xl border border-outline-variant bg-white px-3 text-sm font-semibold text-on-surface outline-none focus:border-primary"
            >
              <option value="active">Active</option>
              <option value="disabled">Disabled</option>
            </select>
          </label>
        </div>
        <div className="mt-6">
          <p className="text-xs font-bold uppercase tracking-wider text-secondary">
            Assigned roles
          </p>
          <div className="mt-2 space-y-2">
            {roles.map((role) => (
              <label
                key={role._id}
                className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3 transition ${roleIds.has(role._id) ? "border-primary/30 bg-soft-blush" : "border-outline-variant/40 hover:bg-surface-container-low"}`}
              >
                <input
                  type="checkbox"
                  checked={roleIds.has(role._id)}
                  onChange={() => toggle(role._id)}
                  className="mt-1 accent-primary"
                />
                <span>
                  <span className="block text-sm font-bold text-on-surface">
                    {role.name}
                  </span>
                  <span className="mt-0.5 block text-[11px] leading-4 text-secondary">
                    {role.description}
                  </span>
                </span>
              </label>
            ))}
          </div>
        </div>
        {error && (
          <div className="mt-4 rounded-xl bg-danger-surface p-3 text-sm text-danger">
            {error}
          </div>
        )}
        <div className="mt-7 flex items-center justify-between gap-3">
          <button
            type="button"
            disabled={saving}
            onClick={() => {
              if (confirmingDelete) {
                setError("");
                void onDelete(member).catch((reason) => {
                  setConfirmingDelete(false);
                  setError(getErrorMessage(reason, "Could not delete user."));
                });
              } else {
                setConfirmingDelete(true);
              }
            }}
            className={`flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-bold transition disabled:opacity-50 ${confirmingDelete ? "bg-danger text-white" : "text-danger hover:bg-danger-surface"}`}
          >
            <Trash2 className="h-4 w-4" />
            {confirmingDelete ? "Confirm delete" : "Delete user"}
          </button>
          <div className="flex gap-3">
            <button
              onClick={onClose}
              className="rounded-xl border border-outline-variant px-4 py-2.5 text-sm font-bold text-secondary"
            >
              Cancel
            </button>
            <button
              disabled={saving || !roleIds.size}
              onClick={() => {
                setError("");
                if (!displayName.trim()) {
                  setError("Full name cannot be empty.");
                  return;
                }
                void onSave([...roleIds], status, displayName.trim()).catch((reason) =>
                  setError(getErrorMessage(reason, "Could not update access.")),
                );
              }}
              className="flex items-center gap-2 rounded-xl bg-primary px-5 py-2.5 text-sm font-bold text-white disabled:opacity-50"
            >
              {saving && <Loader2 className="h-4 w-4 animate-spin" />}Save access
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function TeamEditor({
  team,
  members,
  saving,
  onClose,
  onSave,
}: {
  team: AdminTeam | null;
  members: AdminMember[];
  saving: boolean;
  onClose: () => void;
  onSave: (value: {
    teamId?: string;
    name: string;
    description: string;
    teamType: AdminTeam["team_type"];
    active: boolean;
    memberIds: string[];
    leadMemberId?: string;
  }) => Promise<void>;
}) {
  const activeMembers = members.filter((member) => member.status === "active" && member.user);
  const [name, setName] = useState(team?.name || "");
  const [description, setDescription] = useState(team?.description || "");
  const [teamType, setTeamType] = useState<AdminTeam["team_type"]>(team?.team_type || "general");
  const [active, setActive] = useState(team?.active !== false);
  const [memberIds, setMemberIds] = useState<Set<string>>(
    new Set((team?.memberships || []).map((membership) => membership.member_id)),
  );
  const [leadMemberId, setLeadMemberId] = useState(
    team?.memberships.find((membership) => membership.membership_role === "lead")?.member_id || "",
  );
  const [error, setError] = useState("");

  const toggleMember = (memberId: string) => {
    if (memberIds.has(memberId) && leadMemberId === memberId) setLeadMemberId("");
    setMemberIds((current) => {
      const next = new Set(current);
      if (next.has(memberId)) {
        next.delete(memberId);
      } else next.add(memberId);
      return next;
    });
  };

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="organization-team-editor-title" className="fixed inset-0 z-50 grid place-items-center bg-[#20161b]/45 p-4 backdrop-blur-sm">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          setError("");
          if (name.trim().length < 2) {
            setError("Enter a team name with at least two characters.");
            return;
          }
          void onSave({
            teamId: team?._id,
            name: name.trim(),
            description: description.trim(),
            teamType,
            active,
            memberIds: [...memberIds],
            leadMemberId: leadMemberId || undefined,
          }).catch((reason) => setError(getErrorMessage(reason, "Could not save the team.")));
        }}
        className="max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-3xl bg-white p-7 shadow-2xl"
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-primary">Operational ownership</p>
            <h3 id="organization-team-editor-title" className="mt-2 font-manrope text-2xl font-bold tracking-tight text-on-surface">{team ? "Edit team" : "Create team"}</h3>
            <p className="mt-1 text-sm text-secondary">Teams own work and receive handoffs. Roles continue to control permissions.</p>
          </div>
          <button type="button" onClick={onClose} disabled={saving} aria-label="Close team editor" className="rounded-lg p-2 text-secondary hover:bg-surface-container disabled:opacity-40"><X className="h-5 w-5" /></button>
        </div>

        <div className="mt-6 grid gap-4 sm:grid-cols-2">
          <label className="text-xs font-bold uppercase tracking-wider text-secondary">Team name<input required maxLength={100} value={name} onChange={(event) => setName(event.target.value)} className="mt-2 h-11 w-full rounded-xl border border-outline-variant px-3 text-sm font-semibold normal-case tracking-normal text-on-surface outline-none focus:border-primary" placeholder="Marketplace Listing" /></label>
          <label className="text-xs font-bold uppercase tracking-wider text-secondary">Workflow function<select value={teamType} onChange={(event) => setTeamType(event.target.value as AdminTeam["team_type"])} className="mt-2 h-11 w-full rounded-xl border border-outline-variant bg-white px-3 text-sm font-semibold normal-case tracking-normal text-on-surface outline-none focus:border-primary"><option value="planning">Planning</option><option value="generation">Generation</option><option value="review">Review</option><option value="listing">Listing</option><option value="general">General</option></select></label>
          <label className="sm:col-span-2 text-xs font-bold uppercase tracking-wider text-secondary">Description<textarea rows={2} maxLength={500} value={description} onChange={(event) => setDescription(event.target.value)} className="mt-2 w-full rounded-xl border border-outline-variant px-3 py-2 text-sm font-normal normal-case tracking-normal text-on-surface outline-none focus:border-primary" placeholder="What this team owns in the catalog workflow" /></label>
        </div>

        <label className={`mt-5 flex items-center justify-between rounded-xl border p-4 ${team?.is_system ? "border-outline-variant/40 bg-surface-container/40" : "border-outline-variant/40"}`}>
          <span><span className="block text-sm font-bold text-on-surface">Active team</span><span className="mt-1 block text-xs text-secondary">Inactive custom teams cannot be selected for future handoffs.</span></span>
          <input type="checkbox" checked={active} disabled={team?.is_system} onChange={(event) => setActive(event.target.checked)} className="h-4 w-4 accent-primary disabled:opacity-50" />
        </label>

        <div className="mt-6">
          <div className="flex items-end justify-between gap-3">
            <div><p className="text-xs font-bold uppercase tracking-wider text-secondary">Active members</p><p className="mt-1 text-xs text-secondary">Select everyone who operationally belongs to this team.</p></div>
            <span className="rounded-full bg-soft-blush px-2.5 py-1 text-[10px] font-bold text-primary">{memberIds.size} selected</span>
          </div>
          <div className="mt-3 grid max-h-52 gap-2 overflow-y-auto pr-1 sm:grid-cols-2">
            {activeMembers.map((member) => {
              const selected = memberIds.has(member._id);
              return <button key={member._id} type="button" onClick={() => toggleMember(member._id)} className={`flex items-center gap-3 rounded-xl border p-3 text-left ${selected ? "border-primary/30 bg-soft-blush" : "border-outline-variant/40 hover:bg-surface-container-low"}`}><span className={`grid h-5 w-5 shrink-0 place-items-center rounded-md border ${selected ? "border-primary bg-primary text-white" : "border-outline-variant bg-white"}`}>{selected && <Check className="h-3.5 w-3.5" />}</span><span className="min-w-0"><span className="block truncate text-sm font-bold text-on-surface">{member.user?.displayName || member.user?.email || "Unknown user"}</span><span className="block truncate text-[10px] text-secondary">{member.user?.email}</span></span></button>;
            })}
            {!activeMembers.length && <p className="sm:col-span-2 rounded-xl border-2 border-dashed border-outline-variant/40 p-6 text-center text-sm text-secondary">Create an active organization member before assigning a team.</p>}
          </div>
        </div>

        <label className="mt-5 block text-xs font-bold uppercase tracking-wider text-secondary">Team lead<select value={leadMemberId} onChange={(event) => setLeadMemberId(event.target.value)} className="mt-2 h-11 w-full rounded-xl border border-outline-variant bg-white px-3 text-sm font-semibold normal-case tracking-normal text-on-surface outline-none focus:border-primary"><option value="">No designated lead</option>{activeMembers.filter((member) => memberIds.has(member._id)).map((member) => <option key={member._id} value={member._id}>{member.user?.displayName || member.user?.email || "Member"}</option>)}</select></label>

        {error && <div role="alert" className="mt-4 rounded-xl border border-danger/15 bg-danger-surface p-3 text-sm text-danger">{error}</div>}
        <div className="mt-7 flex justify-end gap-3">
          <button type="button" onClick={onClose} disabled={saving} className="rounded-xl border border-outline-variant px-4 py-2.5 text-sm font-bold text-secondary disabled:opacity-50">Cancel</button>
          <button disabled={saving} className="flex items-center gap-2 rounded-xl bg-primary px-5 py-2.5 text-sm font-bold text-white disabled:opacity-50">{saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}Save team</button>
        </div>
      </form>
    </div>
  );
}

export function Admin() {
  const { organization, user, isAdmin, permissions: workspacePermissions } = useWorkspace();
  // The same rule the server applies (canApproveRecharges in app-api/lib/sellerAccess.ts), so the
  // tab never shows to a delegated admin who would only get its error.
  const canApproveRecharges =
    organization.is_primary === true && (isAdmin || workspacePermissions.includes("admin.settings"));
  const canManageApiAccess = isAdmin || workspacePermissions.includes("admin.settings");
  const { data: overview, error: overviewError } = useQuery(api.admin.overview, {
    organizationId: organization._id,
  }) as { data: AdminOverview | undefined; error: any };
  const createUser = useAction(api.authActions.createUser);
  const updateMemberAccess = useAction(api.authActions.updateMemberAccess);
  const deleteMember = useAction(api.authActions.deleteMember);
  const upsertTeam = useMutation(api.admin.upsertTeam);
  const updateRolePermissions = useMutation(api.admin.updateRolePermissions);
  const updateAutomationSettings = useMutation(api.admin.updateAutomationSettings);
  const updateAiModelPolicies = useMutation(api.admin.updateAiModelPolicies);
  const probeAiRoute = useMutation(api.admin.probeAiRoute);
  const syncOpenAiUsage = useAction(api.admin.syncOpenAiUsage);
  const [tab, setTab] = useState<Tab>("users");
  const {
    data: workflowOverview,
    error: workflowOverviewError,
    isLoading: workflowOverviewLoading,
  } = useQuery(api.workflows.overview, tab === "system" ? {} : "skip") as {
    data?: {
      engine?: string;
      checkpointer?: { backend?: string; tables_ready?: boolean; total_checkpoints?: number; total_threads?: number };
      nodes?: string[];
      providers_configured?: Record<string, boolean>;
    };
    error?: Error | null;
    isLoading?: boolean;
  };
  const [search, setSearch] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [editingMember, setEditingMember] = useState<AdminMember | null>(null);
  const [editingTeam, setEditingTeam] = useState<AdminTeam | "new" | null>(null);
  const [selectedRoleId, setSelectedRoleId] = useState<Id<"roles"> | null>(
    null,
  );
  const [permissionDraft, setPermissionDraft] = useState<Set<string>>(
    new Set(),
  );
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{
    tone: "success" | "error";
    text: string;
  } | null>(null);
  const [createError, setCreateError] = useState("");
  const [createForm, setCreateForm] = useState({
    displayName: "",
    email: "",
    password: "",
    roleId: "",
  });
  const [automationDraft, setAutomationDraft] = useState({
    monthlyReportEnabled: true, monthlyReportDay: 1, reminderEnabled: true, reminderDaysBefore: 30,
    researchEnabled: true, reportRecipients: "", stateFilters: "Pan-India, All Indian states and union territories", timezone: "Asia/Kolkata",
  });
  const [aiPolicyDraft, setAiPolicyDraft] = useState<AiModelPolicy[]>([]);
  const [routeProbes, setRouteProbes] = useState<Record<string, { status: "idle" | "running" | "pass" | "fail"; message?: string; latencyMs?: number }>>({});

  const selectedRole =
    overview?.roles.find((role) => role._id === selectedRoleId) || null;
  useEffect(() => {
    if (!overview || selectedRoleId) return;
    const initial =
      overview.roles.find((role) => role.slug !== "admin") || overview.roles[0];
    if (initial) setSelectedRoleId(initial._id);
  }, [overview, selectedRoleId]);
  useEffect(() => {
    if (selectedRole) setPermissionDraft(new Set(selectedRole.permissions));
  }, [selectedRole]);
  useEffect(() => {
    if (!overview || createForm.roleId) return;
    const initial =
      overview.roles.find((role) => role.slug === "listing-team") ||
      overview.roles.find((role) => role.slug !== "admin") ||
      overview.roles[0];
    if (initial)
      setCreateForm((current) => ({ ...current, roleId: initial._id }));
  }, [overview, createForm.roleId]);
  useEffect(() => {
    const settings = overview?.automationSettings;
    if (!settings) return;
    setAutomationDraft({
      monthlyReportEnabled: settings.monthly_report_enabled !== false,
      monthlyReportDay: Number(settings.monthly_report_day || 1),
      reminderEnabled: settings.reminder_enabled !== false,
      reminderDaysBefore: Number(settings.reminder_days_before || 30),
      researchEnabled: settings.research_enabled !== false,
      reportRecipients: Array.isArray(settings.report_recipients) ? settings.report_recipients.join(", ") : "",
      stateFilters: Array.isArray(settings.state_filters) ? settings.state_filters.join(", ") : "Pan-India, All Indian states and union territories",
      timezone: String(settings.timezone || "Asia/Kolkata"),
    });
  }, [overview?.automationSettings]);
  useEffect(() => {
    const policies = (overview?.aiModelPolicies || []).filter((policy) =>
      managedAiPurposes.some((entry) => entry.purpose === policy.purpose),
    );
    if (policies.length) setAiPolicyDraft(policies);
  }, [overview?.aiModelPolicies]);

  const filteredMembers = useMemo(
    () =>
      (overview?.members || []).filter((member) =>
        `${member.user?.displayName || ""} ${member.user?.email || ""} ${member.roles.map((role) => role.name).join(" ")}`
          .toLowerCase()
          .includes(search.toLowerCase()),
      ),
    [overview, search],
  );
  const groupedPermissions = useMemo(() => {
    const groups = new Map<string, AdminPermission[]>();
    for (const permission of overview?.permissions || [])
      groups.set(permission.module, [
        ...(groups.get(permission.module) || []),
        permission,
      ]);
    return [...groups.entries()];
  }, [overview]);
  const aiRegistry = useMemo(() => overview?.aiModelRegistry || [], [overview?.aiModelRegistry]);
  const providerFor = (provider: string) => aiRegistry.find((entry) => entry.provider === provider);
  const modelsFor = (provider: string, purpose: AiPolicyPurpose) =>
    modelsForProviderPurpose(aiRegistry, provider, purpose);
  const thinkingLevelsFor = (provider: string, modelId: string, purpose: AiPolicyPurpose) => {
    if (provider === "qwen") return ["none"];
    const levels = modelsFor(provider, purpose).find((model) => model.id === modelId)?.thinkingLevels || [];
    const safeLevels = (provider === "meta" || provider === "zai") ? levels.filter((level) => level !== "none") : levels;
    return safeLevels.length ? safeLevels : (provider === "meta" || provider === "zai") ? ["low"] : ["none"];
  };
  const normalizedThinking = (provider: string, modelId: string, purpose: AiPolicyPurpose, current: string | undefined) => {
    const levels = thinkingLevelsFor(provider, modelId, purpose);
    if (provider === "qwen") return "none";
    if ((provider === "meta" || provider === "zai") && current === "none") return levels.includes("medium") ? "medium" : levels.includes("high") ? "high" : levels.includes("low") ? "low" : levels[0] || "minimal";
    if (purpose === "product_truth") {
      if (provider === "meta" || provider === "zai" || (provider === "openai" && (modelId === "gpt-6.1-terra" || modelId === "gpt-5.6-luna"))) {
        if (current && levels.includes(current)) return current;
        if ((provider === "meta" || provider === "zai" || modelId === "gpt-6.1-terra") && levels.includes("medium")) return "medium";
        return levels.includes("low") ? "low" : levels.includes("high") ? "high" : levels[0] || "low";
      }
      if (current && ["none", "minimal", "low"].includes(current) && levels.includes(current)) {
        return current;
      }
      return levels.includes("low") ? "low" : levels.includes("minimal") ? "minimal" : levels[0] || "none";
    }
    if (purpose === "qa") {
      if (current && levels.includes(current)) return current;
      return levels.includes("low") ? "low" : levels.includes("medium") ? "medium" : levels[0] || "none";
    }
    return current && levels.includes(current) ? current : levels[0] || "none";
  };
  const defaultAiPolicy = (purpose: AiPolicyPurpose): AiModelPolicy => {
    const primary = preferredConfiguredProvider(aiRegistry, purpose);
    const primaryModel = primary
      ? modelsFor(primary.provider, purpose).find((model) => model.id === preferredModelId(primary.provider, modelsFor(primary.provider, purpose), purpose)) || modelsFor(primary.provider, purpose)[0]
      : undefined;
    const fallback = purpose === "image_generation"
      ? undefined
      : preferredConfiguredProvider(aiRegistry, purpose, { exclude: primary?.provider, fallback: true });
    const fallbackModel = fallback
      ? modelsFor(fallback.provider, purpose).find((model) => model.id === preferredModelId(fallback.provider, modelsFor(fallback.provider, purpose), purpose)) || modelsFor(fallback.provider, purpose)[0]
      : undefined;
    const defaultPrimaryProvider = primary?.provider || (purpose === "product_truth" ? "meta" : "openai");
    const defaultPrimaryThinking = normalizedThinking(
      defaultPrimaryProvider,
      primaryModel?.id || "",
      purpose,
      purpose === "product_truth"
        ? ((defaultPrimaryProvider === "meta" || primaryModel?.id === "gpt-6.1-terra") && primaryModel?.thinkingLevels.includes("medium")
          ? "medium"
          : (defaultPrimaryProvider === "meta" || primaryModel?.id === "gpt-6.1-terra") && primaryModel?.thinkingLevels.includes("high")
          ? "high"
          : (primaryModel?.thinkingLevels.includes("low") ? "low" : primaryModel?.thinkingLevels[0]))
        : purpose === "qa"
        ? (primaryModel?.thinkingLevels.includes("low") ? "low" : primaryModel?.thinkingLevels[0])
        : (primaryModel?.thinkingLevels.includes("high") ? "high" : primaryModel?.thinkingLevels[0]),
    );
    const defaultFallbackThinking = fallback && fallbackModel
      ? normalizedThinking(
          fallback.provider,
          fallbackModel.id,
          purpose,
          purpose === "product_truth" && (fallbackModel.id === "gpt-6.1-terra" || fallbackModel.id === "gpt-5.6-luna")
            ? (fallbackModel.thinkingLevels.includes("medium")
              ? "medium"
              : fallbackModel.thinkingLevels.includes("high")
              ? "high"
              : fallbackModel.thinkingLevels[0])
            : purpose === "qa" && fallbackModel.thinkingLevels.includes("low")
            ? "low"
            : fallbackModel.thinkingLevels[0],
        )
      : undefined;
    return {
      purpose,
      primaryProvider: defaultPrimaryProvider,
      primaryModel: primaryModel?.id || "",
      primaryThinking: defaultPrimaryThinking,
      fallbackEnabled: purpose !== "image_generation" && Boolean(fallback && fallbackModel),
      fallbackProvider: fallback?.provider,
      fallbackModel: fallbackModel?.id,
      fallbackThinking: defaultFallbackThinking,
    };
  };
  const aiPoliciesForEditor = managedAiPurposes.map(({ purpose }) =>
    coerceAdminAiPolicy(
      aiPolicyDraft.find((policy) => policy.purpose === purpose) || defaultAiPolicy(purpose),
      aiRegistry,
    ),
  );
  const updateAiPolicy = (purpose: AiPolicyPurpose, change: (policy: AiModelPolicy) => AiModelPolicy) => {
    setAiPolicyDraft((current) => {
      const currentPolicy = current.find((policy) => policy.purpose === purpose) || defaultAiPolicy(purpose);
      return [...current.filter((policy) => policy.purpose !== purpose), change(currentPolicy)];
    });
  };
  const canApplyRecommendedProductTruth = useMemo(() => {
    const metaEntry = aiRegistry.find((entry) => entry.provider === "meta");
    const zaiEntry = aiRegistry.find((entry) => entry.provider === "zai");
    const openAiEntry = aiRegistry.find((entry) => entry.provider === "openai");
    const metaModels = (metaEntry?.models || []).filter((model) => model.purposes.includes("product_truth"));
    const zaiModels = (zaiEntry?.models || []).filter((model) => model.purposes.includes("product_truth"));
    const openAiModels = (openAiEntry?.models || []).filter((model) => model.purposes.includes("product_truth"));
    return Boolean(
      metaEntry?.configured &&
      metaModels.length > 0 &&
      ((zaiEntry?.configured && zaiModels.length > 0) || (openAiEntry?.configured && openAiModels.length > 0)),
    );
  }, [aiRegistry]);

  const applyRecommendedProductTruth = () => {
    const metaEntry = providerFor("meta");
    const zaiEntry = providerFor("zai");
    const openAiEntry = providerFor("openai");
    const metaModels = modelsFor("meta", "product_truth");
    const zaiModels = modelsFor("zai", "product_truth");
    const openAiModels = modelsFor("openai", "product_truth");
    const useZaiFallback = Boolean(zaiEntry?.configured && zaiModels.length > 0);
    if (!metaEntry?.configured || !metaModels.length || (!useZaiFallback && (!openAiEntry?.configured || !openAiModels.length))) {
      setNotice({
        tone: "error",
        text: "Cannot apply recommendation: Meta and at least one fallback vision provider (Z.ai or OpenAI) must be configured.",
      });
      return;
    }
    const metaModel =
      metaModels.find((model) => model.id === "muse-spark-1.3-contributor") ||
      metaModels.find((model) => model.id === "muse-spark-1.2-contributor") ||
      metaModels.find((model) => model.id === "muse-spark-1.3") ||
      metaModels.find((model) => model.id === "muse-spark-1.2") ||
      metaModels[0];
    const fallbackProvider = useZaiFallback ? "zai" : "openai";
    const fallbackModel = useZaiFallback
      ? (zaiModels.find((model) => model.id === "glm-5.3-flash") || zaiModels[0])
      : (openAiModels.find((model) => model.id === "gpt-6.1-terra") ||
         openAiModels.find((model) => model.id === "gpt-5.6-luna") ||
         openAiModels[0]);

    updateAiPolicy("product_truth", (current) => ({
      ...current,
      primaryProvider: "meta",
      primaryModel: metaModel.id,
      primaryThinking: normalizedThinking("meta", metaModel.id, "product_truth", "medium"),
      fallbackEnabled: true,
      fallbackProvider,
      fallbackModel: fallbackModel.id,
      fallbackThinking: normalizedThinking(fallbackProvider, fallbackModel.id, "product_truth", "medium"),
    }));
  };

  const submitUser = async (event: React.FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setNotice(null);
    setCreateError("");
    try {
      const result = await createUser({
        organizationId: organization._id,
        displayName: createForm.displayName,
        email: createForm.email,
        password: createForm.password,
        roleIds: [createForm.roleId as Id<"roles">],
      });
      setShowCreate(false);
      setCreateForm({ displayName: "", email: "", password: "", roleId: "" });
      setNotice({
        tone: "success",
        text: result.welcomeEmailSent
          ? "User created and a welcome email was sent."
          : "User created. Welcome email was not sent — configure RESEND_API_KEY in Supabase Edge Function secrets.",
      });
    } catch (reason) {
      setCreateError(getErrorMessage(reason, "Could not create user."));
    } finally {
      setSaving(false);
    }
  };

  const saveMember = async (
    roleIds: Id<"roles">[],
    status: "active" | "disabled",
    displayName?: string
  ) => {
    if (!editingMember) return;
    setSaving(true);
    setNotice(null);
    try {
      await updateMemberAccess({
        organizationId: organization._id,
        memberId: editingMember._id,
        roleIds,
        status,
        displayName,
      });
      setEditingMember(null);
      setNotice({ tone: "success", text: "Member access updated." });
    } finally {
      setSaving(false);
    }
  };

  const removeMember = async (member: AdminMember) => {
    setSaving(true);
    setNotice(null);
    try {
      await deleteMember({
        organizationId: organization._id,
        memberId: member._id,
      });
      setEditingMember(null);
      setNotice({
        tone: "success",
        text: `${member.user?.displayName || "User"} was removed from ${organization.name}.`,
      });
    } finally {
      setSaving(false);
    }
  };

  const saveRole = async () => {
    if (!selectedRole) return;
    setSaving(true);
    setNotice(null);
    try {
      await updateRolePermissions({
        organizationId: organization._id,
        roleId: selectedRole._id,
        permissionKeys: [...permissionDraft],
      });
      setNotice({
        tone: "success",
        text: `${selectedRole.name} permissions updated.`,
      });
    } catch (reason) {
      setNotice({
        tone: "error",
        text: getErrorMessage(reason, "Could not update role."),
      });
    } finally {
      setSaving(false);
    }
  };

  const saveTeam = async (value: {
    teamId?: string;
    name: string;
    description: string;
    teamType: AdminTeam["team_type"];
    active: boolean;
    memberIds: string[];
    leadMemberId?: string;
  }) => {
    setSaving(true);
    setNotice(null);
    try {
      await upsertTeam({ organizationId: organization._id, ...value });
      setEditingTeam(null);
      setNotice({ tone: "success", text: value.teamId ? `${value.name} team updated.` : `${value.name} team created.` });
    } finally {
      setSaving(false);
    }
  };

  const saveAutomation = async () => {
    setSaving(true);
    setNotice(null);
    try {
      await updateAutomationSettings({
        organizationId: organization._id, ...automationDraft,
        reportRecipients: automationDraft.reportRecipients.split(",").map((value) => value.trim()).filter(Boolean),
        stateFilters: automationDraft.stateFilters.split(",").map((value) => value.trim()).filter(Boolean),
      });
      setNotice({ tone: "success", text: "Event reports, reminders, state coverage, and schedule settings were saved." });
    } catch (reason) {
      setNotice({ tone: "error", text: getErrorMessage(reason, "Could not save automation settings.") });
    } finally { setSaving(false); }
  };

  const saveAiPolicies = async () => {
    const invalidPolicy = aiPoliciesForEditor.find((policy) =>
      !policy.primaryProvider || !policy.primaryModel ||
      !providerFor(policy.primaryProvider)?.configured ||
      !modelsFor(policy.primaryProvider, policy.purpose).some((model) => model.id === policy.primaryModel) ||
      (policy.fallbackEnabled && (
        policy.purpose === "image_generation" ||
        !policy.fallbackProvider ||
        !policy.fallbackModel ||
        !providerFor(policy.fallbackProvider)?.configured ||
        !modelsFor(policy.fallbackProvider, policy.purpose).some((model) => model.id === policy.fallbackModel)
      )),
    );
    if (invalidPolicy) {
      setNotice({ tone: "error", text: `Choose configured server-side ${invalidPolicy.fallbackEnabled ? "primary and fallback models" : "primary model"} for ${managedAiPurposes.find((entry) => entry.purpose === invalidPolicy.purpose)?.label || "this policy"}.` });
      return;
    }
    setSaving(true);
    setNotice(null);
    try {
      await updateAiModelPolicies({
        organizationId: organization._id,
        policies: aiPoliciesForEditor.map((policy) => ({
          ...policy,
          primaryThinking: normalizedThinking(policy.primaryProvider, policy.primaryModel, policy.purpose, policy.primaryThinking),
          fallbackThinking: policy.fallbackEnabled && policy.fallbackProvider && policy.fallbackModel
            ? normalizedThinking(policy.fallbackProvider, policy.fallbackModel, policy.purpose, policy.fallbackThinking)
            : undefined,
        })),
      });
      window.dispatchEvent(new Event("supabase-backend-refresh"));
      window.dispatchEvent(new Event("workspace-refresh"));
      setNotice({ tone: "success", text: "AI model routing policies were saved. New Studio and Catalog jobs will use the configured image-generation model." });
    } catch (reason) {
      setNotice({ tone: "error", text: getErrorMessage(reason, "Could not save AI model policies.") });
    } finally {
      setSaving(false);
    }
  };

  const runRouteProbe = async (key: string, provider: string, model: string, thinkingLevel: string, purpose: AiPolicyPurpose) => {
    if (purpose === "image_generation") return;
    setRouteProbes((current) => ({ ...current, [key]: { status: "running" } }));
    try {
      const result = await probeAiRoute({
        organizationId: organization._id,
        purpose,
        provider,
        model,
        thinkingLevel,
      }) as { ok?: boolean; latencyMs?: number; message?: string };
      setRouteProbes((current) => ({
        ...current,
        [key]: result.ok
          ? { status: "pass", latencyMs: result.latencyMs }
          : { status: "fail", latencyMs: result.latencyMs, message: result.message || "Probe failed." },
      }));
    } catch (reason) {
      setRouteProbes((current) => ({
        ...current,
        [key]: { status: "fail", message: getErrorMessage(reason, "Probe failed.") },
      }));
    }
  };

  const syncUsage = async () => {
    setSaving(true);
    setNotice(null);
    try {
      const result = await syncOpenAiUsage({ days: 31 });
      setNotice({ tone: "success", text: `OpenAI organization usage synced: ${result.images || 0} images and $${Number(result.costUsd || 0).toFixed(4)} billed cost${Array.isArray(result.derivedRateModels) && result.derivedRateModels.length ? `, with billed rates for ${result.derivedRateModels.length} models` : ""}.` });
    } catch (reason) {
      setNotice({ tone: "error", text: getErrorMessage(reason, "Could not sync OpenAI organization usage.") });
    } finally { setSaving(false); }
  };

  if (overviewError)
    return (
      <div className="grid min-h-[60vh] place-items-center p-6">
        <div className="max-w-md rounded-2xl border border-danger/20 bg-white p-6 text-center shadow-sm">
          <ShieldAlert className="mx-auto h-8 w-8 text-danger" />
          <h2 className="mt-3 text-lg font-bold text-on-surface">Could not load Administration</h2>
          <p className="mt-2 text-sm leading-6 text-secondary">{getErrorMessage(overviewError, "Failed to load admin console.")}</p>
          <button onClick={() => window.location.reload()} className="mt-5 rounded-xl bg-primary px-4 py-2.5 text-sm font-bold text-white">Retry</button>
        </div>
      </div>
    );

  if (!overview)
    return (
      <div className="grid min-h-[60vh] place-items-center">
        <Loader2 className="h-7 w-7 animate-spin text-primary" />
      </div>
    );

  return (
    <div className="-m-8 min-h-[calc(100vh-64px)] bg-paper-canvas p-8">
      <div className="mx-auto max-w-[1400px] space-y-7">
        <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-end">
          <div>
            <span className="mb-1 block text-[11px] font-bold uppercase tracking-[0.2em] text-primary">
              Admin console
            </span>
            <h2 className="font-manrope text-2xl sm:text-[28px] font-bold tracking-tight text-on-surface">
              People, teams, roles, and system access
            </h2>
            <p className="mt-1 text-sm text-secondary">
              Control exactly who can plan, generate, approve, and administer{" "}
              {organization.name}.
            </p>
          </div>
          <div className="flex items-center gap-3 rounded-2xl border border-outline-variant/40 bg-white p-3 shadow-sm">
            <div className="grid h-10 w-10 place-items-center rounded-xl bg-soft-blush text-primary">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <div>
              <p className="text-xs font-bold text-on-surface">
                Signed in as {user.displayName}
              </p>
              <p className="mt-0.5 text-[10px] uppercase tracking-wider text-success">
                Full administrator access
              </p>
            </div>
          </div>
        </div>
        {notice && (
          <div
            className={`flex items-center justify-between rounded-xl border p-3 text-sm ${notice.tone === "success" ? "border-success/20 bg-success-surface text-success" : "border-danger/20 bg-danger-surface text-danger"}`}
          >
            <span>{notice.text}</span>
            <button onClick={() => setNotice(null)}>
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        <div className="flex gap-1 overflow-x-auto rounded-xl border border-outline-variant/40 bg-white p-1 shadow-sm">
          {[
            { id: "users", label: "Users & access", icon: Users },
            { id: "teams", label: "Teams", icon: UserCog },
            { id: "roles", label: "Roles", icon: Shield },
            { id: "automation", label: "Automation", icon: CalendarClock },
            { id: "ai", label: "AI routing", icon: Brain },
            { id: "system", label: "System", icon: Activity },
            { id: "costs", label: "Cost Breakdown", icon: Database },
            ...(canManageApiAccess ? [{ id: "api", label: "API access", icon: KeyRound }] : []),
            ...(canApproveRecharges ? [{ id: "recharges", label: "Recharges", icon: Wallet }] : []),
          ].map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              onClick={() => setTab(id as Tab)}
              className={`flex shrink-0 items-center gap-2 rounded-lg px-4 py-2.5 text-sm font-bold transition ${tab === id ? "bg-primary text-white shadow-sm" : "text-secondary hover:bg-surface-container"}`}
            >
              <Icon className="h-4 w-4" />
              {String(label)}
            </button>
          ))}
        </div>

        {tab === "users" && (
          <section className="space-y-4">
            <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
              <div>
                <h3 className="font-manrope text-xl font-bold tracking-tight text-on-surface">
                  Organization members
                </h3>
                <p className="mt-1 text-sm text-secondary">
                  {overview.members.length} accounts · roles determine backend
                  permissions.
                </p>
              </div>
              <div className="flex gap-2">
                <div className="relative">
                  <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-secondary" />
                  <input
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    placeholder="Search users…"
                    className="h-10 rounded-xl border border-outline-variant bg-white pl-9 pr-3 text-sm outline-none focus:border-primary"
                  />
                </div>
                {overview.capabilities.canManageUsers && (
                  <button
                    onClick={() => {
                      setCreateError("");
                      setShowCreate(true);
                    }}
                    className="flex items-center gap-2 rounded-xl bg-primary px-4 py-2 text-sm font-bold text-white"
                  >
                    <Plus className="h-4 w-4" />
                    Create user
                  </button>
                )}
              </div>
            </div>
            <div className="overflow-hidden rounded-2xl border border-outline-variant/40 bg-white shadow-sm">
              <div className="grid grid-cols-[minmax(240px,1.2fr)_minmax(220px,1fr)_120px_48px] border-b border-outline-variant/30 bg-surface-container-low px-5 py-3 text-[10px] font-bold uppercase tracking-widest text-secondary">
                <span>Member</span>
                <span>Roles</span>
                <span>Status</span>
                <span />
              </div>
              {filteredMembers.map((member) => (
                <div
                  key={member._id}
                  className="grid grid-cols-[minmax(240px,1.2fr)_minmax(220px,1fr)_120px_48px] items-center border-b border-outline-variant/20 px-5 py-4 last:border-0"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-primary-container font-bold text-on-primary-container">
                      {(member.user?.displayName || member.user?.email || "U").slice(0, 1).toUpperCase()}
                    </div>
                    <div className="min-w-0">
                      <p className="truncate text-sm font-bold text-on-surface">
                        {member.user?.displayName || "Unknown user"}
                      </p>
                      <p className="truncate text-xs text-secondary">
                        {member.user?.email}
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {member.roles.map((role) => (
                      <span
                        key={role._id}
                        className={`rounded-full px-2 py-1 text-[9px] font-bold uppercase tracking-wider ${role.slug === "admin" ? "bg-primary text-white" : "bg-surface-container-high text-secondary"}`}
                      >
                        {role.name}
                      </span>
                    ))}
                  </div>
                  <span
                    className={`w-fit rounded-full px-2 py-1 text-[9px] font-bold uppercase ${member.status === "active" ? "bg-success-surface text-success" : "bg-danger-surface text-danger"}`}
                  >
                    {member.status}
                  </span>
                  <button
                    aria-label={`Edit ${member.user?.displayName || "member"}`}
                    disabled={!overview.capabilities.canManageUsers}
                    onClick={() => setEditingMember(member)}
                    className="rounded-lg p-2 text-secondary hover:bg-soft-blush hover:text-primary disabled:opacity-30"
                  >
                    <ChevronRight className="h-4 w-4" />
                  </button>
                </div>
              ))}
            </div>
          </section>
        )}

        {tab === "teams" && (
          <section className="space-y-4">
            <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-end">
              <div>
                <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-primary">Operational ownership</p>
                <h3 className="mt-1 font-manrope text-xl font-bold tracking-tight text-on-surface">Organization teams</h3>
                <p className="mt-1 max-w-2xl text-sm text-secondary">Teams group the people who plan, generate, review, and list. Permission-bearing roles remain independently controlled.</p>
              </div>
              {overview.capabilities.canManageUsers && <button onClick={() => setEditingTeam("new")} className="inline-flex items-center justify-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-sm font-bold text-white"><Plus className="h-4 w-4" />Create team</button>}
            </div>
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
              {overview.teams.map((team) => {
                const lead = team.memberships.find((membership) => membership.membership_role === "lead")?.member;
                return <article key={team._id} className={`rounded-2xl border bg-white p-5 shadow-sm ${team.active ? "border-outline-variant/40" : "border-outline-variant/30 opacity-70"}`}>
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><span className="rounded-full bg-soft-blush px-2 py-1 text-[9px] font-bold uppercase tracking-wider text-primary">{team.team_type}</span>{team.is_system && <span className="rounded-full bg-surface-container-high px-2 py-1 text-[9px] font-bold uppercase tracking-wider text-secondary">Built in</span>}<span className={`rounded-full px-2 py-1 text-[9px] font-bold uppercase ${team.active ? "bg-success-surface text-success" : "bg-danger-surface text-danger"}`}>{team.active ? "Active" : "Archived"}</span></div><h4 className="mt-3 truncate font-manrope text-lg font-bold tracking-tight text-on-surface">{team.name}</h4><p className="mt-1 line-clamp-2 min-h-10 text-xs leading-5 text-secondary">{team.description || "No team description."}</p></div>
                    {overview.capabilities.canManageUsers && <button onClick={() => setEditingTeam(team)} className="shrink-0 rounded-lg border border-outline-variant/50 px-3 py-2 text-xs font-bold text-primary hover:bg-soft-blush">Edit</button>}
                  </div>
                  <div className="mt-5 flex items-center justify-between border-t border-outline-variant/25 pt-4">
                    <div className="flex -space-x-2">{team.memberships.slice(0, 4).map((membership) => <span key={membership._id} title={membership.member?.user?.displayName || "Team member"} className="grid h-8 w-8 place-items-center rounded-full border-2 border-white bg-primary-container text-[10px] font-bold text-on-primary-container">{membership.member?.user?.displayName?.slice(0, 1).toUpperCase() || "?"}</span>)}{team.memberships.length > 4 && <span className="grid h-8 w-8 place-items-center rounded-full border-2 border-white bg-surface-container-high text-[9px] font-bold text-secondary">+{team.memberships.length - 4}</span>}{!team.memberships.length && <span className="text-xs text-secondary">No active members</span>}</div>
                    <div className="text-right"><p className="text-xs font-bold text-on-surface">{team.memberships.length} member{team.memberships.length === 1 ? "" : "s"}</p><p className="mt-0.5 max-w-40 truncate text-[10px] text-secondary">{lead?.user?.displayName ? `Lead · ${lead.user.displayName}` : "No designated lead"}</p></div>
                  </div>
                </article>;
              })}
              {!overview.teams.length && <div className="md:col-span-2 xl:col-span-3 rounded-2xl border-2 border-dashed border-outline-variant/40 bg-white p-12 text-center"><Users className="mx-auto h-7 w-7 text-outline" /><h4 className="mt-3 font-manrope text-lg font-bold tracking-tight text-on-surface">No operational teams</h4><p className="mt-1 text-sm text-secondary">Create the first team and assign active organization members.</p></div>}
            </div>
          </section>
        )}

        {tab === "roles" && (
          <section className="grid gap-5 lg:grid-cols-[320px_minmax(0,1fr)]">
            <div className="overflow-hidden rounded-2xl border border-outline-variant/40 bg-white shadow-sm">
              <div className="border-b border-outline-variant/30 p-4">
                <h3 className="font-manrope text-lg font-bold tracking-tight text-on-surface">
                  Organization roles
                </h3>
                <p className="mt-1 text-xs text-secondary">
                  Select a role to define access.
                </p>
              </div>
              <div className="p-2">
                {overview.roles.map((role) => (
                  <button
                    key={role._id}
                    onClick={() => setSelectedRoleId(role._id)}
                    className={`mb-1 w-full rounded-xl p-3 text-left transition ${selectedRoleId === role._id ? "bg-soft-blush" : "hover:bg-surface-container-low"}`}
                  >
                    <div className="flex items-center justify-between">
                      <span
                        className={`text-sm font-bold ${selectedRoleId === role._id ? "text-primary" : "text-on-surface"}`}
                      >
                        {role.name}
                      </span>
                      <span className="text-[10px] text-secondary">
                        {role.permissions.length} rules
                      </span>
                    </div>
                    <p className="mt-1 line-clamp-2 text-[11px] leading-4 text-secondary">
                      {role.description}
                    </p>
                  </button>
                ))}
              </div>
            </div>
            {selectedRole && (
              <div className="rounded-2xl border border-outline-variant/40 bg-white p-6 shadow-sm">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <div className="flex items-center gap-2">
                      <Shield className="h-5 w-5 text-primary" />
                      <h3 className="font-manrope text-xl font-bold tracking-tight text-on-surface">
                        {selectedRole.name}
                      </h3>
                    </div>
                    <p className="mt-2 max-w-2xl text-sm text-secondary">
                      {selectedRole.description}
                    </p>
                  </div>
                  <button
                    disabled={
                      saving ||
                      selectedRole.slug === "admin" ||
                      !overview.capabilities.canManageRoles
                    }
                    onClick={() => void saveRole()}
                    className="flex items-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-sm font-bold text-white disabled:bg-surface-container-high disabled:text-secondary"
                  >
                    {saving && <Loader2 className="h-4 w-4 animate-spin" />}Save
                    permissions
                  </button>
                </div>
                {selectedRole.slug === "admin" && (
                  <div className="mt-5 flex items-center gap-3 rounded-xl border border-primary/15 bg-soft-blush p-4 text-sm text-primary">
                    <LockKeyhole className="h-4 w-4" />
                    The Admin role is permanently granted every permission.
                  </div>
                )}
                <div className="mt-6 space-y-6">
                  {groupedPermissions.map(([module, permissions]) => (
                    <div key={module}>
                      <p className="mb-2 text-[10px] font-bold uppercase tracking-[0.2em] text-secondary">
                        {module}
                      </p>
                      <div className="grid gap-2 md:grid-cols-2">
                        {permissions.map((permission) => {
                          const enabled =
                            selectedRole.slug === "admin" ||
                            permissionDraft.has(permission.key);
                          return (
                            <button
                              key={permission.key}
                              disabled={
                                selectedRole.slug === "admin" ||
                                !overview.capabilities.canManageRoles
                              }
                              onClick={() =>
                                setPermissionDraft((current) => {
                                  const next = new Set(current);
                                  if (next.has(permission.key))
                                    next.delete(permission.key);
                                  else next.add(permission.key);
                                  return next;
                                })
                              }
                              className={`flex items-start gap-3 rounded-xl border p-3 text-left transition ${enabled ? "border-primary/25 bg-soft-blush" : "border-outline-variant/40"}`}
                            >
                              <span
                                className={`mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-md border ${enabled ? "border-primary bg-primary text-white" : "border-outline-variant bg-white"}`}
                              >
                                {enabled && <Check className="h-3.5 w-3.5" />}
                              </span>
                              <span>
                                <span className="block font-mono text-[11px] font-bold text-on-surface">
                                  {permission.key}
                                </span>
                                <span className="mt-1 block text-[11px] leading-4 text-secondary">
                                  {permission.description}
                                </span>
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>
        )}

        {tab === "automation" && (
          <section className="space-y-6">
            <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_360px]">
              <div className="rounded-2xl border border-outline-variant/40 bg-white p-6 shadow-sm">
                <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-start">
                  <div>
                    <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-primary">Event automation</p>
                    <h3 className="mt-2 font-manrope text-xl font-bold tracking-tight text-on-surface">Monthly reports and planning reminders</h3>
                    <p className="mt-1 max-w-2xl text-sm leading-6 text-secondary">Supabase Cron runs an idempotent mail workflow. The default sends the full report on day 1 and a reminder 30 days before each event.</p>
                  </div>
                  <button disabled={saving || !overview.capabilities.canManageSettings} onClick={() => void saveAutomation()} className="rounded-xl bg-primary px-4 py-2.5 text-sm font-bold text-white disabled:opacity-50">Save settings</button>
                </div>
                <div className="mt-6 grid gap-4 sm:grid-cols-2">
                  <label className="rounded-xl border border-outline-variant/40 p-4"><span className="flex items-center justify-between text-sm font-bold text-on-surface">Monthly report<input type="checkbox" checked={automationDraft.monthlyReportEnabled} onChange={(event) => setAutomationDraft({ ...automationDraft, monthlyReportEnabled: event.target.checked })} className="h-4 w-4 accent-primary" /></span><span className="mt-2 block text-xs text-secondary">Complete event calendar emailed every month.</span></label>
                  <label className="rounded-xl border border-outline-variant/40 p-4"><span className="flex items-center justify-between text-sm font-bold text-on-surface">Event reminders<input type="checkbox" checked={automationDraft.reminderEnabled} onChange={(event) => setAutomationDraft({ ...automationDraft, reminderEnabled: event.target.checked })} className="h-4 w-4 accent-primary" /></span><span className="mt-2 block text-xs text-secondary">Advance readiness email for each event.</span></label>
                  <label className="text-xs font-bold uppercase tracking-wider text-secondary">Monthly report day<input type="number" min={1} max={28} value={automationDraft.monthlyReportDay} onChange={(event) => setAutomationDraft({ ...automationDraft, monthlyReportDay: Number(event.target.value) })} className="mt-2 h-11 w-full rounded-xl border border-outline-variant px-3 text-sm text-on-surface outline-none focus:border-primary" /></label>
                  <label className="text-xs font-bold uppercase tracking-wider text-secondary">Reminder lead time<input type="number" min={1} max={180} value={automationDraft.reminderDaysBefore} onChange={(event) => setAutomationDraft({ ...automationDraft, reminderDaysBefore: Number(event.target.value) })} className="mt-2 h-11 w-full rounded-xl border border-outline-variant px-3 text-sm text-on-surface outline-none focus:border-primary" /></label>
                  <label className="sm:col-span-2 text-xs font-bold uppercase tracking-wider text-secondary">Report recipients<input value={automationDraft.reportRecipients} onChange={(event) => setAutomationDraft({ ...automationDraft, reportRecipients: event.target.value })} placeholder="ops@example.com, owner@example.com" className="mt-2 h-11 w-full rounded-xl border border-outline-variant px-3 text-sm normal-case tracking-normal text-on-surface outline-none focus:border-primary" /><span className="mt-1 block text-[10px] font-normal normal-case tracking-normal">Comma-separated. Secrets remain server-only; recipients are organization data in Supabase.</span></label>
                  <label className="sm:col-span-2 text-xs font-bold uppercase tracking-wider text-secondary">States and regions to research<input value={automationDraft.stateFilters} onChange={(event) => setAutomationDraft({ ...automationDraft, stateFilters: event.target.value })} placeholder="Pan-India, Rajasthan, Gujarat" className="mt-2 h-11 w-full rounded-xl border border-outline-variant px-3 text-sm normal-case tracking-normal text-on-surface outline-none focus:border-primary" /></label>
                  <label className="text-xs font-bold uppercase tracking-wider text-secondary">Timezone<input value={automationDraft.timezone} onChange={(event) => setAutomationDraft({ ...automationDraft, timezone: event.target.value })} className="mt-2 h-11 w-full rounded-xl border border-outline-variant px-3 text-sm normal-case tracking-normal text-on-surface outline-none focus:border-primary" /></label>
                  <label className="rounded-xl border border-outline-variant/40 p-4"><span className="flex items-center justify-between text-sm font-bold normal-case tracking-normal text-on-surface">Monthly grounded research<input type="checkbox" checked={automationDraft.researchEnabled} onChange={(event) => setAutomationDraft({ ...automationDraft, researchEnabled: event.target.checked })} className="h-4 w-4 accent-primary" /></span><span className="mt-2 block text-xs font-normal normal-case tracking-normal text-secondary">Refresh state-wise events with Gemini Google Search.</span></label>
                </div>
              </div>
              <aside className="space-y-4">
                <div className="rounded-2xl border border-outline-variant/40 bg-white p-5 shadow-sm"><Mail className="h-5 w-5 text-primary" /><h3 className="mt-3 font-manrope text-lg font-bold tracking-tight text-on-surface">Email readiness</h3><p className="mt-1 text-sm text-secondary">{overview.health.emailConfigured ? "Resend secrets are configured." : "Add RESEND_API_KEY and RESEND_FROM as Supabase Edge Function secrets."}</p><span className={`mt-4 inline-flex rounded-full px-2 py-1 text-[10px] font-bold uppercase ${overview.health.emailConfigured ? "bg-success-surface text-success" : "bg-warning-surface text-warning"}`}>{overview.health.emailConfigured ? "Ready" : "Needs setup"}</span></div>
                <div className="rounded-2xl border border-outline-variant/40 bg-white p-5 shadow-sm"><div className="flex items-start justify-between"><div><p className="text-[10px] font-bold uppercase tracking-wider text-secondary">OpenAI organization billing</p><p className="mt-2 font-manrope text-2xl font-bold tracking-tight text-on-surface">${Number(overview.openaiUsage?.costUsd || 0).toFixed(4)}</p><p className="mt-1 text-xs text-secondary">{overview.openaiUsage?.images || 0} images · {overview.openaiUsage?.requests || 0} requests</p></div><button disabled={saving || !overview.health.openaiAdminConfigured} onClick={() => void syncUsage()} title="Sync the last 31 days" className="rounded-xl border border-outline-variant p-2 text-primary disabled:opacity-30"><RefreshCcw className={`h-4 w-4 ${saving ? "animate-spin" : ""}`} /></button></div><p className="mt-4 text-xs leading-5 text-secondary">{overview.health.openaiAdminConfigured ? `Last synced ${overview.openaiUsage?.lastSyncedAt ? new Date(overview.openaiUsage.lastSyncedAt).toLocaleString("en-IN") : "never"}.` : "Add OPENAI_ADMIN_KEY to fetch authoritative Usage and Costs API totals."}</p></div>
              </aside>
            </div>
            <div className="overflow-hidden rounded-2xl border border-outline-variant/40 bg-white shadow-sm"><div className="border-b border-outline-variant/30 p-5"><h3 className="font-manrope text-lg font-bold tracking-tight text-on-surface">Recent email deliveries</h3><p className="mt-1 text-xs text-secondary">Idempotent audit trail for reports and reminders.</p></div>{overview.recentEventDeliveries?.length ? overview.recentEventDeliveries.map((delivery) => <div key={delivery.id} className="grid gap-2 border-b border-outline-variant/20 px-5 py-3 text-xs last:border-0 sm:grid-cols-[170px_1fr_120px_180px]"><span className="font-bold text-on-surface">{String(delivery.delivery_kind).replace(/_/g, " ")}</span><span className="truncate text-secondary">{delivery.subject}</span><span className={delivery.status === "sent" ? "text-success" : delivery.status === "failed" ? "text-danger" : "text-warning"}>{delivery.status}</span><span className="text-secondary">{new Date(delivery.created_at).toLocaleString("en-IN")}</span></div>) : <div className="p-8 text-center text-sm text-secondary">No report or reminder has been sent yet.</div>}</div>
          </section>
        )}

        {tab === "ai" && (
          <section className="space-y-6">
            <div className="flex flex-col justify-between gap-4 rounded-2xl border border-outline-variant/40 bg-white p-6 shadow-sm lg:flex-row lg:items-start">
              <div>
                <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-primary">Server-side AI routing</p>
                <h3 className="mt-2 font-manrope text-xl font-bold tracking-tight text-on-surface">Generation, vision analysis, pose planning, and QA</h3>
                <p className="mt-2 max-w-3xl text-sm leading-6 text-secondary">Choose approved server-side routes for final image generation, structured product analysis, and image QA. API keys are never shown or stored in this screen. Only providers with a tested adapter can be selected for each task; a vision model can never become a final image generator by configuration alone.</p>
              </div>
              <button disabled={saving || !overview.capabilities.canManageSettings} onClick={() => void saveAiPolicies()} className="flex shrink-0 items-center justify-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-sm font-bold text-white disabled:opacity-50"><Brain className="h-4 w-4" />Save AI routing</button>
            </div>

            <div className="grid gap-4 lg:grid-cols-3">
              <div className="rounded-2xl border border-primary/20 bg-soft-blush p-5 lg:col-span-3">
                <div className="flex items-start gap-3"><LockKeyhole className="mt-0.5 h-5 w-5 shrink-0 text-primary" /><div><h4 className="font-manrope text-base font-bold tracking-tight text-on-surface">Secrets stay in Supabase Edge Function configuration</h4><p className="mt-1 text-sm leading-6 text-secondary">A provider marked <strong>Configured</strong> has its server secret available. Missing providers are visible for planning, but cannot be selected until their secret is added by an administrator outside this application.</p></div></div>
              </div>
            </div>

            <div className="grid gap-5 xl:grid-cols-2">
              {aiPoliciesForEditor.map((policy) => {
                const config = managedAiPurposes.find((entry) => entry.purpose === policy.purpose)!;
                const primaryModels = modelsFor(policy.primaryProvider, policy.purpose);
                const primaryThinkingLevels = thinkingLevelsFor(policy.primaryProvider, policy.primaryModel, policy.purpose);
                const fallbackModels = policy.fallbackProvider ? modelsFor(policy.fallbackProvider, policy.purpose) : [];
                const fallbackThinkingLevels = policy.fallbackProvider && policy.fallbackModel ? thinkingLevelsFor(policy.fallbackProvider, policy.fallbackModel, policy.purpose) : ["none"];
                const primaryConfigured = providerFor(policy.primaryProvider)?.configured === true;
                const fallbackConfigured = !policy.fallbackEnabled || providerFor(policy.fallbackProvider || "")?.configured === true;
                const primaryCandidates = aiRegistry.filter((entry) => modelsFor(entry.provider, policy.purpose).length);
                const fallbackCandidates = aiRegistry.filter((entry) => entry.provider !== policy.primaryProvider && modelsFor(entry.provider, policy.purpose).length);
                return (
                  <article key={policy.purpose} className="overflow-hidden rounded-2xl border border-outline-variant/40 bg-white shadow-sm">
                    <div className="border-b border-outline-variant/30 p-5">
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-primary">{config.label}</p>
                          <p className="mt-2 text-sm leading-6 text-secondary">{config.description}</p>
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          {policy.purpose === "product_truth" && (
                            <button
                              type="button"
                              onClick={applyRecommendedProductTruth}
                              disabled={saving || !overview.capabilities.canManageSettings || !canApplyRecommendedProductTruth}
                              className="rounded-lg border border-primary/30 bg-primary/5 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-primary hover:bg-primary/10 disabled:opacity-50"
                              title="Set Primary: Meta Muse Spark 1.2 Contributor (High), Fallback: OpenAI GPT 6.1 Terra (High)"
                            >
                              Recommended routing
                            </button>
                          )}
                          <span className={`shrink-0 rounded-full px-2.5 py-1 text-[9px] font-bold uppercase tracking-wider ${primaryConfigured && fallbackConfigured ? "bg-success-surface text-success" : "bg-warning-surface text-warning"}`}>{primaryConfigured && fallbackConfigured ? "Ready" : "Needs key"}</span>
                        </div>
                      </div>
                    </div>
                    <div className="space-y-5 p-5">
                      {policy.purpose === "product_truth" &&
                        policy.primaryProvider === "openai" &&
                        (policy.primaryModel === "gpt-5.6-terra" || policy.primaryModel === "gpt-5.6-sol") &&
                        canApplyRecommendedProductTruth && (
                        <div className="flex flex-col gap-2 rounded-xl border border-primary/30 bg-soft-blush p-3 sm:flex-row sm:items-center sm:justify-between">
                          <div>
                            <p className="text-xs font-bold text-on-surface">Switch to Meta Muse Spark 1.2 Contributor (High) + GPT 6.1 Terra (High) fallback</p>
                            <p className="text-[11px] leading-4 text-secondary">Legacy GPT 5.6 Terra/Sol has high per-token pricing. Meta Muse Spark 1.2 Contributor ($0.10 / $0.20 per 1M, High thinking) with OpenAI GPT 6.1 Terra (High thinking) fallback delivers deep pose planning and reliability.</p>
                          </div>
                          <button
                            type="button"
                            onClick={applyRecommendedProductTruth}
                            disabled={saving || !overview.capabilities.canManageSettings}
                            className="shrink-0 rounded-lg bg-primary px-3 py-1.5 text-xs font-bold text-white hover:bg-primary/90 disabled:opacity-50"
                          >
                            Apply low-cost routing
                          </button>
                        </div>
                      )}
                      <div>
                        <div className="mb-3 flex items-center justify-between gap-3"><h4 className="text-sm font-bold text-on-surface">Primary provider</h4><div className="flex items-center gap-2"><span className={`rounded-full px-2 py-1 text-[9px] font-bold uppercase ${primaryConfigured ? "bg-success-surface text-success" : "bg-warning-surface text-warning"}`}>{primaryConfigured ? "Configured" : "Missing secret"}</span>{policy.purpose !== "image_generation" && <button type="button" disabled={saving || !primaryConfigured || !policy.primaryModel || !overview.capabilities.canManageSettings || routeProbes[`${policy.purpose}-primary`]?.status === "running"} onClick={() => void runRouteProbe(`${policy.purpose}-primary`, policy.primaryProvider, policy.primaryModel, policy.primaryThinking, policy.purpose)} className="rounded-lg border border-outline-variant px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-secondary disabled:opacity-50">{routeProbes[`${policy.purpose}-primary`]?.status === "running" ? "Testing…" : "Test"}</button>}</div></div>
                        {routeProbes[`${policy.purpose}-primary`]?.status === "pass" && <p className="mb-3 text-xs text-success">Primary probe passed in {routeProbes[`${policy.purpose}-primary`]?.latencyMs} ms.</p>}
                        {routeProbes[`${policy.purpose}-primary`]?.status === "fail" && <p className="mb-3 text-xs text-danger">{routeProbes[`${policy.purpose}-primary`]?.message || "Primary probe failed."}</p>}
                        <div className="grid gap-3 sm:grid-cols-3">
                          <label className="text-[10px] font-bold uppercase tracking-wider text-secondary">Provider<select value={policy.primaryProvider} disabled={saving || !overview.capabilities.canManageSettings} onChange={(event) => { const provider = event.target.value; const options = modelsFor(provider, policy.purpose); const model = options.find((entry) => entry.id === preferredModelId(provider, options, policy.purpose)) || options[0]; updateAiPolicy(policy.purpose, (current) => ({ ...current, primaryProvider: provider, primaryModel: model?.id || "", primaryThinking: normalizedThinking(provider, model?.id || "", policy.purpose, undefined) })); }} className="mt-2 h-11 w-full rounded-xl border border-outline-variant bg-white px-3 text-sm font-semibold normal-case tracking-normal text-on-surface outline-none focus:border-primary disabled:opacity-50">{primaryCandidates.map((entry) => <option key={entry.provider} value={entry.provider} disabled={!entry.configured && entry.provider !== policy.primaryProvider}>{providerLabel(entry.provider)}{entry.configured ? "" : " · missing secret"}</option>)}</select></label>
                          <label className="text-[10px] font-bold uppercase tracking-wider text-secondary">Model<select value={policy.primaryModel} disabled={saving || !overview.capabilities.canManageSettings || !primaryModels.length} onChange={(event) => { const modelId = event.target.value; updateAiPolicy(policy.purpose, (current) => ({ ...current, primaryModel: modelId, primaryThinking: normalizedThinking(current.primaryProvider, modelId, policy.purpose, current.primaryThinking) })); }} className="mt-2 h-11 w-full rounded-xl border border-outline-variant bg-white px-3 text-sm font-semibold normal-case tracking-normal text-on-surface outline-none focus:border-primary disabled:opacity-50"><option value="" disabled>Select model</option>{primaryModels.map((model) => <option key={model.id} value={model.id}>{model.label}</option>)}</select></label>
                          <label className="text-[10px] font-bold uppercase tracking-wider text-secondary">Thinking<select value={policy.primaryThinking} disabled={saving || !overview.capabilities.canManageSettings || policy.primaryProvider === "qwen"} onChange={(event) => updateAiPolicy(policy.purpose, (current) => ({ ...current, primaryThinking: event.target.value }))} className="mt-2 h-11 w-full rounded-xl border border-outline-variant bg-white px-3 text-sm font-semibold normal-case tracking-normal text-on-surface outline-none focus:border-primary disabled:opacity-50">{primaryThinkingLevels.map((level) => <option key={level} value={level}>{thinkingLabel(level)}</option>)}</select></label>
                        </div>
                        {policy.primaryProvider === "qwen" && <p className="mt-3 rounded-lg bg-surface-container-low px-3 py-2 text-xs leading-5 text-secondary">Qwen structured vision runs with thinking off so the Product Truth JSON contract remains reliable.</p>}
                        {policy.primaryProvider === "zai" && <p className="mt-3 rounded-lg bg-surface-container-low px-3 py-2 text-xs leading-5 text-secondary">Z.ai GLM 5.3 Flash is a native multimodal VLM with forced deep thinking, 1M context, and a 50-concurrent-request limit (GLM 5.3 FlashX sibling runs at 200 tok/s with 20x concurrency).</p>}
                        {policy.primaryProvider === "meta" && <p className="mt-3 rounded-lg bg-surface-container-low px-3 py-2 text-xs leading-5 text-secondary">Muse Spark 1.3 Contributor is highly recommended for ultra-low token cost (~$0.10 / $0.20 per 1M tokens). Standard models (~$1.25 / $4.25) do not train on your data. Reasoning cannot be turned off.</p>}
                        {primaryModels.find((model) => model.id === policy.primaryModel)?.help && <p className="mt-3 rounded-lg bg-surface-container-low px-3 py-2 text-xs leading-5 text-secondary">{primaryModels.find((model) => model.id === policy.primaryModel)?.help}</p>}
                        {policy.purpose === "image_generation" && <p className="mt-3 rounded-lg bg-surface-container-low px-3 py-2 text-xs leading-5 text-secondary">GPT Image 2.6 (Sunburst default and Flare), GPT Image 2.5, and GPT Image 2 are supported for production catalog generation. Gemini, Qwen, and Muse Spark are available only for vision analysis or QA until a separately tested image-generation adapter is added.</p>}
                        {policy.repairRequired && <p className="mt-3 rounded-lg border border-warning/25 bg-warning-surface px-3 py-2 text-xs leading-5 text-warning">{policy.repairMessage || "This stored policy needs review. Save the displayed route to repair it."}</p>}
                      </div>

                      {policy.purpose !== "image_generation" && (
                        <div className="border-t border-outline-variant/25 pt-5">
                          <label className="flex cursor-pointer items-start justify-between gap-3 rounded-xl border border-outline-variant/40 p-4"><span><span className="block text-sm font-bold text-on-surface">Use a fallback provider</span><span className="mt-1 block text-xs leading-5 text-secondary">Tried next, exactly as selected, when the primary fails for a reason another model can fix: model not available, missing or rejected API key, quota or billing, rate limit, timeout, or a server error. Recommended chain: Meta Muse Spark → Z.ai GLM 5.3 Flash (50x concurrency) → OpenAI GPT 6.1 Terra (Medium) → GPT 5.6 Luna.</span></span><input type="checkbox" checked={policy.fallbackEnabled} disabled={saving || !overview.capabilities.canManageSettings} onChange={(event) => { if (event.target.checked && !fallbackCandidates.some((entry) => entry.configured)) { setNotice({ tone: "error", text: "No other provider has its API key configured on the server, so there is no model to fall back to. Add that provider's key to the functions service first." }); return; } updateAiPolicy(policy.purpose, (current) => { if (!event.target.checked) return { ...current, fallbackEnabled: false }; const existingUsable = current.fallbackProvider && current.fallbackProvider !== current.primaryProvider && providerFor(current.fallbackProvider)?.configured === true && modelsFor(current.fallbackProvider, policy.purpose).some((model) => model.id === current.fallbackModel); const candidate = existingUsable ? providerFor(current.fallbackProvider!) : fallbackCandidates.find((entry) => entry.provider === "zai" && entry.configured) || fallbackCandidates.find((entry) => entry.provider === "openai" && entry.configured) || fallbackCandidates.find((entry) => entry.configured); const options = candidate ? modelsFor(candidate.provider, policy.purpose) : []; const model = options.find((entry) => entry.id === preferredModelId(candidate?.provider || "", options, policy.purpose)) || options[0]; return { ...current, fallbackEnabled: true, fallbackProvider: existingUsable ? current.fallbackProvider : candidate?.provider, fallbackModel: existingUsable ? current.fallbackModel : model?.id, fallbackThinking: existingUsable ? current.fallbackThinking : candidate && model ? normalizedThinking(candidate.provider, model.id, policy.purpose, undefined) : undefined }; }); }} className="mt-1 h-4 w-4 accent-primary disabled:opacity-50" /></label>
                          {policy.fallbackEnabled && <div className="mt-3 grid gap-3 sm:grid-cols-3"><label className="text-[10px] font-bold uppercase tracking-wider text-secondary">Fallback provider<select value={policy.fallbackProvider || ""} disabled={saving || !overview.capabilities.canManageSettings} onChange={(event) => { const provider = event.target.value; const options = modelsFor(provider, policy.purpose); const model = options.find((entry) => entry.id === preferredModelId(provider, options, policy.purpose)) || options[0]; updateAiPolicy(policy.purpose, (current) => ({ ...current, fallbackProvider: provider, fallbackModel: model?.id || "", fallbackThinking: normalizedThinking(provider, model?.id || "", policy.purpose, undefined) })); }} className="mt-2 h-11 w-full rounded-xl border border-outline-variant bg-white px-3 text-sm font-semibold normal-case tracking-normal text-on-surface outline-none focus:border-primary disabled:opacity-50"><option value="" disabled>Select provider</option>{fallbackCandidates.map((entry) => <option key={entry.provider} value={entry.provider} disabled={!entry.configured && entry.provider !== policy.fallbackProvider}>{providerLabel(entry.provider)}{entry.configured ? "" : " · missing secret"}</option>)}</select></label>
                            <label className="text-[10px] font-bold uppercase tracking-wider text-secondary">Fallback model<select value={policy.fallbackModel || ""} disabled={saving || !overview.capabilities.canManageSettings || !fallbackModels.length} onChange={(event) => { const modelId = event.target.value; updateAiPolicy(policy.purpose, (current) => ({ ...current, fallbackModel: modelId, fallbackThinking: normalizedThinking(current.fallbackProvider || "", modelId, policy.purpose, current.fallbackThinking) })); }} className="mt-2 h-11 w-full rounded-xl border border-outline-variant bg-white px-3 text-sm font-semibold normal-case tracking-normal text-on-surface outline-none focus:border-primary disabled:opacity-50"><option value="" disabled>Select model</option>{fallbackModels.map((model) => <option key={model.id} value={model.id}>{model.label}</option>)}</select></label>
                            <label className="text-[10px] font-bold uppercase tracking-wider text-secondary">Fallback thinking<select value={policy.fallbackThinking || "none"} disabled={saving || !overview.capabilities.canManageSettings || policy.fallbackProvider === "qwen"} onChange={(event) => updateAiPolicy(policy.purpose, (current) => ({ ...current, fallbackThinking: event.target.value }))} className="mt-2 h-11 w-full rounded-xl border border-outline-variant bg-white px-3 text-sm font-semibold normal-case tracking-normal text-on-surface outline-none focus:border-primary disabled:opacity-50">{fallbackThinkingLevels.map((level) => <option key={level} value={level}>{thinkingLabel(level)}</option>)}</select></label></div>}
                          {policy.fallbackEnabled && policy.fallbackProvider && policy.fallbackModel && (
                            <div className="mt-3 flex items-center justify-between gap-3">
                              <p className="text-xs text-secondary">
                                {routeProbes[`${policy.purpose}-fallback`]?.status === "pass"
                                  ? `Fallback probe passed in ${routeProbes[`${policy.purpose}-fallback`]?.latencyMs} ms.`
                                  : routeProbes[`${policy.purpose}-fallback`]?.status === "fail"
                                    ? (routeProbes[`${policy.purpose}-fallback`]?.message || "Fallback probe failed.")
                                    : "Tiny JSON ping. Does not generate catalog images."}
                              </p>
                              <button type="button" disabled={saving || !fallbackConfigured || !overview.capabilities.canManageSettings || routeProbes[`${policy.purpose}-fallback`]?.status === "running"} onClick={() => void runRouteProbe(`${policy.purpose}-fallback`, policy.fallbackProvider || "", policy.fallbackModel || "", policy.fallbackThinking || "low", policy.purpose)} className="rounded-lg border border-outline-variant px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-secondary disabled:opacity-50">{routeProbes[`${policy.purpose}-fallback`]?.status === "running" ? "Testing…" : "Test fallback"}</button>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
            {!overview.capabilities.canManageSettings && <p className="rounded-xl border border-warning/20 bg-warning-surface px-4 py-3 text-sm text-warning">You can review routing, but an administrator with settings permission must make changes.</p>}
          </section>
        )}

        {tab === "system" && (
          <section className="space-y-7">
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-5">
              <HealthCard
                label="Supabase business backend"
                ok={overview.health.supabase}
                icon={Database}
                detail="Data & orchestration"
              />
              <HealthCard
                label="Firebase Auth + Storage"
                ok={overview.health.firebaseConfigured}
                icon={Shield}
                detail="Identity & media"
              />
              <HealthCard
                label="OpenAI image provider"
                ok={overview.health.openaiConfigured}
                icon={ImageIcon}
                detail="Server only"
              />
              <HealthCard
                label="Gemini analysis & QA"
                ok={overview.health.geminiConfigured}
                icon={Brain}
                detail="Server only"
              />
              <HealthCard
                label="Organization users"
                ok={overview.health.memberCount > 0}
                icon={Users}
                detail={`${overview.health.memberCount} members`}
              />
            </div>
            <div className="rounded-2xl border border-outline-variant/40 bg-white p-5 shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="font-manrope text-lg font-bold tracking-tight text-on-surface">
                    LangGraph & LangChain Persistent Checkpointer
                  </h3>
                  <p className="mt-1 text-xs text-secondary">
                    Runs inside Railway FastAPI (Product DNA and pose planning graphs) with durable PostgreSQL checkpoints across steps.
                  </p>
                </div>
                <span
                  className={`rounded-full px-3 py-1 text-xs font-bold ${
                    workflowOverview?.checkpointer?.tables_ready
                      ? "bg-success-surface text-success"
                      : workflowOverviewError
                        ? "bg-rose-50 text-rose-700"
                        : workflowOverviewLoading
                          ? "bg-surface-container text-secondary"
                          : "bg-amber-50 text-amber-800"
                  }`}
                >
                  {workflowOverview?.checkpointer?.tables_ready
                    ? "PostgresSaver Active"
                    : workflowOverviewError
                      ? "Orchestrator Unreachable"
                      : workflowOverviewLoading
                        ? "Checking orchestrator…"
                        : "Checkpointer Not Ready"}
                </span>
              </div>
              {workflowOverviewError && (
                <div className="mt-3 rounded-xl border border-rose-200 bg-rose-50/70 p-3 text-xs text-rose-800">
                  {workflowOverviewError.message || "Could not load LangGraph orchestrator telemetry."}
                </div>
              )}
              {workflowOverview && (
                <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <div className="rounded-xl bg-surface-container-low p-3">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-secondary">Checkpoints Saved</p>
                    <p className="mt-1 text-lg font-bold text-on-surface">{workflowOverview.checkpointer?.total_checkpoints ?? 0}</p>
                  </div>
                  <div className="rounded-xl bg-surface-container-low p-3">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-secondary">Persisted Threads</p>
                    <p className="mt-1 text-lg font-bold text-on-surface">{workflowOverview.checkpointer?.total_threads ?? 0}</p>
                  </div>
                  <div className="rounded-xl bg-surface-container-low p-3">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-secondary">Graph Nodes</p>
                    <p className="mt-1 text-lg font-bold text-on-surface">{workflowOverview.nodes?.length ?? 0}</p>
                  </div>
                  <div className="rounded-xl bg-surface-container-low p-3">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-secondary">Active Providers</p>
                    <p className="mt-1 text-xs font-semibold text-on-surface">
                      {Object.entries(workflowOverview.providers_configured || {}).filter(([, on]) => on).map(([k]) => k.toUpperCase()).join(", ") || "None"}
                    </p>
                  </div>
                </div>
              )}
            </div>
            <div>
              <div className="mb-4">
                <h3 className="font-manrope text-xl font-bold tracking-tight text-on-surface">
                  Recent audit activity
                </h3>
                <p className="mt-1 text-sm text-secondary">
                  Security, planning, and generation changes recorded in Supabase.
                </p>
              </div>
              <div className="overflow-hidden rounded-2xl border border-outline-variant/40 bg-white shadow-sm">
                <div className="grid grid-cols-[210px_1fr_170px] border-b border-outline-variant/30 bg-surface-container-low px-5 py-3 text-[10px] font-bold uppercase tracking-widest text-secondary">
                  <span>Action</span>
                  <span>Entity</span>
                  <span>Time</span>
                </div>
                {overview.recentAuditLogs.length ? (
                  overview.recentAuditLogs.map((log) => (
                    <div
                      key={log._id}
                      className="grid grid-cols-[210px_1fr_170px] border-b border-outline-variant/20 px-5 py-3 text-[12px] last:border-0"
                    >
                      <span className="font-semibold text-on-surface">
                        {log.action}
                      </span>
                      <span className="font-mono text-secondary">
                        {log.entityType} · {String(log.entityId).slice(-10)}
                      </span>
                      <span className="text-secondary">
                        {new Intl.DateTimeFormat("en-IN", {
                          dateStyle: "short",
                          timeStyle: "short",
                        }).format(log.timestamp)}
                      </span>
                    </div>
                  ))
                ) : (
                  <div className="p-10 text-center text-sm text-secondary">
                    No audited changes yet.
                  </div>
                )}
              </div>
            </div>
            <div className="flex items-start gap-4 rounded-2xl border border-outline-variant/40 bg-white p-5">
              <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-success-surface text-success">
                <UserCog className="h-5 w-5" />
              </div>
              <div>
                <h3 className="font-manrope text-lg font-bold tracking-tight text-on-surface">
                  Secure configuration boundary
                </h3>
                <p className="mt-1 max-w-3xl text-sm leading-6 text-secondary">
                  Firebase Auth owns passwords, sessions, identity tokens, and
                  account disabling. Firebase Storage owns source and generated
                  media. Supabase stores business records, organization roles,
                  generation sessions, and audit logs; provider keys remain
                  server-only.
                </p>
              </div>
            </div>
            <div className="flex items-start gap-4 rounded-2xl border border-emerald-500/30 bg-emerald-50/40 p-5">
              <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-emerald-100 text-emerald-700">
                <ShieldCheck className="h-5 w-5" />
              </div>
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="font-manrope text-lg font-bold tracking-tight text-on-surface">
                    Asset retention & cloud preservation policy
                  </h3>
                  <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-emerald-800">
                    2–3 Year Guarantee (1,095 Days)
                  </span>
                </div>
                <p className="mt-1 max-w-3xl text-sm leading-6 text-secondary">
                  All generated photoshoot assets, multi-pose master files, ZIP archives, and product reference analyses are retained in cloud storage for 2–3 years (1,095 days). The legacy 30–60 day auto-deletion lifecycle has been disabled; photoshoots remain persistently accessible for e-commerce feeds, marketing replays, and catalog downloads.
                </p>
              </div>
            </div>
          </section>
        )}
        
        {tab === "recharges" && canApproveRecharges && <RechargeRequests />}
        {tab === "api" && canManageApiAccess && <ApiAccessPanel />}

        {tab === "costs" && (
          <section className="space-y-6">
            <div>
              <h2 className="text-xl font-bold text-on-surface">AI Cost Breakdown</h2>
              <p className="mt-1 text-sm text-secondary">Recent generation and QA costs grouped by job and pose.</p>
            </div>
            <div className="rounded-2xl border border-outline-variant/40 bg-white overflow-hidden shadow-sm">
              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-outline-variant/40 text-left text-sm">
                  <thead className="bg-surface-container-lowest">
                    <tr>
                      <th className="px-4 py-3 font-semibold text-secondary">Job ID</th>
                      <th className="px-4 py-3 font-semibold text-secondary">Pose</th>
                      <th className="px-4 py-3 font-semibold text-secondary">Run Kind</th>
                      <th className="px-4 py-3 font-semibold text-secondary">Provider / Model</th>
                      <th className="px-4 py-3 font-semibold text-secondary text-right">Tokens (In/Out)</th>
                      <th className="px-4 py-3 font-semibold text-secondary text-right">Cost (USD)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-outline-variant/20">
                    {overview.recentAiRuns?.map((run, idx) => (
                      <tr key={idx} className="hover:bg-surface-container-lowest">
                        <td className="px-4 py-3 font-mono text-[11px] truncate max-w-[120px]">{run.job_id}</td>
                        <td className="px-4 py-3">{run.pose_index ?? "-"}</td>
                        <td className="px-4 py-3 capitalize">{String(run.run_kind).replace(/_/g, " ")}</td>
                        <td className="px-4 py-3 text-[11px] font-mono">{run.provider} / {run.model}</td>
                        <td className="px-4 py-3 text-right text-secondary text-xs">{run.input_tokens} / {run.output_tokens}</td>
                        <td className="px-4 py-3 text-right font-medium">${Number(run.cost_usd || 0).toFixed(4)}</td>
                      </tr>
                    ))}
                    {!overview.recentAiRuns?.length && (
                      <tr>
                        <td colSpan={6} className="px-4 py-8 text-center text-secondary">No AI runs recorded recently.</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </section>
        )}

      </div>

      {showCreate && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-[#20161b]/45 p-4 backdrop-blur-sm">
          <form
            onSubmit={submitUser}
            className="w-full max-w-lg rounded-3xl bg-white p-7 shadow-2xl"
          >
            <div className="flex items-start justify-between">
              <div>
                <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-primary">
                  New team member
                </p>
                <h3 className="mt-2 font-manrope text-2xl font-bold tracking-tight text-on-surface">
                  Create user account
                </h3>
                <p className="mt-1 text-sm text-secondary">
                  The user can sign in immediately with the password you set.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                className="rounded-lg p-2 text-secondary hover:bg-surface-container"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="mt-7 space-y-4">
              <label className="block text-sm font-semibold text-on-surface">
                Full name
                <input
                  required
                  value={createForm.displayName}
                  onChange={(event) =>
                    setCreateForm({
                      ...createForm,
                      displayName: event.target.value,
                    })
                  }
                  className="mt-2 h-11 w-full rounded-xl border border-outline-variant px-3 outline-none focus:border-primary"
                />
              </label>
              <label className="block text-sm font-semibold text-on-surface">
                Email address
                <input
                  required
                  type="email"
                  autoComplete="off"
                  value={createForm.email}
                  onChange={(event) =>
                    setCreateForm({ ...createForm, email: event.target.value })
                  }
                  className="mt-2 h-11 w-full rounded-xl border border-outline-variant px-3 outline-none focus:border-primary"
                />
              </label>
              <label className="block text-sm font-semibold text-on-surface">
                Temporary password
                <input
                  required
                  minLength={8}
                  type="password"
                  autoComplete="new-password"
                  value={createForm.password}
                  onChange={(event) =>
                    setCreateForm({
                      ...createForm,
                      password: event.target.value,
                    })
                  }
                  className="mt-2 h-11 w-full rounded-xl border border-outline-variant px-3 outline-none focus:border-primary"
                />
                <span className="mt-1 block text-[10px] font-normal text-secondary">
                  Minimum 8 characters. Share it through a secure channel.
                </span>
              </label>
              <label className="block text-sm font-semibold text-on-surface">
                Initial role
                <select
                  required
                  value={createForm.roleId}
                  onChange={(event) =>
                    setCreateForm({ ...createForm, roleId: event.target.value })
                  }
                  className="mt-2 h-11 w-full rounded-xl border border-outline-variant bg-white px-3 outline-none focus:border-primary"
                >
                  {overview.roles.map((role) => (
                    <option key={role._id} value={role._id}>
                      {role.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {createError && (
              <div
                role="alert"
                className="mt-4 rounded-xl border border-danger/15 bg-danger-surface p-3 text-sm text-danger"
              >
                {createError}
              </div>
            )}
            <div className="mt-7 flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                className="rounded-xl border border-outline-variant px-4 py-2.5 text-sm font-bold text-secondary"
              >
                Cancel
              </button>
              <button
                disabled={saving}
                className="flex items-center gap-2 rounded-xl bg-primary px-5 py-2.5 text-sm font-bold text-white disabled:opacity-50"
              >
                {saving ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Plus className="h-4 w-4" />
                )}
                Create account
              </button>
            </div>
          </form>
        </div>
      )}
      {editingTeam && (
        <TeamEditor
          key={editingTeam === "new" ? "new" : editingTeam._id}
          team={editingTeam === "new" ? null : editingTeam}
          members={overview.members}
          saving={saving}
          onClose={() => setEditingTeam(null)}
          onSave={saveTeam}
        />
      )}
      {editingMember && (
        <MemberEditor
          member={editingMember}
          roles={overview.roles}
          saving={saving}
          onClose={() => setEditingMember(null)}
          onSave={saveMember}
          onDelete={removeMember}
        />
      )}
    </div>
  );
}
