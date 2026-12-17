import { useEffect, useRef, useState } from "react";
import type { Database } from "../database.types";
import { supabase } from "./supabase";
import { resolveCatalogAssetUrl } from "./catalogStorage";
import { visibleGenerationDetailedStatus } from "./generationStatus";
import { functionInvokeErrorMessage, appApiInvokeTimeoutMs, isGatewayCutFailure, isRetryableInvokeOperation } from "./errors";
import { scopePoseRowsToJob } from "./generationRuns";
import { buildPoseVersions, summarizeRegenerations } from "./poseVersions";
import { isQueueCompatiblePosePlan } from "./posePlanCompatibility";
import { ANALYSIS_RUN_KINDS, GENERATION_RUN_KIND, QA_RUN_KIND, attributeJobCostRuns, rollupSessionCost, type CostRun } from "./sessionCost";
import { captureClientSentryException } from "./sentry";
import { analyzeUntilSettled } from "./analysisPending";

export type Id<_Table extends string> = string;
export type BackendEndpoint = string;

export type GenerationJobRow = Database["public"]["Tables"]["generation_jobs"]["Row"];
export type SessionGenerationRow = Database["public"]["Tables"]["session_generations"]["Row"];
export type CatalogSessionRow = Database["public"]["Tables"]["catalog_sessions"]["Row"];
export type PlanningBatchRow = Database["public"]["Tables"]["planning_batches"]["Row"];
export type PlanningRequestRow = Database["public"]["Tables"]["planning_requests"]["Row"];
export type PlanningAssetRow = Database["public"]["Tables"]["planning_assets"]["Row"];
export type CatalogWorkItemRow = Database["public"]["Tables"]["catalog_work_items"]["Row"];
export type ProductDnaVersionRow = Database["public"]["Tables"]["product_dna_versions"]["Row"];
export type QaAssessmentRow = Database["public"]["Tables"]["qa_assessments"]["Row"];
export type NotificationRow = Database["public"]["Tables"]["notifications"]["Row"];

export interface ProductDnaBottomWear {
  has_bottom_wear?: boolean;
  cut_class?: string;
  main_color?: string;
  pattern?: string;
  surface_detail?: string;
  taper_rule?: string;
  leg_architecture?: string;
  hem_finish?: string;
}

export interface ProductDnaSummary {
  sku_id?: string;
  sku_name?: string;
  organization_id?: string;
  version: number;
  approved: boolean;
  approved_by?: string | null;
  source_fingerprint?: string;
  status?: string;
  category?: string;
  garment_family?: string;
  main_color?: string;
  secondary_colors?: string[];
  color_blocking?: Record<string, string>;
  silhouette?: string;
  length_class?: string;
  neckline?: string;
  sleeve_type?: string;
  sleeve_length?: string;
  embroidery_zones?: string[];
  print_zones?: string[];
  border_details?: string;
  closure_details?: string;
  fabric_type?: string;
  drape_behavior?: string;
  fabric_sheen?: string;
  transparency?: string;
  dupatta_present?: boolean;
  dupatta_details?: string;
  bottom_wear?: ProductDnaBottomWear;
  explicit_invariants?: string[];
  prohibited_changes?: string[];
  confidence_score?: number;
  metadata?: Record<string, unknown>;
}

export interface PlannedPoseSpec {
  pose_number: number;
  pose_type: string;
  title: string;
  prompt: string;
  framing_focus?: string;
  highlight_zone?: string;
}

export interface ProductDnaExtractResult {
  status?: string;
  thread_id?: string;
  persisted?: boolean;
  approved?: boolean;
  product_dna?: ProductDnaSummary | null;
  pose_plans?: PlannedPoseSpec[];
  scene_lock?: Record<string, unknown> | null;
  model_lock?: Record<string, unknown> | null;
  retrieved_guidance_count?: number;
}

export interface WorkflowOverviewResult {
  status?: string;
  engine?: string;
  checkpointer?: {
    backend?: string;
    tables_ready?: boolean;
    total_checkpoints?: number;
    total_threads?: number;
  };
  nodes?: string[];
  providers_configured?: Record<string, boolean>;
  valkey_connected?: boolean;
}

export interface WorkflowCheckpointsResult {
  status: string;
  thread_id: string;
  count: number;
  checkpoints: Array<{
    checkpoint_id: string;
    step: number;
    source: string;
    status: string;
    dna_version?: number | null;
    dna_approved?: boolean | null;
    pose_plans_count: number;
    generated_poses_count: number;
    corrections_count: number;
    requires_human_review?: boolean | null;
    error?: string | null;
  }>;
}

export interface UseQueryResult<T = any> {
  data: T;
  error: Error | null;
  isLoading: boolean;
}

export const api = {
  dna: { extract: "dna.extract", get: "dna.get", approve: "dna.approve" },
  workflows: { overview: "workflows.overview", checkpoints: "workflows.checkpoints" },
  analysis: { analyzeReferences: "analysis.analyzeReferences" },
  files: { saveReference: "files.saveReference" },
  generation: { queueSku: "generation.queueSku", regeneratePose: "generation.regeneratePose" },
  jobs: { list: "jobs.list", get: "jobs.get", getQueuePosition: "jobs.getQueuePosition", cancel: "jobs.cancel", remove: "jobs.remove", regenerateSession: "jobs.regenerateSession", rerunQa: "jobs.rerunQa", approve: "jobs.approve" },
  notifications: { list: "notifications.list", markRead: "notifications.markRead", markAllRead: "notifications.markAllRead" },
  catalog: {
    list: "catalog.list", get: "catalog.get", createCatalog: "catalog.createCatalog", bulkAddVariants: "catalog.bulkAddVariants",
    setVariantReferences: "catalog.setVariantReferences", removeVariant: "catalog.removeVariant", scheduleCatalog: "catalog.scheduleCatalog",
    cancelScheduledCatalog: "catalog.cancelScheduledCatalog", addCatalogStyleReference: "catalog.addCatalogStyleReference",
    removeCatalogStyleReference: "catalog.removeCatalogStyleReference", retryVariant: "catalog.retryVariant",
    saveStylingPlan: "catalog.saveStylingPlan", delete: "catalog.delete", stopGeneration: "catalog.stopGeneration"
  },
  catalogProduction: {
    importGoogleSheetDryRun: "catalogProduction.importGoogleSheetDryRun",
    importGoogleSheet: "catalogProduction.importGoogleSheet",
    createFromPlanning: "catalogProduction.createFromPlanning",
    assign: "catalogProduction.assign",
    reviewQc: "catalogProduction.reviewQc",
    markListingDone: "catalogProduction.markListingDone",
    reconcile: "catalogProduction.reconcile",
    bulkGenerate: "catalogProduction.bulkGenerate",
  },
  styling: { updateSessionPlan: "studio.updateStylingPlan" },
  eventIntelligence: { roadmap: "eventIntelligence.roadmap", runResearch: "eventIntelligence.runResearch", seedCalendar: "eventIntelligence.seedCalendar" },
  eventDigest: { sendDigestNow: "eventDigest.sendDigestNow" },
  events: { create: "events.create" },
  admin: { overview: "admin.overview", apiAccess: "admin.apiAccess", createApiKey: "admin.apiAccess.createKey", revokeApiKey: "admin.apiAccess.revokeKey", createApiSession: "admin.apiAccess.createSession", revokeApiSession: "admin.apiAccess.revokeSession", upsertTeam: "admin.upsertTeam", updateRolePermissions: "admin.updateRolePermissions", updateAutomationSettings: "admin.updateAutomationSettings", updateAiModelPolicies: "admin.updateAiModelPolicies", probeAiRoute: "admin.probeAiRoute", syncOpenAiUsage: "admin.syncOpenAiUsage" },
  authActions: { createUser: "authActions.createUser", updateMemberAccess: "authActions.updateMemberAccess", deleteMember: "authActions.deleteMember" },
  profile: { update: "profile.update" },
  ai: { getEffectiveRouting: "ai.routing.effective" },
} as const;

function refreshBackend() {
  window.dispatchEvent(new Event("supabase-backend-refresh"));
}

function messageFromFunctionError(error: unknown) {
  if (!error) return "Supabase request failed.";
  const candidate = error as { message?: string; context?: Response };
  return candidate.message || "Supabase request failed.";
}

/** Gap before the single retry, long enough for a competing call to finish. */
const GATEWAY_RETRY_DELAY_MS = 1_500;

async function invokeAppApiRequest<T>(
  operation: string,
  args: Record<string, unknown>,
  options?: { signal?: AbortSignal },
) {
  const timeoutMs = appApiInvokeTimeoutMs(operation);
  const invokeOptions: {
    body: { operation: string; args: Record<string, unknown> };
    timeout?: number;
    signal?: AbortSignal;
  } = { body: { operation, args } };
  const timeoutSignal = timeoutMs ? AbortSignal.timeout(timeoutMs) : undefined;
  if (timeoutMs) invokeOptions.timeout = timeoutMs;
  if (options?.signal && timeoutSignal && typeof AbortSignal.any === "function") {
    invokeOptions.signal = AbortSignal.any([options.signal, timeoutSignal]);
  } else if (options?.signal || timeoutSignal) {
    invokeOptions.signal = options?.signal ?? timeoutSignal;
  }
  const { data, error } = await supabase.functions.invoke("app-api", invokeOptions);
  if (error) {
    const fallbackMessage = messageFromFunctionError(error);
    const context = (error as { context?: Response }).context;
    const status: number | null = context?.status ?? null;
    let bodyError: string | undefined;
    let bodyText: string | undefined;
    if (context) {
      try {
        const body = await context.clone().json() as { error?: string } | undefined;
        if (body?.error) bodyError = body.error;
      } catch {
        try {
          bodyText = await context.clone().text();
        } catch {
          // Keep the provider error supplied by supabase-js.
        }
      }
    }
    const failure = { status, bodyError, bodyText, fallbackMessage };
    const thrown = new Error(functionInvokeErrorMessage({ operation, ...failure })) as Error & {
      gatewayCut?: boolean;
    };
    thrown.gatewayCut = isGatewayCutFailure(failure);
    if (!options?.signal?.aborted) {
      const skuId = String(args.skuId || args.sku_id || "").trim();
      captureClientSentryException(thrown, {
        operation,
        ...(skuId ? { skuId } : {}),
        tags: { status: status ?? undefined, gateway_cut: thrown.gatewayCut },
      });
    }
    throw thrown;
  }
  if (data?.error) throw new Error(String(data.error));
  return (data?.data ?? data) as T;
}

async function invokeAppApiOnce<T>(operation: string, args: Record<string, unknown>) {
  return await invokeAppApiRequest<T>(operation, args);
}

export async function invokeAppApi<T = unknown>(
  operation: string,
  args: Record<string, unknown> = {},
  options?: { signal?: AbortSignal },
): Promise<T> {
  if (options?.signal) {
    return await invokeAppApiRequest<T>(operation, args, options);
  }
  try {
    return await invokeAppApiOnce<T>(operation, args);
  } catch (reason) {
    // Only a side-effect-free read may be repeated, and only when the gateway
    // cut the call rather than the operation itself failing. Everything the
    // Studio queues is a mutation, so a blind retry here would double-charge a
    // generation; the allow-list in errors.ts is what keeps that impossible.
    const cut = (reason as { gatewayCut?: boolean } | null)?.gatewayCut === true;
    if (!cut || !isRetryableInvokeOperation(operation)) throw reason;
    await new Promise((resolve) => setTimeout(resolve, GATEWAY_RETRY_DELAY_MS));
    return await invokeAppApiOnce<T>(operation, args);
  }
}

function milliseconds(value: unknown) {
  const parsed = typeof value === "number" ? value : Date.parse(String(value || ""));
  return Number.isFinite(parsed) ? parsed : 0;
}

function record(value: unknown): Record<string, any> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, any> : {};
}

/** qa.dna: the always-on product DNA check (DnaConsistencyResult in lib/qa.ts). Absent on older poses. */
export type DnaConsistencySummary = {
  pass?: boolean;
  unavailable?: boolean;
  score?: number | null;
  scores?: Partial<Record<"shape" | "color" | "material" | "logo" | "details", number | null>>;
  source?: string;
  reason?: string;
};

function dnaConsistency(value: unknown): DnaConsistencySummary | null {
  const dna = record(value);
  // Only a recorded verdict counts; a partial payload must not render as "Passed".
  return typeof dna.pass === "boolean" ? dna as DnaConsistencySummary : null;
}

async function resolveAssetRow<T extends Record<string, any>>(row: T, urlField: "image_url" | "output_url" = "image_url") {
  const resolvedUrl = await resolveCatalogAssetUrl({
    storageBackend: row.storage_backend,
    storagePath: row.storage_path,
    fallbackUrl: row[urlField],
  });
  return { ...row, [urlField]: resolvedUrl } as T;
}

async function resolveReferenceEntry(entry: any): Promise<any> {
  const storageBackend = entry.storageBackend || entry.storageProvider || entry.storage_backend;
  const storagePath = entry.storagePath || entry.storage_path;
  const fallbackUrl = entry.downloadUrl || entry.image_url;
  return {
    ...entry,
    storageBackend,
    downloadUrl: await resolveCatalogAssetUrl({ storageBackend, storagePath, fallbackUrl }),
  };
}

async function resolveJobAssetReferences<T extends Record<string, any>>(row: T) {
  const jobData = record(row.job_data);
  const references = Array.isArray(jobData.references)
    ? await Promise.all(jobData.references.map((entry: any) => resolveReferenceEntry(entry)))
    : [];
  return { ...row, job_data: { ...jobData, references } } as T;
}

function jobSummary(row: Record<string, any>, members: Record<string, any>[] = [], generatedThumbnailUrl = "") {
  const jobData = record(row.job_data);
  const references = Array.isArray(jobData.references) ? jobData.references : [];
  const member = members.find((entry) => entry.firebase_uid === row.user_id);
  const status = String(row.status || "");
  return {
    _id: row.job_id,
    skuId: jobData.skuId || row.sku_name || row.planning_request_id,
    skuName: row.sku_name || jobData.skuName || "Untitled product",
    status,
    // Worker progress text is intentionally retained in job_data for audit/debugging,
    // but it must not override a terminal status in History. Otherwise a completed
    // job can keep rendering its last message (for example, "Pose 5 generating")
    // and appear to run forever.
    detailedStatus: visibleGenerationDetailedStatus(status, jobData.detailedStatus),
    createdAt: milliseconds(row.created_at),
    totalPoses: Number(row.total_poses || 6),
    completedPoses: Number(row.completed_poses || 0),
    failedPoses: Number(row.failed_poses || 0),
    currentPose: Number(row.current_pose || 0),
    actualCost: Number(row.actual_cost_usd || 0),
    inputTokens: Number(row.input_tokens || 0),
    outputTokens: Number(row.output_tokens || 0),
    totalTokens: Number(row.total_tokens || 0),
    thumbnailUrl: generatedThumbnailUrl || references.find((entry: any) => entry.role === "saree_front_drape")?.downloadUrl || references.find((entry: any) => entry.role === "front")?.downloadUrl || references[0]?.downloadUrl || null,
    productDetails: String(jobData.productDetails || ""),
    generationModel: row.model || "",
    generationProvider: row.provider || "openai",
    analysisModel: String(jobData.analysisModel || record(jobData.productTruthPolicy).model || ""),
    creatorName: member?.display_name || (row.user_id === "catalog-worker" ? "Automatic catalog" : row.user_email || "Workspace member"),
    creatorEmail: row.user_email || member?.email || "",
  };
}

async function listJobs(args: Record<string, any>) {
  const pageSize = Math.min(50, Math.max(1, Number(args.pageSize || 10)));
  const page = Math.max(1, Number(args.page || 1));
  const from = (page - 1) * pageSize;
  const to = from + pageSize - 1;
  const search = String(args.search || "").replace(/[%_]/g, "").trim().toLowerCase();
  const status = String(args.status || "").trim();
  const sourceType = String(args.sourceType || "").trim();
  let jobsQuery = supabase
    .from("generation_jobs")
    .select("*", { count: "exact" })
    .eq("org_id", String(args.organizationId));
  if (status === "active") jobsQuery = jobsQuery.in("status", ["queued", "processing", "cancelling"]);
  else if (status) jobsQuery = jobsQuery.eq("status", status);
  if (sourceType === "catalog") jobsQuery = jobsQuery.eq("source_type", "catalog");
  if (sourceType === "studio") jobsQuery = jobsQuery.eq("source_type", "studio");
  if (search) jobsQuery = jobsQuery.ilike("history_search", `%${search}%`);
  jobsQuery = jobsQuery.order("created_at", { ascending: false }).range(from, to);
  const [jobsResult, membersResult] = await Promise.all([
    jobsQuery,
    supabase.from("organization_members").select("firebase_uid,display_name,email").eq("organization_id", String(args.organizationId)),
  ]);
  if (jobsResult.error) throw jobsResult.error;
  const rows = await Promise.all((jobsResult.data || []).map((row) => resolveJobAssetReferences(row)));
  const jobIds = rows.map((row) => row.job_id);
  const thumbnailsResult = jobIds.length
    ? await supabase
      .from("planning_assets")
      .select("generation_job_id,image_url,storage_path,storage_backend,metadata,created_at")
      .in("generation_job_id", jobIds)
      .eq("asset_role", "generated")
      .order("created_at")
    : { data: [], error: null };
  if (thumbnailsResult.error) throw thumbnailsResult.error;
  const thumbnails = await Promise.all((thumbnailsResult.data || []).map((entry) => resolveAssetRow(entry)));
  const total = jobsResult.count || 0;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  return {
    items: rows.map((row) => {
      const jobThumbnails = thumbnails.filter((entry) => entry.generation_job_id === row.job_id);
      const poseOne = jobThumbnails.find((entry) => Number(record(entry.metadata).poseIndex) === 1);
      const storedPoseCount = new Set(jobThumbnails.map((entry) => Number(record(entry.metadata).poseIndex)).filter(Boolean)).size;
      return {
        ...jobSummary(row, membersResult.data || [], poseOne?.image_url || jobThumbnails[0]?.image_url || ""),
        // The current pose row can be reset during a regeneration while its paid
        // prior output remains in the immutable asset archive. Keep the list's
        // "images stored" metric truthful without claiming the retry completed.
        storedPoseCount,
      };
    }),
    page,
    pageSize,
    total,
    totalPages,
  };
}

async function getJob(jobId: string) {
  const { data: job, error } = await supabase.from("generation_jobs").select("*").eq("job_id", jobId).maybeSingle();
  if (error) throw error;
  if (!job) return null;
  const [posesResult, sessionResult, assetsResult, qaReviewsResult] = await Promise.all([
    supabase.from("session_generations").select("*").eq("session_id", job.session_id).order("pose_index"),
    supabase.from("catalog_sessions").select("*").eq("session_id", job.session_id).maybeSingle(),
    supabase.from("planning_assets").select("*").eq("generation_job_id", jobId).eq("asset_role", "generated").order("created_at"),
    supabase.from("qa_reviews").select("*").eq("generation_job_id", jobId).order("created_at", { ascending: false }),
  ]);
  if (posesResult.error) throw posesResult.error;
  if (assetsResult.error) throw assetsResult.error;
  if (qaReviewsResult.error) throw qaReviewsResult.error;
  const resolvedJob = await resolveJobAssetReferences(job);
  const summary = jobSummary(resolvedJob);
  const generatedAssets = await Promise.all((assetsResult.data || []).map((entry) => resolveAssetRow(entry)));
  // session_generations is keyed on the session, not the job, so a session that
  // was queued twice holds both runs' pose rows and this card rendered all of
  // them - twelve frames for a six-pose shoot.
  const scopedPoseRows = scopePoseRowsToJob(posesResult.data || [], jobId);
  const poseRows = await Promise.all(scopedPoseRows.map(async (entry) => {
    const resolved = await resolveAssetRow(entry, "output_url");
    const generationData = record(resolved.generation_data);
    const regenerationHistory = Array.isArray(resolved.regeneration_history) ? resolved.regeneration_history as Record<string, any>[] : [];
    // A regeneration preserves the paid prior output while the replacement is
    // in flight. Resolve history as well so older jobs that did clear the active
    // pointer still display the retained version rather than a blank card.
    const priorVersion = [...regenerationHistory].reverse().find((attempt) =>
      Boolean(attempt?.previousStoragePath || attempt?.previousOutputUrl),
    );
    const retainedPreviousOutput = priorVersion
      ? await resolveReferenceEntry({
        ...priorVersion,
        storagePath: priorVersion.previousStoragePath || priorVersion.storagePath,
        storageBackend: priorVersion.previousStorageBackend || priorVersion.storageBackend || resolved.storage_backend,
        downloadUrl: priorVersion.previousOutputUrl || priorVersion.downloadUrl,
      })
      : null;
    const rejectedAttempts = Array.isArray(generationData.rejectedAttempts)
      ? await Promise.all(generationData.rejectedAttempts.map((attempt: any) => resolveReferenceEntry({
        ...attempt,
        downloadUrl: attempt.url,
        storageBackend: attempt.storageBackend || resolved.storage_backend,
      })))
      : [];
    return {
      ...resolved,
      retained_previous_output: retainedPreviousOutput
        ? {
          outputUrl: retainedPreviousOutput.downloadUrl || "",
          storagePath: priorVersion?.previousStoragePath || priorVersion?.storagePath || "",
          storageBackend: retainedPreviousOutput.storageBackend || "",
          requestedAt: priorVersion?.requestedAt || "",
        }
        : null,
      generation_data: { ...generationData, rejectedAttempts: rejectedAttempts.map((attempt) => ({ ...attempt, url: attempt.downloadUrl })) },
    };
  }));
  const defaultTitles = [
    "Full Front Product View",
    "Professional Side / 3/4 View",
    "Full Back View",
    "Natural Editorial Pose",
    "Zoomed-In Product Detail Highlight",
    "Garment-Led Showcase",
  ];
  const mappedPoses = poseRows.map((pose) => {
    const assetsForPose = generatedAssets.filter((entry) => Number(record(entry.metadata).poseIndex) === Number(pose.pose_index));
    const asset = assetsForPose.at(-1);
    const assetMetadata = record(asset?.metadata);
    const assetUsage = record(assetMetadata.usage);
    const assetUsageDetails = record(assetUsage.input_tokens_details);
    const outputUrl = pose.status === "completed" ? (pose.output_url || asset?.image_url || null) : (pose.output_url || null);
    const poseGenerationData = record(pose.generation_data);
    const referenceManifests = Array.isArray(poseGenerationData.referenceManifests)
      ? poseGenerationData.referenceManifests as Record<string, any>[]
      : [];
    const referenceManifest = referenceManifests.at(-1) || null;
    const retainedPrevious = record(pose.retained_previous_output);
    const priorWasRetained = poseGenerationData.previousOutputRetained === true || Boolean(retainedPrevious.outputUrl || retainedPrevious.storagePath);
    const hasRetainedPreviousOutput = pose.status === "failed" && priorWasRetained && Boolean(outputUrl || retainedPrevious.outputUrl || asset?.image_url);
    const retainedOutputUrl = hasRetainedPreviousOutput ? String(outputUrl || retainedPrevious.outputUrl || asset?.image_url || "") : "";
    const retainedStoragePath = hasRetainedPreviousOutput ? String(pose.storage_path || retainedPrevious.storagePath || asset?.storage_path || "") : "";
    // Only surface a prior version for comparison when it is a different image
    // than the one now on the card (an in-flight regeneration still shows it).
    const previousVersionUrl = !hasRetainedPreviousOutput && outputUrl && retainedPrevious.outputUrl && retainedPrevious.outputUrl !== outputUrl
      ? String(retainedPrevious.outputUrl)
      : "";
    // Every image this pose delivered in this job, oldest first. Regeneration
    // never deletes the earlier ones, so each stays viewable and downloadable.
    const versions = buildPoseVersions(assetsForPose, pose.regeneration_history, String(pose.storage_path || ""));
    return {
      _id: pose.generation_id,
      generationId: String(pose.generation_id || ""),
      approvalStatus: String(pose.approval_status || "pending"),
      previousVersionUrl,
      versions,
      poseNumber: Number(pose.pose_index),
      title: pose.title || defaultTitles[Math.max(0, Number(pose.pose_index) - 1)] || `Pose ${pose.pose_index}`,
      status: pose.status || (outputUrl ? "completed" : "queued"),
      qaStatus: pose.qa_status,
      qaEnabled: typeof record(pose.qa_payload).qaEnabled === "boolean" ? record(pose.qa_payload).qaEnabled as boolean : null,
      outputUrl,
      storagePath: pose.storage_path || asset?.storage_path || retainedStoragePath,
      hasRetainedPreviousOutput,
      retainedOutputUrl,
      retainedStoragePath,
      retainedQaStatus: hasRetainedPreviousOutput ? String(assetMetadata.qaStatus || "") || "unverified" : "",
      error: pose.error || null,
      completedAt: milliseconds(pose.updated_at || asset?.created_at),
      providerRequestId: pose.provider_request_id || assetMetadata.providerRequestId || "",
      inputTokens: Number(pose.input_tokens || assetUsage.input_tokens || 0),
      inputTextTokens: Number(pose.input_text_tokens || assetUsageDetails.text_tokens || 0),
      inputImageTokens: Number(pose.input_image_tokens || assetUsageDetails.image_tokens || 0),
      outputTokens: Number(pose.output_tokens || assetUsage.output_tokens || 0),
      totalTokens: Number(pose.total_tokens || assetUsage.total_tokens || 0),
      actualCost: Number(pose.actual_cost_usd || assetMetadata.actualCostUsd || 0),
      usageReported: Boolean(record(pose.usage_payload).providerReported || assetUsage.input_tokens || assetUsage.output_tokens),
      rejectedAttempts: (Array.isArray(record(pose.generation_data).rejectedAttempts) ? record(pose.generation_data).rejectedAttempts : []) as Record<string, any>[],
      referenceManifest,
      productFidelity: Number(record(pose.qa_payload).productFidelity ?? record(pose.qa_payload).score ?? 0),
      fidelityScores: record(record(pose.qa_payload).scores) as Record<string, number>,
      fidelityWeakest: (Array.isArray(record(pose.qa_payload).weakest) ? record(pose.qa_payload).weakest : []) as string[],
      fidelityReviewRecommended: record(pose.qa_payload).reviewRecommended === true,
      qaReason: String(record(pose.qa_payload).reason || ""),
      dnaConsistency: dnaConsistency(record(pose.qa_payload).dna),
      qaHistory: (qaReviewsResult.data || []).filter((review) => Number(review.pose_index) === Number(pose.pose_index)),
    };
  });
  const knownPoseNumbers = new Set(mappedPoses.map((pose) => pose.poseNumber));
  for (const candidate of generatedAssets) {
    const poseNumber = Number(record(candidate.metadata).poseIndex || 0);
    if (!poseNumber || knownPoseNumbers.has(poseNumber) || !candidate.image_url) continue;
    // One card per pose. Assets are oldest first, so the newest viewable one is
    // the card and every archived image of the pose is one of its versions.
    knownPoseNumbers.add(poseNumber);
    const poseAssets = generatedAssets.filter((entry) => Number(record(entry.metadata).poseIndex || 0) === poseNumber);
    const asset = [...poseAssets].reverse().find((entry) => entry.image_url) || candidate;
    const metadata = record(asset.metadata);
    const usage = record(metadata.usage);
    const usageDetails = record(usage.input_tokens_details);
    mappedPoses.push({
      _id: asset.id,
      // Asset-only poses have no session_generations row, so jobs.approve cannot target them.
      generationId: "",
      approvalStatus: "pending",
      previousVersionUrl: "",
      versions: buildPoseVersions(poseAssets, [], String(asset.storage_path || "")),
      poseNumber,
      title: defaultTitles[Math.max(0, poseNumber - 1)] || `Pose ${poseNumber}`,
      status: "completed",
      // The producer records an explicit status and stores the verdict as `pass`.
      // Reading a `passed` key that is never written made every asset-only pose
      // report as QA-passed, including ones QA never cleared.
      qaStatus: String(metadata.qaStatus || "") || (record(metadata.qa).pass === true ? "passed" : record(metadata.qa).pass === false ? "failed" : "unverified"),
      qaEnabled: typeof metadata.qaEnabled === "boolean" ? metadata.qaEnabled : null,
      outputUrl: asset.image_url,
      storagePath: asset.storage_path || "",
      hasRetainedPreviousOutput: false,
      retainedOutputUrl: "",
      retainedStoragePath: "",
      retainedQaStatus: "",
      error: null,
      completedAt: milliseconds(asset.created_at),
      providerRequestId: metadata.providerRequestId || "",
      inputTokens: Number(usage.input_tokens || 0),
      inputTextTokens: Number(usageDetails.text_tokens || 0),
      inputImageTokens: Number(usageDetails.image_tokens || 0),
      outputTokens: Number(usage.output_tokens || 0),
      totalTokens: Number(usage.total_tokens || 0),
      actualCost: Number(metadata.actualCostUsd || 0),
      usageReported: Boolean(usage.input_tokens || usage.output_tokens),
      rejectedAttempts: [] as Record<string, any>[],
      referenceManifest: null,
      productFidelity: Number(record(metadata.qa).productFidelity ?? record(metadata.qa).score ?? 0),
      fidelityScores: record(record(metadata.qa).scores) as Record<string, number>,
      fidelityWeakest: (Array.isArray(record(metadata.qa).weakest) ? record(metadata.qa).weakest : []) as string[],
      fidelityReviewRecommended: record(metadata.qa).reviewRecommended === true,
      qaReason: String(record(metadata.qa).reason || ""),
      // The worker stores the verdict at metadata.dna; metadata.qa.dna is accepted too.
      dnaConsistency: dnaConsistency(metadata.dna) ?? dnaConsistency(record(metadata.qa).dna),
      qaHistory: (qaReviewsResult.data || []).filter((review) => Number(review.pose_index) === poseNumber),
    });
  }
  mappedPoses.sort((left, right) => left.poseNumber - right.poseNumber);
  const fingerprint = String(sessionResult.data?.analysis_fingerprint || record(resolvedJob.job_data).analysisFingerprint || "");
  const runSelect = "id,run_kind,cost_usd,cost_source,job_id,session_id,planning_request_id,input_fingerprint,created_at,status,pose_index,provider,model,thinking_level,purpose,attempt_number,latency_ms";
  const linkedFilter = [
    `job_id.eq.${jobId}`,
    job.session_id ? `session_id.eq.${job.session_id}` : "",
    job.planning_request_id ? `planning_request_id.eq.${job.planning_request_id}` : "",
  ].filter(Boolean).join(",");
  const [linkedRunsResult, fingerprintRunsResult] = await Promise.all([
    supabase.from("ai_runs").select(runSelect).eq("organization_id", job.org_id).or(linkedFilter),
    fingerprint
      ? supabase.from("ai_runs").select(runSelect).eq("organization_id", job.org_id).eq("input_fingerprint", fingerprint).in("run_kind", [...ANALYSIS_RUN_KINDS]).eq("status", "completed").order("created_at", { ascending: false }).limit(8)
      : Promise.resolve({ data: [] as CostRun[], error: null }),
  ]);
  if (linkedRunsResult.error) throw linkedRunsResult.error;
  if (fingerprintRunsResult.error) throw fingerprintRunsResult.error;
  const attributedRuns = attributeJobCostRuns({
    runs: [...(linkedRunsResult.data || []), ...(fingerprintRunsResult.data || [])] as CostRun[],
    jobId,
    sessionId: String(job.session_id || ""),
    planningRequestId: String(job.planning_request_id || ""),
    analysisFingerprint: fingerprint,
    sessionCreatedAt: String(sessionResult.data?.created_at || job.created_at || ""),
  });
  const costRollup = rollupSessionCost(attributedRuns, Number(job.actual_cost_usd || 0));
  const actualCost = costRollup.totalUsd;
  const analysisRun = attributedRuns.find((r) => (ANALYSIS_RUN_KINDS as readonly string[]).includes(r.run_kind));
  const qaRuns = attributedRuns.filter((r) => r.run_kind === QA_RUN_KIND);
  const generationRuns = attributedRuns.filter((r) => r.run_kind === GENERATION_RUN_KIND);
  const sessionData = record(sessionResult.data?.session_data);
  const productTruthPolicy = record(sessionData.productTruthPolicy);
  return {
    ...summary,
    model: job.model,
    aspectRatio: job.aspect_ratio,
    imageSize: job.image_size,
    quality: job.quality || "medium",
    estimatedCost: Number(job.estimated_cost_usd || 0),
    actualCost,
    poseQa: Boolean(job.pose_qa),
    analysisModel: analysisRun?.model || String(productTruthPolicy.model || "") || null,
    analysisProvider: analysisRun?.provider || String(productTruthPolicy.provider || "") || null,
    analysisThinking: analysisRun?.thinking_level || String(productTruthPolicy.thinkingLevel || "") || null,
    analysisLatencyMs: analysisRun?.latency_ms ?? null,
    generationModel: job.model || generationRuns[0]?.model || "",
    generationProvider: job.provider || generationRuns[0]?.provider || "openai",
    qaModel: qaRuns[0]?.model || null,
    qaProvider: qaRuns[0]?.provider || null,
    pipelineRuns: attributedRuns,
    costBreakdown: {
      analysisUsd: costRollup.analysisUsd,
      generationUsd: costRollup.generationUsd,
      qaUsd: costRollup.qaUsd,
      totalUsd: actualCost,
      qaEnabled: Boolean(job.pose_qa),
      qaRan: costRollup.qaRunCount > 0,
      usedAdminRates: costRollup.usedAdminRates,
    },
    errorMessage: job.error_message || "",
    session: sessionResult.data,
    poses: mappedPoses,
    regenerationSummary: summarizeRegenerations(mappedPoses.map((pose) => pose.versions)),
  };
}

const REFERENCE_ROLE_LABELS: Record<string, string> = {
  front: "Front product",
  back: "Back product",
  fabric_pattern: "Fabric / pattern detail",
  bottom: "Bottom wear / farshi",
  mannequin: "Mannequin / flat-lay",
  additional_product: "Additional product",
  saree_front_drape: "Full saree front",
  saree_back_drape: "Rear / back drape",
  saree_body_detail: "Saree body / weave detail",
  saree_pallu_spread: "Fully spread pallu",
  saree_border_tassels: "Border / tassels",
  saree_blouse_front: "Blouse front",
  saree_blouse_back_piece: "Blouse back / unstitched piece",
  style_reference: "Style reference",
};

function referenceRoleLabel(role: string) {
  return REFERENCE_ROLE_LABELS[role] || (role ? role.replace(/_/g, " ").replace(/\b\w/g, (char) => char.toUpperCase()) : "Reference");
}

// Deliberately not folded into getJob(): the History page only calls this when the user
// opts in via "View reference images", so the attached product/style images are never
// fetched by default just from expanding a job's details.
export async function getJobReferenceImages(jobId: string) {
  const { data, error } = await supabase.from("generation_jobs").select("job_data").eq("job_id", jobId).maybeSingle();
  if (error) throw error;
  const references = record(data?.job_data).references;
  const resolved = await Promise.all((Array.isArray(references) ? references : []).map((entry: any) => resolveReferenceEntry(entry)));
  return resolved
    .map((entry: Record<string, any>, index: number) => ({
      _id: String(entry.id || `${jobId}-ref-${index}`),
      role: String(entry.role || ""),
      label: referenceRoleLabel(String(entry.role || "")),
      url: String(entry.downloadUrl || ""),
      filename: String(entry.filename || `${entry.role || "reference"}.jpg`),
    }))
    .filter((entry) => entry.url);
}

async function queuePosition(jobId: string) {
  const { data: job } = await supabase.from("generation_jobs").select("created_at,status").eq("job_id", jobId).maybeSingle();
  if (!job || job.status !== "queued") return 0;
  const { count, error } = await supabase.from("generation_jobs").select("job_id", { count: "exact", head: true }).eq("status", "queued").lt("created_at", job.created_at);
  if (error) throw error;
  return (count || 0) + 1;
}

async function listNotifications(args: Record<string, any>) {
  const [{ data: workspace }, rowsResult] = await Promise.all([
    supabase.rpc("app_current_workspace"),
    supabase.from("notifications").select("*").eq("organization_id", String(args.organizationId)).order("created_at", { ascending: false }).limit(100),
  ]);
  if (rowsResult.error) throw rowsResult.error;
  const memberId = record(workspace).member?.id;
  return (rowsResult.data || [])
    .filter((row) => !row.recipient_member_id || row.recipient_member_id === memberId)
    .map((row) => ({
      _id: row.id,
      type: row.type === "generation_completed" ? "success" : row.type === "generation_failed" ? "error" : row.type || "info",
      title: row.title,
      message: row.body,
      createdAt: milliseconds(row.created_at),
      readAt: row.read_at ? milliseconds(row.read_at) : undefined,
      entityType: record(row.payload).entityType || "",
      entityId: record(row.payload).entityId || "",
    }));
}

function catalogUiStatus(batch: Record<string, any>) {
  // Checked before the running branches: a paused batch keeps whatever queue
  // state it held when the gate stopped it, and would otherwise read as draft.
  if (batch.schedule_status === "awaiting_styling_approval") return "awaiting_styling_approval";
  if (batch.schedule_status === "scheduled") return "scheduled";
  if (batch.schedule_status === "running" || batch.queue_status === "running") return "generating";
  if (batch.schedule_status === "failed" || batch.queue_status === "failed") return "failed";
  if (batch.status === "completed" || batch.schedule_status === "completed") return "completed";
  return "draft";
}

async function listCatalogs(args: Record<string, any>) {
  const [batchesResult, requestsResult, eventsResult] = await Promise.all([
    supabase.from("planning_batches").select("*").eq("organization_id", String(args.organizationId)).is("archived_at", null).order("created_at", { ascending: false }),
    supabase.from("planning_requests").select("id,batch_id,status,generation_status,front_image_url,back_image_url,analysis_status,pose_plan").eq("organization_id", String(args.organizationId)).is("archived_at", null),
    supabase.from("marketing_events").select("id,name").eq("organization_id", String(args.organizationId)),
  ]);
  if (batchesResult.error) throw batchesResult.error;
  const requests = requestsResult.data || [];
  const events = eventsResult.data || [];
  return (batchesResult.data || []).map((batch) => {
    const variants = requests.filter((request) => request.batch_id === batch.id);
    return {
      ...batch,
      _id: batch.id,
      name: batch.name,
      status: catalogUiStatus(batch),
      createdAt: milliseconds(batch.created_at),
      scheduledAt: batch.scheduled_at ? milliseconds(batch.scheduled_at) : undefined,
      preferredGenerationAt: batch.scheduled_at ? milliseconds(batch.scheduled_at) : undefined,
      variantCount: variants.length,
      readyCount: variants.filter((variant) => variant.front_image_url && variant.back_image_url && variant.analysis_status === "ready" && isQueueCompatiblePosePlan(variant.pose_plan)).length,
      completedCount: variants.filter((variant) => variant.generation_status === "completed").length,
      failedCount: variants.filter((variant) => variant.generation_status === "failed").length,
      eventName: events.find((event) => event.id === (batch.event_id || batch.source_event_id))?.name || null,
    };
  });
}

async function getCatalog(catalogId: string) {
  const { data: batch, error } = await supabase.from("planning_batches").select("*").eq("id", catalogId).is("archived_at", null).maybeSingle();
  if (error) throw error;
  if (!batch) return null;
  const { data: variants, error: variantsError } = await supabase.from("planning_requests").select("*").eq("batch_id", catalogId).is("archived_at", null).order("queue_position");
  if (variantsError) throw variantsError;
  const requestIds = (variants || []).map((variant) => variant.id);
  const assetsResult = requestIds.length
    ? await supabase.from("planning_assets").select("*").in("planning_request_id", requestIds).order("created_at")
    : { data: [], error: null };
  if (assetsResult.error) throw assetsResult.error;
  const jobsResult = await supabase
    .from("generation_jobs")
    .select("job_id,session_id,planning_request_id,status,current_pose,completed_poses,total_poses,error_code,error_message,available_at,updated_at,created_at")
    .eq("batch_id", catalogId)
    .order("created_at");
  if (jobsResult.error) throw jobsResult.error;
  const sessionIds = (jobsResult.data || []).map((job) => job.session_id).filter(Boolean);
  const posesResult = sessionIds.length
    ? await supabase.from("session_generations").select("*").in("session_id", sessionIds).order("pose_index")
    : { data: [], error: null };
  if (posesResult.error) throw posesResult.error;
  const settings = record(batch.generation_settings);
  const resolvedAssets = await Promise.all((assetsResult.data || []).map((asset) => resolveAssetRow(asset)));
  const resolvedPoses = await Promise.all((posesResult.data || []).map((pose) => resolveAssetRow(pose, "output_url")));
  const resolvedBatchReferences = await Promise.all((Array.isArray(batch.reference_images) ? batch.reference_images : []).map((entry: any) => resolveReferenceEntry(entry)));
  const hydrated = (variants || []).map((variant) => {
    const variantAssets = resolvedAssets.filter((asset) => asset.planning_request_id === variant.id);
    const latest = (role: string) => [...variantAssets].reverse().find((asset) => asset.asset_role === role);
    const job = [...(jobsResult.data || [])].reverse().find((entry) => entry.planning_request_id === variant.id);
    const outputs = resolvedPoses.filter((pose) => pose.session_id === job?.session_id).map((pose) => ({
      poseNumber: Number(pose.pose_index), title: pose.title, status: pose.status, url: pose.output_url || null, error: pose.error || null,
    }));
    const readinessReasons = [
      !variant.front_image_url ? "Front product image is required." : "",
      !variant.back_image_url ? "Back product image is required." : "",
      variant.front_image_url && variant.back_image_url && ["pending", "stale"].includes(String(variant.analysis_status || "pending")) ? "Gemini analysis and pose plan must be rebuilt." : "",
      variant.analysis_status === "analyzing" ? "Gemini analysis is running." : "",
      variant.analysis_status === "failed" ? (variant.error_message || "Gemini analysis failed.") : "",
      variant.analysis_status === "ready" && !isQueueCompatiblePosePlan(variant.pose_plan) ? "The pose plan is incomplete." : "",
    ].filter(Boolean);
    const readinessStatus = variant.generation_status === "completed" ? "completed"
      : variant.generation_status === "failed" ? "needs_review"
        : ["queued", "processing"].includes(String(variant.generation_status)) ? "generating"
          : variant.analysis_status === "analyzing" ? "analyzing"
            : variant.analysis_status === "failed" ? "blocked"
              : readinessReasons.length ? "incomplete"
                : "ready";
    return {
      ...variant,
      _id: variant.id,
      sku: variant.sku_name,
      colorLabel: variant.color_label || "",
      status: variant.generation_status === "completed" ? "completed" : variant.generation_status === "failed" ? "failed" : variant.status === "generating" ? "generating" : "draft",
      analysisStatus: variant.analysis_status || "pending",
      analysisUpdatedAt: variant.analysis_updated_at ? milliseconds(variant.analysis_updated_at) : null,
      readinessStatus,
      readinessReasons,
      frontUrl: latest("front")?.image_url || variant.front_image_url || null,
      backUrl: latest("back")?.image_url || variant.back_image_url || null,
      fabricPatternUrl: latest("fabric_pattern")?.image_url || null,
      bottomUrl: latest("bottom")?.image_url || null,
      additionalProductUrl: latest("additional_product")?.image_url || null,
      sareeFrontDrapeUrl: latest("saree_front_drape")?.image_url || null,
      sareeBackDrapeUrl: latest("saree_back_drape")?.image_url || null,
      sareeBodyDetailUrl: latest("saree_body_detail")?.image_url || null,
      sareePalluSpreadUrl: latest("saree_pallu_spread")?.image_url || null,
      sareeBorderTasselsUrl: latest("saree_border_tassels")?.image_url || null,
      sareeBlouseFrontUrl: latest("saree_blouse_front")?.image_url || null,
      sareeBlouseBackPieceUrl: latest("saree_blouse_back_piece")?.image_url || null,
      jobId: job?.job_id || null,
      jobStatus: job?.status || null,
      jobCurrentPose: Number(job?.current_pose || 0),
      jobCompletedPoses: Number(job?.completed_poses || 0),
      jobTotalPoses: Number(job?.total_poses || 6),
      jobError: job?.error_message || null,
      retryAvailableAt: job?.available_at ? milliseconds(job.available_at) : null,
      outputs,
    };
  });
  // reference_images holds every batch-level shared reference (style_reference and, now,
  // model_identity) tagged by its own role - split them back out here instead of treating
  // everything as a style reference, which would misfile a model face upload.
  const referenceEntries = resolvedBatchReferences;
  const styleEntries = referenceEntries.filter((entry: any) => (entry.role || "style_reference") === "style_reference");
  const modelEntry = referenceEntries.find((entry: any) => entry.role === "model_identity");
  return {
    ...batch,
    _id: batch.id,
    name: batch.name,
    status: catalogUiStatus(batch),
    createdAt: milliseconds(batch.created_at),
    scheduledAt: batch.scheduled_at ? milliseconds(batch.scheduled_at) : undefined,
    preferredGenerationAt: batch.scheduled_at ? milliseconds(batch.scheduled_at) : undefined,
    eventId: batch.event_id || batch.source_event_id || undefined,
    campaign: batch.campaign_season || "",
    modelDirection: settings.modelDirection || "",
    sceneDirection: settings.sceneDirection || "",
    category: settings.category || "ethnic/fusion",
    aspectRatio: settings.aspectRatio || "3:4",
    imageSize: settings.imageSize || "2K",
    poseQa: Boolean(settings.poseQa),
    scheduleError: batch.schedule_error || "",
    variants: hydrated,
    styleReferences: styleEntries.map((entry: any) => ({ _id: `style:${entry.id}`, url: entry.downloadUrl || entry.image_url, filename: entry.filename || "Style reference" })),
    modelReference: modelEntry ? { _id: `model_identity:${modelEntry.id}`, url: modelEntry.downloadUrl || modelEntry.image_url, filename: modelEntry.filename || "Model face reference" } : null,
    hasLockedAnchor: Boolean(record(batch.catalog_memory).anchorOutputUrl),
    stylingPlan: record(batch.catalog_memory).stylingPlan ? record(record(batch.catalog_memory).stylingPlan) : null,
    stylingPlanProposed: record(batch.catalog_memory).stylingPlanProposed ? record(record(batch.catalog_memory).stylingPlanProposed) : null,
    stylingPlanApprovedAt: record(batch.catalog_memory).stylingPlanApprovedAt ? milliseconds(record(batch.catalog_memory).stylingPlanApprovedAt) : null,
    awaitingStylingApproval: Boolean(record(batch.catalog_memory).stylingPlan) && !record(batch.catalog_memory).stylingPlanApprovedAt,
  };
}

async function roadmap(args: Record<string, any>) {
  const [eventsResult, runsResult, workspaceResult] = await Promise.all([
    supabase.from("marketing_events").select("*").eq("organization_id", String(args.organizationId)).order("start_date"),
    supabase.from("event_research_runs").select("*").eq("organization_id", String(args.organizationId)).order("started_at", { ascending: false }).limit(1),
    supabase.rpc("app_current_workspace"),
  ]);
  if (eventsResult.error) throw eventsResult.error;
  const now = Date.now();
  const workspace = record(workspaceResult.data);
  const events = (eventsResult.data || []).map((event) => {
    const date = milliseconds(`${event.start_date}T06:30:00Z`);
    const endDate = event.end_date ? milliseconds(`${event.end_date}T06:30:00Z`) : date;
    const prepDeadline = event.preparation_deadline ? milliseconds(`${event.preparation_deadline}T06:30:00Z`) : date - 21 * 86_400_000;
    const research = record(event.research_payload);
    return {
      _id: event.id,
      name: event.name,
      type: event.category || "seasonal",
      date,
      endDate,
      startDateIso: String(event.start_date || ""),
      endDateIso: String(event.end_date || event.start_date || ""),
      prepDeadlineIso: String(event.preparation_deadline || ""),
      prepDeadline,
      planningLeadDays: Math.max(1, Math.round((date - prepDeadline) / 86_400_000)),
      daysUntil: Math.ceil((date - now) / 86_400_000),
      prepDaysLeft: Math.ceil((prepDeadline - now) / 86_400_000),
      region: Array.isArray(event.applicable_states) ? event.applicable_states.join(", ") : "",
      states: Array.isArray(event.applicable_states) ? event.applicable_states : [],
      marketplace: Array.isArray(event.target_marketplaces) ? event.target_marketplaces[0] || "" : "",
      marketplaces: Array.isArray(event.target_marketplaces) ? event.target_marketplaces : [],
      priority: event.priority || "normal",
      campaignSeason: research.campaignSeason || `${event.name} ${event.year || new Date(date).getUTCFullYear()}`,
      confidence: Number(event.confidence || 0),
      description: event.description || "",
      brief: event.description || "",
      mood: research.mood || "",
      colorPalette: Array.isArray(event.color_palette) ? event.color_palette : [],
      themes: Array.isArray(event.visual_themes) ? event.visual_themes : [],
      recommendedCategories: Array.isArray(event.recommended_categories) ? event.recommended_categories : [],
      stylingProps: Array.isArray(event.styling_props) ? event.styling_props : [],
      source: event.source || "",
      sourceDetail: event.source_detail || "",
      planningWindow: research.planningWindow || "",
      status: event.status || "active",
      year: Number(event.year || new Date(date).getUTCFullYear()),
      updatedAt: milliseconds(event.updated_at),
      confirmed: Number(event.confidence || 0) >= 0.9,
      verificationStatus: research.verificationStatus || (Number(event.confidence || 0) >= 0.9 ? "verified" : "estimated"),
      sourceUrls: Array.isArray(research.sourceUrls) ? research.sourceUrls : [],
    };
  });
  const run = runsResult.data?.[0];
  return {
    events,
    lastRun: run ? { ...run, _id: run.id, startedAt: milliseconds(run.started_at), finishedAt: milliseconds(run.finished_at) } : null,
    capabilities: { canManage: Boolean(workspace.isAdmin || (workspace.permissions || []).includes("planning.manage")) },
  };
}

async function adminOverview(args: Record<string, any>) {
  const value = await invokeAppApi<Record<string, any>>("admin.overview", args);
  const roles = (value.roles || []).map((role: Record<string, any>) => ({ ...role, _id: role.id }));
  return {
    ...value,
    health: { ...value.health, supabase: true },
    roles,
    teams: (value.teams || []).map((team: Record<string, any>) => ({
      ...team,
      _id: team.id,
      memberships: (team.memberships || []).map((membership: Record<string, any>) => ({
        ...membership,
        _id: membership.id,
        member: membership.member ? { ...membership.member, _id: membership.member.id } : null,
      })),
    })),
    members: (value.members || []).map((member: Record<string, any>) => ({
      ...member,
      _id: member.id,
      user: member.user ? { ...member.user, _id: member.user.id, displayName: member.user.displayName || member.user.name || member.display_name || member.email } : null,
      roles: (member.roles || []).map((role: Record<string, any>) => ({ ...role, _id: role.id })),
    })),
    permissions: value.permissions || [],
    recentAuditLogs: (value.recentAuditLogs || []).map((log: Record<string, any>) => ({
      ...log,
      _id: log.id,
      timestamp: milliseconds(log.created_at),
      entityType: log.resource_type,
      entityId: log.resource_id,
    })),
  };
}

async function queryBackend(endpoint: BackendEndpoint, args: Record<string, any>) {
  switch (endpoint) {
    case api.jobs.list: return listJobs(args);
    case api.jobs.get: return getJob(String(args.jobId));
    case api.jobs.getQueuePosition: return queuePosition(String(args.jobId));
    case api.notifications.list: return listNotifications(args);
    case api.catalog.list: return listCatalogs(args);
    case api.catalog.get: return getCatalog(String(args.catalogId));
    case api.eventIntelligence.roadmap: return roadmap(args);
    case api.admin.overview: return adminOverview(args);
    case api.admin.apiAccess: return invokeAppApi("admin.apiAccess", args);
    case api.ai.getEffectiveRouting: return invokeAppApi("ai.routing.effective", args);
    case api.dna.get: return invokeAppApi("dna.get", args);
    case api.workflows.overview: return invokeAppApi("workflows.overview", args);
    case api.workflows.checkpoints: return invokeAppApi("workflows.checkpoints", args);
    default: throw new Error(`Unsupported Supabase query: ${endpoint}`);
  }
}

async function mutateBackend(
  endpoint: BackendEndpoint,
  args: Record<string, any>,
  options?: { signal?: AbortSignal },
) {
  switch (endpoint) {
    case api.analysis.analyzeReferences:
      return analyzeUntilSettled(
        (callArgs, signal) => invokeAppApi("studio.analyze", callArgs, signal ? { signal } : options),
        args,
        options,
      );
    case api.dna.extract:
      return invokeAppApi("dna.extract", args, options);
    case api.dna.approve:
      return invokeAppApi("dna.approve", args);
    case api.generation.queueSku:
      return invokeAppApi("studio.queue", { ...args, sessionId: args.generationSessionId, category: args.categoryStr, analysisFingerprint: args.analysisFingerprint });
    case api.generation.regeneratePose:
      return invokeAppApi("jobs.regenerate", args);
    case api.jobs.cancel:
      return invokeAppApi("jobs.cancel", args);
    case api.jobs.remove:
      return invokeAppApi("jobs.remove", args);
    case api.jobs.regenerateSession:
      return invokeAppApi("jobs.regenerateSession", args);
    case api.jobs.rerunQa:
      return invokeAppApi("jobs.rerunQa", args);
    case api.jobs.approve:
      return invokeAppApi("jobs.approve", args);
    case api.files.saveReference:
      return invokeAppApi("files.saveReference", args);
    case api.catalog.createCatalog:
      return invokeAppApi("catalog.create", args);
    case api.catalog.bulkAddVariants:
      return invokeAppApi("catalog.bulkAddVariants", args);
    case api.catalog.setVariantReferences:
      return invokeAppApi("catalog.setVariantReferences", args);
    case api.catalog.removeVariant:
      return invokeAppApi("catalog.removeVariant", args);
    case api.catalog.addCatalogStyleReference:
      return invokeAppApi("catalog.addStyleReference", args);
    case api.catalog.removeCatalogStyleReference:
      return invokeAppApi("catalog.removeStyleReference", args);
    case api.catalog.scheduleCatalog:
      return invokeAppApi("catalog.schedule", args);
    case api.catalog.cancelScheduledCatalog:
      return invokeAppApi("catalog.cancelSchedule", args);
    case api.catalog.delete:
      return invokeAppApi("catalog.delete", args);
    case api.catalog.stopGeneration:
      return invokeAppApi("catalog.stopGeneration", args);
    case api.catalog.retryVariant:
      return invokeAppApi("catalog.retryVariant", args);
    case api.catalog.saveStylingPlan:
      return invokeAppApi("catalog.saveStylingPlan", args);
    case api.styling.updateSessionPlan:
      return invokeAppApi("studio.updateStylingPlan", args);
    case api.events.create:
      return invokeAppApi("events.create", args);
    case api.eventIntelligence.seedCalendar:
      return invokeAppApi("events.seed", args);
    case api.eventIntelligence.runResearch:
      return invokeAppApi("events.research", args);
    case api.eventDigest.sendDigestNow:
      return invokeAppApi("events.digest", args);
    case api.admin.createApiKey:
      return invokeAppApi("admin.apiAccess.createKey", args);
    case api.admin.revokeApiKey:
      return invokeAppApi("admin.apiAccess.revokeKey", args);
    case api.admin.createApiSession:
      return invokeAppApi("admin.apiAccess.createSession", args);
    case api.admin.revokeApiSession:
      return invokeAppApi("admin.apiAccess.revokeSession", args);
    case api.admin.updateRolePermissions:
      return invokeAppApi("admin.updateRolePermissions", args);
    case api.admin.upsertTeam:
      return invokeAppApi("admin.upsertTeam", args);
    case api.admin.updateAutomationSettings:
      return invokeAppApi("admin.updateAutomationSettings", args);
    case api.admin.updateAiModelPolicies:
      return invokeAppApi("admin.updateAiModelPolicies", args);
    case api.admin.probeAiRoute:
      return invokeAppApi("admin.probeAiRoute", args);
    case api.admin.syncOpenAiUsage:
      return invokeAppApi("usage.sync", args);
    case api.profile.update:
      return invokeAppApi("profile.update", args);
    case api.authActions.createUser:
      return invokeAppApi("admin.createUser", args);
    case api.authActions.updateMemberAccess:
      return invokeAppApi("admin.updateMember", args);
    case api.authActions.deleteMember:
      return invokeAppApi("admin.deleteMember", args);
    case api.notifications.markRead: {
      const { error } = await supabase.from("notifications").update({ read_at: new Date().toISOString() }).eq("id", String(args.notificationId));
      if (error) throw error;
      return { success: true };
    }
    case api.notifications.markAllRead: {
      const { data: workspace } = await supabase.rpc("app_current_workspace");
      const memberId = record(workspace).member?.id;
      let query = supabase.from("notifications").update({ read_at: new Date().toISOString() }).eq("organization_id", String(args.organizationId)).is("read_at", null);
      if (memberId) query = query.or(`recipient_member_id.is.null,recipient_member_id.eq.${memberId}`);
      const { error } = await query;
      if (error) throw error;
      return { success: true };
    }
    default:
      throw new Error(`Unsupported Supabase mutation: ${endpoint}`);
  }
}

const ACTIVE_POLL_STATUSES = new Set([
  "queued",
  "pending",
  "processing",
  "cancelling",
  "generating",
  "retrying",
  "qa_pending",
  "analyzing",
  "running",
]);

/**
 * Determines whether a query endpoint currently has in-flight work that justifies
 * 2.5s background polling. Returning false when all jobs/catalogs are terminal allows
 * Railway services (Envoy, Postgrest, Postgres, Functions) to enter Serverless Sleep.
 */
export function shouldPollEndpoint(endpoint: BackendEndpoint, currentValue: unknown): boolean {
  if (currentValue === undefined || currentValue === null) return false;
  if (endpoint === api.jobs.getQueuePosition) {
    return Number(currentValue) > 0;
  }
  if (endpoint === api.jobs.get) {
    const job = record(currentValue);
    if (ACTIVE_POLL_STATUSES.has(String(job.status || ""))) return true;
    const poses = Array.isArray(job.poses) ? job.poses : [];
    return poses.some((pose) => ACTIVE_POLL_STATUSES.has(String(record(pose).status || "")));
  }
  if (endpoint === api.jobs.list) {
    const payload = record(currentValue);
    const items = Array.isArray(payload.items) ? payload.items : [];
    return items.some((item) => ACTIVE_POLL_STATUSES.has(String(record(item).status || "")));
  }
  if (endpoint === api.catalog.list) {
    const catalogs = Array.isArray(currentValue) ? currentValue : [];
    return catalogs.some((catalog) => {
      const entry = record(catalog);
      return ACTIVE_POLL_STATUSES.has(String(entry.status || ""))
        || ACTIVE_POLL_STATUSES.has(String(entry.schedule_status || ""))
        || ACTIVE_POLL_STATUSES.has(String(entry.queue_status || ""));
    });
  }
  if (endpoint === api.catalog.get) {
    const catalog = record(currentValue);
    if (
      ACTIVE_POLL_STATUSES.has(String(catalog.status || ""))
      || ACTIVE_POLL_STATUSES.has(String(catalog.schedule_status || ""))
      || ACTIVE_POLL_STATUSES.has(String(catalog.queue_status || ""))
    ) {
      return true;
    }
    const variants = Array.isArray(catalog.variants) ? catalog.variants : [];
    return variants.some((variant) => {
      const v = record(variant);
      const isVariantActivelyAnalyzing =
        v.analysisStatus === "analyzing"
        || v.readinessStatus === "analyzing"
        || (v.analysisStatus === "pending" && Boolean(v.frontUrl && v.backUrl));
      return isVariantActivelyAnalyzing
        || v.readinessStatus === "generating"
        || ACTIVE_POLL_STATUSES.has(String(v.status || ""))
        || ACTIVE_POLL_STATUSES.has(String(v.jobStatus || ""));
    });
  }
  return false;
}

/** JSON text of a query payload, or undefined when it cannot be compared (then every result is taken as new). */
export function serializePayload(value: unknown): string | undefined {
  try {
    return JSON.stringify(value);
  } catch {
    return undefined;
  }
}

export function useQuery<T = any>(
  endpoint: BackendEndpoint,
  args: Record<string, any> | "skip",
  options: { poll?: boolean } = {},
): UseQueryResult<T> {
  const [value, setValue] = useState<any>(undefined);
  const [error, setError] = useState<Error | null>(null);
  const valueRef = useRef<any>(undefined);
  // The last payload as text: a refresh that returns the same data keeps the previous object,
  // so a 2.5 s poll with nothing new re-renders nothing.
  const serializedValueRef = useRef<string | undefined>(undefined);
  // Read through a ref so switching polling off (e.g. once a job is finished)
  // stops the timer's requests without re-running the effect and blanking data.
  const pollRef = useRef(options.poll !== false);
  pollRef.current = options.poll !== false;
  const serializedArgs = args === "skip" ? "skip" : JSON.stringify(args);

  useEffect(() => {
    if (serializedArgs === "skip") {
      valueRef.current = undefined;
      serializedValueRef.current = undefined;
      setValue(undefined);
      setError(null);
      return;
    }
    valueRef.current = undefined;
    serializedValueRef.current = undefined;
    setValue(undefined);
    setError(null);
    let active = true;
    // One request at a time: a slow response can no longer overlap the next
    // poll and land after it, which made progress jump backwards.
    let inFlight = false;
    // A refresh after a save always delivers its result (forms re-sync from it); a poll or a
    // tab-refocus with unchanged data keeps the previous object.
    let deliverNext = false;
    // A save that finishes while a request is in flight: that response predates the save, so one
    // more request follows it and carries the save's refresh.
    let refreshQueued = false;
    const load = (always = false) => {
      if (always) deliverNext = true;
      if (inFlight) {
        if (always) refreshQueued = true;
        return;
      }
      inFlight = true;
      void queryBackend(endpoint, JSON.parse(serializedArgs)).then((next) => {
        if (active) {
          const serialized = serializePayload(next);
          const deliver = deliverNext && !refreshQueued;
          if (deliver || serialized === undefined || serialized !== serializedValueRef.current) {
            if (deliver) deliverNext = false;
            serializedValueRef.current = serialized;
            valueRef.current = next;
            setValue(next);
          }
          setError(null);
        }
      }).catch((reason) => {
        if (active) setError(reason instanceof Error ? reason : new Error(String(reason)));
      }).finally(() => {
        inFlight = false;
        if (refreshQueued && active) {
          refreshQueued = false;
          load(true);
        }
      });
    };
    load();
    const refreshOnVisible = endpoint.startsWith("jobs.") || endpoint === api.notifications.list || endpoint.startsWith("catalog.");
    const pollableEndpoint = endpoint.startsWith("jobs.") || endpoint.startsWith("catalog.");
    // Hidden tabs and idle states stop polling so Railway services can enter Serverless Sleep.
    const poll = () => {
      if (!document.hidden && pollRef.current && shouldPollEndpoint(endpoint, valueRef.current)) {
        load();
      }
    };
    const onVisible = () => { if (!document.hidden) load(); };
    const refreshAfterSave = () => load(true);
    const interval = pollableEndpoint ? window.setInterval(poll, 2500) : undefined;
    if (refreshOnVisible) document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("supabase-backend-refresh", refreshAfterSave);
    return () => {
      active = false;
      if (interval) window.clearInterval(interval);
      if (refreshOnVisible) document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("supabase-backend-refresh", refreshAfterSave);
    };
  }, [endpoint, serializedArgs]);

  return { data: value as T, error, isLoading: value === undefined && !error };
}

export function useMutation<TResult = any, TArgs extends Record<string, any> = Record<string, any>>(endpoint: BackendEndpoint) {
  return async (args?: TArgs, options?: { signal?: AbortSignal }): Promise<TResult> => {
    const result = await mutateBackend(endpoint, (args || {}) as Record<string, any>, options);
    refreshBackend();
    return result as TResult;
  };
}

export const useAction = useMutation;
