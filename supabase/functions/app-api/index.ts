import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.112.2";
import * as ExcelJS from "https://esm.sh/exceljs@4.4.0";
import { encodeBase64, decodeBase64 } from "jsr:@std/encoding/base64";
import { deleteFirebaseObject, downloadFirebaseObject, uploadFirebaseObject, createFirebaseUser, updateFirebaseUser, deleteFirebaseUser } from "./firebase-admin.ts";
import { claimGenerationRun, queueReuseResponse, scopePoseRowsToJob, type PoseRowLike } from "../../../src/lib/generationRuns.ts";
import { regenerationQueuedStatus } from "../../../src/lib/generationStatus.ts";
import { deliveredVersionTiming, stampPoseTiming } from "../../../src/lib/poseVersions.ts";
import { applyRequestedBackground } from "./lib/sceneLock.ts";
import { fetchFastApiWithRetry } from "./lib/fastApiClient.ts";
import { ADOPTABLE_SLOTS, isStyleReferenceProfile, type StyleReferenceProfile } from "./lib/posePlanning.ts";
import { cacheableStyleProfile, STYLE_PROFILE_CACHE_KIND, styleProfileCacheKey, wakeFastApi, withGraphPosePlanning, type FastApiTarget } from "./lib/posePlanningClient.ts";
import { matchImageAsset } from "./lib/downloadAssetMatching.ts";
import {
  ANALYSIS_VERSION,
  CONSISTENCY_RULES,
  assertSareeGenerationReady,
  buildColorwayAnalysisPrompt,
  buildCombinedAnalysisPrompt,
  colorwayDeltaIsSafe,
  mergeVariantColorways,
  normalizeAnalysis,
  normalizeStylingPlan,
  recordedSeatedPoseDemand,
  parseJsonResponse,
  requestedHandheldProps,
  withoutNegatedRequestedProps,
  ACTIVE_GENERATION_JOB_STATUSES,
  REQUIRED_POSE_IDS,
  sareeAnalysisIssues,
  smallHash,
  type JsonRecord,
  type StudioPose,
  type StylingPlanProfile,
} from "./profiles.ts";
import {
  appendRejectedAttemptHistory,
  buildDnaConsistencyPrompt,
  buildPoseQaPrompt,
  canSalvageExhaustedPoseQa,
  DNA_CONSISTENCY_VERSION,
  dnaConsistencyFromQaScores,
  dnaCorrectionText,
  dnaHoldsForReview,
  normalizeDnaConsistencyResult,
  parseQaResponse,
  qaStorageDisposition,
  repeatsLastDnaFailure,
  unavailableDnaConsistency,
  unavailableQaResult,
  type DnaConsistencyResult,
} from "./qa.ts";
import { assertGenerationPromptWithinLimit, composeGenerationPrompt, isFarshiGeneration, promptReferenceSlots } from "./lib/generationPrompt.ts";
import { buildPoseScores, humanVerdictTransition, observationFromDna, posePlanObservationVersion } from "./lib/posePlanOutcomes.ts";
import {
  API_KEY_PREFIX,
  API_SESSION_PREFIX,
  MAX_ACTIVE_API_KEYS,
  MAX_LIVE_SESSIONS,
  assertCapacity,
  clampTtlHours,
  cleanKeyName,
  keyExpiresAt,
  cleanSessionLabel,
  mintToken,
  sha256Hex,
  tokenPrefix,
} from "./lib/apiAccess.ts";
import {
  AI_MODEL_REGISTRY,
  AI_PROVIDERS,
  aiModelDisplayLabel,
  aiModelHelpText,
  allowedModelsForPurpose,
  allowedThinkingLevels,
  assertAllowedAiModelRoute,
  classifyVisionProviderFailure,
  DEFAULT_IMAGE_GENERATION_ROUTE,
  defaultImageGenerationRoute,
  CHEAP_OPENAI_VISION_ROUTE,
  LUNA_HIGH_THINKING_VISION_ROUTE,
  OPENAI_TERRA_VISION_ROUTE,
  FAST_PRODUCT_TRUTH_ROUTE,
  FAST_PRODUCT_TRUTH_CONTRIBUTOR_ROUTE,
  FAST_PRODUCT_TRUTH_ZAI_ROUTE,
  FAST_PRODUCT_TRUTH_GEMINI_ROUTE,
  MUSE_EMBER_VISION_ROUTE,
  withSafetyVisionFallbacks,
  ANALYZE_PROXY_BUDGET_MS,
  PRODUCT_TRUTH_PRIMARY_WINDOW_MS,
  PRODUCT_TRUTH_TIMEOUT_MS,
  STUDIO_ANALYSIS_FLIGHT_BUDGET_MS,
  studioAnalysisBudgetMs,
  VISION_GATEWAY_BUDGET_MS,
  VISION_HOP_MIN_MS,
  VISION_PROVIDER_TIMEOUT_MS,
  productTruthGatewayBudgetMs,
  productTruthRemainingBudgetMs,
  dualProtocolPrimaryTimeoutMs,
  visionProtocolOrder,
  clampProductTruthHopThinking,
  visionHopTimeoutError,
  geminiThinkingConfig,
  preferFastProductTruthThinking,
  parseMetaResponseSse,
  productTruthRouteChain,
  providerSecretName,
  resolveStoredImageGenerationRoute,
  runVisionProviderChain,
  shouldRetrySameVisionRoute,
  visionAttemptTelemetryRows,
  visionRouteLabel,
  type AiModelPurpose,
  type AiProvider,
  type AiThinkingLevel,
  type NormalizedAiModelRoute,
  type VisionHopAttempt,
  type VisionProviderFailure,
} from "./lib/aiModelPolicy.ts";
import { classifyBottomCut, coarseGarmentFamilyForCategory, effectiveBottomCutClass, normalizeBottomWearMode, resolveBottomWearPresentation } from "./lib/garmentPoses.ts";
import { selectApprovedLearningOutcomes, selectReusableLearningRules } from "./lib/learningRules.ts";
import { selectFashionKnowledgeGuidance } from "./lib/fashionKnowledge.ts";
import { productDnaLock, type ApprovedProductDnaRow } from "./lib/productDnaLock.ts";
import { selectPromptPatterns } from "./lib/promptPatterns.ts";
import { effectiveShowcaseShot, selectShowcaseFeedbackGuidance } from "./lib/showcaseFeature.ts";
import {
  buildGenerationMemory,
  extractLearnedPromptPatterns,
  foldPromptPatternDuplicates,
  formatGenerationMemoryBrief,
  planPromptPatternWrite,
  PROMPT_PATTERN_WRITE_ATTEMPTS,
  resetGenerationMemoryForClone,
} from "./lib/generationMemory.ts";
import { firebaseCatalogPath, supabaseCatalogPath } from "./lib/catalogStoragePaths.ts";
import { isCompleteCatalogHandoffPackage } from "./lib/catalogHandoffPackage.ts";
import {
  abortError,
  combineTimeoutAndSignal,
  createConcurrencyLimiter,
  isAbortError,
  sleepWithSignal,
} from "./lib/visionConcurrency.ts";
import {
  MAX_IMAGE_REFERENCES,
  colorwayCheckReferences,
  PRODUCT_REFERENCE_ROLES,
  canUsePoseOneAnchor,
  canonicalReferences,
  collapseDuplicateUploads,
  hasCollapsedModelIdentity,
  hasExplicitModelIdentity,
  isDirectBackProductRole,
  isSareeReferenceSet,
  missingRequiredReferenceLabels,
  roleLabel,
  selectCurrentCatalogProductReferences,
  selectReferences,
} from "./lib/referencePolicy.ts";
export { composeGenerationPrompt };
import {
  assignCatalogWorkItem,
  addCatalogWorkItemComment,
  bulkGenerateCatalogWorkItems,
  createFromPlanningRequests,
  getCatalogWorkflowDetail,
  importGoogleSheet,
  importGoogleSheetDryRun,
  markListingDone,
  markListingStarted,
  reconcileExistingGenerations,
  recordHumanProductLearningRule,
  recordPosePlanOutcome,
  recordShowcaseFeatureOutcome,
  reviewCatalogQc,
  reviewCatalogPose,
  updateCatalogWorkItem,
} from "./catalogProduction.ts";
import { isoWeekday, previousBusinessDate } from "./lib/catalogHandoffCalendar.ts";
import { selectCatalogRecipients } from "./lib/catalogRecipientSelection.ts";
import {
  ADMIN_RATE_DIMENSION_PREFIX,
  ANALYSIS_RUN_KINDS,
  COMPLETIONS_DIMENSION_PREFIX,
  adminRateSnapshots,
  deriveAdminRateTable,
  extractVisionUsageAndCost,
  parseAdminRateRows,
  providerUsage,
  roundUsd,
  usageCostUsd,
  estimateJobCostUsd,
  QA_RUN_KIND,
  type AdminRateTable,
  type ProviderUsage,
} from "./lib/providerCost.ts";
import { sendSentryException, type SentryContext } from "./lib/sentry.ts";
import { createAnalysisFlights } from "./lib/studioAnalysisFlights.ts";
import {
  OUT_OF_CREDITS_MESSAGE,
  canApproveRecharges,
  isExternalSeller,
  sellerShootGate,
  tokenClaims,
} from "./lib/sellerAccess.ts";

const SUPABASE_URL = requiredEnv("SUPABASE_URL");
const SERVICE_ROLE_KEY = requiredEnv("SUPABASE_SERVICE_ROLE_KEY");
const PUBLISHABLE_KEY = Deno.env.get("SB_PUBLISHABLE_KEY")?.trim() || Deno.env.get("SUPABASE_ANON_KEY")?.trim() || requiredEnv("SUPABASE_ANON_KEY");
const FUNCTION_URL = `${SUPABASE_URL}/functions/v1/app-api`;
const OPENAI_MODEL = DEFAULT_IMAGE_GENERATION_ROUTE.model;
const MAX_REFERENCES = MAX_IMAGE_REFERENCES;
const visionLimiter = createConcurrencyLimiter(6);
const metaInFlightByModel = new Map<string, number>();
const metaRateLimitCooldownUntil = new Map<string, number>();
const META_RATE_LIMIT_COOLDOWN_MS = 45_000;
const zaiInFlightByModel = new Map<string, number>();
const zaiRateLimitCooldownUntil = new Map<string, number>();
const ZAI_RATE_LIMIT_COOLDOWN_MS = 45_000;
const MAX_GENERATION_ATTEMPTS = 3;
// GPT Image quality when a request, catalog or legacy job names none. Medium
// keeps output tokens (and cost) well below high; Studio can still pick high.
const DEFAULT_IMAGE_QUALITY = "medium";
// Every QA-rejected frame is paid for and archived. The pointer list spans
// regenerations, so it must not drop earlier ones after a single epoch's worth;
// the bound only keeps the row finite.
const REJECTED_ATTEMPT_HISTORY_LIMIT = 100;
const QA_VERSION = "saree-qa-v17-pose2-turn";
const WORKER_LEASE_MS = 4 * 60_000;
const WORKER_LEASE_HEARTBEAT_MS = 60_000;
const PREFLIGHT_FAILED_RETRY_MS = 6 * 60 * 60_000;
// A single image request can legitimately take minutes; past this it is hung.
const IMAGE_REQUEST_TIMEOUT_MS = 5 * 60_000;
const TIER_ONE_RETRY_FLOOR_MS = 30_000;

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const service = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const CATALOG_ASSET_BUCKET = "catalog-assets";
const CATALOG_ASSET_URL_TTL_SECONDS = 7 * 24 * 60 * 60;
type CatalogStorageBackend = "firebase" | "supabase" | "external";

function configuredCatalogStorageBackend(): CatalogStorageBackend {
  const configured = String(Deno.env.get("CATALOG_ASSET_STORAGE_BACKEND") || "firebase").trim().toLowerCase();
  if (configured === "supabase" || configured === "external") return configured;
  return "firebase";
}

async function signCatalogObject(orgId: string, storagePath: string, storageBackend: unknown, fallbackUrl = "") {
  if (String(storageBackend || "firebase") !== "supabase" || !storagePath) return fallbackUrl;
  const tenantPath = supabaseCatalogPath(orgId, storagePath);
  const { data, error } = await service.storage.from(CATALOG_ASSET_BUCKET).createSignedUrl(tenantPath, CATALOG_ASSET_URL_TTL_SECONDS);
  if (error || !data?.signedUrl) throw new Error(`Could not sign catalog asset: ${error?.message || "no signed URL returned"}`);
  return data.signedUrl;
}

async function uploadCatalogObject(args: { orgId: string; storagePath: string; blob: Blob; mimeType: string }) {
  const backend = configuredCatalogStorageBackend();
  if (backend === "firebase") {
    const storagePath = firebaseCatalogPath(args.orgId, args.storagePath);
    const stored = await uploadFirebaseObject({ storagePath, blob: args.blob, mimeType: args.mimeType });
    return { ...stored, storageBackend: "firebase" as const };
  }
  if (backend === "external") throw new Error("External catalog asset storage is read-only.");
  const storagePath = supabaseCatalogPath(args.orgId, args.storagePath);
  const bucket = service.storage.from(CATALOG_ASSET_BUCKET);
  const { error } = await bucket.upload(storagePath, args.blob, {
    contentType: args.mimeType || "image/png",
    cacheControl: "31536000",
    upsert: false,
  });
  if (error) throw new Error(`Supabase Storage upload failed: ${error.message}`);
  try {
    const downloadUrl = await signCatalogObject(args.orgId, storagePath, "supabase");
    return { downloadUrl, storagePath, storageBackend: "supabase" as const };
  } catch (error) {
    await bucket.remove([storagePath]);
    throw error;
  }
}

async function downloadCatalogObject(
  orgId: string,
  storagePath: string,
  storageBackend: unknown,
  fallbackUrl = "",
  signal?: AbortSignal,
  limits: { timeoutMs?: number; maxAttempts?: number } = {},
) {
  if (signal?.aborted) throw abortError("Asset download aborted.");
  const backend = String(storageBackend || "firebase") as CatalogStorageBackend;
  if (backend === "supabase") {
    const tenantPath = supabaseCatalogPath(orgId, storagePath);
    const { data, error } = await service.storage.from(CATALOG_ASSET_BUCKET).download(tenantPath);
    if (signal?.aborted) throw abortError("Asset download aborted.");
    if (error || !data) throw new Error(`Supabase Storage download failed: ${error?.message || "object unavailable"}`);
    return data;
  }
  if (/^https:\/\//i.test(storagePath)) {
    return await fetchAssetBlobWithRetry(storagePath, "Asset download", signal, limits);
  }
  if (/^http:\/\//i.test(storagePath)) throw new Error("Catalog asset URLs must use HTTPS.");
  if (backend === "external") {
    if (!fallbackUrl) throw new Error("External asset URL is unavailable.");
    return await fetchAssetBlobWithRetry(fallbackUrl, "External asset download", signal, limits);
  }
  if (!storagePath && fallbackUrl && /^https:\/\//i.test(fallbackUrl)) {
    return await fetchAssetBlobWithRetry(fallbackUrl, "Fallback asset download", signal, limits);
  }
  try {
    assertCatalogReferenceOwnership(orgId, { role: "stored_asset", storagePath, storageBackend: "firebase", hash: "", filename: "stored-asset", mimeType: "", size: 0 });
    return await downloadFirebaseObject(storagePath, { signal, ...limits });
  } catch (firebaseError) {
    if (signal?.aborted || isAbortError(firebaseError)) throw firebaseError;
    if (fallbackUrl && /^https:\/\//i.test(fallbackUrl)) {
      try {
        return await fetchAssetBlobWithRetry(fallbackUrl, "Fallback asset download", signal, limits);
      } catch (fallbackError) {
        if (signal?.aborted || isAbortError(fallbackError)) throw fallbackError;
        // Surface the primary Firebase storage error when the fallback URL also fails.
      }
    }
    throw firebaseError;
  }
}

async function fetchAssetBlobWithRetry(
  url: string,
  label: string,
  signal?: AbortSignal,
  limits: { timeoutMs?: number; maxAttempts?: number } = {},
): Promise<Blob> {
  const timeoutMs = limits.timeoutMs ?? 30_000;
  const maxAttempts = limits.maxAttempts ?? 3;
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (signal?.aborted) throw abortError(`${label} aborted.`);
    try {
      const response = await fetch(url, { signal: combineTimeoutAndSignal(timeoutMs, signal) });
      if (response.ok) return await response.blob();
      const status = response.status;
      await response.body?.cancel().catch(() => {});
      lastError = new Error(`${label} failed (${status}).`);
      const retryable = [408, 429, 500, 502, 503, 504].includes(status);
      if (!retryable) break;
    } catch (error) {
      if (signal?.aborted || isAbortError(error)) throw error;
      lastError = error;
    }
    if (attempt < maxAttempts) {
      await sleepWithSignal(300 * 2 ** (attempt - 1), signal);
    }
  }
  throw lastError instanceof Error ? lastError : new Error(`${label} failed.`);
}

async function deleteCatalogObject(orgId: string, storagePath: string, storageBackend: unknown) {
  if (!storagePath) return;
  if (String(storageBackend || "firebase") === "supabase") {
    const tenantPath = supabaseCatalogPath(orgId, storagePath);
    const { error } = await service.storage.from(CATALOG_ASSET_BUCKET).remove([tenantPath]);
    if (error) throw new Error(`Supabase Storage deletion failed: ${error.message}`);
    return;
  }
  if (String(storageBackend || "firebase") === "external" || /^https:\/\//i.test(storagePath)) return;
  if (/^http:\/\//i.test(storagePath)) throw new Error("Catalog asset URLs must use HTTPS.");
  assertCatalogReferenceOwnership(orgId, { role: "stored_asset", storagePath, storageBackend: "firebase", hash: "", filename: "stored-asset", mimeType: "", size: 0 });
  await deleteFirebaseObject(storagePath);
}

function assertCatalogReferenceOwnership(orgId: string, reference: ReferenceInput) {
  const backend = String(reference.storageBackend || "firebase");
  const storagePath = String(reference.storagePath || "");
  const downloadUrl = String(reference.downloadUrl || "");
  if (backend === "supabase") {
    if (!storagePath) throw new Error("A Supabase catalog reference must include its private storage path.");
    supabaseCatalogPath(orgId, storagePath);
    return;
  }
  if (backend === "firebase" && storagePath) {
    firebaseCatalogPath(orgId, storagePath);
    return;
  }
  if (!/^https:\/\//i.test(downloadUrl)) throw new Error("Reference links must use HTTPS.");
}

async function recordAiRun(args: JsonRecord) {
  const { data, error } = await service.from("ai_runs").insert(args).select("id").maybeSingle();
  if (error) {
    console.error(`Failed to record ai_run telemetry: ${error.message}`);
    return "";
  }
  return String(data?.id || "");
}

let adminRatesCache: { loadedAt: number; rates: AdminRateTable } | null = null;
const ADMIN_RATES_TTL_MS = 10 * 60_000;

async function currentAdminRates(): Promise<AdminRateTable> {
  if (adminRatesCache && Date.now() - adminRatesCache.loadedAt < ADMIN_RATES_TTL_MS) return adminRatesCache.rates;
  const { data, error } = await service.from("openai_usage_daily")
    .select("dimension_key,usage_date,usage_payload,model")
    .like("dimension_key", `${ADMIN_RATE_DIMENSION_PREFIX}%`)
    .order("usage_date", { ascending: false })
    .limit(400);
  if (error) {
    console.error(`Could not load OpenAI admin-derived rates: ${error.message}`);
    adminRatesCache = { loadedAt: Date.now(), rates: {} };
    return {};
  }
  const rates = parseAdminRateRows((data || []) as Array<{ dimension_key?: string; usage_date?: string; usage_payload?: unknown; model?: string }>);
  adminRatesCache = { loadedAt: Date.now(), rates };
  return rates;
}

async function pricedVisionUsage(raw: JsonRecord, provider: string, model: string) {
  return extractVisionUsageAndCost(raw, provider, model, await currentAdminRates());
}

async function attachAiRunsToSession(args: {
  runIds?: string[];
  organizationId: string;
  sessionId: string;
  planningRequestId?: string;
  fingerprint?: string;
}) {
  const sessionId = String(args.sessionId || "");
  const planningRequestId = String(args.planningRequestId || "") || null;
  const ids = (args.runIds || []).filter(Boolean);
  if (ids.length) {
    const { error } = await service.from("ai_runs").update({
      session_id: sessionId,
      planning_request_id: planningRequestId,
    }).in("id", ids);
    if (error) console.error(`Could not attach AI runs to the session: ${error.message}`);
    return;
  }
  if (planningRequestId) {
    const { error } = await service.from("ai_runs").update({ session_id: sessionId })
      .eq("organization_id", args.organizationId)
      .eq("planning_request_id", planningRequestId)
      .in("run_kind", [...ANALYSIS_RUN_KINDS]);
    if (error) console.error(`Could not attach planning analysis runs: ${error.message}`);
    return;
  }
  if (args.fingerprint) {
    const { error } = await service.from("ai_runs").update({
      session_id: sessionId,
      planning_request_id: planningRequestId,
    })
      .eq("organization_id", args.organizationId)
      .eq("input_fingerprint", args.fingerprint)
      .in("run_kind", [...ANALYSIS_RUN_KINDS])
      .is("session_id", null);
    if (error) console.error(`Could not attach fingerprint analysis runs: ${error.message}`);
  }
}

async function analysisCostUsdFor(args: { organizationId: string; sessionId: string; planningRequestId?: string }) {
  const filters = [`session_id.eq.${args.sessionId}`];
  if (args.planningRequestId) filters.push(`planning_request_id.eq.${args.planningRequestId}`);
  // Analysis already charged to an earlier job for this product or session must
  // not be charged again to every re-run; count only runs since the last job.
  const previousJobFilters = [`session_id.eq.${args.sessionId}`];
  if (args.planningRequestId) previousJobFilters.push(`planning_request_id.eq.${args.planningRequestId}`);
  const { data: previousJob, error: previousJobError } = await service.from("generation_jobs")
    .select("created_at")
    .eq("org_id", args.organizationId)
    .or(previousJobFilters.join(","))
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (previousJobError) console.error(`Could not load the previous job for analysis cost: ${previousJobError.message}`);
  let query = service.from("ai_runs")
    .select("cost_usd,run_kind,session_id,planning_request_id")
    .eq("organization_id", args.organizationId)
    .in("run_kind", [...ANALYSIS_RUN_KINDS])
    .or(filters.join(","));
  if (previousJob?.created_at) query = query.gt("created_at", String(previousJob.created_at));
  const { data, error } = await query;
  if (error) {
    console.error(`Could not load analysis cost: ${error.message}`);
    return null;
  }
  return roundUsd((data || []).reduce((total, row) => total + Number(row.cost_usd || 0), 0));
}

function visionFailureRecord(error: unknown, policy: {
  model: string;
  provider: string;
  thinkingLevel: string;
}) {
  const providerError = error instanceof VisionProviderError ? error : null;
  const failure = providerError?.failure;
  return {
    model: providerError?.model || policy.model,
    provider: providerError?.provider || policy.provider,
    thinking_level: providerError?.thinkingLevel || policy.thinkingLevel,
    error_message: (failure?.message || errorMessage(error)).slice(0, 1000),
    output_json: {
      errorCode: failure?.code || "vision_request_failed",
      errorStatus: failure?.status ?? null,
      retryable: failure?.retryable ?? false,
      fallbackEligible: failure?.fallbackEligible ?? false,
      attempts: providerError?.attempts || [],
    },
  };
}

function visionHopFailureMessage(attempt: VisionAttempt) {
  if (attempt.outcome !== "failed") return "";
  const reason = attempt.failureMessage || attempt.failureCode || "vision_request_failed";
  return `${visionRouteLabel(attempt)}: ${reason}`.slice(0, 1000);
}

async function recordVisionHopRuns(args: {
  organizationId: string;
  runKind: string;
  purpose: string;
  fingerprint: string;
  inputSummary: JsonRecord;
  policy: VisionPolicy;
  attempts: VisionAttempt[];
  jobId?: string;
  planningRequestId?: string;
  batchId?: string | null;
}) {
  const ids: string[] = [];
  // Hops arrive one at a time (attempts: [attempt]), so pair each row with its
  // own attempt. Indexing by attemptNumber found nothing for a failed second
  // hop, threw, and the configured fallback's failure was never recorded.
  for (const attempt of args.attempts) {
    if (attempt.outcome !== "failed") continue;
    const [hop] = visionAttemptTelemetryRows([attempt]);
    const id = await recordAiRun({
      organization_id: args.organizationId,
      planning_request_id: args.planningRequestId || null,
      batch_id: args.batchId ?? null,
      job_id: args.jobId || "",
      run_kind: args.runKind,
      purpose: args.purpose,
      model: hop.model,
      provider: hop.provider,
      thinking_level: hop.thinkingLevel,
      attempt_number: hop.attemptNumber,
      input_fingerprint: args.fingerprint,
      input_summary: {
        ...args.inputSummary,
        hop,
        policy: visionPolicySnapshot(args.policy, args.attempts),
      },
      status: "failed",
      latency_ms: hop.latencyMs,
      cost_usd: 0,
      cost_source: "provider_cost_not_available",
      error_message: visionHopFailureMessage(attempt),
      output_json: {
        errorCode: hop.errorCode || "vision_request_failed",
        attemptNumber: hop.attemptNumber,
        hop,
      },
    });
    if (id) ids.push(id);
  }
  return ids;
}

type ReferenceInput = {
  id?: string;
  role: string;
  downloadUrl?: string;
  storagePath?: string;
  storageBackend?: CatalogStorageBackend;
  hash: string;
  filename: string;
  mimeType: string;
  size: number;
};

type LoadedReference = ReferenceInput & { blob: Blob; base64: string };

type GeminiPurpose = "product_truth" | "shoot_planning" | "qa" | "qa_escalation";

type GeminiPolicy = {
  purpose: GeminiPurpose;
  model: string;
  thinkingLevel: "high" | "medium" | "low";
};

function resolveGeminiPolicy(args: { purpose: GeminiPurpose; garmentFamily?: string; uncertainty?: boolean; referenceCount?: number; }): GeminiPolicy {
  const PT_MODEL = Deno.env.get("GEMINI_PRODUCT_TRUTH_MODEL")?.trim() || "gemini-3.8-flash";
  const PT_THINKING = (Deno.env.get("GEMINI_PRODUCT_TRUTH_THINKING_LEVEL")?.trim() as "high" | "medium") || "medium";

  const SIMPLE_MODEL = Deno.env.get("GEMINI_SIMPLE_PLANNER_MODEL")?.trim() || "gemini-3.8-flash";
  const SIMPLE_THINKING = (Deno.env.get("GEMINI_SIMPLE_PLANNER_THINKING_LEVEL")?.trim() as "high" | "medium") || "medium";

  const COMPLEX_MODEL = Deno.env.get("GEMINI_COMPLEX_PLANNER_MODEL")?.trim() || "gemini-3.8-flash";
  const COMPLEX_THINKING = (Deno.env.get("GEMINI_COMPLEX_PLANNER_THINKING_LEVEL")?.trim() as "high" | "medium") || "medium";

  const QA_MODEL = Deno.env.get("GEMINI_QA_MODEL")?.trim() || "gemini-3.8-flash";
  const QA_THINKING = (Deno.env.get("GEMINI_QA_THINKING_LEVEL")?.trim() as "high" | "medium") || "medium";

  const QA_ESCALATION_MODEL = Deno.env.get("GEMINI_QA_ESCALATION_MODEL")?.trim() || "gemini-3.8-flash";
  const QA_ESCALATION_THINKING = (Deno.env.get("GEMINI_QA_ESCALATION_THINKING_LEVEL")?.trim() as "high" | "medium") || "medium";

  if (args.purpose === "product_truth") return { purpose: args.purpose, model: PT_MODEL, thinkingLevel: PT_THINKING };
  if (args.purpose === "shoot_planning") {
    const isComplex = ["saree", "lehenga", "suit", "multi-piece"].some((fam) => args.garmentFamily?.toLowerCase().includes(fam)) || args.uncertainty || (args.referenceCount && args.referenceCount > 3);
    return isComplex ? { purpose: args.purpose, model: COMPLEX_MODEL, thinkingLevel: COMPLEX_THINKING } : { purpose: args.purpose, model: SIMPLE_MODEL, thinkingLevel: SIMPLE_THINKING };
  }
  if (args.purpose === "qa") {
    return { purpose: args.purpose, model: QA_MODEL, thinkingLevel: QA_THINKING };
  }
  if (args.purpose === "qa_escalation") return { purpose: args.purpose, model: QA_ESCALATION_MODEL, thinkingLevel: QA_ESCALATION_THINKING };

  return { purpose: args.purpose, model: "gemini-3.8-flash", thinkingLevel: "medium" };
}

type VisionPurpose = Extract<AiModelPurpose, "product_truth" | "qa" | "qa_escalation">;

type VisionPolicy = NormalizedAiModelRoute & {
  purpose: VisionPurpose;
  fallback?: NormalizedAiModelRoute;
  fallbacks?: NormalizedAiModelRoute[];
  revision: number;
  source: "default" | "organization";
};

type ImageGenerationPolicy = NormalizedAiModelRoute & {
  purpose: "image_generation";
  revision: number;
  source: "default" | "organization";
};

type VisionAttempt = VisionHopAttempt;

type VisionResult = {
  raw: JsonRecord;
  text: string;
  json: JsonRecord;
  policy: VisionPolicy;
  attempts: VisionAttempt[];
};

class VisionProviderError extends Error {
  provider: AiProvider;
  model: string;
  thinkingLevel: AiThinkingLevel;
  failure: VisionProviderFailure;
  attempts: VisionAttempt[];

  constructor(args: {
    provider: AiProvider;
    model: string;
    thinkingLevel: AiThinkingLevel;
    failure: VisionProviderFailure;
    attempts?: VisionAttempt[];
  }) {
    super(args.failure.message);
    this.name = "VisionProviderError";
    this.provider = args.provider;
    this.model = args.model;
    this.thinkingLevel = args.thinkingLevel;
    this.failure = args.failure;
    this.attempts = args.attempts || [];
  }
}

function defaultVisionRoute(args: {
  purpose: VisionPurpose;
  garmentFamily?: string;
  uncertainty?: boolean;
  referenceCount?: number;
}): NormalizedAiModelRoute {
  if (Deno.env.get("META_MODEL_API_KEY")?.trim()) {
    return assertAllowedAiModelRoute(
      // Muse Ember is the first choice for product analysis (owner, 30 Nov 2026); QA keeps Muse Spark.
      args.purpose === "product_truth"
        ? MUSE_EMBER_VISION_ROUTE
        : { ...FAST_PRODUCT_TRUTH_CONTRIBUTOR_ROUTE, thinkingLevel: "low" },
      args.purpose,
      { strictJson: true },
    );
  }
  if (Deno.env.get("ZAI_API_KEY")?.trim()) {
    return assertAllowedAiModelRoute(
      args.purpose === "product_truth"
        ? FAST_PRODUCT_TRUTH_ZAI_ROUTE
        : { ...FAST_PRODUCT_TRUTH_ZAI_ROUTE, thinkingLevel: "low" },
      args.purpose,
      { strictJson: true },
    );
  }
  if (Deno.env.get("OPENAI_API_KEY")?.trim()) {
    return assertAllowedAiModelRoute(
      args.purpose === "product_truth" ? OPENAI_TERRA_VISION_ROUTE : CHEAP_OPENAI_VISION_ROUTE,
      args.purpose,
      { strictJson: true },
    );
  }
  return assertAllowedAiModelRoute(
    args.purpose === "product_truth" ? OPENAI_TERRA_VISION_ROUTE : CHEAP_OPENAI_VISION_ROUTE,
    args.purpose,
    { strictJson: true },
  );
}

function defaultVisionFallback(args: { purpose: VisionPurpose }): NormalizedAiModelRoute {
  if (args.purpose === "product_truth") {
    if (Deno.env.get("META_MODEL_API_KEY")?.trim()) {
      return assertAllowedAiModelRoute(
        FAST_PRODUCT_TRUTH_CONTRIBUTOR_ROUTE,
        args.purpose,
        { strictJson: true },
      );
    }
    return assertAllowedAiModelRoute(
      OPENAI_TERRA_VISION_ROUTE,
      args.purpose,
      { strictJson: true },
    );
  }
  if (Deno.env.get("META_MODEL_API_KEY")?.trim()) {
    if (Deno.env.get("ZAI_API_KEY")?.trim()) {
      return assertAllowedAiModelRoute(
        { ...FAST_PRODUCT_TRUTH_ZAI_ROUTE, thinkingLevel: "low" },
        args.purpose,
        { strictJson: true },
      );
    }
    return assertAllowedAiModelRoute(
      CHEAP_OPENAI_VISION_ROUTE,
      args.purpose,
      { strictJson: true },
    );
  }
  return assertAllowedAiModelRoute(
    { ...OPENAI_TERRA_VISION_ROUTE, thinkingLevel: "low" },
    args.purpose,
    { strictJson: true },
  );
}

/** The server's provider keys, read once per policy so the order itself (aiModelPolicy.ts) stays pure. */
function configuredVisionProviders() {
  return {
    meta: Boolean(Deno.env.get("META_MODEL_API_KEY")?.trim()),
    zai: Boolean(Deno.env.get("ZAI_API_KEY")?.trim()),
    openai: Boolean(Deno.env.get("OPENAI_API_KEY")?.trim()),
    gemini: Boolean(Deno.env.get("GEMINI_API_KEY")?.trim()),
  };
}

function appendSafetyVisionFallbacks(args: {
  purpose: VisionPurpose;
  primary?: NormalizedAiModelRoute;
  fallbacks: NormalizedAiModelRoute[];
  fallbackEnabled: boolean;
}): NormalizedAiModelRoute[] {
  return withSafetyVisionFallbacks({ ...args, configured: configuredVisionProviders() });
}

function defaultVisionFallbacks(args: { purpose: VisionPurpose }): NormalizedAiModelRoute[] {
  if (args.purpose === "product_truth") {
    // The default primary (Muse Ember) with GPT 6.1 Terra as its fallback: the same order a saved policy
    // gets (Muse Spark 1.3 Contributor, Terra, GLM 5.3 Flash, Luna, Gemini).
    return appendSafetyVisionFallbacks({
      purpose: args.purpose,
      primary: defaultVisionRoute(args),
      fallbacks: [assertAllowedAiModelRoute(OPENAI_TERRA_VISION_ROUTE, args.purpose, { strictJson: true })],
      fallbackEnabled: true,
    });
  }
  if (Deno.env.get("META_MODEL_API_KEY")?.trim()) {
    const routes: NormalizedAiModelRoute[] = [];
    if (Deno.env.get("ZAI_API_KEY")?.trim()) {
      routes.push(assertAllowedAiModelRoute(
        { ...FAST_PRODUCT_TRUTH_ZAI_ROUTE, thinkingLevel: "low" },
        args.purpose,
        { strictJson: true },
      ));
    }
    routes.push(
      assertAllowedAiModelRoute(
        CHEAP_OPENAI_VISION_ROUTE,
        args.purpose,
        { strictJson: true },
      ),
      assertAllowedAiModelRoute(
        { ...OPENAI_TERRA_VISION_ROUTE, thinkingLevel: "low" },
        args.purpose,
        { strictJson: true },
      ),
    );
    return appendSafetyVisionFallbacks({
      purpose: args.purpose,
      fallbacks: routes,
      fallbackEnabled: true,
    });
  }
  return appendSafetyVisionFallbacks({
    purpose: args.purpose,
    fallbacks: [
      assertAllowedAiModelRoute(
        { ...OPENAI_TERRA_VISION_ROUTE, thinkingLevel: "low" },
        args.purpose,
        { strictJson: true },
      ),
    ],
    fallbackEnabled: true,
  });
}

function visionPolicyFingerprint(policy: VisionPolicy) {
  return smallHash(JSON.stringify({
    purpose: policy.purpose,
    provider: policy.provider,
    model: policy.model,
    thinkingLevel: policy.thinkingLevel,
    fallback: policy.fallback || null,
    fallbacks: policy.fallbacks || [],
    revision: policy.revision,
  }));
}

function visionPolicySnapshot(policy: VisionPolicy, attempts: VisionAttempt[] = []) {
  return {
    purpose: policy.purpose,
    requested: {
      provider: policy.provider,
      model: policy.model,
      thinkingLevel: policy.thinkingLevel,
      fallback: policy.fallback || null,
      fallbacks: policy.fallbacks || [],
      revision: policy.revision,
      source: policy.source,
    },
    attempts,
  };
}

async function resolveVisionPolicy(orgId: string, args: {
  purpose: VisionPurpose;
  garmentFamily?: string;
  uncertainty?: boolean;
  referenceCount?: number;
}): Promise<VisionPolicy> {
  const defaultRoute = defaultVisionRoute(args);
  const defaultFallback = defaultVisionFallback(args);
  const defaultFallbacks = defaultVisionFallbacks(args);
  // `qa_escalation` deliberately inherits the administrator's QA route when a
  // separate escalation override has not been saved. That keeps one QA switch
  // authoritative while preserving the existing complex-garment recheck path.
  let row: JsonRecord | null = null;
  const configuredPurposes = args.purpose === "qa_escalation" ? ["qa_escalation", "qa"] : [args.purpose];
  for (const purpose of configuredPurposes) {
    const { data, error } = await service.from("organization_ai_model_policies")
      .select("purpose,primary_provider,primary_model,primary_reasoning,fallback_enabled,fallback_provider,fallback_model,fallback_reasoning,revision")
      .eq("organization_id", orgId)
      .eq("purpose", purpose)
      .maybeSingle();
    // Deployments apply the migration before the function. This fallback only
    // keeps an older local checkout or staged function from becoming unusable
    // during a rolling deploy; it never writes or trusts an unvalidated route.
    if (error?.code === "42P01") break;
    if (error) throw new Error(`Could not load the organization AI policy: ${error.message}`);
    if (data) {
      row = data as JsonRecord;
      break;
    }
  }
  if (!row) {
    return applyFastProductTruthRouting({
      ...defaultRoute,
      purpose: args.purpose,
      fallback: defaultFallback,
      fallbacks: defaultFallbacks,
      revision: 0,
      source: "default",
    });
  }
  const primary = assertAllowedAiModelRoute({
    provider: String(row.primary_provider || ""),
    model: String(row.primary_model || ""),
    thinkingLevel: String(row.primary_reasoning || ""),
  }, args.purpose, { strictJson: true });
  const fallback = row.fallback_enabled === true
    ? assertAllowedAiModelRoute({
      provider: String(row.fallback_provider || ""),
      model: String(row.fallback_model || ""),
      thinkingLevel: String(row.fallback_reasoning || ""),
    }, args.purpose, { strictJson: true })
    : undefined;
  const fallbacks = appendSafetyVisionFallbacks({
    purpose: args.purpose,
    primary,
    fallbacks: fallback ? [fallback] : [],
    fallbackEnabled: row.fallback_enabled === true,
  });
  return applyFastProductTruthRouting({
    ...primary,
    purpose: args.purpose,
    fallback,
    fallbacks,
    revision: Math.max(1, Number(row.revision || 1)),
    source: "organization",
  });
}

function applyFastProductTruthRouting(policy: VisionPolicy): VisionPolicy {
  if (policy.purpose !== "product_truth" && policy.purpose !== "qa" && policy.purpose !== "qa_escalation") return policy;
  // The models saved in Administration are the models that run, for product
  // truth and QA alike. Only reasoning effort is adjusted to fit the time budget.
  if (policy.purpose === "qa" || policy.purpose === "qa_escalation") {
    return {
      ...policy,
      thinkingLevel: preferFastProductTruthThinking(policy),
      fallback: policy.fallback
        ? { ...policy.fallback, thinkingLevel: preferFastProductTruthThinking(policy.fallback) }
        : policy.fallback,
      fallbacks: policy.fallbacks?.map((fb) => ({
        ...fb,
        thinkingLevel: preferFastProductTruthThinking(fb),
      })),
    };
  }
  const [primary, ...fallbacks] = productTruthRouteChain({
    provider: policy.provider,
    model: policy.model,
    thinkingLevel: policy.thinkingLevel,
  }, policy.fallbacks && policy.fallbacks.length > 0 ? policy.fallbacks : policy.fallback);
  return {
    ...policy,
    ...primary,
    fallback: fallbacks[0],
    fallbacks,
  };
}

function defaultImageGenerationPolicy(): ImageGenerationPolicy {
  return {
    ...defaultImageGenerationRoute(),
    purpose: "image_generation",
    revision: 0,
    source: "default",
  };
}

function imageGenerationPolicySnapshot(policy: ImageGenerationPolicy) {
  return {
    purpose: policy.purpose,
    provider: policy.provider,
    model: policy.model,
    thinkingLevel: policy.thinkingLevel,
    revision: policy.revision,
    source: policy.source,
  };
}

/**
 * Final-image generation is deliberately separate from visual analysis. The
 * current worker only has an OpenAI Images adapter; the allow-list enforces
 * that a vision model or a future provider cannot be selected prematurely.
 */
async function resolveImageGenerationPolicy(orgId: string): Promise<ImageGenerationPolicy> {
  const fallback = defaultImageGenerationPolicy();
  const { data, error } = await service.from("organization_ai_model_policies")
    .select("primary_provider,primary_model,primary_reasoning,fallback_enabled,revision")
    .eq("organization_id", orgId)
    .eq("purpose", "image_generation")
    .maybeSingle();
  // Keep staged/older local deployments usable until the policy migration is
  // available. We never write or trust an unvalidated model in this path.
  if (error?.code === "42P01") return fallback;
  if (error) throw new Error(`Could not load the organization image-generation policy: ${error.message}`);
  // Only an absent policy falls back. A stored model is the administrator's
  // explicit choice and is validated like any other: silently swapping one
  // approved model for another made Administration display a setting the rest
  // of the system ignored.
  const stored = resolveStoredImageGenerationRoute(data);
  if (!stored) return fallback;
  return { ...stored, purpose: "image_generation", source: "organization" };
}

function requiredEnv(name: string) {
  const value = Deno.env.get(name)?.trim();
  if (!value) throw new Error(`${name} is not configured in the Supabase Edge Function.`);
  return value;
}

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error || "Unknown error");
}

function jsonRecord(value: unknown): JsonRecord {
  return value && typeof value === "object" && !Array.isArray(value) ? value as JsonRecord : {};
}

function sessionGenerationMemory(sessionData: JsonRecord, extras: {
  references?: Array<{ role?: string }>;
  generatedAssets?: unknown[];
  approvedAssets?: unknown[];
  upsertApprovedAssets?: unknown[];
  revokeApprovedPoseIndexes?: number[];
  corrections?: unknown[];
  referenceFingerprint?: string;
  productIdentity?: JsonRecord;
  creativeDirection?: JsonRecord;
  bottomWearMode?: unknown;
} = {}) {
  return buildGenerationMemory({
    existing: sessionData.generationMemory,
    references: extras.references
      ?? (Array.isArray(sessionData.references) ? sessionData.references as Array<{ role?: string }> : []),
    productIdentity: extras.productIdentity ?? jsonRecord(sessionData.productIdentity),
    creativeDirection: extras.creativeDirection ?? jsonRecord(sessionData.creativeDirection),
    bottomWearMode: extras.bottomWearMode ?? sessionData.bottomWearMode ?? sessionData.bottom_wear_mode,
    ...(extras.generatedAssets !== undefined ? { generatedAssets: extras.generatedAssets } : {}),
    ...(extras.approvedAssets !== undefined ? { approvedAssets: extras.approvedAssets } : {}),
    upsertApprovedAssets: extras.upsertApprovedAssets,
    revokeApprovedPoseIndexes: extras.revokeApprovedPoseIndexes,
    corrections: extras.corrections,
    referenceFingerprint: extras.referenceFingerprint,
    posePlanning: sessionData.posePlanning,
  });
}

function assertSupabaseResults(
  results: Array<{ error?: { message?: string } | null }>,
  context: string,
) {
  const failed = results.find((result) => result.error);
  if (failed?.error) throw new Error(`${context}: ${failed.error.message || "database operation failed"}`);
}

function parseRetryAfterMs(value: string | null) {
  if (!value) return 0;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds * 1000);
  const date = Date.parse(value);
  if (Number.isFinite(date)) return Math.max(0, date - Date.now());
  const duration = value.match(/(?:(\d+(?:\.\d+)?)m)?(?:(\d+(?:\.\d+)?)s)?/i);
  if (!duration) return 0;
  return Math.ceil((Number(duration[1] || 0) * 60 + Number(duration[2] || 0)) * 1000);
}

function retryDelayMs(error: unknown, attempt: number) {
  const providerDelay = Number((error as { retryAfterMs?: number })?.retryAfterMs || 0);
  const exponential = TIER_ONE_RETRY_FLOOR_MS * 2 ** Math.max(0, attempt - 1);
  return Math.min(5 * 60_000, Math.max(TIER_ONE_RETRY_FLOOR_MS, exponential, providerDelay));
}

const MAX_SESSION_AGE_SECONDS = 24 * 60 * 60;

function assertTokenNotOlderThan24Hours(request: Request) {
  const authorization = request.headers.get("Authorization") || "";
  const token = authorization.replace(/^Bearer\s+/i, "").trim();
  if (!token) return;
  const parts = token.split(".");
  if (parts.length !== 3) return;
  let authTime = NaN;
  try {
    const normalized = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized.padEnd(normalized.length + ((4 - (normalized.length % 4)) % 4), "=");
    const payload = JSON.parse(new TextDecoder().decode(decodeBase64(padded))) as JsonRecord;
    authTime = Number(payload.auth_time);
  } catch {
    return;
  }
  if (Number.isFinite(authTime) && authTime > 0) {
    const ageSeconds = Math.floor(Date.now() / 1000) - authTime;
    if (ageSeconds >= MAX_SESSION_AGE_SECONDS) {
      throw new Error("Your login session expired after 24 hours. Please sign in again.");
    }
  }
}

function userClient(request: Request) {
  const authorization = request.headers.get("Authorization") || "";
  return createClient(SUPABASE_URL, PUBLISHABLE_KEY, {
    global: { headers: { Authorization: authorization } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

async function workspaceFor(request: Request, permission?: string) {
  assertTokenNotOlderThan24Hours(request);
  const client = userClient(request);
  const { data, error } = await client.rpc("app_current_workspace");
  if (error || !data) throw new Error("Your Firebase session is not linked to an active Supabase workspace.");
  const workspace = data as {
    organization: {
      id: string;
      name: string;
      slug: string;
      settings?: JsonRecord;
      credits?: number;
      trial_credits_allocated?: number;
    };
    member: { id: string; firebase_uid: string; email: string; display_name: string };
    user: { id: string; firebaseUid: string; email: string; name: string };
    permissions: string[];
    roles: Array<{ id: string; slug: string; name: string }>;
    isAdmin: boolean;
  };
  if (permission && !workspace.isAdmin && !workspace.permissions.includes(permission)) {
    throw new Error(`Permission required: ${permission}`);
  }
  return { workspace, client };
}

function assertInternal(request: Request) {
  const bearer = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  const workerSecret = Deno.env.get("CATALOG_WORKER_SECRET")?.trim();
  if (bearer !== SERVICE_ROLE_KEY && (!workerSecret || bearer !== workerSecret)) throw new Error("Internal worker authorization failed.");
}

function scheduleBackground(promise: Promise<unknown>) {
  const runtime = (globalThis as unknown as { EdgeRuntime?: { waitUntil: (promise: Promise<unknown>) => void } }).EdgeRuntime;
  if (runtime?.waitUntil) runtime.waitUntil(promise.catch((error) => console.error("Background task failed", errorMessage(error))));
  else void promise.catch((error) => console.error("Background task failed", errorMessage(error)));
}

function reportSentryException(error: unknown, context: SentryContext = {}) {
  const dsn = Deno.env.get("SENTRY_DSN")?.trim();
  if (!dsn || isAbortError(error)) return;
  const environment = Deno.env.get("SENTRY_ENVIRONMENT")?.trim() || Deno.env.get("RAILWAY_ENVIRONMENT")?.trim() || "production";
  scheduleBackground(sendSentryException(error, { ...context, environment }, dsn));
}

function bytesToBase64(bytes: Uint8Array) {
  return encodeBase64(bytes);
}

async function blobToBase64(blob: Blob): Promise<string> {
  const buffer = await blob.arrayBuffer();
  return bytesToBase64(new Uint8Array(buffer));
}

function accumulatedUsage(row: JsonRecord, usage: ProviderUsage, requestId: string, costUsd: number) {
  const existingPayload = row.usage_payload && typeof row.usage_payload === "object" ? row.usage_payload as JsonRecord : {};
  const attempts = Array.isArray(existingPayload.attempts) ? existingPayload.attempts as JsonRecord[] : [];
  return {
    provider_request_id: requestId,
    input_tokens: Number(row.input_tokens || 0) + usage.inputTokens,
    input_text_tokens: Number(row.input_text_tokens || 0) + usage.inputTextTokens,
    input_image_tokens: Number(row.input_image_tokens || 0) + usage.inputImageTokens,
    output_tokens: Number(row.output_tokens || 0) + usage.outputTokens,
    total_tokens: Number(row.total_tokens || 0) + usage.totalTokens,
    actual_cost_usd: Number(row.actual_cost_usd || 0) + costUsd,
    usage_payload: {
      ...existingPayload,
      providerReported: usage.providerReported,
      pricingBasis: usage.providerReported ? "provider_reported_tokens_openai_public_rates" : "provider_usage_not_returned",
      attempts: [...attempts, { requestId, usage: usage.raw, costUsd }],
    },
  };
}

function cleanEmails(value: unknown) {
  return [...new Set((Array.isArray(value) ? value : String(value || "").split(","))
    .map((entry) => String(entry).trim().toLowerCase())
    .filter((entry) => /^\S+@\S+\.\S+$/.test(entry)))];
}

function escapeHtml(value: unknown) {
  const entities: Record<string, string> = {
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;",
  };
  return String(value ?? "").replace(/[&<>"']/g, (character) => entities[character] || character);
}

function localDateParts(timezone: string, date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone || "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(date);
  const value = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return { iso: `${value.year}-${value.month}-${value.day}`, year: Number(value.year), month: Number(value.month), day: Number(value.day) };
}

function localDateTimeParts(timezone: string, date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone || "Asia/Kolkata",
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const value = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return {
    iso: `${value.year}-${value.month}-${value.day}`,
    time: `${value.hour}:${value.minute}`,
    year: Number(value.year), month: Number(value.month), day: Number(value.day),
    hour: Number(value.hour), minute: Number(value.minute),
  };
}

async function sendEmail(args: { recipients: string[]; subject: string; html: string; attachments?: Array<{ filename: string; content: string }>; idempotencyKey?: string }) {
  const apiKey = Deno.env.get("RESEND_API_KEY")?.trim();
  const from = Deno.env.get("RESEND_FROM")?.trim();
  if (!apiKey || !from) throw new Error("Email delivery is not configured. Add RESEND_API_KEY and RESEND_FROM to Supabase Edge Function secrets.");
  if (!args.recipients.length) throw new Error("Add at least one valid report recipient in Administration.");
  const headers: Record<string, string> = { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" };
  if (args.idempotencyKey) headers["Idempotency-Key"] = args.idempotencyKey;
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers,
    body: JSON.stringify({ from, to: args.recipients, subject: args.subject, html: args.html, attachments: args.attachments }),
  });
  const data = await response.json().catch(() => ({})) as JsonRecord;
  if (!response.ok) throw new Error(String(data.message || `Email provider failed (${response.status}).`));
  return String(data.id || "");
}

async function geminiGroundedJson(prompt: string) {
  const model = Deno.env.get("GEMINI_RESEARCH_MODEL")?.trim() || Deno.env.get("GEMINI_ANALYSIS_MODEL")?.trim() || "gemini-3.6-flash";
  const response = await fetch("https://generativelanguage.googleapis.com/v1beta/interactions", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": requiredEnv("GEMINI_API_KEY") },
    body: JSON.stringify({ model, input: prompt, tools: [{ type: "google_search" }] }),
  });
  const data = await response.json().catch(() => ({})) as JsonRecord;
  if (!response.ok) throw new Error(String((data.error as JsonRecord | undefined)?.message || `Gemini research failed (${response.status}).`));
  const steps = Array.isArray(data.steps) ? data.steps as JsonRecord[] : [];
  const outputs = steps.filter((step) => step.type === "model_output").flatMap((step) => Array.isArray(step.content) ? step.content as JsonRecord[] : []);
  const text = outputs.map((content) => String(content.text || "")).filter(Boolean).join("\n").trim();
  if (!text) throw new Error("Gemini research returned no structured response.");
  const citations = outputs.flatMap((content) => Array.isArray(content.annotations) ? content.annotations as JsonRecord[] : [])
    .filter((annotation) => annotation.type === "url_citation")
    .map((annotation) => ({ title: String(annotation.title || "Source"), url: String(annotation.url || "") }))
    .filter((citation) => citation.url);
  return { model, raw: data, json: parseJsonResponse(text), citations };
}

/**
 * `encodeBase64: false` skips the base64 copy of the image bytes. The image
 * providers take the blob directly through multipart form data; only the Gemini
 * vision calls (analysis and QA) need inline base64. Encoding up to sixteen
 * references per pose into 1.33x-sized strings on a memory-constrained Edge
 * isolate is pure waste when this pose is not going to run QA.
 */
async function loadReference(
  reference: ReferenceInput,
  orgId: string,
  options: { encodeBase64?: boolean; retainBlob?: boolean; signal?: AbortSignal; timeoutMs?: number; maxAttempts?: number } = {},
): Promise<LoadedReference> {
  if (options.signal?.aborted) throw abortError(`Loading reference ${reference.filename} aborted.`);
  const limits = { timeoutMs: options.timeoutMs, maxAttempts: options.maxAttempts };
  let blob: Blob | null = null;
  assertCatalogReferenceOwnership(orgId, reference);
  if (reference.storagePath) blob = await downloadCatalogObject(orgId, reference.storagePath, reference.storageBackend, reference.downloadUrl, options.signal, limits);
  if (options.signal?.aborted) throw abortError(`Loading reference ${reference.filename} aborted.`);
  if (!blob && reference.downloadUrl) {
    try {
      blob = await fetchAssetBlobWithRetry(reference.downloadUrl, `Reference ${reference.filename}`, options.signal, limits);
    } catch (error) {
      if (options.signal?.aborted || isAbortError(error)) throw error;
      blob = null;
    }
  }
  if (!blob) throw new Error(`Could not load ${reference.filename} from catalog asset storage.`);
  if (options.signal?.aborted) throw abortError(`Loading reference ${reference.filename} aborted.`);
  const mimeType = reference.mimeType || blob.type || "image/jpeg";
  const base64 = options.encodeBase64 === false ? "" : await blobToBase64(blob);
  const retainedBlob = options.encodeBase64 !== false && options.retainBlob === false ? new Blob([]) : blob;
  blob = null;
  return { ...reference, mimeType, blob: retainedBlob, base64 };
}

/** Fill in the inline base64 a vision call needs, for references loaded without it. */
async function withInlineBase64(references: LoadedReference[]): Promise<LoadedReference[]> {
  return await Promise.all(references.map(async (reference) => (
    reference.base64 ? reference : { ...reference, base64: await blobToBase64(reference.blob) }
  )));
}

function assertRequiredProductReferences(references: ReferenceInput[], garmentFamily = "") {
  const missing = missingRequiredReferenceLabels(references, garmentFamily);
  if (missing.length) throw new Error(`Required product references are missing: ${missing.join(", ")}.`);
}

function assertTrueBackReferenceAvailable(references: ReferenceInput[], garmentFamily = "") {
  const directRear = selectReferences(references, [], "back", garmentFamily, 1);
  if (directRear.length !== 1 || !isDirectBackProductRole(directRear[0].role)) {
    throw new Error("The true back pose requires the current uploaded back product reference. Reanalyse or replace the back image before generation.");
  }
}

function requiredAvailabilityRoles(references: ReferenceInput[], garmentFamily = "") {
  // Analysis can identify a saree even when the UI category began as the broad
  // "ethnic/fusion" choice. Keep the availability check aligned with the
  // Product Truth gate so an unavailable pallu/back image never becomes an
  // optional omission in the real worker path.
  const requiresSareeEvidence = garmentFamily.trim().toLowerCase() === "saree" || isSareeReferenceSet(references);
  return requiresSareeEvidence
    ? new Set([
        "saree_front_drape",
        "front",
        "saree_back_drape",
        "back",
        "saree_pallu_spread",
        "saree_body_detail",
        "fabric_pattern",
      ])
    : new Set(["front", "back"]);
}

async function loadAvailableReferences(
  references: ReferenceInput[],
  orgId: string,
  garmentFamily = "",
  options: { encodeBase64?: boolean; retainBlob?: boolean; signal?: AbortSignal; timeoutMs?: number; maxAttempts?: number } = {},
): Promise<LoadedReference[]> {
  if (options.signal?.aborted) throw abortError("Reference loading aborted.");
  const requiredRoles = requiredAvailabilityRoles(references, garmentFamily);
  // Every reference is an independent storage read plus an optional base64
  // encode. Loading them one at a time made a pose wait for the sum of all
  // downloads; the provider call that follows is the only part that must be
  // serial.
  const settled = await Promise.allSettled(references.map((reference) => loadReference(reference, orgId, options)));
  const abortedResult = settled.find((result) => result.status === "rejected" && (options.signal?.aborted || isAbortError(result.reason)));
  if (abortedResult && abortedResult.status === "rejected") {
    throw isAbortError(abortedResult.reason) ? abortedResult.reason : abortError("Reference loading aborted.");
  }
  const loaded: LoadedReference[] = [];
  settled.forEach((result, index) => {
    const reference = references[index];
    if (result.status === "fulfilled") {
      loaded.push(result.value);
      return;
    }
    if (requiredRoles.has(reference.role)) {
      throw new Error(
        `Could not load required ${reference.role} reference ${reference.filename}: ${errorMessage(result.reason)}`,
      );
    }
    console.warn(
      `Skipping unavailable optional ${reference.role} reference ${reference.filename}: ${errorMessage(result.reason)}`,
    );
  });
  assertRequiredProductReferences(loaded, garmentFamily);
  return loaded;
}

function releaseLoadedReferences(loaded: LoadedReference[]) {
  for (const reference of loaded) {
    reference.base64 = "";
  }
  loaded.length = 0;
}

async function loadVisionReferenceParts(
  references: ReferenceInput[],
  orgId: string,
  garmentFamily: string,
  roleOptions: { useStyleAsModelFace: boolean; hasModelReference: boolean },
  options: { signal?: AbortSignal; timeoutMs?: number; maxAttempts?: number } = {},
): Promise<{ manifest: Array<{ number: number; role: string }>; parts: JsonRecord[]; styleReferencesLoaded: boolean }> {
  const requested = collapseDuplicateUploads(references);
  const loaded = await loadAvailableReferences(
    requested,
    orgId,
    garmentFamily,
    { retainBlob: false, signal: options.signal, timeoutMs: options.timeoutMs, maxAttempts: options.maxAttempts },
  );
  // Optional references that fail to download are dropped: a style profile is cached only when every style image was seen.
  const styleCount = (list: ReadonlyArray<{ role: string }>) => list.filter((reference) => reference.role === "style_reference").length;
  const styleReferencesLoaded = styleCount(loaded) === styleCount(requested);
  const manifest: Array<{ number: number; role: string }> = [];
  const parts: JsonRecord[] = [];
  try {
    loaded.forEach((reference, index) => {
      const label = roleLabel(reference.role, { ...roleOptions, hasApprovedAnchor: false });
      manifest.push({ number: index + 1, role: label });
      parts.push({ text: `IMAGE ${index + 1}: ${label}` }, { inlineData: { mimeType: reference.mimeType, data: reference.base64 } });
    });
  } finally {
    releaseLoadedReferences(loaded);
  }
  return { manifest, parts, styleReferencesLoaded };
}

/**
 * The references a single pose can actually use. `selectReferences` already caps
 * the manifest at MAX_REFERENCES and a true-back frame legitimately uses three
 * images, so downloading and base64-encoding every uploaded asset for every pose
 * was paid latency for bytes the prompt never saw. Required-evidence roles stay
 * in the set so the availability gate still runs against real bytes.
 */
function poseReferenceCandidates(references: ReferenceInput[], poseType: string, garmentFamily: string, preferredRole = "") {
  const required = requiredAvailabilityRoles(references, garmentFamily);
  const selected = new Set<ReferenceInput>(selectReferences(references, [], poseType, garmentFamily, MAX_REFERENCES, preferredRole));
  return references.filter((reference) => selected.has(reference) || required.has(reference.role));
}

function extensionForMimeType(mimeType: string) {
  if (mimeType === "image/png") return "png";
  if (mimeType === "image/webp") return "webp";
  return "jpg";
}

function productHash(args: JsonRecord) {
  // SKU code/name are labels, not visual inputs. Including them busted the
  // 30-day analysis cache whenever a merchandiser typed a SKU after upload.
  return smallHash([args.category, args.productDetails, args.modelDirection, args.sceneDirection].map((value) => String(value || "").trim().replace(/\s+/g, " ")).join("|"));
}

function referenceHash(references: ReferenceInput[]) {
  return smallHash(canonicalReferences(references).map((reference) => `${reference.role}:${reference.hash}`).join("|"));
}

function extractGeminiText(data: JsonRecord) {
  const candidates = Array.isArray(data.candidates) ? data.candidates : [];
  const candidate = candidates[0] as JsonRecord | undefined;
  const content = candidate?.content as JsonRecord | undefined;
  const parts = Array.isArray(content?.parts) ? content.parts : [];
  return parts.map((part) => typeof (part as JsonRecord)?.text === "string" ? String((part as JsonRecord).text) : "").filter(Boolean).join("\n").trim();
}

// Diagnoses *why* Gemini returned no usable text - a blocked prompt (promptFeedback.blockReason)
// or a candidate that stopped for a non-STOP reason (finishReason: SAFETY/RECITATION/MAX_TOKENS/
// OTHER) both look identical ("no text") to extractGeminiText, but need very different handling
// and very different error messages for anyone debugging a failed job.
function geminiBlockReason(data: JsonRecord) {
  const promptFeedback = data.promptFeedback as JsonRecord | undefined;
  const blockReason = String(promptFeedback?.blockReason || "");
  const candidates = Array.isArray(data.candidates) ? data.candidates : [];
  const finishReason = String((candidates[0] as JsonRecord | undefined)?.finishReason || "");
  return [blockReason, finishReason && finishReason !== "STOP" ? finishReason : ""].filter(Boolean).join("/");
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Sent with every Gemini analysis/QA call. Default Gemini safety thresholds are tuned for
// general-purpose consumer traffic and routinely flag ordinary, fully-clothed fashion-catalog
// photography of real people as a false positive - this is the actual, frequent cause behind
// "Gemini returned no structured response" failures burning through a whole generation job.
// This is an authorized internal tool analyzing licensed product photography for an e-commerce
// catalog, not open-ended public content, so relaxing (not disabling) these thresholds to only
// block genuinely high-probability harmful content is the correct fix, not a policy workaround.
const GEMINI_SAFETY_SETTINGS = [
  { category: "HARM_CATEGORY_HARASSMENT", threshold: "BLOCK_ONLY_HIGH" },
  { category: "HARM_CATEGORY_HATE_SPEECH", threshold: "BLOCK_ONLY_HIGH" },
  { category: "HARM_CATEGORY_SEXUALLY_EXPLICIT", threshold: "BLOCK_ONLY_HIGH" },
  { category: "HARM_CATEGORY_DANGEROUS_CONTENT", threshold: "BLOCK_ONLY_HIGH" },
];

function unavailableVisionFailure(provider: AiProvider, message: string): VisionProviderFailure {
  return {
    provider,
    code: "provider_unavailable",
    status: null,
    retryable: false,
    fallbackEligible: true,
    message,
  };
}

function visionProviderError(
  route: NormalizedAiModelRoute,
  input: { status?: number; message?: string; code?: string },
) {
  return new VisionProviderError({
    provider: route.provider,
    model: route.model,
    thinkingLevel: route.thinkingLevel,
    failure: classifyVisionProviderFailure(route.provider, input),
  });
}

// A provider call is deliberately a single attempt. `visionJson` below owns retries
// and fallbacks so a monthly spend cap never becomes three identical Gemini calls,
// and so Studio and Catalog take exactly the same route when a provider is unavailable.
function visionGatewayBudgetMs(purpose?: string) {
  const configured = Number(Deno.env.get("VISION_GATEWAY_BUDGET_MS") || "");
  if (purpose === "product_truth") return productTruthGatewayBudgetMs(configured);
  if (Number.isFinite(configured) && configured >= 40_000) return Math.round(configured);
  return VISION_GATEWAY_BUDGET_MS;
}

async function geminiJson(
  policy: GeminiPolicy,
  parts: JsonRecord[],
  timeoutMs = VISION_PROVIDER_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<{ raw: JsonRecord; text: string; json: JsonRecord; policy: GeminiPolicy }> {
  const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(policy.model)}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": requiredEnv("GEMINI_API_KEY") },
    signal: combineTimeoutAndSignal(timeoutMs, signal),
    body: JSON.stringify({
      contents: [{ role: "user", parts }],
      generationConfig: {
        responseMimeType: "application/json",
        maxOutputTokens: 16384,
        thinkingConfig: geminiThinkingConfig(policy.model, policy.thinkingLevel),
      },
      safetySettings: GEMINI_SAFETY_SETTINGS,
    }),
  });
  const data = await response.json().catch(() => ({})) as JsonRecord;
  const text = response.ok ? extractGeminiText(data) : "";
  const route = assertAllowedAiModelRoute({ provider: "gemini", model: policy.model, thinkingLevel: policy.thinkingLevel }, policy.purpose === "shoot_planning" ? "product_truth" : policy.purpose, { strictJson: true });
  if (!response.ok) {
    const providerError = data.error as JsonRecord | undefined;
    throw visionProviderError(route, {
      status: response.status,
      message: String(providerError?.message || `Gemini failed (${response.status}).`),
      code: String(providerError?.status || providerError?.code || ""),
    });
  }
  if (!text) {
    const reason = geminiBlockReason(data);
    throw visionProviderError(route, {
      status: 422,
      message: `Gemini returned no structured response${reason ? ` (${reason})` : ""}.`,
      code: reason,
    });
  }
  return { raw: data, text, json: parseJsonResponse(text), policy };
}

function responseContentFromParts(parts: JsonRecord[]) {
  const content: JsonRecord[] = [];
  for (const part of parts) {
    if (typeof part.text === "string" && part.text.trim()) {
      content.push({ type: "input_text", text: part.text });
      continue;
    }
    const inline = part.inlineData && typeof part.inlineData === "object" ? part.inlineData as JsonRecord : null;
    const mimeType = String(inline?.mimeType || "").trim();
    const data = String(inline?.data || "").trim();
    if (mimeType && data) content.push({ type: "input_image", image_url: `data:${mimeType};base64,${data}` });
  }
  return content;
}

function chatContentFromParts(parts: JsonRecord[]): string | JsonRecord[] {
  const content = responseContentFromParts(parts);
  const hasImages = content.some((part) => part.type === "input_image");
  if (!hasImages) {
    return content.map((part) => String(part.text || "")).join("\n\n");
  }
  return content.map((part) => part.type === "input_image"
    ? { type: "image_url", image_url: { url: part.image_url } }
    : { type: "text", text: part.text });
}

function extractResponseApiText(data: JsonRecord) {
  const direct = String(data.output_text || "").trim();
  if (direct) return direct;
  const output = Array.isArray(data.output) ? data.output as JsonRecord[] : [];
  const textFromOutput = output.flatMap((item) => {
    if (typeof item.text === "string" && item.text.trim()) return [item.text.trim()];
    if (typeof item.output_text === "string" && item.output_text.trim()) return [item.output_text.trim()];
    if (typeof item.content === "string" && item.content.trim()) return [item.content.trim()];
    if (Array.isArray(item.content)) {
      return (item.content as JsonRecord[])
        .map((c) => String(c.text || c.output_text || (typeof c === "string" ? c : "")).trim())
        .filter(Boolean);
    }
    const message = item.message as JsonRecord | undefined;
    if (message && typeof message.content === "string" && message.content.trim()) return [message.content.trim()];
    return [];
  }).join("\n").trim();
  if (textFromOutput) return textFromOutput;

  const choicesText = extractChatCompletionText(data);
  if (choicesText) return choicesText;
  return "";
}

function extractChatCompletionText(data: JsonRecord) {
  const choices = Array.isArray(data.choices) ? data.choices as JsonRecord[] : [];
  const message = choices[0]?.message as JsonRecord | undefined;
  return String(message?.content || "").trim();
}

function assertVisionProviderConfigured(route: NormalizedAiModelRoute) {
  const secretName = providerSecretName(route.provider);
  if (Deno.env.get(secretName)?.trim()) return;
  throw new VisionProviderError({
    provider: route.provider,
    model: route.model,
    thinkingLevel: route.thinkingLevel,
    failure: unavailableVisionFailure(
      route.provider,
      `${route.provider === "qwen" ? "Qwen" : route.provider === "zai" ? "Z.ai GLM" : route.provider === "meta" ? "Meta Muse Spark" : route.provider === "openai" ? "OpenAI" : "Gemini"} is selected for vision work but ${secretName} is not configured in Supabase Edge Function secrets.`,
    ),
  });
}

function openaiReasoningEffort(level: AiThinkingLevel) {
  if (level === "none") return "";
  return level === "max" ? "xhigh" : level;
}

async function openAiResponsesVisionJson(
  route: NormalizedAiModelRoute,
  parts: JsonRecord[],
  timeoutMs = VISION_PROVIDER_TIMEOUT_MS,
  signal?: AbortSignal,
) {
  assertVisionProviderConfigured(route);
  const effort = openaiReasoningEffort(route.thinkingLevel);
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    signal: combineTimeoutAndSignal(timeoutMs, signal),
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${requiredEnv("OPENAI_API_KEY")}`,
    },
    body: JSON.stringify({
      model: route.model,
      input: [{ role: "user", content: responseContentFromParts(parts) }],
      ...(effort ? { reasoning: { effort } } : {}),
      text: { format: { type: "json_object" } },
    }),
  });
  const data = await response.json().catch(() => ({})) as JsonRecord;
  if (!response.ok) {
    const providerError = data.error as JsonRecord | undefined;
    throw visionProviderError(route, {
      status: response.status,
      message: String(providerError?.message || data.message || `OpenAI vision request failed (${response.status}).`),
      code: String(providerError?.code || providerError?.type || ""),
    });
  }
  const text = extractResponseApiText(data);
  if (!text) throw visionProviderError(route, { message: "openai returned no structured visual response." });
  return { raw: data, text, json: parseJsonResponse(text) };
}

async function openAiCompatibleVisionJson(
  route: NormalizedAiModelRoute,
  parts: JsonRecord[],
  provider: "openai" | "meta",
  timeoutMs = VISION_PROVIDER_TIMEOUT_MS,
  signal?: AbortSignal,
) {
  assertVisionProviderConfigured(route);
  const endpoint = provider === "openai" ? "https://api.openai.com/v1/chat/completions" : "https://api.meta.ai/v1/chat/completions";
  const response = await fetch(endpoint, {
    method: "POST",
    signal: combineTimeoutAndSignal(timeoutMs, signal),
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${requiredEnv(providerSecretName(provider))}`,
    },
    body: JSON.stringify({
      model: route.model,
      messages: [{ role: "user", content: chatContentFromParts(parts) }],
      response_format: { type: "json_object" },
      ...(provider === "openai"
        ? {
            max_completion_tokens: 16384,
            ...(route.thinkingLevel !== "none" ? { reasoning_effort: openaiReasoningEffort(route.thinkingLevel) } : {}),
          }
        : {
            max_tokens: 16384,
            reasoning_effort: route.thinkingLevel === "none" ? "minimal" : route.thinkingLevel,
          }),
    }),
  });
  const data = await response.json().catch(() => ({})) as JsonRecord;
  if (!response.ok) {
    const providerError = data.error as JsonRecord | undefined;
    throw visionProviderError(route, {
      status: response.status,
      message: String(providerError?.message || data.message || `${provider} vision request failed (${response.status}).`),
      code: String(providerError?.code || providerError?.type || ""),
    });
  }
  const text = extractChatCompletionText(data);
  if (!text) throw visionProviderError(route, { message: `${provider} returned no structured visual response.` });
  return { raw: data, text, json: parseJsonResponse(text) };
}

function visionPartsHaveImages(parts: JsonRecord[]) {
  return parts.some((part) => {
    const inline = part.inlineData && typeof part.inlineData === "object" ? part.inlineData as JsonRecord : null;
    return Boolean(String(inline?.data || "").trim());
  });
}

async function openAiVisionJson(
  route: NormalizedAiModelRoute,
  parts: JsonRecord[],
  timeoutMs = VISION_PROVIDER_TIMEOUT_MS,
  signal?: AbortSignal,
) {
  const startedAt = Date.now();
  const [first] = visionProtocolOrder("openai", visionPartsHaveImages(parts));
  const primaryBudget = dualProtocolPrimaryTimeoutMs(timeoutMs);
  try {
    return first === "responses"
      ? await openAiResponsesVisionJson(route, parts, primaryBudget, signal)
      : await openAiCompatibleVisionJson(route, parts, "openai", primaryBudget, signal);
  } catch (error) {
    if (signal?.aborted || isAbortError(error)) throw error;
    const classified = asVisionProviderError(error, route);
    if (classified.failure.code === "provider_authentication_failed") {
      throw classified;
    }
    const remainingMs = timeoutMs - (Date.now() - startedAt);
    if (remainingMs < VISION_HOP_MIN_MS) {
      throw classified;
    }
    try {
      return first === "responses"
        ? await openAiCompatibleVisionJson(route, parts, "openai", remainingMs, signal)
        : await openAiResponsesVisionJson(route, parts, remainingMs, signal);
    } catch (alternateError) {
      // A 404 / 400 from the first protocol means this model only serves the
      // other one. Report the protocol that actually accepted the model.
      const firstRejectedModel = (classified.failure.code === "provider_unavailable" && classified.failure.status === 404) ||
        classified.failure.code === "provider_invalid_request";
      throw firstRejectedModel ? asVisionProviderError(alternateError, route) : classified;
    }
  }
}

function metaModelSibling(model: string): string | null {
  if (model === "muse-spark-1.2-contributor") return "muse-spark-1.3-contributor";
  if (model === "muse-spark-1.3-contributor") return "muse-spark-1.2-contributor";
  if (model === "muse-spark-1.3") return "muse-spark-1.2";
  if (model === "muse-spark-1.2") return "muse-spark-1.3";
  return null;
}

async function metaResponsesVisionJson(
  route: NormalizedAiModelRoute,
  parts: JsonRecord[],
  timeoutMs = VISION_PROVIDER_TIMEOUT_MS,
  signal?: AbortSignal,
) {
  assertVisionProviderConfigured(route);
  const effort = route.thinkingLevel === "none" ? "minimal" : route.thinkingLevel;
  const content = responseContentFromParts(parts);
  const input = [{ role: "user", content }];
  const sibling = metaModelSibling(route.model);
  const rawCandidates = sibling ? [route.model, sibling] : [route.model];
  const now = Date.now();
  const activeCandidates = rawCandidates.filter((candidate) => (metaRateLimitCooldownUntil.get(candidate) || 0) <= now);
  if (!activeCandidates.length) {
    throw visionProviderError(route, {
      status: 429,
      message: "Meta Muse Spark per-minute token limit active; failing over to configured fallback.",
      code: "rate_limit_exceeded",
    });
  }
  const modelCandidates = activeCandidates.length === 2 &&
      (metaInFlightByModel.get(activeCandidates[0]) || 0) >= 2 &&
      (metaInFlightByModel.get(activeCandidates[1]) || 0) < (metaInFlightByModel.get(activeCandidates[0]) || 0)
    ? [activeCandidates[1], activeCandidates[0]]
    : activeCandidates;

  let lastError: unknown;
  const startedAt = Date.now();

  for (const modelCandidate of modelCandidates) {
    for (let transientAttempt = 0; transientAttempt < 2; transientAttempt += 1) {
      if (signal?.aborted) throw abortError();
      const elapsed = Date.now() - startedAt;
      const remainingMs = timeoutMs - elapsed;
      if (remainingMs < 2_000) {
        throw lastError || visionHopTimeoutError("Meta Responses API timed out.");
      }
      const attemptEffort = (effort === "medium" || effort === "high") && remainingMs < 60_000
        ? "low"
        : effort;
      let response: Response;
      metaInFlightByModel.set(modelCandidate, (metaInFlightByModel.get(modelCandidate) || 0) + 1);
      try {
        try {
          response = await fetch("https://api.meta.ai/v1/responses", {
            method: "POST",
            signal: combineTimeoutAndSignal(remainingMs, signal),
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${requiredEnv("META_MODEL_API_KEY")}`,
            },
            body: JSON.stringify({
              model: modelCandidate,
              input,
              reasoning: { effort: attemptEffort },
              max_output_tokens: 16384,
            }),
          });
        } catch (fetchErr) {
          if (signal?.aborted || isAbortError(fetchErr)) throw fetchErr;
          lastError = fetchErr;
          const postElapsed = Date.now() - startedAt;
          const postRemainingMs = timeoutMs - postElapsed;
          const fastNetworkError =
            postElapsed < 10_000 &&
            postRemainingMs >= 30_000 &&
            (fetchErr as { name?: string })?.name !== "TimeoutError";
          console.error(
            `[metaResponsesVisionJson] model=${modelCandidate} fetch_error elapsedMs=${postElapsed} msg=${errorMessage(fetchErr).slice(0, 200)}`,
          );
          if (fastNetworkError && transientAttempt === 0) {
            await sleep(750);
            continue;
          }
          if (fastNetworkError && modelCandidate === modelCandidates[0] && modelCandidates.length > 1) {
            break;
          }
          throw fetchErr;
        }

        const rawBodyText = await response.text().catch(() => "");
        let data: JsonRecord = {};
        if (rawBodyText.trimStart().startsWith("data:")) {
          try {
            data = parseMetaResponseSse(rawBodyText) as JsonRecord;
          } catch (parseError) {
            throw visionProviderError({ ...route, model: modelCandidate }, {
              message: errorMessage(parseError),
            });
          }
        } else if (rawBodyText) {
          try {
            data = JSON.parse(rawBodyText) as JsonRecord;
          } catch {
            data = {};
          }
        }
        if (!response.ok) {
          const postElapsed = Date.now() - startedAt;
          const postRemainingMs = timeoutMs - postElapsed;
          const providerError = data.error as JsonRecord | undefined;
          const rawErrText = String(providerError?.message || data.message || data.detail || rawBodyText.slice(0, 240) || "");
          const rawErrCode = String(providerError?.code || providerError?.type || "");
          console.error(
            `[metaResponsesVisionJson] model=${modelCandidate} status=${response.status} code=${rawErrCode || "none"} elapsedMs=${postElapsed} msg=${rawErrText.slice(0, 200)}`,
          );
          lastError = visionProviderError({ ...route, model: modelCandidate }, {
            status: response.status,
            message: rawErrText || `Meta Muse Spark vision request failed (${response.status}).`,
            code: rawErrCode,
          });
          const isRateLimited = response.status === 429 ||
            (lastError instanceof VisionProviderError && lastError.failure.code === "provider_rate_limited");
          if (isRateLimited) {
            metaRateLimitCooldownUntil.set(modelCandidate, Date.now() + META_RATE_LIMIT_COOLDOWN_MS);
          }
          const isTransient = isRateLimited || response.status >= 500;
          const canSwitchToSibling = isTransient && postRemainingMs >= 30_000;
          const canRetrySameModel = !isRateLimited && response.status >= 500 && postElapsed < 10_000 && postRemainingMs >= 30_000;
          if (canRetrySameModel && transientAttempt === 0) {
            await sleep(750);
            continue;
          }
          const isModelUnavailable =
            (lastError instanceof VisionProviderError && lastError.failure.code === "provider_unavailable" && response.status < 500) ||
            response.status === 404 ||
            /not found|not available|does not exist|model_not_found|unsupported\s+model|model\s+(?:is\s+)?unsupported/i.test(`${rawErrCode} ${rawErrText}`);
          // If 404/unavailable, 429 per-minute token rate-limited, or 5xx transient exhausted, try sibling model before falling back to OpenAI.
          if ((isModelUnavailable || canSwitchToSibling) && modelCandidate === modelCandidates[0] && modelCandidates.length > 1) {
            break;
          }
          throw lastError;
        }
        const text = extractResponseApiText(data);
        if (!text) throw visionProviderError({ ...route, model: modelCandidate }, { message: "meta returned no structured visual response." });
        metaRateLimitCooldownUntil.delete(modelCandidate);
        return { raw: data, text, json: parseJsonResponse(text), actualModel: modelCandidate };
      } finally {
        const nextCount = Math.max(0, (metaInFlightByModel.get(modelCandidate) || 1) - 1);
        if (nextCount === 0) metaInFlightByModel.delete(modelCandidate);
        else metaInFlightByModel.set(modelCandidate, nextCount);
      }
    }
  }
  throw lastError;
}

async function metaVisionJson(
  route: NormalizedAiModelRoute,
  parts: JsonRecord[],
  timeoutMs = VISION_PROVIDER_TIMEOUT_MS,
  signal?: AbortSignal,
) {
  // Responses API (https://api.meta.ai/v1/responses) is the multimodal endpoint.
  // It gets the whole hop. Chat Completions runs only when Responses returns an
  // error, no image parts are present (text probes only), and at least VISION_HOP_MIN_MS is left.
  const startedAt = Date.now();
  const responsesBudgetMs = dualProtocolPrimaryTimeoutMs(timeoutMs);
  try {
    return await metaResponsesVisionJson(route, parts, responsesBudgetMs, signal);
  } catch (error) {
    if (signal?.aborted || isAbortError(error)) throw error;
    const classified = asVisionProviderError(error, route);
    if (classified.failure.code === "provider_authentication_failed" || visionPartsHaveImages(parts)) {
      throw classified;
    }
    const elapsed = Date.now() - startedAt;
    const remainingMs = timeoutMs - elapsed;
    if (remainingMs < VISION_HOP_MIN_MS) {
      throw classified;
    }
    try {
      return await openAiCompatibleVisionJson(route, parts, "meta", remainingMs, signal);
    } catch (chatError) {
      const chatClassified = asVisionProviderError(chatError, route);
      throw chatClassified.failure.status === 404 ? classified : chatClassified;
    }
  }
}

function zaiModelSibling(model: string): string | null {
  if (model === "glm-5.3-flash") return "glm-5.3-flashx";
  if (model === "glm-5.3-flashx") return "glm-5.3-flash";
  return null;
}

function zaiReasoningEffort(level: AiThinkingLevel): "low" | "high" | "max" {
  if (level === "none" || level === "minimal" || level === "low") return "low";
  if (level === "xhigh" || level === "max") return "max";
  // glm-5.3-flash supports low | high | max (defaults to max if omitted or unknown).
  // Map medium -> high ("Enhanced Reasoning") so latency stays responsive.
  return "high";
}

async function zaiVisionJson(
  route: NormalizedAiModelRoute,
  parts: JsonRecord[],
  timeoutMs = VISION_PROVIDER_TIMEOUT_MS,
  signal?: AbortSignal,
) {
  assertVisionProviderConfigured(route);
  const content = chatContentFromParts(parts);
  const sibling = zaiModelSibling(route.model);
  const rawCandidates = sibling ? [route.model, sibling] : [route.model];
  const now = Date.now();
  const activeCandidates = rawCandidates.filter((candidate) => (zaiRateLimitCooldownUntil.get(candidate) || 0) <= now);
  if (!activeCandidates.length) {
    throw visionProviderError(route, {
      status: 429,
      message: "Z.ai GLM 5.3 Flash rate limit cooldown active; failing over to configured fallback.",
      code: "rate_limit_exceeded",
    });
  }
  // glm-5.3-flash supports 50 concurrent requests, glm-5.3-flashx supports 20.
  const modelCandidates = activeCandidates.length === 2 &&
      (zaiInFlightByModel.get(activeCandidates[0]) || 0) >= 40 &&
      (zaiInFlightByModel.get(activeCandidates[1]) || 0) < 15
    ? [activeCandidates[1], activeCandidates[0]]
    : activeCandidates;

  let lastError: unknown;
  const startedAt = Date.now();

  for (const modelCandidate of modelCandidates) {
    for (let transientAttempt = 0; transientAttempt < 2; transientAttempt += 1) {
      if (signal?.aborted) throw abortError();
      const elapsed = Date.now() - startedAt;
      const remainingMs = timeoutMs - elapsed;
      if (remainingMs < 2_000) {
        throw lastError || visionHopTimeoutError("Z.ai Chat Completions API timed out.");
      }
      const attemptLevel = (route.thinkingLevel === "medium" || route.thinkingLevel === "high" || route.thinkingLevel === "max") && remainingMs < 60_000
        ? "low"
        : route.thinkingLevel;
      const reasoningEffort = zaiReasoningEffort(attemptLevel);
      let response: Response;
      zaiInFlightByModel.set(modelCandidate, (zaiInFlightByModel.get(modelCandidate) || 0) + 1);
      try {
        try {
          response = await fetch("https://api.z.ai/api/paas/v4/chat/completions", {
            method: "POST",
            signal: combineTimeoutAndSignal(remainingMs, signal),
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${requiredEnv("ZAI_API_KEY")}`,
            },
            body: JSON.stringify({
              model: modelCandidate,
              messages: [{ role: "user", content }],
              response_format: { type: "json_object" },
              // glm-5.3-flash / glm-5.3-flashx are forced-thinking multimodal VLMs
              thinking: { type: "enabled" },
              reasoning_effort: reasoningEffort,
              temperature: 1,
              top_p: 0.95,
              max_tokens: 16384,
            }),
          });
        } catch (fetchErr) {
          if (signal?.aborted || isAbortError(fetchErr)) throw fetchErr;
          lastError = fetchErr;
          const postElapsed = Date.now() - startedAt;
          const postRemainingMs = timeoutMs - postElapsed;
          const fastNetworkError =
            postElapsed < 10_000 &&
            postRemainingMs >= 25_000 &&
            (fetchErr as { name?: string })?.name !== "TimeoutError";
          console.error(
            `[zaiVisionJson] model=${modelCandidate} fetch_error elapsedMs=${postElapsed} msg=${errorMessage(fetchErr).slice(0, 200)}`,
          );
          if (fastNetworkError && transientAttempt === 0) {
            await sleep(500);
            continue;
          }
          if (fastNetworkError && modelCandidate === modelCandidates[0] && modelCandidates.length > 1) {
            break;
          }
          throw fetchErr;
        }

        const data = await response.json().catch(() => ({})) as JsonRecord;
        if (!response.ok) {
          const postElapsed = Date.now() - startedAt;
          const postRemainingMs = timeoutMs - postElapsed;
          const providerError = data.error as JsonRecord | undefined;
          const rawErrText = String(providerError?.message || data.message || `Z.ai vision request failed (${response.status}).`);
          const rawErrCode = String(providerError?.code || providerError?.type || "");
          console.error(
            `[zaiVisionJson] model=${modelCandidate} status=${response.status} code=${rawErrCode || "none"} elapsedMs=${postElapsed} msg=${rawErrText.slice(0, 200)}`,
          );
          lastError = visionProviderError({ ...route, model: modelCandidate }, {
            status: response.status,
            message: rawErrText,
            code: rawErrCode,
          });
          const isRateLimited = response.status === 429 ||
            (lastError instanceof VisionProviderError && lastError.failure.code === "provider_rate_limited");
          if (isRateLimited) {
            zaiRateLimitCooldownUntil.set(modelCandidate, Date.now() + ZAI_RATE_LIMIT_COOLDOWN_MS);
          }
          const isTransient = isRateLimited || response.status >= 500;
          const canSwitchToSibling = isTransient && postRemainingMs >= 25_000;
          const canRetrySameModel = !isRateLimited && response.status >= 500 && postElapsed < 10_000 && postRemainingMs >= 25_000;
          if (canRetrySameModel && transientAttempt === 0) {
            await sleep(500);
            continue;
          }
          const isModelUnavailable =
            (lastError instanceof VisionProviderError && lastError.failure.code === "provider_unavailable" && response.status < 500) ||
            response.status === 404 ||
            /not found|not available|does not exist|model_not_found|unsupported\s+model|model\s+(?:is\s+)?unsupported/i.test(`${rawErrCode} ${rawErrText}`);
          if ((isModelUnavailable || canSwitchToSibling) && modelCandidate === modelCandidates[0] && modelCandidates.length > 1) {
            break;
          }
          throw lastError;
        }
        const text = extractChatCompletionText(data);
        if (!text) throw visionProviderError({ ...route, model: modelCandidate }, { status: 422, message: "Z.ai returned no structured visual response." });
        zaiRateLimitCooldownUntil.delete(modelCandidate);
        return { raw: data, text, json: parseJsonResponse(text), actualModel: modelCandidate };
      } finally {
        const nextCount = Math.max(0, (zaiInFlightByModel.get(modelCandidate) || 1) - 1);
        if (nextCount === 0) zaiInFlightByModel.delete(modelCandidate);
        else zaiInFlightByModel.set(modelCandidate, nextCount);
      }
    }
  }
  throw lastError;
}

async function qwenVisionJson(
  route: NormalizedAiModelRoute,
  parts: JsonRecord[],
  timeoutMs = VISION_PROVIDER_TIMEOUT_MS,
  signal?: AbortSignal,
) {
  assertVisionProviderConfigured(route);
  const response = await fetch("https://dashscope-intl.aliyuncs.com/compatible-mode/v1/chat/completions", {
    method: "POST",
    signal: combineTimeoutAndSignal(timeoutMs, signal),
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${requiredEnv("QWEN_API_KEY")}`,
    },
    body: JSON.stringify({
      model: route.model,
      messages: [{ role: "user", content: chatContentFromParts(parts) }],
      response_format: { type: "json_object" },
      // Qwen documents that thinking must be disabled for reliable structured
      // multimodal JSON. The policy layer rejects any other value before this.
      enable_thinking: false,
    }),
  });
  const data = await response.json().catch(() => ({})) as JsonRecord;
  if (!response.ok) {
    const providerError = data.error as JsonRecord | undefined;
    throw visionProviderError(route, {
      status: response.status,
      message: String(providerError?.message || data.message || `Qwen vision request failed (${response.status}).`),
      code: String(providerError?.code || providerError?.type || ""),
    });
  }
  const text = extractChatCompletionText(data);
  if (!text) throw visionProviderError(route, { status: 422, message: "Qwen returned no structured visual response." });
  return { raw: data, text, json: parseJsonResponse(text) };
}

async function invokeVisionRoute(
  policy: VisionPolicy,
  route: NormalizedAiModelRoute,
  parts: JsonRecord[],
  timeoutMs = policy.purpose === "product_truth" ? PRODUCT_TRUTH_TIMEOUT_MS : VISION_PROVIDER_TIMEOUT_MS,
  signal?: AbortSignal,
) {
  const effectiveRoute = policy.purpose === "product_truth"
    ? clampProductTruthHopThinking(route, timeoutMs)
    : route;

  if (effectiveRoute.provider === "gemini") {
    const gemini = await geminiJson({
      purpose: policy.purpose,
      model: effectiveRoute.model,
      thinkingLevel: effectiveRoute.thinkingLevel as "medium" | "high" | "low",
    }, parts, timeoutMs, signal);
    return { raw: gemini.raw, text: gemini.text, json: gemini.json };
  }
  if (effectiveRoute.provider === "openai") {
    return openAiVisionJson(effectiveRoute, parts, timeoutMs, signal);
  }
  if (effectiveRoute.provider === "meta") {
    return metaVisionJson(effectiveRoute, parts, timeoutMs, signal);
  }
  if (effectiveRoute.provider === "zai") {
    return zaiVisionJson(effectiveRoute, parts, timeoutMs, signal);
  }
  if (signal) return qwenVisionJson(effectiveRoute, parts, timeoutMs, signal);
  return qwenVisionJson(effectiveRoute, parts, timeoutMs);
}

function asVisionProviderError(error: unknown, route: NormalizedAiModelRoute) {
  if (error instanceof VisionProviderError) return error;
  const details = error && typeof error === "object" ? error as { name?: unknown; status?: unknown } : {};
  return new VisionProviderError({
    provider: route.provider,
    model: route.model,
    thinkingLevel: route.thinkingLevel,
    failure: classifyVisionProviderFailure(route.provider, {
      message: errorMessage(error),
      name: String(details.name || ""),
      status: details.status,
    }),
  });
}

async function visionJson(
  policy: VisionPolicy,
  parts: JsonRecord[],
  options?: {
    onAttempt?: (attempt: VisionHopAttempt) => Promise<void>;
    signal?: AbortSignal;
    gatewayBudgetMs?: number;
    prepElapsedMs?: number;
    /**
     * A detached Studio analysis flight: its budget is measured against the flight,
     * not the client wait, and its primary hop leaves the fallback a full window.
     */
    detachedFlight?: boolean;
  },
): Promise<VisionResult> {
  const requested = policy.purpose === "product_truth"
    ? productTruthRouteChain({
      provider: policy.provider,
      model: policy.model,
      thinkingLevel: policy.thinkingLevel,
    }, policy.fallbacks && policy.fallbacks.length > 0 ? policy.fallbacks : policy.fallback)
    : [
      { provider: policy.provider, model: policy.model, thinkingLevel: policy.thinkingLevel },
      ...(policy.fallbacks && policy.fallbacks.length > 0
        ? policy.fallbacks
        : policy.fallback
        ? [policy.fallback]
        : []),
    ];
  // Every configured route is attempted in order. A route whose API key is
  // missing fails at once with a message naming the secret, and the chain moves
  // on; it is not dropped silently, so an administrator can see why a
  // configured fallback never answered.
  try {
    const configuredBudget = options?.detachedFlight
      ? STUDIO_ANALYSIS_FLIGHT_BUDGET_MS
      : visionGatewayBudgetMs(policy.purpose);
    const requestedBudget = options?.gatewayBudgetMs;
    const gatewayBudgetMs = Number.isFinite(requestedBudget)
      ? Math.max(0, Math.min(configuredBudget, Math.round(requestedBudget as number)))
      : configuredBudget;
    const chained = await runVisionProviderChain({
      routes: requested,
      purpose: policy.purpose,
      gatewayBudgetMs,
      prepElapsedMs: options?.prepElapsedMs,
      primaryWindowMs: options?.detachedFlight ? PRODUCT_TRUTH_PRIMARY_WINDOW_MS : undefined,
      signal: options?.signal,
      invoke: async (route, timeoutMs) => {
        if (options?.signal?.aborted) throw abortError();
        // Product truth runs each configured hop once: a same-route retry
        // would spend the configured fallback's share of Studio's 180s wait.
        if (policy.purpose === "product_truth") {
          return await invokeVisionRoute(policy, route, parts, timeoutMs, options?.signal);
        }
        const hopStarted = Date.now();
        for (let attempt = 1; attempt <= 2; attempt += 1) {
          if (options?.signal?.aborted) throw abortError();
          const remainingMs = Math.max(0, timeoutMs - (Date.now() - hopStarted));
          if (remainingMs < VISION_HOP_MIN_MS) {
            throw Object.assign(new Error("The selected vision provider timed out."), {
              name: "TimeoutError",
            });
          }
          try {
            return await invokeVisionRoute(policy, route, parts, remainingMs, options?.signal);
          } catch (error) {
            if (options?.signal?.aborted || isAbortError(error)) throw error;
            const providerError = asVisionProviderError(error, route);
            if (
              route.provider !== "meta" &&
              route.provider !== "zai" &&
              providerError.failure.retryable &&
              attempt < 2 &&
              shouldRetrySameVisionRoute(providerError.failure)
            ) {
              await sleep(500 * attempt);
              continue;
            }
            throw providerError;
          }
        }
        throw new Error("No approved vision provider route is available.");
      },
      classify: (route, error) => asVisionProviderError(error, route).failure,
      onAttempt: options?.onAttempt,
    });
    const resolvedRoute = (chained.value as { actualModel?: string })?.actualModel
      ? { ...chained.route, model: (chained.value as { actualModel?: string }).actualModel! }
      : chained.route;
    const attempts = resolvedRoute.model !== chained.route.model
      ? chained.attempts.map((attempt) =>
        attempt.outcome === "completed" &&
          attempt.provider === chained.route.provider &&
          attempt.model === chained.route.model
          ? { ...attempt, model: resolvedRoute.model }
          : attempt
      )
      : chained.attempts;
    return {
      ...chained.value,
      policy: { ...policy, ...resolvedRoute },
      attempts,
    };
  } catch (error) {
    if (options?.signal?.aborted || isAbortError(error)) {
      throw error;
    }
    const chainError = error && typeof error === "object"
      ? error as {
        failure?: VisionProviderFailure;
        attempts?: VisionAttempt[];
        route?: NormalizedAiModelRoute;
        message?: string;
      }
      : {};
    const route = chainError.route || {
      provider: policy.provider,
      model: policy.model,
      thinkingLevel: policy.thinkingLevel,
    };
    const providerError = error instanceof VisionProviderError
      ? error
      : new VisionProviderError({
        provider: route.provider,
        model: route.model,
        thinkingLevel: route.thinkingLevel,
        failure: chainError.failure || classifyVisionProviderFailure(route.provider, {
          message: errorMessage(error),
        }),
        attempts: chainError.attempts || [],
      });
    providerError.attempts = chainError.attempts || providerError.attempts || [];
    throw providerError;
  }
}

function explicitBottomCutHint(bottomWearValue: unknown, productDetails: unknown, skuName: unknown): string {
  const mode = String(bottomWearValue || "").trim().toLowerCase();
  if (mode === "top_only") return "none";
  const detected = classifyBottomCut(`${String(productDetails || "")} ${mode}`, {
    skuName: String(skuName || ""),
    productDetails: String(productDetails || ""),
  });
  return detected !== "other" && detected !== "none" ? detected : "";
}

const ANALYSIS_REFERENCE_DOWNLOAD_MS = 20_000;
const ANALYSIS_REFERENCE_DOWNLOAD_ATTEMPTS = 2;
const ANALYSIS_PREP_QUERY_MS = 8_000;
const studioAnalysisFlights = createAnalysisFlights<JsonRecord>();

function withDeadline<T>(work: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
  });
  const settled = work.catch(() => fallback);
  return Promise.race([settled, timeout]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

async function cachedStyleReferenceProfile(orgId: string, cacheKey: string): Promise<StyleReferenceProfile | null> {
  if (!orgId || !cacheKey) return null;
  const { data, error } = await service.from("analysis_cache").select("payload").eq("org_key", orgId)
    .eq("cache_kind", STYLE_PROFILE_CACHE_KIND).eq("cache_key", cacheKey).gt("expires_at", new Date().toISOString()).maybeSingle();
  if (error) {
    console.warn(`Style reference profile cache lookup skipped: ${error.message}`);
    return null;
  }
  return isStyleReferenceProfile(data?.payload) ? data.payload : null;
}

/** Caches the style profile of an analysis that saw every style image. Never throws. */
async function saveStyleReferenceProfile(orgId: string, cacheKey: string, normalized: ReturnType<typeof normalizeAnalysis>) {
  const profile = orgId && cacheKey ? cacheableStyleProfile(normalized) : null;
  if (!profile) return;
  try {
    const { error } = await service.from("analysis_cache").upsert({
      organization_id: orgId, org_key: orgId, cache_kind: STYLE_PROFILE_CACHE_KIND, cache_key: cacheKey, payload: profile,
      expires_at: new Date(Date.now() + 3 * 365 * 86400_000).toISOString(), updated_at: new Date().toISOString(),
    }, { onConflict: "org_key,cache_kind,cache_key" });
    if (error) throw new Error(error.message);
  } catch (error) {
    console.warn(`Could not cache the style reference profile: ${errorMessage(error)}`);
  }
}

async function analyze(request: Request, args: JsonRecord) {
  const requestStarted = Date.now();
  const { workspace } = await workspaceFor(request, "studio.generate");
  const references = canonicalReferences((Array.isArray(args.references) ? args.references : []) as ReferenceInput[]);
  const orgId = workspace.organization.id;
  references.forEach((reference) => assertCatalogReferenceOwnership(orgId, reference));
  assertRequiredProductReferences(references, String(args.category || ""));
  const pHash = productHash(args);
  const rHash = referenceHash(references);
  // One analysis per organization and input set, registered before the up-to-8s prep queries:
  // a duplicate (auto-analysis plus a click, or a retry after a gateway cut) that arrived during
  // prep, or whose prep briefs timed out differently, used to start a second paid analysis.
  const flightKey = `${orgId}:${pHash}:${rHash}:${ANALYSIS_VERSION}`;
  // The flight is detached from this request: it may outlive Railway's 300s proxy cut so a
  // slow primary still leaves its fallback a full window. An older flight of this organization
  // that nobody waits on any more (inputs changed) is aborted so it stops spending Meta tokens.
  // The Studio's retry after `analysisPending` (resumeAnalysis) never discards the result it waits for.
  const flight = studioAnalysisFlights.acquire(flightKey, orgId, {
    discardHeld: args.forceRefresh === true && args.resumeAnalysis !== true,
    // The Studio tab: its earlier analysis of other inputs (a photo added since) is stopped now.
    clientId: String(args.analysisClientId || "").slice(0, 64),
  }, async (flightSignal) => {
  // House preference is an analysis input, so it belongs in the cache identity:
  // otherwise a cached plan keeps proposing the styling a stylist corrected, for
  // up to the cache's thirty days. It stays out of the fingerprint on purpose -
  // that is queue-time validation of the references, and saving a plan writes a
  // decision, which would change the fingerprint and reject its own session.
  const explicitCutHint = explicitBottomCutHint(args.bottomWear, args.productDetails, args.skuName);
  const [housePreferences, fashionKnowledge, analysisLearning, showcaseFeedback, policy] = await Promise.all([
    withDeadline(stylingPreferenceBrief(orgId, String(args.category || "ethnic/fusion")), ANALYSIS_PREP_QUERY_MS, ""),
    withDeadline(fashionKnowledgeBrief(orgId, String(args.category || ""), "", explicitCutHint), ANALYSIS_PREP_QUERY_MS, ""),
    withDeadline(analysisLearningBrief(orgId, String(args.category || "ethnic/fusion")), ANALYSIS_PREP_QUERY_MS, ""),
    withDeadline(showcaseFeedbackBrief(orgId, String(args.category || "ethnic/fusion")), ANALYSIS_PREP_QUERY_MS, ""),
    resolveVisionPolicy(orgId, { purpose: "product_truth", garmentFamily: String(args.category || "") }),
  ]);
  let usedPolicy = policy;
  const policyFingerprint = visionPolicyFingerprint(policy);
  const fingerprint = smallHash(`${ANALYSIS_VERSION}|${pHash}|${rHash}|${policyFingerprint}`);
  const cacheKey = `${pHash}:${rHash}:${ANALYSIS_VERSION}:${policyFingerprint}:${smallHash(housePreferences)}:${smallHash(fashionKnowledge)}:${smallHash(analysisLearning)}:${smallHash(showcaseFeedback)}`;
  let cacheHit = false;
  let normalized: ReturnType<typeof normalizeAnalysis> | null = null;
  const forceRefresh = args.forceRefresh === true;
  // SKU name and notes feed the pose-planning guards (Farshi by SKU, a seated request); not the cache key.
  const analysisOptions = {
    skuName: String(args.skuName || ""),
    productDetails: String(args.productDetails || ""),
    modelDirection: String(args.modelDirection || ""),
    hasBottomReference: references.some((reference) => reference.role === "bottom"),
  };
  if (!forceRefresh) {
    const { data: cached, error: cachedError } = await service.from("analysis_cache").select("payload").eq("org_key", orgId).eq("cache_kind", "studio_product_analysis").eq("cache_key", cacheKey).gt("expires_at", new Date().toISOString()).maybeSingle();
    if (cachedError) throw new Error(cachedError.message);
    if (cached?.payload) {
      normalized = normalizeAnalysis(cached.payload as JsonRecord, String(args.category || "ethnic/fusion"), analysisOptions);
      cacheHit = true;
    }
  }
  const started = Date.now();
  const analysisRunIds: string[] = [];
  if (!normalized) {
    const fastApi = optionalFastApiTarget();
    // Wakes the scale-to-zero pose planner now, so it is warm when the vision call returns.
    void wakeFastApi(fastApi);
    const rawHasModelReference = hasExplicitModelIdentity(references);
    const useStyleAsModelFace = hasCollapsedModelIdentity(references);
    const styleCacheKey = styleProfileCacheKey(references, { sceneDirection: args.sceneDirection, modelDirection: args.modelDirection });
    // forceRefresh skips only the lookup: the fresh profile below still overwrites the row.
    const cachedStyleProfile = styleCacheKey && !forceRefresh
      ? await withDeadline(cachedStyleReferenceProfile(orgId, styleCacheKey), ANALYSIS_PREP_QUERY_MS, null)
      : null;
    let styleReferencesLoaded = false;
    const analysisInputSummary = {
      referenceCount: references.length,
      roles: references.map((reference) => reference.role),
      styleProfileCacheHit: Boolean(cachedStyleProfile),
    };
    const result = await visionLimiter.run(async () => {
      const { manifest, parts, styleReferencesLoaded: allStyleLoaded } = await loadVisionReferenceParts(
        // A cached style profile stands in for the style image (token reduction).
        cachedStyleProfile ? references.filter((reference) => reference.role !== "style_reference") : references,
        orgId,
        String(args.category || ""),
        { useStyleAsModelFace, hasModelReference: rawHasModelReference },
        {
          signal: flightSignal,
          timeoutMs: ANALYSIS_REFERENCE_DOWNLOAD_MS,
          maxAttempts: ANALYSIS_REFERENCE_DOWNLOAD_ATTEMPTS,
        },
      );
      styleReferencesLoaded = allStyleLoaded;
      parts.push({ text: buildCombinedAnalysisPrompt({
        skuName: String(args.skuName || "Untitled studio product"), productDetails: String(args.productDetails || ""),
        category: String(args.category || "ethnic/fusion"), modelDirection: String(args.modelDirection || ""),
        sceneDirection: String(args.sceneDirection || ""), referenceManifest: manifest, housePreferences, fashionKnowledge, analysisLearning, showcaseFeedback,
        hasModelReference: rawHasModelReference,
        useStyleAsModelFace,
        cachedStyleProfile: cachedStyleProfile ?? undefined,
      }) });

      const persistFailedHop = async (attempt: VisionAttempt) => {
        if (attempt.outcome !== "failed" || flightSignal.aborted) return;
        const hopIds = await recordVisionHopRuns({
          organizationId: orgId,
          runKind: "product_reference_analysis",
          purpose: policy.purpose,
          fingerprint,
          inputSummary: analysisInputSummary,
          policy,
          attempts: [attempt],
        });
        analysisRunIds.push(...hopIds);
      };
      try {
        const prepMs = Date.now() - requestStarted;
        const gatewayBudgetMs = studioAnalysisBudgetMs(prepMs);
        console.info(`[studio.analyze] prepMs=${prepMs} visionBudgetMs=${gatewayBudgetMs}`);
        // The client connection is not the deadline: the flight is measured against
        // STUDIO_ANALYSIS_FLIGHT_BUDGET_MS and the Studio re-joins it after each
        // `analysisPending`. flightSignal aborts only when a newer flight of the
        // organization supersedes this abandoned one.
        return await visionJson(policy, parts, {
          onAttempt: persistFailedHop,
          signal: flightSignal,
          gatewayBudgetMs,
          prepElapsedMs: prepMs,
          detachedFlight: true,
        });
      } catch (error) {
        if (flightSignal.aborted || isAbortError(error)) {
          throw error;
        }
        const attempts = error instanceof VisionProviderError ? error.attempts : [];
        if (!attempts.length) {
          const failure = visionFailureRecord(error, policy);
          await recordAiRun({
            organization_id: orgId,
            job_id: "",
            run_kind: "product_reference_analysis",
            purpose: policy.purpose,
            input_fingerprint: fingerprint,
            input_summary: {
              ...analysisInputSummary,
              policy: visionPolicySnapshot(policy, []),
            },
            status: "failed",
            latency_ms: Date.now() - started,
            cost_usd: 0,
            cost_source: "provider_cost_not_available",
            ...failure,
          });
        }
        throw error;
      } finally {
        parts.length = 0;
      }
    }, flightSignal);
    normalized = await withGraphPosePlanning({
      target: fastApi,
      normalized: normalizeAnalysis(result.json, String(args.category || "ethnic/fusion"), analysisOptions),
      rawAnalysis: result.json,
      category: String(args.category || "ethnic/fusion"),
      options: analysisOptions,
      organizationId: orgId,
      threadKey: fingerprint,
      remainingBudgetMs: studioAnalysisBudgetMs(Date.now() - requestStarted),
    });
    if (styleCacheKey && !cachedStyleProfile && styleReferencesLoaded) await saveStyleReferenceProfile(orgId, styleCacheKey, normalized);
    await service.from("analysis_cache").upsert({
      organization_id: orgId, org_key: orgId, cache_kind: "studio_product_analysis", cache_key: cacheKey,
      sku_name: String(args.skuName || ""), product_category: String(args.category || ""), payload: normalized,
      // Long-term retention: guarantee 2-3 year preservation (1,095 days) without short-term 30-day expiration
      expires_at: new Date(Date.now() + 3 * 365 * 86400_000).toISOString(), updated_at: new Date().toISOString(),
    }, { onConflict: "org_key,cache_kind,cache_key" });
    const calculated = await pricedVisionUsage(result.raw, result.policy.provider, result.policy.model);
    const winner = result.attempts.find((attempt) => attempt.outcome === "completed");
    const analysisRunId = await recordAiRun({
      organization_id: orgId, job_id: "", run_kind: "product_reference_analysis", model: result.policy.model, provider: result.policy.provider,
      purpose: policy.purpose, thinking_level: result.policy.thinkingLevel,
      attempt_number: winner?.attemptNumber || result.attempts.length || 1,
      input_fingerprint: fingerprint, input_summary: {
        ...analysisInputSummary,
        policy: visionPolicySnapshot(policy, result.attempts),
        usedFallback: result.attempts.some((attempt) => attempt.outcome === "failed"),
        posePlanner: normalized.posePlanning?.planner,
        posePlanThreadId: normalized.posePlanning?.threadId,
      },
      output_json: normalized, status: "completed", latency_ms: Date.now() - started, cost_usd: calculated.costUsd,
      cost_source: calculated.costSource,
      input_tokens: calculated.inTok, input_text_tokens: calculated.inTok, input_image_tokens: 0, output_tokens: calculated.outTok,
      total_tokens: calculated.totalTok, thoughts_token_count: calculated.thoughtsTok,
      cached_content_token_count: calculated.cachedTok,
      usage_payload: { providerAnalysis: result.raw.usageMetadata || result.raw.usage || {}, attempts: result.attempts },
    });
    if (analysisRunId) analysisRunIds.push(analysisRunId);
    usedPolicy = result.policy;
  }

  // Gemini can correctly identify a saree even when a user starts in the broad
  // "Ethnic / fusion" category. Do not create a queueable generic session in
  // that case: the user must explicitly supply or map the pallu evidence first.
  // This prevents the old loop where a valid saree truth profile was stored with
  // legacy roles and was later rejected by the paid-generation preflight.
  const detectedGarmentFamily = String(normalized.productIdentity.garmentFamily || "").trim().toLowerCase();
  const analysisCategory = detectedGarmentFamily === "saree"
    ? "saree"
    : String(args.category || "ethnic/fusion");
  const missingDetectedSareeEvidence = detectedGarmentFamily === "saree"
    ? missingRequiredReferenceLabels(references, "saree")
    : [];
  if (missingDetectedSareeEvidence.length) {
    return {
      sessionId: "",
      referenceIds: [],
      analysisFingerprint: fingerprint,
      productHash: pHash,
      referenceHash: rHash,
      ...normalized,
      cacheHit,
      analysisProvider: usedPolicy.provider,
      analysisModel: usedPolicy.model,
      analysisThinking: usedPolicy.thinkingLevel,
      requiresSareeEvidence: true,
      sareeEvidenceIssues: missingDetectedSareeEvidence,
    };
  }

  const requestCode = `STUDIO-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  const { data: planningRequest, error: planningError } = await service.from("planning_requests").insert({
    organization_id: orgId, created_by_member_id: workspace.member.id, sku_name: String(args.skuName || "Untitled studio product"),
    product_description: String(args.productDetails || ""), photoshoot_type: "ai_catalog_5_pose", category: analysisCategory,
    status: "analyzed", request_code: requestCode, generation_status: "ready", completion_status: "pending",
    garment_analysis: normalized, ai_analysis: normalized, validation_status: "ready",
  }).select("id").single();
  if (planningError || !planningRequest) throw new Error(planningError?.message || "Could not create the Supabase planning request.");

  const assetRows = references.map((reference) => ({
    organization_id: orgId, planning_request_id: planningRequest.id, sku_name: String(args.skuName || "Untitled studio product"),
    prompt: "", image_url: reference.downloadUrl || "", storage_path: reference.storagePath || "", sku_matched: true,
    asset_role: reference.role, storage_backend: reference.storageBackend || "firebase", metadata: { hash: reference.hash, filename: reference.filename, mimeType: reference.mimeType, size: reference.size, storageBackend: reference.storageBackend || "firebase" },
  }));
  const { data: assets, error: assetError } = await service.from("planning_assets").insert(assetRows).select("id,asset_role,image_url,storage_path,storage_backend,metadata");
  if (assetError) console.error(assetError.message);
  const sessionId = `session_${crypto.randomUUID()}`;
  const sessionData = {
    skuId: String(args.skuId || requestCode), skuName: String(args.skuName || "Untitled studio product"),
    productDetails: String(args.productDetails || ""), category: analysisCategory,
    referenceIds: (assets || []).map((asset) => asset.id), references: (assets || []).map((asset) => ({
      id: asset.id, role: asset.asset_role, downloadUrl: asset.image_url, storagePath: asset.storage_path, storageBackend: asset.storage_backend as CatalogStorageBackend,
      hash: String((asset.metadata as JsonRecord)?.hash || ""), filename: String((asset.metadata as JsonRecord)?.filename || `${asset.asset_role}.jpg`),
      mimeType: String((asset.metadata as JsonRecord)?.mimeType || "image/jpeg"), size: Number((asset.metadata as JsonRecord)?.size || 0),
    })), productIdentity: normalized.productIdentity, creativeDirection: normalized.creativeDirection,
    modelIdentity: normalized.modelIdentity, stylingPlan: normalized.stylingPlan, posePlan: normalized.posePlan, consistencyRules: CONSISTENCY_RULES,
    ...(normalized.posePlanning ? { posePlanning: normalized.posePlanning } : {}),
    analysisModel: usedPolicy.model,
    analysisProvider: usedPolicy.provider,
    analysisPolicy: visionPolicySnapshot(usedPolicy),
    analysisVersion: ANALYSIS_VERSION,
    generatedAssets: [], approvedAssets: [],
    generationMemory: buildGenerationMemory({
      references: (assets || []).map((asset) => ({ role: String(asset.asset_role || "") })),
      productIdentity: normalized.productIdentity,
      creativeDirection: normalized.creativeDirection,
      referenceFingerprint: rHash,
      posePlanning: normalized.posePlanning,
    }),
  };
  const { error: sessionError } = await service.from("catalog_sessions").insert({
    session_id: sessionId, job_id: "", user_id: workspace.user.firebaseUid, organization_id: orgId,
    planning_request_id: planningRequest.id, status: "ready", analysis_fingerprint: fingerprint,
    product_hash: pHash, reference_hash: rHash, session_data: sessionData,
  });
  if (sessionError) throw new Error(sessionError.message);
  await attachAiRunsToSession({
    runIds: analysisRunIds,
    organizationId: orgId,
    sessionId,
    planningRequestId: planningRequest.id,
    fingerprint,
  });
  return { sessionId, referenceIds: sessionData.referenceIds, analysisFingerprint: fingerprint, productHash: pHash, referenceHash: rHash, ...normalized, cacheHit, analysisProvider: usedPolicy.provider, analysisModel: usedPolicy.model, analysisThinking: usedPolicy.thinkingLevel };
  });
  // Answers before Railway's 300s proxy cut; the flight keeps running and the Studio asks again.
  return await studioAnalysisFlights.wait(flight, request.signal, requestStarted + ANALYZE_PROXY_BUDGET_MS);
}

function normalizeImageSize(aspectRatio: string, imageSize: string, model: string) {
  if (![
    "gpt-image-2",
    "gpt-image-2.5-sunburst",
    "gpt-image-2.5-flare",
    "gpt-image-2.5-flare-2026-09-08",
    "gpt-image-2.6-sunburst",
    "gpt-image-2.6-flare",
    "gpt-image-2.6",
  ].includes(model)) {
    if (["3:4", "2:3", "4:5", "9:16"].includes(aspectRatio)) return "1024x1536";
    if (["16:9", "3:2"].includes(aspectRatio)) return "1536x1024";
    return "1024x1024";
  }
  const is2k = imageSize.toLowerCase().includes("2k");
  if (aspectRatio === "3:4") return is2k ? "1536x2048" : "768x1024";
  if (aspectRatio === "2:3") return "1024x1536";
  if (aspectRatio === "4:5") return is2k ? "1280x1600" : "832x1040";
  if (aspectRatio === "9:16") return is2k ? "1152x2048" : "720x1280";
  if (aspectRatio === "16:9") return is2k ? "2048x1152" : "1536x864";
  if (aspectRatio === "3:2") return "1536x1024";
  return is2k ? "2048x2048" : "1024x1024";
}

function buildImageGenerationFormData(args: { prompt: string; model: string; size: string; quality: string; references: LoadedReference[] }) {
  const body = new FormData();
  body.append("model", args.model);
  body.append("prompt", args.prompt);
  body.append("size", args.size);
  body.append("quality", args.quality);
  // OpenAI defaults image edits/generations to lossless PNG, which routinely runs several MB
  // per pose - slow to upload, store, and download, and unnecessary for catalog photography.
  // Request JPEG instead: this alone (at OpenAI's default output_compression=100, i.e. we don't
  // override it) is what gets a comparable fashion-catalog project down to a few hundred KB per
  // image, so match that rather than layering on an extra, unproven compression knob.
  body.append("output_format", "jpeg");
  // GPT Image 2 always processes reference images at high fidelity and rejects
  // input_fidelity. Older supported GPT Image edit models accept the hint.
  if (["gpt-image-1.5", "gpt-image-1"].includes(args.model)) body.append("input_fidelity", "high");
  for (let index = 0; index < args.references.length; index += 1) {
    const reference = args.references[index];
    body.append("image[]", reference.blob, `${String(index + 1).padStart(2, "0")}_${reference.role}_${reference.filename.replace(/[^a-zA-Z0-9._-]/g, "_")}`);
  }
  return body;
}

async function generateImage(args: { prompt: string; model: string; size: string; quality: string; references: LoadedReference[] }) {
  // composeGenerationPrompt enforces this too. Keep the provider boundary guarded
  // so future callers cannot send an oversized prompt and trigger a paid-job retry.
  assertGenerationPromptWithinLimit(args.prompt);
  const isReve = args.model.startsWith("reve-");
  const apiUrl = isReve ? "https://api.reve.com/v2/create" : "https://api.openai.com/v1/images/edits";
  const apiKey = isReve ? requiredEnv("REVE_API_KEY") : requiredEnv("OPENAI_API_KEY");
  const transientStatuses = new Set([408, 429, 500, 502, 503, 504]);

  let response: Response | null = null;
  let responseText = "";
  let data: JsonRecord = {};
  const maxInlineAttempts = 3;
  for (let attempt = 1; attempt <= maxInlineAttempts; attempt += 1) {
    try {
      const candidate = await fetch(apiUrl, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}` },
        body: buildImageGenerationFormData(args),
        signal: AbortSignal.timeout(IMAGE_REQUEST_TIMEOUT_MS),
      });
      const candidateText = await candidate.text();
      let candidateData: JsonRecord = {};
      try { candidateData = JSON.parse(candidateText) as JsonRecord; } catch { candidateData = {}; }
      if (candidate.ok) {
        response = candidate;
        responseText = candidateText;
        data = candidateData;
        break;
      }
      const retryAfterMs = Math.max(
        parseRetryAfterMs(candidate.headers.get("retry-after")),
        parseRetryAfterMs(candidate.headers.get("x-ratelimit-reset-images")),
      );
      const canRetryInline = attempt < maxInlineAttempts &&
        transientStatuses.has(candidate.status) &&
        (candidate.status !== 429 || retryAfterMs <= 10_000);
      if (canRetryInline) {
        const waitMs = Math.min(10_000, Math.max(retryAfterMs, 1_500 * attempt));
        await sleep(waitMs);
        continue;
      }
      const providerError = candidateData.error as JsonRecord | undefined;
      const providerMessage = String(providerError?.message || candidateText.slice(0, 800) || `${isReve ? 'Reve' : 'OpenAI'} image request failed (${candidate.status}).`);
      const error = new Error(providerMessage) as Error & { code?: string; status?: number; retryAfterMs?: number };
      error.code = String(providerError?.code || providerError?.type || "");
      error.status = candidate.status;
      error.retryAfterMs = retryAfterMs;
      throw error;
    } catch (error) {
      const isAbortOrTimeout = error instanceof DOMException && (error.name === "TimeoutError" || error.name === "AbortError");
      const hasHttpStatus = Number((error as { status?: number })?.status || 0) > 0;
      if (!isAbortOrTimeout && !hasHttpStatus && attempt < maxInlineAttempts) {
        await sleep(1_500 * attempt);
        continue;
      }
      throw error;
    }
  }
  if (!response) throw new Error(`${isReve ? 'Reve' : 'OpenAI'} image request failed after retries (${responseText.slice(0, 200)}).`);
  const requestId = response.headers.get("x-request-id") || "";
  const usage = providerUsage(data.usage);
  const costUsd = usageCostUsd(args.model, usage, await currentAdminRates());
  const item = Array.isArray(data.data) ? data.data[0] as JsonRecord | undefined : undefined;
  if (!item?.b64_json && !item?.url) throw new Error(`${isReve ? 'Reve' : 'OpenAI'} returned no image data.`);
  if (item.b64_json) {
    const bytes = decodeBase64(String(item.b64_json));
    // OpenAI is asked for JPEG above; sniff the bytes so a provider that ignores
    // output_format is still stored and sent to QA under its real type.
    const mimeType = bytes[0] === 0xff && bytes[1] === 0xd8 ? "image/jpeg" : "image/png";
    return {
      blob: new Blob([bytes], { type: mimeType }), base64: String(item.b64_json), mimeType,
      requestId, usage, costUsd,
    };
  }
  const blob = await fetchAssetBlobWithRetry(String(item.url), `The generated ${isReve ? 'Reve' : 'OpenAI'} image download`);
  return { blob, base64: await blobToBase64(blob), mimeType: blob.type || "image/jpeg", requestId, usage, costUsd };
}

function permanentProviderError(error: unknown) {
  const code = String((error as { code?: string })?.code || "").toLowerCase();
  const status = Number((error as { status?: number })?.status || 0);
  return ["moderation_blocked", "invalid_api_key", "image_generation_user_error", "same_defect_repeated", "prompt_budget_exceeded"].includes(code) || [400, 401, 403, 404].includes(status);
}

function generationFailureCode(error: unknown, message: string) {
  const code = String((error as { code?: string })?.code || "").toLowerCase();
  if (code === "prompt_budget_exceeded" || /invalid 'prompt': string too long|safe image-generation prompt/i.test(message)) {
    return "prompt_budget_exceeded";
  }
  const status = Number((error as { status?: number })?.status || 0);
  return status === 400 ? "provider_request_invalid" : "pose_consistency_failed";
}

/**
 * The Farshi verdict and Pose 4 / Pose 6 posture adoptions composeGenerationPrompt
 * uses for this shoot (isFarshiGeneration + promptReferenceSlots over the same
 * inputs), so QA's Farshi rules, REFERENCE POSE MATCH and style-reference label and
 * the DNA check's posture describe the prompt that made the frame.
 */
function adoptedReferenceSlots(
  session: JsonRecord,
  references: Array<{ role: string }>,
  sku: { skuName?: string; productDetails?: string; bottomWearMode?: unknown },
) {
  const farshi = isFarshiGeneration({
    session, skuName: sku.skuName, productDetails: sku.productDetails, references, bottomWearMode: sku.bottomWearMode,
  });
  return { farshi, slots: promptReferenceSlots(session, farshi) };
}

async function validatePose(args: {
  generated: { base64: string; mimeType: string }; references: LoadedReference[];
  approved: LoadedReference[]; session: JsonRecord; pose: StudioPose & { poseNumber: number }; organizationId: string;
  aspectRatio?: string;
  /** The SKU text composeGenerationPrompt was given, for adoptedReferenceSlots. */
  skuName?: string; productDetails?: string; bottomWearMode?: unknown;
}) {
  const garmentFamily = String((args.session.productIdentity as JsonRecord | undefined)?.garmentFamily || "");
  const qaRefs = await withInlineBase64(
    selectReferences(args.references, args.approved, args.pose.id, garmentFamily, MAX_REFERENCES, args.pose.primaryReference),
  );
  const sessionReferences = Array.isArray(args.session.references)
    ? (args.session.references as ReferenceInput[])
    : [];
  const qaHasModelReference = qaRefs.some((reference) => reference.role === "model_identity");
  const useStyleAsModelFace = !qaHasModelReference &&
    qaRefs.some((reference) => reference.role === "style_reference") &&
    (hasCollapsedModelIdentity(sessionReferences) || hasCollapsedModelIdentity(args.references));
  const styling = args.session.stylingPlan ? normalizeStylingPlan(args.session.stylingPlan) : null;
  const { farshi, slots: adopted } = adoptedReferenceSlots(args.session, qaRefs, args);
  const referencePoseNumbers = [adopted.creative ? 4 : 0, adopted.showcase ? 6 : 0].filter(Boolean);
  const qaLabel = (role: string) => roleLabel(role, { useStyleAsModelFace, hasModelReference: qaHasModelReference, hasApprovedAnchor: args.approved.length > 0, referencePoseNumbers });
  const requestedProps = requestedHandheldProps(args.productDetails);
  const prompt = buildPoseQaPrompt({
    poseNumber: args.pose.poseNumber, poseType: args.pose.id, poseTitle: args.pose.title, poseDirection: args.pose,
    productIdentity: args.session.productIdentity, creativeDirection: args.session.creativeDirection,
    modelIdentity: args.session.modelIdentity, garmentFamily,
    bottomWearMode: args.session.bottomWearMode,
    aspectRatio: args.aspectRatio,
    consistencyRules: [
      ...((args.session.consistencyRules as string[]) || CONSISTENCY_RULES),
      ...(styling
        ? [`APPROVED STYLING PLAN - footwear: ${styling.footwear}; jewellery: ${styling.jewellery}; ornaments: ${withoutNegatedRequestedProps(styling.ornaments, requestedProps)}; makeup: ${styling.makeup}; hair: ${styling.hair}.${styling.stylingNotes ? ` Stylist notes: ${styling.stylingNotes}` : ""}`]
        : []),
    ],
    hasApprovedAnchor: args.approved.length > 0,
    hasModelReference: qaHasModelReference,
    useStyleAsModelFace,
    referenceManifest: qaRefs.map((reference, index) => `IMAGE ${index + 1}: ${qaLabel(reference.role)}`),
    referencePoseMatch: (args.pose.id === "creative" || args.pose.id === "showcase" ? adopted[args.pose.id] : null) ?? undefined,
    farshi,
    requestedProps,
  });
  const baseParts: JsonRecord[] = [
    { text: prompt },
    { text: "IMAGE A: NEWLY GENERATED POSE UNDER TEST" },
    { inlineData: { mimeType: args.generated.mimeType, data: args.generated.base64 } },
  ];
  qaRefs.forEach((reference) => {
    baseParts.push({ text: qaLabel(reference.role) });
    baseParts.push({ inlineData: { mimeType: reference.mimeType, data: reference.base64 } });
  });

  const addUsage = (total: Record<string, number>, raw: JsonRecord) => {
    const usage = (raw.usageMetadata || raw.usage || {}) as Record<string, number>;
    const inputTokens = Number(usage.promptTokenCount ?? usage.prompt_tokens ?? usage.input_tokens ?? 0);
    const outputTokens = Number(usage.candidatesTokenCount ?? usage.completion_tokens ?? usage.output_tokens ?? 0);
    const totalTokens = Number(usage.totalTokenCount ?? usage.total_tokens ?? (inputTokens + outputTokens));
    const thoughtTokens = Number(usage.thoughtsTokenCount ?? usage.reasoning_tokens ?? 0);
    return {
      promptTokenCount: Number(total.promptTokenCount || 0) + inputTokens,
      candidatesTokenCount: Number(total.candidatesTokenCount || 0) + outputTokens,
      totalTokenCount: Number(total.totalTokenCount || 0) + totalTokens,
      thoughtsTokenCount: Number(total.thoughtsTokenCount || 0) + thoughtTokens,
    };
  };
  const run = async (policy: VisionPolicy, independent = false) => {
    const parts = independent
      ? [...baseParts, { text: "INDEPENDENT RECHECK: disregard prior numeric scores, re-inspect each critical region separately, and return newly reasoned evidence-based scores." }]
      : baseParts;
    const result = await visionLimiter.run(() => visionJson(policy, parts));
    return {
      result,
      qa: parseQaResponse(result.text, {
        garmentFamily,
        poseType: args.pose.id,
        productIdentity: args.session.productIdentity,
        bottomWearMode: args.session.bottomWearMode,
        creativeDirection: args.session.creativeDirection,
        hasBottomReference: qaRefs.some((reference) => reference.role === "bottom"),
      }),
    };
  };

  try {
    const complex = ["saree", "lehenga", "suit", "multi-piece"].some((family) => garmentFamily.toLowerCase().includes(family));
    const initialPolicy = await resolveVisionPolicy(args.organizationId, { purpose: "qa", garmentFamily });
    let { result, qa } = await run(initialPolicy);
    let usageMetadata = addUsage({}, result.raw);

    if (complex) {
      if (qa.requiresIndependentRecheck) {
        const independent = await run(await resolveVisionPolicy(args.organizationId, { purpose: "qa_escalation", garmentFamily }), true);
        result = independent.result;
        qa = independent.qa;
        usageMetadata = addUsage(usageMetadata, result.raw);
      }
      return { ...qa, usageMetadata, policy: result.policy, visionAttempts: result.attempts };
    }

    const hasSevereDefects = qa.reason.includes("Critical attributes far below");
    if (qa.automaticallyVerified || hasSevereDefects) {
      return { ...qa, usageMetadata, policy: result.policy, visionAttempts: result.attempts };
    }

    const confirmation = await run(await resolveVisionPolicy(args.organizationId, { purpose: "qa_escalation", garmentFamily }), qa.requiresIndependentRecheck);
    result = confirmation.result;
    qa = confirmation.qa;
    usageMetadata = addUsage(usageMetadata, result.raw);
    return { ...qa, usageMetadata, policy: result.policy, visionAttempts: result.attempts };
  } finally {
    baseParts.length = 0;
    releaseLoadedReferences(qaRefs);
  }
}

// The always-on DNA check is one short vision call, bounded on its own so it never
// holds a pose for the full QA gateway budget. With too little of it left the check
// is skipped and the frame ships with DNA marked unavailable.
const DNA_CHECK_BUDGET_MS = 90_000;

/**
 * Product DNA consistency check (shape, colour, material, logo, details), modelled
 * on validatePose. Never throws: any failure returns an unavailable verdict, plus
 * the vision result when a paid call completed so its cost is still recorded.
 */
async function validateProductDna(args: {
  generated: { base64: string; mimeType: string }; references: LoadedReference[];
  session: JsonRecord; pose: StudioPose & { poseNumber: number }; organizationId: string; skuName: string;
  /** The honoured Pose 4 / Pose 6 reference posture (adoptedReferenceSlots), else undefined. */
  referencePosture?: string;
}): Promise<{ dna: DnaConsistencyResult; result: VisionResult | null; latencyMs: number; skipped: boolean; failure?: unknown }> {
  const started = Date.now();
  const garmentFamily = String(jsonRecord(args.session.productIdentity).garmentFamily || "");
  let refs: LoadedReference[] = [];
  let result: VisionResult | null = null;
  try {
    // validatePose's selection and labels, product images only: the prompt quarantines
    // style, face and anchor clothing, so sending them would only cost tokens.
    refs = await withInlineBase64(
      selectReferences(args.references, [], args.pose.id, garmentFamily, MAX_REFERENCES, args.pose.primaryReference)
        .filter((reference) => (PRODUCT_REFERENCE_ROLES as readonly string[]).includes(reference.role)),
    );
    if (!refs.length) {
      return { dna: unavailableDnaConsistency("No product reference was available for the DNA check."), result, latencyMs: Date.now() - started, skipped: true };
    }
    const labels = refs.map((reference) => roleLabel(reference.role));
    const prompt = buildDnaConsistencyPrompt({
      productIdentity: args.session.productIdentity,
      skuName: args.skuName,
      pose: { id: args.pose.id, title: args.pose.title },
      referenceLabels: labels,
      bottomWearMode: args.session.bottomWearMode,
      referencePosture: args.referencePosture,
    });
    const policy = await resolveVisionPolicy(args.organizationId, { purpose: "qa", garmentFamily });
    const remainingMs = DNA_CHECK_BUDGET_MS - (Date.now() - started);
    if (remainingMs < VISION_HOP_MIN_MS) {
      return { dna: unavailableDnaConsistency("Too little time was left for the DNA consistency check."), result, latencyMs: Date.now() - started, skipped: true };
    }
    const parts: JsonRecord[] = [
      { text: prompt },
      { text: "IMAGE A: NEWLY GENERATED POSE UNDER TEST" },
      { inlineData: { mimeType: args.generated.mimeType, data: args.generated.base64 } },
      ...refs.flatMap((reference, index) => [
        { text: `IMAGE ${index + 1}: ${labels[index]}` },
        { inlineData: { mimeType: reference.mimeType, data: reference.base64 } },
      ]),
    ];
    result = await visionLimiter.run(() => visionJson(policy, parts, { gatewayBudgetMs: remainingMs }));
    return { dna: normalizeDnaConsistencyResult(result.json), result, latencyMs: Date.now() - started, skipped: false };
  } catch (error) {
    return {
      dna: unavailableDnaConsistency(`DNA consistency check could not run: ${errorMessage(error)}`),
      result,
      latencyMs: Date.now() - started,
      skipped: false,
      failure: error,
    };
  } finally {
    releaseLoadedReferences(refs);
  }
}

/**
 * The worker's always-on DNA gate. Full pose QA already scores the same attributes,
 * so its verdict is derived from those scores (no second call); otherwise one DNA
 * check runs and is recorded as a quality_assurance ai_run (input_summary.check).
 */
async function productDnaGate(args: {
  qa: { scores: Record<string, number> }; qaRan: boolean;
  generated: { base64: string; mimeType: string }; references: LoadedReference[];
  job: JsonRecord; pose: JsonRecord; poseData: StudioPose & { poseNumber: number }; session: JsonRecord;
  attempt: number; generationEpoch: number; skuName: string; prompt: string; referencePosture?: string;
}): Promise<{ dna: DnaConsistencyResult; costUsd: number }> {
  if (args.qaRan && Object.keys(args.qa.scores || {}).length) {
    return { dna: dnaConsistencyFromQaScores(args.qa.scores), costUsd: 0 };
  }
  const check = await validateProductDna({
    generated: args.generated, references: args.references, session: args.session, pose: args.poseData,
    organizationId: String(args.job.org_id), skuName: args.skuName, referencePosture: args.referencePosture,
  });
  if (check.skipped) return { dna: check.dna, costUsd: 0 };
  const run = {
    organization_id: args.job.org_id, planning_request_id: args.job.planning_request_id, batch_id: args.job.batch_id || null,
    job_id: args.job.job_id, session_id: args.job.session_id, pose_index: args.pose.pose_index, run_kind: QA_RUN_KIND,
    generation_id: args.pose.generation_id, generation_epoch: args.generationEpoch, attempt_number: args.attempt,
    purpose: "qa", input_fingerprint: smallHash(args.prompt), latency_ms: check.latencyMs,
  };
  if (!check.result) {
    const failure = visionFailureRecord(check.failure, { model: "unknown", provider: "unknown", thinkingLevel: "none" });
    await recordAiRun({
      ...run,
      ...failure,
      input_summary: {
        check: "dna_consistency", pose: args.pose.pose_index, attempt: args.attempt, dnaVersion: DNA_CONSISTENCY_VERSION,
        attempts: check.failure instanceof VisionProviderError ? check.failure.attempts : [],
      },
      output_json: { ...failure.output_json, dna: check.dna, dnaVersion: DNA_CONSISTENCY_VERSION },
      status: "failed", cost_usd: 0, cost_source: "provider_cost_not_available",
    });
    return { dna: check.dna, costUsd: 0 };
  }
  const policy = check.result.policy;
  const calculated = await pricedVisionUsage(check.result.raw, policy.provider, policy.model);
  await recordAiRun({
    ...run,
    model: policy.model, provider: policy.provider, thinking_level: policy.thinkingLevel,
    input_summary: {
      check: "dna_consistency", pose: args.pose.pose_index, attempt: args.attempt, dnaVersion: DNA_CONSISTENCY_VERSION,
      policy: visionPolicySnapshot(policy, check.result.attempts),
    },
    output_json: { dna: check.dna, dnaVersion: DNA_CONSISTENCY_VERSION },
    // A paid call whose answer had no scores is still an executed QA run.
    status: "completed",
    provider_request_id: "",
    input_tokens: calculated.inTok, input_text_tokens: calculated.inTok, input_image_tokens: 0,
    output_tokens: calculated.outTok, total_tokens: calculated.totalTok, thoughts_token_count: calculated.thoughtsTok,
    cached_content_token_count: calculated.cachedTok,
    usage_payload: { providerQa: jsonRecord(check.result.raw.usageMetadata || check.result.raw.usage), attempts: check.result.attempts },
    cost_usd: calculated.costUsd, cost_source: calculated.costSource,
  });
  return { dna: check.dna, costUsd: calculated.costUsd };
}

async function kickWorker(jobId?: string) {
  return fetch(FUNCTION_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${SERVICE_ROLE_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ operation: "worker", args: jobId ? { jobId } : {} }),
  });
}

async function kickNodeOrchestrator(sessionId?: string) {
  return fetch(FUNCTION_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${SERVICE_ROLE_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ operation: "nodeWorker", args: sessionId ? { sessionId } : {} }),
  });
}

async function queueGeneration(request: Request, args: JsonRecord) {
  const { workspace } = await workspaceFor(request, "studio.generate");
  const sessionId = String(args.sessionId || "");
  const { data: session, error: sessionError } = await service.from("catalog_sessions").select("*").eq("session_id", sessionId).eq("organization_id", workspace.organization.id).single();
  if (sessionError || !session) throw new Error("The analyzed generation session is missing or belongs to another organization.");
  if (args.analysisFingerprint && String(args.analysisFingerprint) !== session.analysis_fingerprint) throw new Error("References changed after analysis. Rebuild the current analysis and pose plan before generation.");
  // Queueing a session that is already running used to start a second job and
  // insert a second set of pose rows against the same session_id, so every pose
  // was generated - and billed - twice, and History showed twelve frames for a
  // six-pose shoot. A slow queue call that the gateway cuts off makes pressing
  // Generate again an ordinary thing to do, so this has to be idempotent rather
  // than merely discouraged. Hand back the run already in flight.
  const activeRunForSession = async () => {
    const { data } = await service.from("generation_jobs")
      .select("job_id,provider,model")
      .eq("session_id", sessionId)
      .in("status", ACTIVE_GENERATION_JOB_STATUSES)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    return data || null;
  };
  const activeJob = await activeRunForSession();
  if (activeJob) {
    // The worker may have been idle when the first kick was lost, so nudge it
    // rather than leaving the caller with a job nobody is advancing.
    scheduleBackground(kickWorker());
    return queueReuseResponse(activeJob);
  }
  const sessionData = session.session_data as JsonRecord;
  const poses = (Array.isArray(args.poses) ? args.poses : sessionData.posePlan) as StudioPose[];
  const enabled = poses.filter((pose) => pose.enabled !== false && pose.prompt?.trim());
  if (
    enabled.length !== REQUIRED_POSE_IDS.length ||
    enabled.map((pose) => pose.id).join(",") !== REQUIRED_POSE_IDS.join(",")
  ) throw new Error(`The current generation session must contain the complete ordered ${REQUIRED_POSE_IDS.length}-pose plan.`);
  assertSareeGenerationReady({ ...sessionData, posePlan: enabled });
  const queuedReferences = (Array.isArray(sessionData.references) ? sessionData.references : []) as ReferenceInput[];
  const queuedGarmentFamily = String((sessionData.productIdentity as JsonRecord | undefined)?.garmentFamily || "");
  assertTrueBackReferenceAvailable(
    queuedReferences,
    isSareeReferenceSet(queuedReferences, queuedGarmentFamily) ? "saree" : queuedGarmentFamily,
  );
  // An internal organization is never charged or blocked; a seller store needs a verified email.
  const shootGate = sellerShootGate({
    settings: workspace.organization.settings,
    claims: tokenClaims(request.headers.get("Authorization") || ""),
  });
  if (shootGate.error) throw new Error(shootGate.error);
  let creditDeducted = false;
  if (shootGate.charge) {
    const { data: credited, error: creditErr } = await service.rpc("app_consume_seller_credit", {
      p_org_id: workspace.organization.id,
    });
    if (creditErr || !credited) {
      throw new Error(OUT_OF_CREDITS_MESSAGE);
    }
    creditDeducted = true;
  }
  try {
    const imageGenerationPolicy = await resolveImageGenerationPolicy(workspace.organization.id);
    const requestedModel = String(args.model || "").trim();
    let model = imageGenerationPolicy.model;
    if (requestedModel) {
      try {
        // Validate against the organization's own provider, not a hard-coded one:
        // that is the allow-list the Studio picker is served, so a model offered
        // there is a model this path accepts instead of silently discarding.
        const validated = assertAllowedAiModelRoute({
          provider: imageGenerationPolicy.provider,
          model: requestedModel,
          thinkingLevel: "none",
        }, "image_generation");
        model = validated.model;
      } catch {
        model = imageGenerationPolicy.model;
      }
    }
    const quality = ["low", "medium", "high"].includes(String(args.quality)) ? String(args.quality) : DEFAULT_IMAGE_QUALITY;
    // Presentation choice, not product truth: the analysis still records what the
    // references prove, and "auto" keeps the two in sync.
    const bottomWearMode = normalizeBottomWearMode(args.bottomWear ?? args.bottomWearMode);
    const jobId = `job_${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    const jobData = {
      skuId: String(args.skuId || sessionSkuCode(sessionData, session.planning_request_id) || session.planning_request_id),
      skuName: String(args.skuName || sessionData.skuName || "Untitled studio product"),
      productDetails: String(args.productDetails || sessionData.productDetails || ""), category: String(args.category || sessionData.category || "ethnic/fusion"),
      backgroundStyle: String(args.backgroundStyle || ""), modelIdentityDirection: String(args.modelIdentity || ""),
      references: sessionData.references || [], analysisFingerprint: session.analysis_fingerprint,
      imageGenerationPolicy: imageGenerationPolicySnapshot(imageGenerationPolicy),
      requestedModel: String(args.model || "").trim() || null,
      bottomWearMode,
    };
    const adminRates = await currentAdminRates();
    const analysisCostUsd = await analysisCostUsdFor({
      organizationId: workspace.organization.id,
      sessionId,
      planningRequestId: String(session.planning_request_id || ""),
    });
    const jobRow = {
      job_id: jobId, user_id: workspace.user.firebaseUid, user_email: workspace.user.email, org_id: workspace.organization.id,
      status: "queued", readiness_status: "ready", readiness_reasons: [], sku_name: jobData.skuName, session_id: sessionId, job_data: jobData,
      planning_request_id: session.planning_request_id, total_poses: enabled.length, provider: imageGenerationPolicy.provider, model,
      aspect_ratio: String(args.aspectRatio || "3:4"), image_size: String(args.imageSize || "2K"), quality,
      pose_qa: Boolean(args.poseQa),
      estimated_cost_usd: estimateJobCostUsd({
        posesCount: enabled.length,
        imageModel: model,
        quality,
        poseQa: Boolean(args.poseQa),
        analysisCostUsd,
        adminRates,
      }),
      actual_cost_usd: Number(analysisCostUsd || 0), created_at: now, updated_at: now,
    };
    const poseRows = enabled.map((pose, index) => ({
      session_id: sessionId, generation_id: `${jobId}:pose:${index + 1}`, pose_index: index + 1,
      title: pose.title, pose_type: pose.id, instructions: pose.prompt, status: "queued", attempt_count: 0,
      generation_data: { ...pose, poseNumber: index + 1, jobId },
    }));
    // Two submits can both clear the check above and race to here; the partial
    // unique index refuses the loser and this turns that into the winning run
    // rather than a raw constraint error. A pose set that fails to insert throws,
    // because a job with nothing to generate cannot report that itself.
    const raceWinner = await claimGenerationRun({
      insertJob: () => service.from("generation_jobs").insert(jobRow),
      insertPoses: () => service.from("session_generations").insert(poseRows),
      findActiveRun: activeRunForSession,
    });
    if (raceWinner) {
      if (creditDeducted) {
        await service.rpc("app_refund_seller_credit", { p_org_id: workspace.organization.id });
        creditDeducted = false;
      }
      scheduleBackground(kickWorker());
      return raceWinner;
    }

    // Job and poses claimed; do not refund on subsequent session state updates
    creditDeducted = false;

    // After the rows exist, so a work item never points at a job whose poses
    // failed to land.
    if (session.planning_request_id) {
      await service.from("catalog_work_items").update({
        generation_job_id: jobId,
        catalog_session_id: sessionId,
        generation_status: "queued",
        generation_started_at: now
      }).eq("planning_request_id", session.planning_request_id);
    }
    const sessionUpdate = service.from("catalog_sessions").update({
      job_id: jobId,
      status: "generating",
      updated_at: now,
      session_data: {
        ...sessionData,
        skuId: jobData.skuId,
        skuName: jobData.skuName,
        productDetails: jobData.productDetails,
        category: jobData.category,
        // "Auto from references" keeps the concrete set the analysis described;
        // only an explicit background choice replaces it.
        creativeDirection: applyRequestedBackground(sessionData.creativeDirection, jobData.backgroundStyle),
        modelIdentity: {
          ...(sessionData.modelIdentity as Record<string, unknown> || {}),
          direction: jobData.modelIdentityDirection,
        },
        posePlan: enabled,
        bottomWearMode,
        imageGenerationPolicy: imageGenerationPolicySnapshot(imageGenerationPolicy),
        generationMemory: sessionGenerationMemory(sessionData, {
          creativeDirection: applyRequestedBackground(sessionData.creativeDirection, jobData.backgroundStyle),
          bottomWearMode,
          referenceFingerprint: String(session.reference_hash || ""),
        }),
      }
    }).eq("session_id", sessionId).then((res) => { if (res.error) throw new Error(res.error.message); return res; });

    const updates: PromiseLike<any>[] = [sessionUpdate];
    if (session.planning_request_id) {
      updates.push(
        service.from("planning_requests").update({ status: "generating", generation_status: "queued", generation_job_id: jobId, queued_at: now, updated_at: now }).eq("id", session.planning_request_id).then((res) => { if (res.error) throw new Error(res.error.message); return res; })
      );
    }
    await Promise.all(updates);
    scheduleBackground(kickWorker());
    return { success: true, jobId, provider: imageGenerationPolicy.provider, model };
  } catch (err) {
    if (creditDeducted) {
      try {
        await service.rpc("app_refund_seller_credit", { p_org_id: workspace.organization.id });
      } catch (refundErr) {
        console.error("Failed to refund credit during generation failure:", refundErr);
      }
    }
    throw err;
  }
}

async function nextJob(args: JsonRecord) {
  if (args.jobId) {
    const { data } = await service.from("generation_jobs").select("*").eq("job_id", String(args.jobId)).in("status", ["processing", "cancelling"]).maybeSingle();
    if (data) return data;
  }
  await service.rpc("recover_stale_generation_jobs");
  const { data, error } = await service.rpc("claim_next_generation_job");
  if (error) throw new Error(error.message);
  return Array.isArray(data) ? data[0] || null : data || null;
}

async function finalizeJob(job: JsonRecord, session: JsonRecord, poses: JsonRecord[]) {
  const completed = poses.filter((pose) => pose.status === "completed").length;
  const failed = poses.filter((pose) => pose.status === "failed").length;
  const cancelledPoses = poses.filter((pose) => pose.status === "failed" && String(pose.error || "") === "Generation cancelled by the user.").length;
  // A complete pose-set delivery is an operational result, not fidelity
  // evidence. In particular, Gemini outages intentionally leave paid images
  // unverified. Keep that distinction in the immutable observation ledger so
  // it can never later be mistaken for high-quality training data.
  const verifiedQualityScores = poses
    .filter((pose) => ["automatically_verified", "human_approved"].includes(String(pose.qa_status || "")))
    .map((pose) => Number(((pose.qa_payload || {}) as JsonRecord).productFidelity ?? ((pose.qa_payload || {}) as JsonRecord).score))
    .filter((score) => Number.isFinite(score) && score >= 0 && score <= 100);
  const verifiedQualityScore = verifiedQualityScores.length
    ? Math.round((verifiedQualityScores.reduce((total, score) => total + score, 0) / verifiedQualityScores.length) * 100) / 100
    : null;
  const unverifiedCompleted = poses.filter((pose) => pose.status === "completed" && !["automatically_verified", "human_approved"].includes(String(pose.qa_status || ""))).length;
  const status = failed ? "failed" : "completed";
  const now = new Date().toISOString();
  const sessionData = session.session_data as JsonRecord;
  const firstFailure = poses.find((pose) => pose.status === "failed");
  const firstFailureMessage = String(firstFailure?.error || job.error_message || "");
  const promptBudgetFailure = String(job.error_code || "") === "prompt_budget_exceeded" || /invalid 'prompt': string too long|safe image-generation prompt/i.test(firstFailureMessage);
  const failureCode = promptBudgetFailure ? "prompt_budget_exceeded" : String(job.error_code || "pose_consistency_failed");
  const failureSummary = promptBudgetFailure
    ? `Pose ${Number(firstFailure?.pose_index || 1)} was blocked before image generation: ${firstFailureMessage}`.slice(0, 1000)
    : `${[
      // A pose left failed by an earlier cancellation never ran out of retries; say which it was.
      failed - cancelledPoses ? `${failed - cancelledPoses} of ${poses.length} pose(s) exhausted automatic generation/QA retries` : "",
      cancelledPoses ? `${cancelledPoses} pose(s) were cancelled before they finished` : "",
    ].filter(Boolean).join("; ")}${completed ? `; ${completed} pose(s) passed and can be downloaded or regenerated individually` : ""}.`;
  const readinessReason = promptBudgetFailure
    ? "A prompt compilation safeguard blocked the provider request before image generation."
    : `${failed} pose(s) failed consistency validation.`;
  await Promise.all([
    service.from("generation_jobs").update({
      status, readiness_status: failed ? "needs_review" : "completed", readiness_reasons: failed ? [readinessReason] : [], completed_poses: completed, failed_poses: failed, completed_at: now,
      locked_at: null, lock_expires_at: null, updated_at: now,
      ...(failed ? { error_code: failureCode, error_message: failureSummary } : {}),
    }).eq("job_id", job.job_id),
    service.from("catalog_sessions").update({ status: failed ? "needs_review" : "completed", updated_at: now }).eq("session_id", job.session_id),
    service.from("planning_requests").update({
      status, generation_status: status, completion_status: failed ? "needs_review" : "completed",
      generation_finished_at: now, generation_cost_usd: Number(job.actual_cost_usd || 0), updated_at: now,
      ...(failed ? { error_message: failureSummary } : {}),
    }).eq("id", job.planning_request_id),
    service.from("catalog_work_items").update({
      generation_status: status,
      generation_completed_at: now,
      qc_status: "needs_review",
      listing_status: failed ? "not_required" : "pending",
    }).eq("planning_request_id", job.planning_request_id),
  ]);
  const { data: member, error: memberError } = await service.from("organization_members").select("id").eq("organization_id", job.org_id).eq("firebase_uid", job.user_id).maybeSingle();
  if (memberError) throw new Error(memberError.message);
  await service.from("notifications").insert({
    organization_id: job.org_id, recipient_member_id: member?.id || null,
    type: status === "completed" ? "generation_completed" : "generation_failed", channel: "in_app",
    recipient_email: job.user_email || "", planning_request_id: job.planning_request_id,
    title: status === "completed" ? "Photoshoot completed" : "Photoshoot needs review",
    body: `${job.sku_name} finished with ${completed} passed and ${failed} failed poses.`, status: "sent", sent_at: now,
    payload: { jobId: job.job_id, sessionId: job.session_id },
  });
  // generation_learnings is now an observation/audit ledger only. It is never
  // read by prompt compilation; reusable guidance must be explicitly curated
  // in generation_learning_rules with an organization and reference scope.
  const bottomWear = resolveBottomWearPresentation({
    mode: sessionData.bottomWearMode ?? sessionData.bottom_wear_mode,
    productIdentity: sessionData.productIdentity,
    skuName: String(sessionData.skuName || job.sku_name || ""),
    productDetails: String(sessionData.productDetails || ""),
    hasBottomReference: (Array.isArray(sessionData.references) ? sessionData.references : []).some((entry) => String((entry as JsonRecord)?.role || "").toLowerCase() === "bottom"),
  });
  const learnedPatterns = extractLearnedPromptPatterns({
    category: String(sessionData.category || ""),
    hasStyleReference: (Array.isArray(sessionData.references) ? sessionData.references : []).some((entry) => String((entry as JsonRecord)?.role || "") === "style_reference"),
    seatedPoseRequired: recordedSeatedPoseDemand(jsonRecord(sessionData.creativeDirection)),
    closeupMode: String((sessionData.creativeDirection as JsonRecord | undefined)?.closeupMode || ""),
    // The frame that was actually generated, not the one originally planned: a
    // close-up collision widens it, and learning a framing that never shipped is
    // worse than learning nothing.
    showcaseShotType: effectiveShowcaseShot(sessionData.creativeDirection, {
      includesBottomWear: bottomWear.includesBottomWear,
    })?.shotType || "",
    poses: poses.map((entry) => ({
      poseIndex: Number(entry.pose_index || 0),
      poseType: String(entry.pose_type || ((entry.generation_data || {}) as JsonRecord).id || ""),
      status: String(entry.status || ""),
    })),
  });
  const { error: learningObservationError } = await service.from("generation_learnings").insert({
    organization_id: job.org_id, job_id: job.job_id, session_id: job.session_id,
    sku_name: job.sku_name || "", product_category: String(sessionData.category || ""), model: job.model,
    provider: job.provider || "openai", status, pose_count: completed, retry_count: poses.reduce((sum, pose) => sum + Math.max(0, Number(pose.attempt_count || 0) - 1), 0),
    processing_time_ms: job.started_at ? Date.now() - new Date(String(job.started_at)).getTime() : 0,
    actual_cost_usd: Number(job.actual_cost_usd || 0), quality_score: verifiedQualityScore,
    success_signals: {
      completedPoses: completed,
      verifiedPoses: verifiedQualityScores.length,
      unverifiedCompletedPoses: unverifiedCompleted,
      qualityEvidence: verifiedQualityScores.length ? "verified_pose_qa" : "none",
      productRoles: (Array.isArray(sessionData.references) ? sessionData.references : [])
        .map((entry) => String((entry as JsonRecord)?.role || ""))
        .filter((role) => role && role !== "style_reference" && role !== "model_identity" && role !== "approved_pose"),
      styleRoles: (Array.isArray(sessionData.references) ? sessionData.references : [])
        .filter((entry) => String((entry as JsonRecord)?.role || "") === "style_reference")
        .map(() => "style_reference"),
      appliedPatternTitles: learnedPatterns.map((pattern) => pattern.title),
    },
    failure_signals: {
      garmentFamily: String((sessionData.productIdentity as JsonRecord | undefined)?.garmentFamily || ""),
      failedPoses: failed,
      feedback: poses.filter((p) => p.status === "failed").map((p) => {
        const d = (p.generation_data || {}) as JsonRecord;
        return { poseTitle: String(p.title || ""), corrections: Array.isArray(d.corrections) ? d.corrections : [String(d.correction || "")].filter(Boolean) };
      }),
    },
    pose_titles: poses.map((pose) => String(pose.title || "")), prompt_fingerprint: String(session.analysis_fingerprint || ""),
    scene_summary: String((sessionData.creativeDirection as JsonRecord | undefined)?.backgroundStyle || ""),
    footwear: String((sessionData.productIdentity as JsonRecord | undefined)?.footwearDetails || ""),
    background_style: String((sessionData.creativeDirection as JsonRecord | undefined)?.backgroundStyle || ""),
    showcase_framing: "3:4", cost_source: "estimated_from_generation_attempts",
    pose_planning: jsonRecord(sessionData.posePlanning),
    pose_scores: buildPoseScores(poses, smallHash),
  });
  if (learningObservationError) console.error(`Could not record generation observation: ${learningObservationError.message}`);
  // Pose-plan learning: each Pose 4 / Pose 6 plan's final DNA verdict. Legacy sessions
  // (no posePlanning) and unavailable checks write nothing; recordPosePlanOutcome never throws.
  if (sessionData.posePlanning) {
    const observed = { ...jsonRecord(jsonRecord(job.job_data).posePlanObserved) };
    let observedChanged = false;
    for (const slot of ADOPTABLE_SLOTS) {
      const slotPose = poses.find((pose) => String(pose.pose_type || jsonRecord(pose.generation_data).id || "") === slot);
      const expression = String(jsonRecord(jsonRecord(sessionData.posePlanning).expressions)[slot] || jsonRecord(slotPose?.generation_data).expression || "");
      const observation = observationFromDna(jsonRecord(slotPose?.qa_payload).dna, expression);
      if (!slotPose || !observation) continue;
      // A single-pose regeneration re-finalizes this job: count each delivered version once.
      const version = posePlanObservationVersion(slotPose);
      if (observed[slot] === version) continue;
      await recordPosePlanOutcome(service, {
        organizationId: String(job.org_id || ""),
        sessionId: String(job.session_id || ""),
        slot,
        observation,
        sessionData,
        job,
      });
      observed[slot] = version;
      observedChanged = true;
    }
    if (observedChanged) {
      const { error: observedError } = await service.from("generation_jobs")
        .update({ job_data: { ...jsonRecord(job.job_data), posePlanObserved: observed } }).eq("job_id", job.job_id);
      if (observedError) console.error(`Could not mark pose plan observations: ${observedError.message}`);
    }
  }
  try {
    await recordPromptPatternOutcomes({
      organizationId: String(job.org_id || ""),
      category: String(sessionData.category || ""),
      patterns: learnedPatterns,
      qualityScore: verifiedQualityScore,
    });
  } catch (error) {
    console.error(`Could not record house prompt patterns: ${errorMessage(error)}`);
  }
  if (status === "completed" && verifiedQualityScore !== null && verifiedQualityScore >= 85 && job.org_id) {
    try {
      const pi = (sessionData.productIdentity || {}) as JsonRecord;
      const gFamily = String(pi.garmentFamily || "");
      const jobData = (job.job_data || {}) as JsonRecord;
      const hasBottom = (Array.isArray(sessionData.references) ? sessionData.references : []).some((r) => String((r as JsonRecord)?.role || "") === "bottom");
      const cutClass = gFamily === "saree" || !bottomWear.includesBottomWear
        ? "none"
        : effectiveBottomCutClass(bottomWear.cutClass, hasBottom, {
          skuName: String(job.sku_name || ""),
          productDetails: String(jobData.productDetails || ""),
          details: bottomWear.details,
        });
      const isTopOnlyKurti = gFamily === "top_only" || gFamily === "kurta_or_kurti_set";
      const ruleType = gFamily === "saree" ? "fabric_fall" : "bottom_wear_preservation";
      const ruleText = gFamily === "saree"
        ? `Verified saree drape & border continuity (${String(sessionData.category || "saree")})`
        : bottomWear.includesBottomWear
          ? `Verified ${cutClass} silhouette preservation (${String(sessionData.category || "kurta_or_kurti_set")})`
          : isTopOnlyKurti
            ? `Verified top-only kurti proportion preservation (${String(sessionData.category || "kurti")})`
            : `Verified standalone garment styling continuity (${String(sessionData.category || gFamily || "apparel")})`;
      const guidanceText = gFamily === "saree"
        ? "Maintain exact saree drape family, continuous borders, crisp pleat alignment, and zero trousers."
        : cutClass === "farshi"
          ? "Preserve two-leg Farshi salwar with narrow hem from waist side and 6-inch joined panel tapering 4 inches inward from upper hem seam."
          : bottomWear.includesBottomWear
            ? `Preserve exact uploaded ${cutClass} bottom-wear cut, leg width, ankle opening, and motif scale faithfully.`
            : isTopOnlyKurti
              ? "Present standalone top-only kurti with neutral plain styling trousers; never invent a matching set."
              : "Preserve exact uploaded garment silhouette, length, and plain neutral styling coordination; never invent matching lower pieces.";
      const allPosesVerified = poses.length > 0 && completed === poses.length &&
        poses.every((pose) => ["automatically_verified", "human_approved"].includes(String(pose.qa_status || "")));
      const shouldAutoApprove = verifiedQualityScore >= 92 && allPosesVerified;
      const { data: existingRule, error: existingRuleError } = await service.from("learning_outcomes")
        .select("id,usage_count,success_count,effectiveness_score,approved")
        .eq("organization_id", String(job.org_id))
        .eq("rule_type", ruleType)
        .eq("rule_text", ruleText)
        .limit(1)
        .maybeSingle();
      if (existingRuleError) {
        console.error(`Could not query learning_outcomes: ${existingRuleError.message}`);
      } else if (existingRule?.id) {
        const prevUsage = Math.max(0, Number(existingRule.usage_count || 0));
        const nextSuccess = Number(existingRule.success_count || 0) + 1;
        const nextUsage = prevUsage + 1;
        const prevScore = Number(existingRule.effectiveness_score || 0);
        const runningScore = Number((((prevScore * prevUsage) + (verifiedQualityScore / 100)) / nextUsage).toFixed(4));
        const { error: updateRuleError } = await service.from("learning_outcomes").update({
          usage_count: nextUsage,
          success_count: nextSuccess,
          effectiveness_score: runningScore,
          approved: Boolean(existingRule.approved) || shouldAutoApprove,
          updated_at: now,
        }).eq("id", existingRule.id);
        if (updateRuleError) {
          console.error(`Could not update learning_outcomes: ${updateRuleError.message}`);
        }
      } else {
        const { error: insertRuleError } = await service.from("learning_outcomes").insert({
          organization_id: String(job.org_id),
          sku_id: String(job.sku_name || ""),
          rule_type: ruleType,
          rule_text: ruleText,
          trigger_condition: { garment_family: gFamily || "kurta_or_kurti_set", bottom_cut: cutClass, category: String(sessionData.category || "") },
          positive_guidance: guidanceText,
          negative_constraints: cutClass === "farshi" ? ["palazzo", "circular_skirt", "gathered_poncha"] : [],
          effectiveness_score: Number((verifiedQualityScore / 100).toFixed(4)),
          usage_count: 1,
          success_count: 1,
          is_active: true,
          approved: shouldAutoApprove,
        });
        if (insertRuleError) {
          console.error(`Could not insert learning_outcomes: ${insertRuleError.message}`);
        }
      }
    } catch (error) {
      console.error(`Could not record cut-scoped learning outcome: ${errorMessage(error)}`);
    }
  }
  // A sixth frame that automatic QA refused is evidence against that subject and
  // framing. A completed one is not yet evidence for it - only a human keeping
  // it is, which the catalog review paths record.
  const showcasePose = poses.find((pose) => (
    String(pose.pose_type || ((pose.generation_data || {}) as JsonRecord).id || "") === "showcase"
  ));
  if (showcasePose && String(showcasePose.status || "") === "failed") {
    await recordShowcaseFeatureOutcome(service, {
      organizationId: String(job.org_id || ""),
      sessionId: String(job.session_id || ""),
      poseIndex: Number(showcasePose.pose_index || 0),
      poseType: "showcase",
      outcome: "qa_failed",
    });
  }
  if (job.batch_id) {
    const batchId = String(job.batch_id);
    const garmentFamily = String((sessionData.productIdentity as JsonRecord | undefined)?.garmentFamily || "");
    const anchor = poses.find((pose) => Number(pose.pose_index) === 1 && pose.status === "completed" && canUsePoseOneAnchor(garmentFamily, pose.qa_status, Boolean(job.pose_qa))
      && !dnaHoldsForReview(pose.qa_status, jsonRecord(pose.qa_payload).dna));
    if (anchor?.output_url) {
      // Merged in the database for the same reason as the styling plan: a stylist
      // approving a plan at this moment must not lose the anchor, and vice versa.
      const { error: anchorError } = await service.rpc("merge_catalog_memory", {
        p_batch_id: batchId,
        p_patch: { anchorOutputUrl: anchor.output_url, anchorStoragePath: anchor.storage_path, anchorStorageBackend: anchor.storage_backend || "firebase", anchorJobId: job.job_id, anchorQaStatus: anchor.qa_status, anchorDna: jsonRecord(anchor.qa_payload).dna ?? null, anchorGarmentFamily: garmentFamily },
        p_require_absent: null,
      });
      // Stamping the memory as current after a failed merge would claim an anchor
      // the batch does not have, and later colourways would drift from this set
      // with nothing recording why.
      if (anchorError) console.error("Could not record the catalog anchor frame", anchorError.message);
      else await service.from("planning_batches").update({ memory_updated_at: now }).eq("id", batchId);
    }
    const { data: catalogVariants, error: catalogVariantsError } = await service.from("planning_requests").select("generation_status").eq("batch_id", batchId);
    if (catalogVariantsError) console.error(catalogVariantsError.message);
    const completedVariants = (catalogVariants || []).filter((variant) => variant.generation_status === "completed").length;
    const failedVariants = (catalogVariants || []).filter((variant) => variant.generation_status === "failed").length;
    await service.from("planning_batches").update({
      generated_count: completedVariants, failed_count: failedVariants,
      pending_count: Math.max(0, (catalogVariants || []).length - completedVariants - failedVariants), updated_at: now,
    }).eq("id", batchId);
    scheduleBackground(kickCatalogProcessor(batchId));
  }
  scheduleBackground(kickWorker());
}

// Generation plus QA can outlast one lease (vision fallbacks alone may take
// minutes). Without renewal, stale-job recovery requeued the pose while this
// worker was still running and the same image was generated and billed twice.
function startLeaseHeartbeat(jobId: unknown) {
  const timer = setInterval(() => {
    void service.from("generation_jobs")
      .update({ lock_expires_at: new Date(Date.now() + WORKER_LEASE_MS).toISOString() })
      .eq("job_id", String(jobId || ""))
      .in("status", ["processing", "cancelling"])
      .then(({ error }) => { if (error) console.error(`Could not renew worker lease: ${error.message}`); });
  }, WORKER_LEASE_HEARTBEAT_MS);
  return () => clearInterval(timer);
}

// cancelJob finalizes a job while a worker may still be mid-pose. Re-read the
// status before any path puts the job back in the queue, so a stopped job is
// not claimed again and billed for its remaining poses.
async function jobIsStopping(jobId: unknown) {
  const { data, error } = await service.from("generation_jobs").select("status").eq("job_id", String(jobId || "")).maybeSingle();
  if (error) {
    console.error(`Could not re-read job status before requeue: ${error.message}`);
    return false;
  }
  return ["cancelling", "cancelled"].includes(String(data?.status || ""));
}

async function failPoseAndJob(job: JsonRecord, session: JsonRecord, pose: JsonRecord, message: string, failureCode = "pose_consistency_failed") {
  const now = new Date().toISOString();
  reportSentryException(new Error(message), {
    operation: "generation.pose_failed",
    organizationId: String(job.org_id || ""),
    skuId: String(((job.job_data || {}) as JsonRecord).skuId || job.sku_name || ""),
    provider: String(job.provider || ""),
    model: String(job.model || ""),
    tags: {
      job_id: String(job.job_id || ""),
      pose_index: Number(pose.pose_index || 0),
      failure_code: failureCode,
    },
  });
  await service.from("session_generations").update({ status: "failed", qa_status: "failed", error: message.slice(0, 1000), updated_at: now }).eq("session_id", job.session_id).eq("generation_id", pose.generation_id);
  const sessionData = (session.session_data || {}) as JsonRecord;
  const poseData = (pose.generation_data || {}) as JsonRecord;
  const failedCorrections = (Array.isArray(poseData.corrections) ? poseData.corrections.map(String) : [String(poseData.correction || "")])
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (failedCorrections.length) {
    const nextMemory = sessionGenerationMemory(sessionData, {
      corrections: failedCorrections.map((entry) => ({
        poseIndex: Number(pose.pose_index || 0),
        text: entry,
      })),
    });
    const { error: memoryError } = await service.from("catalog_sessions").update({
      session_data: { ...sessionData, generationMemory: nextMemory },
      updated_at: now,
    }).eq("session_id", job.session_id);
    if (memoryError) console.error(`Could not persist failed-pose generation memory: ${memoryError.message}`);
    else session.session_data = { ...sessionData, generationMemory: nextMemory };
  }
  const { data: poses, error: posesError } = await service.from("session_generations").select("*").eq("session_id", job.session_id).order("pose_index");
  if (posesError) console.error(posesError.message);
  const remaining = (poses || []).filter((entry) => entry.status === "queued");
  // Poses 2-5 depend only on the pose 1 identity anchor, never on each other.
  // A later failure therefore keeps the shoot running and the set is delivered
  // partially for review instead of discarding images already paid for.
  if (remaining.length && Number(pose.pose_index) !== 1) {
    if (await jobIsStopping(job.job_id)) {
      await finalizeCancelledJob(job);
      return;
    }
    await Promise.all([
      service.from("generation_jobs").update({
        status: "queued", available_at: now, locked_at: null, lock_expires_at: null,
        failed_poses: (poses || []).filter((entry) => entry.status === "failed").length,
        error_code: failureCode, error_message: message.slice(0, 1000), updated_at: now,
        job_data: { ...((job.job_data as JsonRecord) || {}), detailedStatus: `Pose ${pose.pose_index} failed. Moving to next pose.` },
      }).eq("job_id", job.job_id),
      service.from("planning_requests").update({ generation_status: "queued", error_message: message.slice(0, 1000), updated_at: now }).eq("id", job.planning_request_id),
    ]);
    scheduleBackground(kickWorker(String(job.job_id)));
    return;
  }
  if (remaining.length) {
    const skipped = "Skipped because pose 1 is the identity anchor for the set and could not be produced.";
    await Promise.all(remaining.map((entry) => {
      const history = Array.isArray(entry.regeneration_history) ? entry.regeneration_history as JsonRecord[] : [];
      const last = (history[history.length - 1] || {}) as JsonRecord;
      // A regeneration that never ran goes back to the version it would have replaced, in its earlier state.
      const restore = Boolean(entry.output_url || entry.storage_path) && ["completed", "requires_human_review"].includes(String(last.previousStatus || ""));
      return service.from("session_generations").update(restore
        ? {
          status: String(last.previousStatus), qa_status: String(last.previousQaStatus || "pending"), error: "",
          regeneration_history: [...history.slice(0, -1), { ...last, skipped: true, skippedReason: skipped }], updated_at: now,
        }
        : { status: "failed", qa_status: "failed", error: skipped, updated_at: now }).eq("generation_id", entry.generation_id).eq("status", "queued");
    }));
  }
  const { data: finalPoses, error: finalPosesError } = await service.from("session_generations").select("*").eq("session_id", job.session_id).order("pose_index");
  if (finalPosesError) console.error(finalPosesError.message);
  await finalizeJob({ ...job, actual_cost_usd: Number(job.actual_cost_usd || 0), error_code: failureCode, error_message: message }, session, (finalPoses || []) as JsonRecord[]);
}

// The image behind a QA rejection is already paid for, so it is archived instead of
// discarded: the shoot owner can see exactly what the model produced, judge the
// verdict, and salvage the frame if it is usable. Archiving must never turn a QA
// rejection into a hard upload failure, so any storage error is logged and ignored.
async function archiveRejectedAttempt(args: {
  job: JsonRecord;
  pose: JsonRecord;
  attempt: number;
  generated: { blob: Blob; mimeType: string };
  qa: { reason: string; score: number; failed: string[] };
}): Promise<JsonRecord | null> {
  const storagePath = `organizations/${args.job.org_id}/generated/${args.job.job_id}/rejected/${args.pose.pose_index}-attempt-${args.attempt}-${crypto.randomUUID()}.${extensionForMimeType(args.generated.mimeType)}`;
  // Paid output: one retry for a transient storage error before the copy is given up.
  for (let upload = 1; upload <= 2; upload++) {
    try {
      const stored = await uploadCatalogObject({ orgId: String(args.job.org_id), storagePath, blob: args.generated.blob, mimeType: args.generated.mimeType });
      return {
        attempt: args.attempt, generationEpoch: Number(args.pose.generation_epoch || 1),
        url: stored.downloadUrl, storagePath: stored.storagePath,
        storageBackend: stored.storageBackend,
        mimeType: args.generated.mimeType, reason: args.qa.reason, failed: args.qa.failed,
        score: args.qa.score, createdAt: Date.now(),
      };
    } catch (error) {
      console.error(`Could not archive the QA-rejected attempt (upload ${upload}/2)`, errorMessage(error));
    }
  }
  return null;
}

async function deferPoseRetry(args: {
  job: JsonRecord;
  pose: JsonRecord;
  attempt: number;
  message: string;
  corrections: string[];
  rejectedAttempts: JsonRecord[];
  /** This attempt's failed DNA attribute set, for the next attempt's repeated-defect stop. */
  lastDnaFailed?: JsonRecord | null;
  attemptCost: number;
  qaCost?: number;
  usage?: ProviderUsage;
  providerRequestId?: string;
  error?: unknown;
}) {
  const delayMs = retryDelayMs(args.error, args.attempt);
  const now = new Date().toISOString();
  const availableAt = new Date(Date.now() + delayMs).toISOString();
  const poseData = (args.pose.generation_data || {}) as JsonRecord;
  const retryMessage = `Pose ${args.pose.pose_index} attempt ${args.attempt} will retry after ${availableAt}: ${args.message}`.slice(0, 1000);
  const usagePatch = args.usage
    ? accumulatedUsage(args.pose, args.usage, String(args.providerRequestId || ""), args.attemptCost)
    : {};
  if (await jobIsStopping(args.job.job_id)) {
    // Keep the spend of the attempt that was already in flight, then settle the stop.
    await service.from("generation_jobs").update({
      actual_cost_usd: Number(args.job.actual_cost_usd || 0) + args.attemptCost + Number(args.qaCost || 0), updated_at: now,
    }).eq("job_id", args.job.job_id);
    await finalizeCancelledJob(args.job);
    return { processed: true, cancelled: true, jobId: args.job.job_id, pose: args.pose.pose_index };
  }
  await Promise.all([
    service.from("session_generations").update({
      status: "queued", qa_status: "pending", error: retryMessage,
      attempt_count: args.attempt, updated_at: now,
      generation_data: { ...poseData, corrections: args.corrections, correction: args.corrections.join("\n"), rejectedAttempts: args.rejectedAttempts, lastDnaFailed: args.lastDnaFailed ?? null, retryAvailableAt: availableAt },
      ...usagePatch,
    }).eq("session_id", args.job.session_id).eq("generation_id", args.pose.generation_id),
    service.from("generation_jobs").update({
      status: "queued", available_at: availableAt, locked_at: null, lock_expires_at: null,
      actual_cost_usd: Number(args.job.actual_cost_usd || 0) + args.attemptCost + Number(args.qaCost || 0),
      input_tokens: Number(args.job.input_tokens || 0) + Number(args.usage?.inputTokens || 0),
      input_text_tokens: Number(args.job.input_text_tokens || 0) + Number(args.usage?.inputTextTokens || 0),
      input_image_tokens: Number(args.job.input_image_tokens || 0) + Number(args.usage?.inputImageTokens || 0),
      output_tokens: Number(args.job.output_tokens || 0) + Number(args.usage?.outputTokens || 0),
      total_tokens: Number(args.job.total_tokens || 0) + Number(args.usage?.totalTokens || 0),
      error_code: Number((args.error as { status?: number })?.status || 0) === 429 ? "openai_rate_limited" : "generation_attempt_retry",
      error_message: retryMessage, updated_at: now,
      job_data: { ...((args.job.job_data as JsonRecord) || {}), detailedStatus: `Pose ${args.pose.pose_index} QA failed. Retrying...` },
    }).eq("job_id", args.job.job_id),
    service.from("planning_requests").update({
      generation_status: "queued", error_message: retryMessage, updated_at: now,
    }).eq("id", args.job.planning_request_id),
  ]);
  const targetWakeMs = Date.now() + delayMs + 500;
  scheduleBackground((async () => {
    // Railway Deno.serve persists across delayed retries up to retryDelayMs (max 5m);
    // re-arm in <=120s segments until availableAt is reached so kickWorker never fires early.
    while (Date.now() < targetWakeMs) {
      await sleep(Math.min(120_000, Math.max(0, targetWakeMs - Date.now())));
    }
    await kickWorker(String(args.job.job_id));
  })());
  return { processed: true, deferred: true, jobId: args.job.job_id, pose: args.pose.pose_index, availableAt, error: args.message };
}

async function finalizeCancelledJob(job: JsonRecord, message = "Generation cancelled by the user.") {
  const now = new Date().toISOString();
  const results = await Promise.all([
    service.from("generation_jobs").update({
      status: "cancelled", completed_at: now, locked_at: null, lock_expires_at: null,
      error_code: "cancelled", error_message: message, updated_at: now,
    }).eq("job_id", job.job_id),
    service.from("session_generations").update({
      status: "failed", qa_status: "failed", error: message, updated_at: now,
    }).eq("session_id", job.session_id).in("status", ["queued", "processing"]),
    service.from("catalog_sessions").update({ status: "needs_review", updated_at: now }).eq("session_id", job.session_id),
    service.from("planning_requests").update({
      status: "failed", generation_status: "failed", completion_status: "failed",
      error_message: message, generation_finished_at: now, updated_at: now,
    }).eq("id", job.planning_request_id),
    service.from("catalog_work_items").update({
      generation_status: "failed", generation_completed_at: now,
      qc_status: "needs_review", listing_status: "not_required", updated_at: now,
    }).eq("planning_request_id", job.planning_request_id).in("generation_status", ["queued", "processing", "generating"]),
  ]);
  assertSupabaseResults(results, "Could not finalize the cancelled generation");
  if (job.batch_id) {
    const batchId = String(job.batch_id);
    const { data: variants, error: variantsError } = await service.from("planning_requests").select("generation_status").eq("batch_id", batchId);
    if (variantsError) console.error(variantsError.message);
    const completed = (variants || []).filter((variant) => variant.generation_status === "completed").length;
    const failed = (variants || []).filter((variant) => variant.generation_status === "failed").length;
    await service.from("planning_batches").update({
      generated_count: completed, failed_count: failed,
      pending_count: Math.max(0, (variants || []).length - completed - failed), updated_at: now,
    }).eq("id", batchId);
    scheduleBackground(kickCatalogProcessor(batchId));
  }
  scheduleBackground(kickWorker());
  return { processed: true, cancelled: true, jobId: job.job_id };
}

// --- GRAPH NODE HANDLERS ---
async function handleAiVisualAnalysisNode(node: JsonRecord, sessionId: string) {
  const inputs = node.inputs as JsonRecord;
  const references = inputs.references as ReferenceInput[];
  const { data: batch, error: batchError } = await service.from("planning_batches").select("*").eq("id", inputs.batchId).maybeSingle();
  if (batchError) throw new Error(batchError.message);
  if (!batch) throw new Error("Catalog batch not found for visual analysis.");

  const { data: variant, error: variantError } = await service.from("planning_requests").select("*").eq("id", inputs.variantId).eq("batch_id", inputs.batchId).maybeSingle();
  if (variantError) throw new Error(variantError.message);
  if (!variant) throw new Error("Catalog SKU not found for visual analysis.");
  const settings = (batch?.generation_settings || {}) as JsonRecord;
  const category = String(settings.category || variant?.category || "ethnic/fusion");
  const orgId = String(batch?.organization_id || "");

  const memory = (batch?.catalog_memory || {}) as JsonRecord;
  const baseAnalysis = memory.baseAnalysis as ReturnType<typeof normalizeAnalysis> | undefined;
  const policy = await resolveVisionPolicy(orgId, { purpose: "product_truth", garmentFamily: category });

  // Token optimization: If base product analysis already exists for the batch, extract colorway only
  if (baseAnalysis && baseAnalysis.productIdentity?.garmentFamily) {
    const loadedRefs = await loadAvailableReferences(collapseDuplicateUploads(colorwayCheckReferences(references)), orgId, category, { retainBlob: false });
    if (loadedRefs.length > 0) {
      const manifest = loadedRefs.map((reference, index) => ({ number: index + 1, role: roleLabel(reference.role) }));
      const parts: JsonRecord[] = [
        ...loadedRefs.flatMap((reference, index) => ([
          { text: `IMAGE ${index + 1}: ${roleLabel(reference.role)}` },
          { inlineData: { mimeType: reference.mimeType, data: reference.base64 } },
        ])),
        {
          text: buildColorwayAnalysisPrompt({
            skuName: String(variant?.sku_name || "Variant"),
            garmentFamily: baseAnalysis.productIdentity.garmentFamily,
            referenceManifest: manifest,
            baseMainColor: baseAnalysis.productIdentity.mainColor,
            baseSecondaryColors: baseAnalysis.productIdentity.secondaryColors,
          }),
        },
      ];
      releaseLoadedReferences(loadedRefs);
      let result: VisionResult;
      try {
        result = await visionLimiter.run(() => visionJson(policy, parts));
      } finally {
        releaseLoadedReferences(loadedRefs);
        parts.length = 0;
      }
      // Only repaint the collection's garment truth when this SKU really is that
      // garment in another colour. Anything else falls through to the full
      // analysis below, which reads the variant's own references properly.
      const delta = colorwayDeltaIsSafe(result.json);
      if (delta.safe) {
        const merged = mergeVariantColorways(baseAnalysis, result.json, String(variant?.sku_name || ""));
        return {
          analysisResult: merged,
          usage: result.raw.usageMetadata || result.raw.usage,
          policy: visionPolicySnapshot(policy, result.attempts),
          isColorwayDelta: true,
        };
      }
      console.log(`Colorway shortcut declined for ${String(variant?.sku_name || "variant")}: ${delta.differences.join("; ") || "structure match not confirmed"}`);
    }
  }

  const rawHasModelReference = hasExplicitModelIdentity(references);
  const useStyleAsModelFace = hasCollapsedModelIdentity(references);
  const promptStatic = {
    housePreferences: await stylingPreferenceBrief(orgId, category),
    fashionKnowledge: await fashionKnowledgeBrief(
      orgId,
      category,
      "",
      explicitBottomCutHint(
        settings.bottomWear ?? settings.bottomWearMode,
        variant?.product_description,
        variant?.sku_name,
      ),
    ),
    analysisLearning: await analysisLearningBrief(orgId, category),
    showcaseFeedback: await showcaseFeedbackBrief(orgId, category),
  };
  const result = await visionLimiter.run(async () => {
    const { manifest, parts } = await loadVisionReferenceParts(
      references,
      orgId,
      String(inputs.category || ""),
      { useStyleAsModelFace, hasModelReference: rawHasModelReference },
    );
    parts.push({ text: buildCombinedAnalysisPrompt({
      skuName: String(variant?.sku_name), productDetails: String(variant?.product_description || ""), category,
      modelDirection: String(settings.modelDirection || ""), sceneDirection: String(settings.sceneDirection || ""), referenceManifest: manifest,
      ...promptStatic,
      hasModelReference: rawHasModelReference,
      useStyleAsModelFace,
    }) });
    try {
      return await visionJson(policy, parts);
    } finally {
      parts.length = 0;
    }
  });
  const normalized = normalizeAnalysis(result.json, category, {
    bottomWearMode: settings.bottomWear ?? settings.bottomWearMode,
    skuName: String(variant?.sku_name || ""),
    productDetails: String(variant?.product_description || ""),
    modelDirection: String(settings.modelDirection || ""),
    hasBottomReference: references.some((reference) => reference.role === "bottom"),
  });

  // Store baseAnalysis into catalog_memory
  try {
    if (batch.id) {
      await service.rpc("merge_catalog_memory", {
        p_batch_id: String(batch.id),
        p_patch: {
          baseAnalysis: normalized,
          baseGarmentFamily: normalized.productIdentity.garmentFamily,
          baseAnalysisVariantId: variant.id,
        },
        p_require_absent: "baseAnalysis",
      });
    }
  } catch (err) {
    console.error("Could not save baseAnalysis in catalog memory:", errorMessage(err));
  }
  
  return { analysisResult: normalized, usage: result.raw.usageMetadata || result.raw.usage, policy: visionPolicySnapshot(policy, result.attempts), isColorwayDelta: false };
}
async function handleProductTruthNode(node: JsonRecord, sessionId: string) {
  const { data: edges, error: edgesError } = await service.from("generation_flow_edges").select("source_node_id").eq("target_node_id", node.id);
  if (edgesError) console.error(edgesError.message);
  const sourceId = edges?.[0]?.source_node_id;
  const { data: sourceNode, error: sourceNodeError } = await service.from("generation_flow_nodes").select("outputs").eq("id", sourceId).maybeSingle();
  if (sourceNodeError) throw new Error(sourceNodeError.message);
  
  const analysisResult = (sourceNode?.outputs as JsonRecord)?.analysisResult as ReturnType<typeof normalizeAnalysis>;
  
  // Update session with product truth
  const { data: session, error: sessionError } = await service.from("catalog_sessions").select("session_data").eq("session_id", sessionId).single();
  if (sessionError) throw new Error(sessionError.message);
  const sessionData = (session?.session_data as JsonRecord) || {};
  sessionData.productIdentity = analysisResult?.productIdentity;
  await service.from("catalog_sessions").update({ session_data: sessionData }).eq("session_id", sessionId);

  return { productIdentity: analysisResult?.productIdentity };
}

async function handleMemoryAndPlanningNode(node: JsonRecord, sessionId: string) {
  const inputs = node.inputs as JsonRecord;
  const batchId = String(inputs.batchId);
  const variantId = String(inputs.variantId);
  
  // Find original analysis
  const { data: analysisNodes, error: analysisNodesError } = await service.from("generation_flow_nodes").select("outputs").eq("session_id", sessionId).eq("node_type", "ai_visual_analysis");
  if (analysisNodesError) console.error(analysisNodesError.message);
  const analysisResult = (analysisNodes?.[0]?.outputs as JsonRecord)?.analysisResult as ReturnType<typeof normalizeAnalysis>;

  const { data: proposalBatch, error: proposalBatchError } = await service.from("planning_batches").select("catalog_memory, status, queue_status").eq("id", batchId).maybeSingle();
  if (proposalBatchError) throw new Error(proposalBatchError.message);
  let normalized = analysisResult;
  
  if (!((proposalBatch?.catalog_memory || {}) as JsonRecord).stylingPlan) {
    const { count: generatedAlready } = await service.from("planning_requests")
      .select("id", { count: "exact", head: true }).eq("batch_id", batchId).eq("generation_status", "completed");
    
    await proposeCatalogStylingPlan(batchId, { catalog_memory: proposalBatch?.catalog_memory || {} } as JsonRecord, normalized.stylingPlan, variantId, normalized.posePlan);
    if (!generatedAlready) {
      await service.rpc("save_catalog_styling_plan", { p_batch_id: batchId, p_plan: normalized.stylingPlan, p_approve: false, p_member_id: null });
    } else {
      await service.rpc("save_catalog_styling_plan", { p_batch_id: batchId, p_plan: normalized.stylingPlan, p_approve: true, p_member_id: null });
    }
  }

  const { data: freshBatch, error: freshBatchError } = await service.from("planning_batches").select("catalog_memory").eq("id", batchId).maybeSingle();
  if (freshBatchError) throw new Error(freshBatchError.message);
  const freshMemory = { catalog_memory: freshBatch?.catalog_memory || {} } as JsonRecord;
  
  if (stylingPlanApproval(freshMemory).blocked) {
    await service.from("planning_batches").update({
      schedule_status: "awaiting_styling_approval", queue_status: "idle",
      schedule_error: "Review and approve the catalogue styling plan to start generating.",
      updated_at: new Date().toISOString(),
    }).eq("id", batchId);

    await service.from("catalog_sessions").update({ status: "ready", updated_at: new Date().toISOString() }).eq("session_id", sessionId);
    // Halt the orchestrator for this session by throwing an error that pauses it,
    // or by intentionally returning failed (but really it should just wait).
    // For V2, we mark it failed with a specific message. When approved, it gets retried.
    const pause = new Error("Awaiting styling approval. The graph is paused.") as Error & { code?: string };
    pause.code = "styling_approval_pause";
    throw pause;
  }

  normalized = applyCatalogMemory(freshMemory, normalized);

  // Update session data
  const { data: session, error: sessionError } = await service.from("catalog_sessions").select("session_data").eq("session_id", sessionId).single();
  if (sessionError) throw new Error(sessionError.message);
  const sessionData = (session?.session_data as JsonRecord) || {};
  sessionData.creativeDirection = normalized.creativeDirection;
  sessionData.modelIdentity = normalized.modelIdentity;
  sessionData.stylingPlan = normalized.stylingPlan;
  sessionData.posePlan = normalized.posePlan;
  if (normalized.posePlanning) sessionData.posePlanning = normalized.posePlanning;
  else delete sessionData.posePlanning;
  await service.from("catalog_sessions").update({ session_data: sessionData }).eq("session_id", sessionId);

  return { stylingPlan: normalized.stylingPlan, posePlan: normalized.posePlan };
}
async function handlePoseReferenceNode(node: JsonRecord, sessionId: string) { 
  const inputs = node.inputs as JsonRecord;
  return { poseIndex: inputs.poseIndex, referencesLoaded: true }; 
}
async function handlePromptCompilationNode(node: JsonRecord, sessionId: string) { 
  const inputs = node.inputs as JsonRecord;
  return { compiledPrompt: `Generate pose ${inputs.poseIndex} using the styled memory.` }; 
}
async function handleGptImage2Node(_node: JsonRecord, _sessionId: string): Promise<never> {
  throw new Error("This legacy node-graph session cannot emit a verified catalog asset. Restart the SKU from Catalog Production.");
}
async function handleGeminiQaNode(_node: JsonRecord, _sessionId: string): Promise<never> {
  throw new Error("This legacy node-graph session cannot emit a verified QA result. Restart the SKU from Catalog Production.");
}
async function handleFinalImageNode(node: JsonRecord, sessionId: string) { 
  const inputs = node.inputs as JsonRecord;
  // Find output URL from GPT node
  const { data: edges, error: edgesError } = await service.from("generation_flow_edges").select("source_node_id").eq("target_node_id", node.id);
  if (edgesError) console.error(edgesError.message);
  if (edges && edges.length > 0) {
    const { data: sourceNode, error: sourceNodeError } = await service.from("generation_flow_nodes").select("outputs").eq("id", edges[0].source_node_id).single();
    if (sourceNodeError) throw new Error(sourceNodeError.message);
    if (sourceNode?.outputs?.outputUrl) {
      await service.from("session_generations").update({
        status: "completed", output_url: sourceNode.outputs.outputUrl, storage_path: sourceNode.outputs.outputUrl, updated_at: new Date().toISOString()
      }).eq("session_id", sessionId).eq("pose_index", inputs.poseIndex);
    }
  }
  return { finalized: true }; 
}
async function handleLearningNode(node: JsonRecord, sessionId: string) { 
  const inputs = node.inputs as JsonRecord;
  
  // Update planning request to completed to finish the generation lifecycle
  const { data: session, error: sessionError } = await service.from("catalog_sessions").select("planning_request_id").eq("session_id", sessionId).single();
  if (sessionError) throw new Error(sessionError.message);
  if (session?.planning_request_id) {
    const { data: planningRequest, error: planningRequestError } = await service.from("planning_requests").select("batch_id").eq("id", session.planning_request_id).maybeSingle();
    if (planningRequestError) throw new Error(planningRequestError.message);
    const completedAt = new Date().toISOString();
    const completionUpdates = await Promise.all([
      service.from("planning_requests").update({ 
        status: "completed",
        generation_status: "completed",
        completion_status: "completed",
        generation_finished_at: completedAt,
        updated_at: completedAt,
      }).eq("id", session.planning_request_id),
      service.from("catalog_sessions").update({
        status: "completed",
        updated_at: completedAt,
      }).eq("session_id", sessionId),
      service.from("catalog_work_items").update({
        generation_status: "completed",
        generation_completed_at: completedAt,
        qc_status: "needs_review",
        listing_status: "pending",
      }).eq("planning_request_id", session.planning_request_id)
    ]);
    const completionError = completionUpdates.find((result) => result.error)?.error;
    if (completionError) throw new Error(completionError.message);
    if (planningRequest?.batch_id) scheduleBackground(kickCatalogProcessor(String(planningRequest.batch_id)));
  }

  return { learned: true, catalogUpdated: true }; 
}

async function processNode(request: Request, args: JsonRecord) {
  assertInternal(request);
  const sessionId = String(args.sessionId || "");
  if (!sessionId) return { processed: false, reason: "missing_session" };

  const { data: allNodes, error: allNodesError } = await service.from("generation_flow_nodes").select("*").eq("session_id", sessionId);
  if (allNodesError) console.error(allNodesError.message);
  const { data: allEdges, error: allEdgesError } = await service.from("generation_flow_edges").select("*").eq("session_id", sessionId);
  if (allEdgesError) console.error(allEdgesError.message);
  
  if (!allNodes || !allNodes.length) return { processed: false, reason: "no_nodes" };
  
  const completedNodeIds = new Set(allNodes.filter((n) => n.status === "completed").map((n) => n.id));
  const runningNodeIds = new Set(allNodes.filter((n) => n.status === "running").map((n) => n.id));
  
  const runnableNodes = allNodes.filter((node) => {
    if (node.status !== "pending") return false;
    const incomingEdges = allEdges?.filter((e) => e.target_node_id === node.id) || [];
    return incomingEdges.every((e) => completedNodeIds.has(e.source_node_id));
  });

  if (!runnableNodes.length) {
    if (runningNodeIds.size === 0) {
      const hasFailed = allNodes.some((n) => n.status === "failed");
      if (!hasFailed) {
        await service.from("catalog_sessions").update({ status: "completed", updated_at: new Date().toISOString() }).eq("session_id", sessionId);
      }
    }
    return { processed: false, reason: "no_runnable_nodes" };
  }

  const targetNode = runnableNodes[0];
  const { data: claimed, error: claimError } = await service.from("generation_flow_nodes")
    .update({ status: "running", started_at: new Date().toISOString() })
    .eq("id", targetNode.id)
    .eq("status", "pending")
    .select()
    .maybeSingle();

  if (!claimed || claimError) return { processed: false, reason: "claim_failed" };

  try {
    let result = {};
    if (claimed.node_type === "ai_visual_analysis") result = await handleAiVisualAnalysisNode(claimed, sessionId);
    else if (claimed.node_type === "product_truth") result = await handleProductTruthNode(claimed, sessionId);
    else if (claimed.node_type === "memory_and_planning") result = await handleMemoryAndPlanningNode(claimed, sessionId);
    else if (claimed.node_type === "pose_reference") result = await handlePoseReferenceNode(claimed, sessionId);
    else if (claimed.node_type === "prompt_compilation") result = await handlePromptCompilationNode(claimed, sessionId);
    else if (claimed.node_type === "gpt_image_2") result = await handleGptImage2Node(claimed, sessionId);
    else if (claimed.node_type === "gemini_qa") result = await handleGeminiQaNode(claimed, sessionId);
    else if (claimed.node_type === "final_image") result = await handleFinalImageNode(claimed, sessionId);
    else if (claimed.node_type === "learning") result = await handleLearningNode(claimed, sessionId);
    else throw new Error(`Unknown node type: ${claimed.node_type}`);

    await service.from("generation_flow_nodes").update({ 
      status: "completed", 
      outputs: { ...claimed.outputs, ...result },
      completed_at: new Date().toISOString() 
    }).eq("id", claimed.id);

    scheduleBackground(kickNodeOrchestrator(sessionId));
    return { processed: true, nodeId: claimed.id };
  } catch (err) {
    const failureMessage = errorMessage(err);
    await service.from("generation_flow_nodes").update({
      status: "failed", 
      error_message: failureMessage,
      completed_at: new Date().toISOString() 
    }).eq("id", claimed.id);
    if ((err as any)?.code !== "styling_approval_pause") {
      const failedAt = new Date().toISOString();
      const { data: session } = await service.from("catalog_sessions").select("planning_request_id").eq("session_id", sessionId).maybeSingle();
      let batchId = "";
      if (session?.planning_request_id) {
        const { data: planningRequest } = await service.from("planning_requests").select("batch_id").eq("id", session.planning_request_id).maybeSingle();
        batchId = String(planningRequest?.batch_id || "");
        await Promise.all([
          service.from("planning_requests").update({
            status: "failed", generation_status: "failed", completion_status: "failed",
            error_message: failureMessage, generation_finished_at: failedAt, updated_at: failedAt,
          }).eq("id", session.planning_request_id),
          service.from("catalog_work_items").update({
            generation_status: "failed", generation_completed_at: failedAt, qc_status: "needs_review",
          }).eq("planning_request_id", session.planning_request_id),
        ]);
      }
      await service.from("catalog_sessions").update({ status: "failed", updated_at: failedAt }).eq("session_id", sessionId);
      if (batchId) scheduleBackground(kickCatalogProcessor(batchId));
    }
    return { processed: false, reason: "node_failed", error: failureMessage };
  }
}


async function resolvePoseReferences(job: JsonRecord, sessionData: JsonRecord, pose: JsonRecord) {
  const sourceInputs = (Array.isArray(sessionData.references) ? sessionData.references : []) as ReferenceInput[];
  const garmentFamily = String((sessionData.productIdentity as JsonRecord | undefined)?.garmentFamily || "");
  const storedPoseData = (pose.generation_data || {}) as JsonRecord;
  const poseData = { ...(storedPoseData as StudioPose), poseNumber: Number(pose.pose_index) } as StudioPose & { poseNumber: number };
  const candidates = poseReferenceCandidates(sourceInputs, poseData.id, garmentFamily, poseData.primaryReference);
  // Image generation posts the blobs as multipart form data. Only Gemini QA
  // needs the inline base64 copy, so a QA-disabled shoot never pays for it.
  const referenceLoadOptions = { encodeBase64: Boolean(job.pose_qa) || storedPoseData.poseQaRequested === true };
  // Provide the front anchor to the back pose for model identity and background
  // continuity. The generation prompt explicitly instructs the LLM not to use
  // it as a garment geometry source for the back pose. This lookup shares no
  // state with the reference downloads, so the two run together.
  const anchorLookup = async () => {
    let { data: anchorPose } = Number(pose.pose_index) > 1
      ? await service.from("session_generations").select("output_url,storage_path,storage_backend,title,qa_status,qa_payload").eq("session_id", job.session_id).eq("pose_index", 1).eq("status", "completed").maybeSingle()
      : { data: null };
    if (!anchorPose?.output_url && !anchorPose?.storage_path && job.batch_id) {
      const { data: batchRow, error: batchRowError } = await service.from("planning_batches").select("catalog_memory").eq("id", String(job.batch_id)).maybeSingle();
      if (batchRowError) throw new Error(batchRowError.message);
      const memory = (batchRow?.catalog_memory || {}) as JsonRecord;
      if ((memory.anchorOutputUrl || memory.anchorStoragePath) && canUsePoseOneAnchor(garmentFamily, memory.anchorQaStatus, Boolean(job.pose_qa))) {
        anchorPose = { output_url: String(memory.anchorOutputUrl || ""), storage_path: String(memory.anchorStoragePath || ""), storage_backend: String(memory.anchorStorageBackend || "firebase"), title: "catalog anchor", qa_status: String(memory.anchorQaStatus || ""), qa_payload: { dna: memory.anchorDna } };
      }
    }
    // A Pose 1 the DNA gate kept only for human review never anchors poses 2-6 (even with QA off).
    if (anchorPose && (!canUsePoseOneAnchor(garmentFamily, anchorPose.qa_status, Boolean(job.pose_qa)) || dnaHoldsForReview(anchorPose.qa_status, jsonRecord(anchorPose.qa_payload).dna))) return null;
    return anchorPose;
  };
  let [loadedReferences, anchorPose] = await Promise.all([
    loadAvailableReferences(candidates, String(job.org_id), garmentFamily, referenceLoadOptions),
    anchorLookup(),
  ]);
  if (loadedReferences.length < candidates.length && candidates.length < sourceInputs.length) {
    // An optional candidate was unavailable. Fall back to the complete set so the
    // selector can promote the same replacement it would have chosen before this
    // pose-scoped fast path existed.
    loadedReferences = await loadAvailableReferences(sourceInputs, String(job.org_id), garmentFamily, referenceLoadOptions);
  }
  const approved: LoadedReference[] = [];
  if (anchorPose?.output_url || anchorPose?.storage_path) {
    const loaded = await loadReference({
      role: "approved_pose", downloadUrl: anchorPose.output_url, storagePath: anchorPose.storage_path, storageBackend: anchorPose.storage_backend as CatalogStorageBackend,
      hash: smallHash(String(anchorPose.output_url || anchorPose.storage_path)), filename: "approved-pose-1", mimeType: "", size: 0,
    }, String(job.org_id), referenceLoadOptions);
    loaded.filename = `approved-pose-1.${extensionForMimeType(loaded.mimeType)}`;
    approved.push(loaded);
  }
  const selected = selectReferences(loadedReferences, approved, poseData.id, garmentFamily, MAX_REFERENCES, poseData.primaryReference);
  const authoritativeBackReference = poseData.id === "back"
    ? selected.find((reference) => isDirectBackProductRole(reference.role)) || null
    : null;
  if (poseData.id === "back" && !authoritativeBackReference) {
    throw new Error("The true back pose requires the current uploaded back product reference. Reanalyse or replace the back image before generation.");
  }
  return { loadedReferences, approved, poseData, selected, authoritativeBackReference, storedPoseData };
}

function selectedReferenceManifest(selected: LoadedReference[], poseData: StudioPose & { poseNumber: number }) {
  return selected.map((reference, index) => ({
    imageNumber: index + 1,
    role: reference.role,
    referenceId: String(reference.id || ""),
    hash: String(reference.hash || ""),
    filename: String(reference.filename || ""),
    storagePath: String(reference.storagePath || ""),
    storageBackend: String(reference.storageBackend || ""),
    authority: poseData.id === "back" && isDirectBackProductRole(reference.role)
      ? "true_back_product_authority"
      : "selected_reference",
  }));
}

function appendReferenceManifest(
  storedPoseData: JsonRecord,
  args: { attempt: number; generationEpoch: number; pose: StudioPose & { poseNumber: number }; selected: LoadedReference[] },
) {
  const existing = Array.isArray(storedPoseData.referenceManifests)
    ? storedPoseData.referenceManifests.filter((entry): entry is JsonRecord => Boolean(entry && typeof entry === "object" && !Array.isArray(entry)))
    : [];
  const next = {
    attempt: args.attempt,
    generationEpoch: args.generationEpoch,
    selectedAt: new Date().toISOString(),
    poseId: args.pose.id,
    poseNumber: args.pose.poseNumber,
    references: selectedReferenceManifest(args.selected, args.pose),
  };
  const withoutCurrent = existing.filter((entry) => (
    Number(entry.attempt || 0) !== args.attempt || Number(entry.generationEpoch || 0) !== args.generationEpoch
  ));
  return [...withoutCurrent, next].slice(-20);
}

async function compilePosePrompt(
  job: JsonRecord,
  session: JsonRecord,
  sessionData: JsonRecord,
  pose: JsonRecord,
  poseData: StudioPose & { poseNumber: number },
  selected: LoadedReference[],
  storedPoseData: JsonRecord,
) {
  const requestedCorrection = String(pose.regeneration_instructions || "").trim();
  let qaCorrections = (Array.isArray(storedPoseData.corrections)
    ? storedPoseData.corrections.map(String)
    : [String(storedPoseData.correction || "")]).map((entry) => entry.trim()).filter(Boolean);
  // Keep retry context bounded. Earlier attempts remain in rejectedAttempts
  // audit history, rather than consuming prompt space for a fresh image.
  if (qaCorrections.length > 1) qaCorrections = [qaCorrections[qaCorrections.length - 1]];
  const promptCorrection = () => [
    ...qaCorrections,
    requestedCorrection ? `USER REGENERATION INSTRUCTION (apply only if compatible with original product truth): ${requestedCorrection}` : "",
  ].filter(Boolean).join("\n");

  const currentProductIdentity = (sessionData.productIdentity || {}) as JsonRecord;
  const currentGarmentFamily = String(currentProductIdentity.garmentFamily || "");
  const hasBottomRef = selected.some((ref) => ref.role === "bottom");
  const bottomPresentation = resolveBottomWearPresentation({
    mode: sessionData.bottomWearMode ?? (job.job_data as JsonRecord | undefined)?.bottomWearMode,
    productIdentity: currentProductIdentity,
    skuName: String((job.job_data as JsonRecord)?.skuName || job.sku_name || ""),
    productDetails: String((job.job_data as JsonRecord)?.productDetails || ""),
    hasBottomReference: hasBottomRef,
  });
  const currentBottomCutClass = currentGarmentFamily === "saree" || !bottomPresentation.includesBottomWear
    ? "none"
    : effectiveBottomCutClass(bottomPresentation.cutClass, hasBottomRef, {
      skuName: String((job.job_data as JsonRecord)?.skuName || job.sku_name || ""),
      productDetails: String((job.job_data as JsonRecord)?.productDetails || ""),
      details: bottomPresentation.details,
    });
  // Legacy generation_learnings intentionally never enters this query. It is
  // an observation ledger containing failed and unavailable-QA jobs. Only a
  // reviewed rule may be advisory, and product-specific guidance additionally
  // requires the exact current reference fingerprint.
  // Independent advisory lookups run together in parallel.
  const [learningRulesResult, learningOutcomesResult, fashionKnowledge] = await Promise.all([
    service.from("generation_learning_rules")
      .select("id,organization_id,garment_family,product_category,pose_id,scope,rule_kind,reference_fingerprint,guidance,status,approved_by_member_id,approved_at")
      .eq("organization_id", String(job.org_id))
      .eq("status", "approved")
      .eq("garment_family", currentGarmentFamily)
      .eq("product_category", String(sessionData.category || ""))
      .order("updated_at", { ascending: false })
      .limit(30),
    service.from("learning_outcomes")
      .select("id,organization_id,sku_id,rule_type,rule_text,trigger_condition,positive_guidance,effectiveness_score,is_active,approved")
      .eq("organization_id", String(job.org_id))
      .eq("is_active", true)
      .eq("approved", true)
      .order("effectiveness_score", { ascending: false })
      .limit(20),
    fashionKnowledgeBrief(
      String(job.org_id),
      String(sessionData.category || ""),
      currentGarmentFamily,
      currentBottomCutClass,
    ),
  ]);
  let learningRows: JsonRecord[] = [];
  if (learningRulesResult.error) {
    // Learning is optional advice. A migration rollout or read outage must not
    // block a paid job; source references remain sufficient to generate.
    console.error(`Could not load approved generation learning rules: ${learningRulesResult.error.message}`);
  } else {
    learningRows = (learningRulesResult.data || []) as JsonRecord[];
  }
  const learningSelection = selectReusableLearningRules(learningRows, {
    organizationId: String(job.org_id), garmentFamily: currentGarmentFamily,
    productCategory: String(sessionData.category || ""), poseType: poseData.id,
    referenceFingerprint: String(session.reference_hash || ""),
  });
  const outcomeSelection = learningOutcomesResult.error
    ? { ids: [], guidance: "" }
    : selectApprovedLearningOutcomes((learningOutcomesResult.data || []) as JsonRecord[], {
      organizationId: String(job.org_id),
      garmentFamily: currentGarmentFamily,
      bottomCutClass: currentBottomCutClass,
    });
  const combinedLearnings = learningSelection.guidance && outcomeSelection.guidance
    ? `${learningSelection.guidance.slice(0, 430)}\n${outcomeSelection.guidance.slice(0, 430)}`
    : [learningSelection.guidance, outcomeSelection.guidance].filter(Boolean).join("\n");

  const sessionRefs = Array.isArray(sessionData.references)
    ? (sessionData.references as ReferenceInput[])
    : [];
  const useStyleReferenceAsModelIdentity =
    !selected.some((reference) => reference.role === "model_identity") &&
    hasCollapsedModelIdentity(sessionRefs);

  const prompt = composeGenerationPrompt({
    skuName: String((job.job_data as JsonRecord)?.skuName || job.sku_name || "Untitled product"),
    productDetails: String((job.job_data as JsonRecord)?.productDetails || ""), pose: poseData, session: sessionData,
    references: selected, correction: promptCorrection(), learnings: combinedLearnings, fashionKnowledge,
    bottomWearMode: sessionData.bottomWearMode ?? (job.job_data as JsonRecord | undefined)?.bottomWearMode,
    aspectRatio: String(job.aspect_ratio || "3:4"),
    useStyleReferenceAsModelIdentity,
    generationMemory: formatGenerationMemoryBrief({
      references: selected,
      useStyleReferenceAsModelIdentity,
      posePlanning: sessionData.posePlanning,
      memory: sessionGenerationMemory(sessionData, {
        references: selected,
        referenceFingerprint: String(session.reference_hash || ""),
      }),
    }),
  });
  return { prompt, qaCorrections, learningRuleIds: learningSelection.ruleIds };
}


async function processWorker(request: Request, args: JsonRecord) {
  assertInternal(request);
  const job = await nextJob(args) as JsonRecord | null;
  if (!job) return { processed: false };
  if (job.status === "cancelling") {
    return finalizeCancelledJob(job);
  }
  const { data: session, error: sessionError } = await service.from("catalog_sessions").select("*").eq("session_id", job.session_id).single();
  if (sessionError || !session) throw new Error("The generation session is missing.");
  const { data: pose, error: poseError } = await service.from("session_generations").select("*").eq("session_id", job.session_id).eq("status", "queued").order("pose_index").limit(1).maybeSingle();
  if (poseError) throw new Error(poseError.message);
  if (!pose) {
    const { data: poses, error: posesError } = await service.from("session_generations").select("*").eq("session_id", job.session_id).order("pose_index");
    if (posesError) console.error(posesError.message);
    await finalizeJob(job, session, (poses || []) as JsonRecord[]);
    return { processed: true, completed: true, jobId: job.job_id };
  }
  const sessionData = session.session_data as JsonRecord;

  // Organization budget pre-flight. The read is independent of reference
  // loading, so it is started here and awaited once both are in flight.
  const budgetCheck = (async () => {
    const { data: budget } = await service.from("organization_budgets").select("*").eq("organization_id", job.org_id).eq("is_enabled", true).maybeSingle();
    if (!budget) return "";
    const startOfDay = new Date();
    startOfDay.setUTCHours(0, 0, 0, 0);
    const { data: runs, error: runsError } = await service.from("ai_runs")
      .select("cost_usd")
      .eq("organization_id", job.org_id)
      .gte("created_at", startOfDay.toISOString());
    if (runsError || !runs) return "";
    const todaySpend = runs.reduce((sum, run) => sum + Number(run.cost_usd || 0), 0);
    if (todaySpend < Number(budget.daily_limit)) return "";
    return `Organization daily AI budget limit ($${budget.daily_limit}) exceeded. Today's spend: $${todaySpend.toFixed(2)}.`;
  })().catch((error) => {
    // A budget read outage must not silently block a queued job.
    console.error(`Could not evaluate the organization AI budget: ${errorMessage(error)}`);
    return "";
  });

  // Run the corrected v14 Product Truth gate before changing workflow state or
  // making any paid provider request. This also protects queued v13 jobs that
  // existed before the cache-version migration.
  try {
    assertSareeGenerationReady(sessionData);
  } catch (error) {
    const message = errorMessage(error);
    await failPoseAndJob(job, session, pose, message, "saree_analysis_incomplete");
    return { processed: true, jobId: job.job_id, pose: pose.pose_index, status: "failed", error: message };
  }
  // A generation job is an immutable snapshot of the approved organization
  // policy. Validate it again at the paid-provider boundary so legacy or
  // malformed database rows cannot invoke an arbitrary model.
  let imageGenerationRoute: NormalizedAiModelRoute;
  try {
    imageGenerationRoute = assertAllowedAiModelRoute({
      provider: String(job.provider || "openai"),
      model: String(job.model || OPENAI_MODEL),
      thinkingLevel: "none",
    }, "image_generation");
  } catch {
    const message = "This generation job has an unsupported image provider or model. Requeue it after selecting an approved OpenAI GPT Image model in Administration.";
    await failPoseAndJob(job, session, pose, message, "image_generation_policy_invalid");
    return { processed: true, jobId: job.job_id, pose: pose.pose_index, status: "failed", error: message };
  }
  // Resolve (and for Pose 3 validate) source evidence before changing a pose to
  // processing. A missing/replaced rear reference must fail transparently and
  // never leave a job looking like it is spending time or provider credits.
  let resolvedPoseReferences: Awaited<ReturnType<typeof resolvePoseReferences>>;
  let budgetBlock = "";
  let approvedDnaRow: ApprovedProductDnaRow | null = null;
  try {
    [resolvedPoseReferences, budgetBlock, approvedDnaRow] = await Promise.all([
      resolvePoseReferences(job, sessionData, pose),
      budgetCheck,
      approvedProductDnaRow(String(job.org_id), String((job.job_data as JsonRecord | undefined)?.skuId || "")),
    ]);
  } catch (error) {
    const message = errorMessage(error);
    await failPoseAndJob(job, session, pose, message, "reference_preflight_failed");
    return { processed: true, jobId: job.job_id, pose: pose.pose_index, status: "failed", error: message };
  }
  if (budgetBlock) {
    await failPoseAndJob(job, session, pose, budgetBlock, "budget_exceeded");
    return { processed: true, jobId: job.job_id, pose: pose.pose_index, status: "failed", error: budgetBlock };
  }
  const { loadedReferences, approved, poseData, selected, authoritativeBackReference, storedPoseData } = resolvedPoseReferences;
  // QA follows the job, or this pose alone when its regeneration asked for it.
  const poseQaEnabled = Boolean(job.pose_qa) || storedPoseData.poseQaRequested === true;
  // The SKU text compilePosePrompt hands composeGenerationPrompt, reused by QA and the DNA check.
  const skuText = {
    skuName: String((job.job_data as JsonRecord | undefined)?.skuName || job.sku_name || "Untitled product"),
    productDetails: String((job.job_data as JsonRecord | undefined)?.productDetails || ""),
    bottomWearMode: sessionData.bottomWearMode ?? (job.job_data as JsonRecord | undefined)?.bottomWearMode,
  };
  // A person-approved Product DNA V2 version of this SKU joins this attempt's product
  // truth for the prompt, QA and the DNA check (lib/productDnaLock.ts). productSession
  // is a copy: sessionData is what gets saved back to the session row.
  const dnaLock = productDnaLock(approvedDnaRow, sessionData.productIdentity, {
    farshi: isFarshiGeneration({ session: sessionData, ...skuText, references: selected }),
  });
  const productSession: JsonRecord = dnaLock.applied ? { ...sessionData, productIdentity: dnaLock.productIdentity } : sessionData;
  if (dnaLock.applied) {
    storedPoseData.appliedProductDna = { version: dnaLock.version, invariants: dnaLock.invariants, prohibitions: dnaLock.prohibitions };
  } else {
    // Pose data persists across attempts: never leave an earlier attempt's lock on record.
    delete storedPoseData.appliedProductDna;
    if (approvedDnaRow) console.info(`Approved Product DNA not applied to job ${job.job_id}: ${dnaLock.reason}`);
  }
  const attempt = Number(pose.attempt_count || 0) + 1;
  if (attempt > MAX_GENERATION_ATTEMPTS) {
    await failPoseAndJob(job, session, pose, `Pose ${pose.pose_index} exhausted ${MAX_GENERATION_ATTEMPTS} generation attempts.`);
    return { processed: true, jobId: job.job_id, pose: pose.pose_index, status: "failed" };
  }
  const now = new Date().toISOString();
  const generationEpoch = Number(pose.generation_epoch || 1);
  const poseTiming = stampPoseTiming(storedPoseData, { epoch: generationEpoch, attempt, jobCreatedAt: job.created_at, now });
  // On the pose data before anything can fail, so every retry path persists it
  // and the next attempt of this version keeps the same start.
  storedPoseData.timing = poseTiming;
  await Promise.all([
    service.from("session_generations").update({ status: "processing", attempt_count: Number(pose.attempt_count || 0), updated_at: now }).eq("session_id", job.session_id).eq("generation_id", pose.generation_id),
    service.from("generation_jobs").update({ current_pose: pose.pose_index, lock_expires_at: new Date(Date.now() + WORKER_LEASE_MS).toISOString(), updated_at: now, job_data: { ...((job.job_data as JsonRecord) || {}), detailedStatus: `Pose ${pose.pose_index} generating (Attempt ${Number(pose.attempt_count || 0) + 1})` } }).eq("job_id", job.job_id),
    service.from("planning_requests").update({ generation_status: "processing", generation_started_at: job.started_at || now, updated_at: now }).eq("id", job.planning_request_id),
  ]);
  // The worker is the production path. Keep reference loading and prompt
  // compilation in the shared helpers so Studio and Bulk/Catalog cannot drift
  // into two different product-fidelity policies.
  let qaCorrections = (Array.isArray(storedPoseData.corrections)
    ? storedPoseData.corrections.map(String)
    : [String(storedPoseData.correction || "")]).map((entry) => entry.trim()).filter(Boolean);
  if (qaCorrections.length > 1) qaCorrections = [qaCorrections[qaCorrections.length - 1]];
  let learningRuleIds: string[] = [];
  let rejectedAttempts = Array.isArray(storedPoseData.rejectedAttempts) ? storedPoseData.rejectedAttempts as JsonRecord[] : [];
  let lastDnaFailed: JsonRecord | null = null;
  let lastError = "Generation did not complete.";
  let terminalFailureCode = "pose_consistency_failed";
  let attemptCost = 0;
  let qaAttemptCost = 0;
  let attemptUsage: ProviderUsage | undefined;
  let providerRequestId = "";
  const stopLeaseHeartbeat = startLeaseHeartbeat(job.job_id);
  try {
    const compiled = await compilePosePrompt(job, session, productSession, pose, poseData, selected, storedPoseData);
    const prompt = compiled.prompt;
    qaCorrections = compiled.qaCorrections;
    learningRuleIds = compiled.learningRuleIds;
    Object.assign(storedPoseData, {
      appliedLearningRuleIds: learningRuleIds,
      appliedLearningAt: new Date().toISOString(),
      referenceManifests: appendReferenceManifest(storedPoseData, {
        attempt,
        generationEpoch,
        pose: poseData,
        selected,
      }),
      ...(authoritativeBackReference ? {
        authoritativeBackReference: {
          referenceId: String(authoritativeBackReference.id || ""),
          role: authoritativeBackReference.role,
          hash: String(authoritativeBackReference.hash || ""),
          storagePath: String(authoritativeBackReference.storagePath || ""),
        },
      } : {}),
    });
    await service.from("session_generations").update({
      full_prompt: prompt,
      attempt_count: attempt,
      generation_data: storedPoseData,
      updated_at: new Date().toISOString(),
    }).eq("session_id", job.session_id).eq("generation_id", pose.generation_id);
    const generatedStarted = Date.now();
    const generated = await generateImage({
      prompt, model: imageGenerationRoute.model, size: normalizeImageSize(String(job.aspect_ratio || "3:4"), String(job.image_size || "2K"), imageGenerationRoute.model),
      quality: String(job.quality || DEFAULT_IMAGE_QUALITY), references: selected,
    });
    // Measured before QA runs, so it is the image provider's time alone.
    const generationMs = Date.now() - generatedStarted;
    attemptUsage = generated.usage;
    providerRequestId = generated.requestId;
    attemptCost = generated.costUsd;
    let qa: ReturnType<typeof parseQaResponse> & { usageMetadata?: unknown } = unavailableQaResult("Automatic QA was disabled.");
    // A QA call that cannot return a verdict - safety block, provider outage, malformed
    // response - is not evidence that the frame is wrong. The image is already generated
    // and paid for, so it ships flagged for human review instead of being destroyed and
    // regenerated three times into a total loss.
    let qaStarted = 0;
    let qaLatencyMs = 0;
    let qaUnavailable = "";
    if (poseQaEnabled) {
      try {
        qaStarted = Date.now();
        qa = await validatePose({ generated, references: loadedReferences, approved, session: productSession, pose: poseData, organizationId: String(job.org_id), aspectRatio: String(job.aspect_ratio || "3:4"), ...skuText });
        qaLatencyMs = Date.now() - qaStarted;
      } catch (error) {
        qaUnavailable = errorMessage(error);
        qa = unavailableQaResult(`Automatic consistency QA could not run: ${qaUnavailable}`);
        const failure = visionFailureRecord(error, {
          model: "unknown",
          provider: "unknown",
          thinkingLevel: "none",
        });
        await recordAiRun({
          organization_id: job.org_id,
          planning_request_id: job.planning_request_id,
          batch_id: job.batch_id || null,
          job_id: job.job_id,
          session_id: job.session_id,
          pose_index: pose.pose_index,
          run_kind: "quality_assurance",
          purpose: "qa",
          input_fingerprint: smallHash(prompt),
          input_summary: { pose: pose.pose_index, attempt, attempts: error instanceof VisionProviderError ? error.attempts : [] },
          status: "failed",
          latency_ms: Date.now() - qaStarted,
          cost_usd: 0,
          cost_source: "provider_cost_not_available",
          ...failure,
        });
      }
    }
    await recordAiRun({
      organization_id: job.org_id, planning_request_id: job.planning_request_id, batch_id: job.batch_id || null,
      job_id: job.job_id, session_id: job.session_id, pose_index: pose.pose_index, run_kind: "image_generation", model: imageGenerationRoute.model, provider: imageGenerationRoute.provider,
      generation_id: pose.generation_id, generation_epoch: generationEpoch, attempt_number: attempt,
      input_fingerprint: smallHash(prompt),
      input_summary: {
        pose: pose.pose_index,
        attempt,
        policy: ((job.job_data as JsonRecord | undefined)?.imageGenerationPolicy || {
          provider: imageGenerationRoute.provider,
          model: imageGenerationRoute.model,
          thinkingLevel: imageGenerationRoute.thinkingLevel,
          source: "legacy_job",
        }),
        referenceRoles: selected.map((reference) => reference.role),
        referenceManifest: selectedReferenceManifest(selected, poseData),
        appliedLearningRuleIds: learningRuleIds,
      },
      output_json: { generated: true }, status: "completed", latency_ms: generationMs,
      provider_request_id: providerRequestId,
      input_tokens: generated.usage.inputTokens, input_text_tokens: generated.usage.inputTextTokens,
      input_image_tokens: generated.usage.inputImageTokens, output_tokens: generated.usage.outputTokens,
      total_tokens: generated.usage.totalTokens, usage_payload: { openai: generated.usage.raw },
      cost_usd: attemptCost, cost_source: generated.usage.providerReported ? "provider_reported_tokens_openai_public_rates" : "provider_not_reported",
    });
    
    if (!qaUnavailable && poseQaEnabled) {
       const qaUsage = (qa.usageMetadata || {}) as any;
       const policy = (qa as any).policy as VisionPolicy | undefined;
         const calculated = await pricedVisionUsage({ usageMetadata: qaUsage }, policy?.provider || "openai", policy?.model || "gpt-5.6-luna");
       qaAttemptCost = calculated.costUsd;
       await recordAiRun({
         organization_id: job.org_id, planning_request_id: job.planning_request_id, batch_id: job.batch_id || null,
         job_id: job.job_id, session_id: job.session_id, pose_index: pose.pose_index, run_kind: "quality_assurance", model: policy?.model || "gpt-5.6-luna", provider: policy?.provider || "openai",
         generation_id: pose.generation_id, generation_epoch: generationEpoch, attempt_number: attempt,
         purpose: policy?.purpose || "qa", thinking_level: policy?.thinkingLevel || "high",
         input_fingerprint: smallHash(prompt), input_summary: { pose: pose.pose_index, attempt, policy: policy ? visionPolicySnapshot(policy, (qa as any).visionAttempts || []) : null },
         output_json: { qa, qaVersion: QA_VERSION }, status: qa.outcome, latency_ms: qaLatencyMs,
         provider_request_id: "",
         input_tokens: calculated.inTok, input_text_tokens: calculated.inTok,
         input_image_tokens: 0, output_tokens: calculated.outTok,
         total_tokens: calculated.totalTok, thoughts_token_count: calculated.thoughtsTok,
         cached_content_token_count: calculated.cachedTok,
         usage_payload: { providerQa: qaUsage, attempts: (qa as any).visionAttempts || [] },
         cost_usd: calculated.costUsd, cost_source: calculated.costSource,
       });
    }
    // Always-on Product DNA gate, before anything is stored. It never throws: an
    // outage is an unavailable verdict, and the paid image must not be dropped for it.
    const dnaGate = await productDnaGate({
      qa, qaRan: poseQaEnabled && !qaUnavailable, generated, references: loadedReferences,
      job, pose, poseData, session: productSession, attempt, generationEpoch, skuName: skuText.skuName, prompt,
      // The posture the prompt honoured for Pose 4 / Pose 6 (same selection compilePosePrompt used).
      referencePosture: poseData.id === "creative" || poseData.id === "showcase"
        ? adoptedReferenceSlots(sessionData, selected, skuText).slots[poseData.id]?.posture
        : undefined,
    }).catch((error) => ({ dna: unavailableDnaConsistency(`DNA consistency check could not run: ${errorMessage(error)}`), costUsd: 0 }));
    const dna = dnaGate.dna;
    qaAttemptCost += dnaGate.costUsd;
    let salvagedAfterMaxAttempts = false;
    if (!qa.pass && attempt >= MAX_GENERATION_ATTEMPTS) {
      const salvageProductRecord = (sessionData.productIdentity && typeof sessionData.productIdentity === "object"
        ? sessionData.productIdentity as JsonRecord
        : {});
      const salvageGarmentFamily = String(salvageProductRecord.garmentFamily || "");
      const salvageHasBottomWear = resolveBottomWearPresentation({
        mode: sessionData.bottomWearMode ?? (job.job_data as JsonRecord | undefined)?.bottomWearMode,
        productIdentity: sessionData.productIdentity,
        skuName: String(salvageProductRecord.skuName ?? salvageProductRecord.sku_name ?? job.sku_name ?? ""),
        productDetails: String(salvageProductRecord.productDetails ?? salvageProductRecord.product_details ?? (job.job_data as JsonRecord | undefined)?.productDetails ?? ""),
        hasBottomReference: loadedReferences.some((entry) => entry.role === "bottom"),
      }).includesBottomWear;
      if (canSalvageExhaustedPoseQa(qa, {
        garmentFamily: salvageGarmentFamily,
        poseType: poseData.id,
        hasBottomWear: salvageHasBottomWear,
        creativeDirection: sessionData.creativeDirection,
        poseDirection: poseData,
      })) {
        salvagedAfterMaxAttempts = true;
        qa = {
          ...qa,
          pass: true,
          automaticallyVerified: false,
          outcome: "requires_human_review",
          reviewRecommended: true,
          reason: `Salvaged on attempt ${attempt}/${MAX_GENERATION_ATTEMPTS} for human review (${qa.productFidelity}% fidelity; zero anatomical or core garment defects): ${qa.reason}`,
        };
      }
    }
    // A DNA mismatch rejects like QA does; an unavailable verdict never blocks. On the
    // attempt that ends retries (the last one, or a repeat of the previous DNA defect)
    // a frame QA did not reject is kept for human review instead of being lost.
    const dnaCorrection = dnaCorrectionText(dna);
    let dnaRejects = !dna.pass && !dna.unavailable;
    let dnaSalvaged = false;
    if (dnaRejects && qa.pass) {
      // Compares failed attribute sets: the correction text carries scores and free text, so it never repeats verbatim.
      const repeatsLastDefect = repeatsLastDnaFailure(storedPoseData.lastDnaFailed, dna, { generationEpoch, attempt });
      if (attempt >= MAX_GENERATION_ATTEMPTS || repeatsLastDefect) {
        dnaRejects = false;
        dnaSalvaged = true;
        salvagedAfterMaxAttempts = true;
        qa = {
          ...qa,
          pass: true,
          automaticallyVerified: false,
          outcome: "requires_human_review",
          reviewRecommended: true,
          reason: `Salvaged on attempt ${attempt}/${MAX_GENERATION_ATTEMPTS} for human review: ${dna.reason} ${qa.reason}`.trim(),
        };
      }
    }
    if (!qa.pass || dnaRejects) {
      const defect = [
        ...(qa.pass ? [] : [
          qa.correction || qa.reason,
          qa.failed.length ? `Failed checks: ${qa.failed.join(", ")}.` : "",
          qa.weakest.length ? `Weakest matches against the product references: ${qa.weakest.join(", ")} - rebuild these from the reference images rather than adjusting them by feel.` : "",
          `Product fidelity scored ${qa.productFidelity}%.`,
        ]),
        dnaRejects ? dnaCorrection : "",
      ].filter(Boolean).join(" ").trim();
      const verdict = {
        reason: [qa.pass ? "" : qa.reason, dnaRejects ? dna.reason : ""].filter(Boolean).join(" "),
        score: qa.pass ? Number(dna.score ?? 0) : qa.score,
        failed: [...(qa.pass ? [] : qa.failed), ...(dnaRejects ? dna.failed.map((attribute) => `dna_${attribute}`) : [])],
      };
      const isRepeatedDefect = qaCorrections.length > 0 && qaCorrections[qaCorrections.length - 1].includes(defect);
      qaCorrections = [...qaCorrections, `Attempt ${attempt}: ${defect}`].slice(-MAX_GENERATION_ATTEMPTS);
      if (dnaRejects) lastDnaFailed = { generationEpoch, attempt, failed: dna.failed };
      const archived = await archiveRejectedAttempt({ job, pose, attempt, generated, qa: verdict });
      if (archived) rejectedAttempts = appendRejectedAttemptHistory(rejectedAttempts, archived, REJECTED_ATTEMPT_HISTORY_LIMIT);
      // The verdict is written now, not on the way out: neither deferPoseRetry nor
      // failPoseAndJob touches qa_payload, so a pose that exhausts its retries
      // would otherwise show an archived image with no fidelity breakdown.
      await service.from("session_generations").update({
        qa_status: "rejected_by_qa", qa_payload: { ...qa, dna, attempt, qaUnavailable, qaEnabled: poseQaEnabled, qaVersion: QA_VERSION }, updated_at: new Date().toISOString(),
      }).eq("session_id", job.session_id).eq("generation_id", pose.generation_id);
      lastError = qa.pass ? `Product DNA check failed: ${dna.reason}` : `Consistency QA failed: ${verdict.reason}`;
      await service.from("qa_reviews").insert({
        organization_id: job.org_id, planning_request_id: job.planning_request_id, generation_job_id: job.job_id,
        pose_index: pose.pose_index, reviewer_type: "gemini_auto", score: verdict.score, passed: false,
        issues: verdict.failed, notes: verdict.reason, qa_version: QA_VERSION, outcome: "rejected_by_qa",
        generation_epoch: Number(pose.generation_epoch || 1), attempt_number: attempt, metadata: { qa, dna },
      });
      const qaError = new Error(lastError) as Error & { code?: string };
      qaError.code = isRepeatedDefect ? "same_defect_repeated" : "consistency_qa_failed";
      throw qaError;
    }
    const { data: latestJob, error: latestJobError } = await service.from("generation_jobs").select("status").eq("job_id", job.job_id).maybeSingle();
    if (latestJobError) throw new Error(latestJobError.message);
    if (["cancelling", "cancelled"].includes(String(latestJob?.status || ""))) return finalizeCancelledJob(job);
    const safeSku = String((job.job_data as JsonRecord)?.skuId || job.sku_name || "product").replace(/[^a-zA-Z0-9._-]+/g, "-");
    const storagePath = `organizations/${job.org_id}/generated/${job.job_id}/${pose.pose_index}-${safeSku}-${crypto.randomUUID()}.${extensionForMimeType(generated.mimeType)}`;
    const stored = await uploadCatalogObject({ orgId: String(job.org_id), storagePath, blob: generated.blob, mimeType: generated.mimeType });
    const completedAt = new Date().toISOString();
    const disposition = qaStorageDisposition({ qaEnabled: poseQaEnabled, qaUnavailable: Boolean(qaUnavailable), outcome: qa.outcome });
    // A frame the DNA check kept after its last retry needs a human, even with QA off.
    const qaStatus = dnaSalvaged ? "requires_human_review" : disposition.qaStatus;
    const usagePatch = accumulatedUsage(pose as JsonRecord, generated.usage, generated.requestId, attemptCost);
    const versionTiming = deliveredVersionTiming(poseTiming, { completedAt, attempt, generationMs });
    await Promise.all([
      service.from("session_generations").update({
        status: "completed", output_url: stored.downloadUrl, storage_path: stored.storagePath, storage_backend: stored.storageBackend,
        qa_status: qaStatus, qa_payload: { ...qa, dna, qaUnavailable, qaVersion: QA_VERSION, qaEnabled: poseQaEnabled, ...(salvagedAfterMaxAttempts ? { salvagedAfterMaxAttempts: true } : {}) },
        error: qaUnavailable ? `Delivered without automatic consistency QA: ${qaUnavailable}`.slice(0, 1000) : "", updated_at: completedAt,
        // A review decision belongs to the image it was made on. The earlier
        // version keeps its archive row; this new image has not been reviewed.
        approval_status: "pending", approved_by: null, approved_at: null, approval_notes: null,
        generation_data: {
          ...storedPoseData,
          correction: "",
          corrections: [],
          completedAt: Date.now(),
          timing: versionTiming,
          mimeType: generated.mimeType,
          previousOutputRetained: false,
          regeneratedFromPriorOutput: Boolean((pose.generation_data as JsonRecord | undefined)?.previousOutputRetained),
        },
        ...usagePatch,
      }).eq("session_id", job.session_id).eq("generation_id", pose.generation_id),
      // One immutable row per delivered image: this is the pose's version history.
      service.from("planning_assets").insert({
        organization_id: job.org_id, planning_request_id: job.planning_request_id, sku_name: job.sku_name,
        prompt, image_url: stored.downloadUrl, storage_path: stored.storagePath, generation_job_id: job.job_id,
        sku_matched: true, asset_role: "generated", storage_backend: stored.storageBackend,
        metadata: {
          poseIndex: pose.pose_index, poseType: pose.pose_type, qa, dna, qaStatus, qaVersion: QA_VERSION, qaEnabled: poseQaEnabled,
          ...(salvagedAfterMaxAttempts ? { salvagedAfterMaxAttempts: true } : {}),
          model: imageGenerationRoute.model, provider: imageGenerationRoute.provider, quality: job.quality,
          providerRequestId: generated.requestId, usage: generated.usage.raw, actualCostUsd: attemptCost,
          generationId: pose.generation_id, generationEpoch, attempt, timing: versionTiming,
          regenerationInstructions: generationEpoch > 1 ? String(pose.regeneration_instructions || "") : "",
        },
      }),
      // Every QA execution state is immutable audit history. An unavailable or
      // disabled validator is recorded as unverified (never passed), so later
      // reruns do not erase why the original frame required human QC.
      service.from("qa_reviews").insert({
        organization_id: job.org_id, planning_request_id: job.planning_request_id, generation_job_id: job.job_id,
        pose_index: pose.pose_index,
        reviewer_type: !poseQaEnabled ? "qa_disabled" : qaUnavailable ? "gemini_auto_unavailable" : "gemini_auto",
        score: qa.score, passed: !qaUnavailable && poseQaEnabled && qa.automaticallyVerified,
        issues: [
          ...(qaUnavailable ? ["qa_unavailable"] : !poseQaEnabled ? ["qa_disabled"] : qa.failed),
          ...(dnaSalvaged ? dna.failed.map((attribute) => `dna_${attribute}`) : []),
        ],
        notes: qa.reason, qa_version: QA_VERSION, outcome: qaStatus,
        generation_epoch: Number(pose.generation_epoch || 1), attempt_number: attempt, metadata: { qa, dna, qaUnavailable, ...(salvagedAfterMaxAttempts ? { salvagedAfterMaxAttempts: true } : {}) },
      }),
    ]);
    const { data: allPoses, error: allPosesError } = await service.from("session_generations").select("*").eq("session_id", job.session_id).order("pose_index");
    if (allPosesError) console.error(allPosesError.message);
    const completedCount = (allPoses || []).filter((entry) => entry.status === "completed").length;
    const failedCount = (allPoses || []).filter((entry) => entry.status === "failed").length;
    const generatedAssets = (allPoses || []).filter((entry) => entry.output_url).map((entry) => ({ poseIndex: entry.pose_index, url: entry.output_url, storagePath: entry.storage_path, qaStatus: entry.qa_status }));
    // Frames the DNA gate kept only for human review are neither the Pose 1 anchor nor approved memory.
    const dnaHeldPoses = new Set((allPoses || []).filter((entry) => dnaHoldsForReview(entry.qa_status, jsonRecord(entry.qa_payload).dna)).map((entry) => entry.pose_index));
    await Promise.all([
      service.from("generation_jobs").update({
        completed_poses: completedCount, failed_poses: failedCount,
        actual_cost_usd: Number(job.actual_cost_usd || 0) + attemptCost + qaAttemptCost,
        input_tokens: Number(job.input_tokens || 0) + generated.usage.inputTokens,
        input_text_tokens: Number(job.input_text_tokens || 0) + generated.usage.inputTextTokens,
        input_image_tokens: Number(job.input_image_tokens || 0) + generated.usage.inputImageTokens,
        output_tokens: Number(job.output_tokens || 0) + generated.usage.outputTokens,
        total_tokens: Number(job.total_tokens || 0) + generated.usage.totalTokens,
        attempt_count: 0, available_at: completedAt, error_code: "", error_message: "",
        lock_expires_at: new Date(Date.now() + WORKER_LEASE_MS).toISOString(), updated_at: completedAt,
      }).eq("job_id", job.job_id),
      // Supabase stays the single record of the shoot: the session carries the
      // Product DNA version it was generated against plus the per-pose fidelity
      // verdict, so a set can be audited later without replaying the job.
      service.from("catalog_sessions").update({
        session_data: {
          ...sessionData, generatedAssets, approvedAssets: generatedAssets.filter((asset) => asset.poseIndex === 1 && !dnaHeldPoses.has(asset.poseIndex) && canUsePoseOneAnchor(String((sessionData.productIdentity as JsonRecord | undefined)?.garmentFamily || ""), asset.qaStatus, Boolean(job.pose_qa))),
          generationMemory: sessionGenerationMemory(sessionData, {
            generatedAssets,
            approvedAssets: generatedAssets.filter((asset) => !dnaHeldPoses.has(asset.poseIndex) && (
              (asset.poseIndex === 1 && canUsePoseOneAnchor(String((sessionData.productIdentity as JsonRecord | undefined)?.garmentFamily || ""), asset.qaStatus, Boolean(job.pose_qa)))
              || ["automatically_verified", "human_approved"].includes(String(asset.qaStatus || ""))
            )),
            corrections: qaCorrections.map((entry) => ({ poseIndex: Number(pose.pose_index), text: entry })),
            referenceFingerprint: String(session.reference_hash || ""),
          }),
          productDnaVersion: ANALYSIS_VERSION,
          validation: {
            ...(sessionData.validation && typeof sessionData.validation === "object" ? sessionData.validation as JsonRecord : {}),
            [`pose${pose.pose_index}`]: {
              productFidelity: qa.productFidelity, scores: qa.scores, weakest: qa.weakest,
              qaStatus, qaVersion: QA_VERSION, attempt, checkedAt: Date.now(), dna,
            },
          },
        },
        updated_at: completedAt,
      }).eq("session_id", job.session_id),
      service.from("planning_requests").update({ error_message: "", updated_at: completedAt }).eq("id", job.planning_request_id),
    ]);
    scheduleBackground(kickWorker(String(job.job_id)));
    return { processed: true, jobId: job.job_id, pose: pose.pose_index, status: "completed" };
  } catch (error) {
    lastError = errorMessage(error);
    terminalFailureCode = generationFailureCode(error, lastError);
    if (!permanentProviderError(error) && attempt < MAX_GENERATION_ATTEMPTS) {
      return deferPoseRetry({ job, pose, attempt, message: lastError, corrections: qaCorrections, rejectedAttempts, lastDnaFailed, attemptCost, qaCost: qaAttemptCost, usage: attemptUsage, providerRequestId, error });
    }
  } finally {
    stopLeaseHeartbeat();
    releaseLoadedReferences(loadedReferences);
    releaseLoadedReferences(approved);
  }
  // Last attempt: the archive and the QA history have to be written here, because
  // failPoseAndJob only touches pose status and never rewrites generation_data.
  if (rejectedAttempts.length || qaCorrections.length) {
    await service.from("session_generations").update({
      generation_data: { ...storedPoseData, corrections: qaCorrections, correction: qaCorrections.join("\n"), rejectedAttempts },
      updated_at: new Date().toISOString(),
    }).eq("session_id", job.session_id).eq("generation_id", pose.generation_id);
  }
  if (attemptUsage) {
    await Promise.all([
      service.from("session_generations").update(
        accumulatedUsage(pose as JsonRecord, attemptUsage, providerRequestId, attemptCost),
      ).eq("session_id", job.session_id).eq("generation_id", pose.generation_id),
      service.from("generation_jobs").update({
        actual_cost_usd: Number(job.actual_cost_usd || 0) + attemptCost + qaAttemptCost,
        input_tokens: Number(job.input_tokens || 0) + attemptUsage.inputTokens,
        input_text_tokens: Number(job.input_text_tokens || 0) + attemptUsage.inputTextTokens,
        input_image_tokens: Number(job.input_image_tokens || 0) + attemptUsage.inputImageTokens,
        output_tokens: Number(job.output_tokens || 0) + attemptUsage.outputTokens,
        total_tokens: Number(job.total_tokens || 0) + attemptUsage.totalTokens,
        updated_at: new Date().toISOString(),
      }).eq("job_id", job.job_id),
    ]);
  }
  await failPoseAndJob({ ...job, actual_cost_usd: Number(job.actual_cost_usd || 0) + attemptCost + qaAttemptCost }, session, pose, lastError, terminalFailureCode);
  return { processed: true, jobId: job.job_id, pose: pose.pose_index, status: "failed", error: lastError };
}

/**
 * A stored session (a Clone Session copy) in the shape `analyze` returns, so the Studio can open
 * it with its references, analysis and pose plan instead of asking for new uploads and a new
 * analysis. `analysisCurrent` is false for an analysis made by an older ANALYSIS_VERSION; it can
 * still be queued (queueing checks the stored fingerprint), and Re-analyze refreshes it.
 */
// cloneJob stores its new planning request id as skuId (an internal id, not a SKU code) and keeps the
// source shoot's real code as sourceSkuId. A real skuId wins, so a code typed after cloning sticks.
function sessionSkuCode(data: JsonRecord, planningRequestId: unknown): string {
  const skuId = String(data.skuId || "");
  return skuId && skuId !== String(planningRequestId || "") ? skuId : String(data.sourceSkuId || "");
}

async function loadStudioSession(request: Request, args: JsonRecord) {
  const { workspace } = await workspaceFor(request, "studio.generate");
  const sessionId = String(args.sessionId || "").trim();
  if (!sessionId) throw new Error("Session not found.");
  const { data: session, error } = await service.from("catalog_sessions")
    .select("session_id,planning_request_id,analysis_fingerprint,product_hash,reference_hash,session_data")
    .eq("session_id", sessionId).eq("organization_id", workspace.organization.id).maybeSingle();
  if (error) throw new Error(error.message);
  if (!session) throw new Error("Session not found or belongs to another organization.");
  const data = (session.session_data || {}) as JsonRecord;
  const references = (Array.isArray(data.references) ? data.references as JsonRecord[] : [])
    .filter((reference) => String(reference.role || "") && String(reference.downloadUrl || reference.storagePath || ""));
  if (!references.length || !Array.isArray(data.posePlan) || !data.productIdentity) {
    throw new Error("This session has no stored references or analysis to open. Upload the references in the Studio instead.");
  }
  const analysisVersion = String(data.analysisVersion || "");
  return {
    sessionId: session.session_id,
    skuId: sessionSkuCode(data, session.planning_request_id),
    skuName: String(data.skuName || ""),
    productDetails: String(data.productDetails || ""),
    category: String(data.category || "ethnic/fusion"),
    references: references.map((reference) => ({
      id: String(reference.id || ""),
      role: String(reference.role),
      downloadUrl: String(reference.downloadUrl || ""),
      storagePath: String(reference.storagePath || ""),
      storageBackend: String(reference.storageBackend || "firebase"),
      hash: String(reference.hash || ""),
      filename: String(reference.filename || `${reference.role}.jpg`),
      mimeType: String(reference.mimeType || "image/jpeg"),
      size: Number(reference.size || 0),
    })),
    analysisVersion,
    analysisCurrent: analysisVersion === ANALYSIS_VERSION,
    analysis: {
      sessionId: session.session_id,
      referenceIds: Array.isArray(data.referenceIds) ? data.referenceIds : [],
      analysisFingerprint: String(session.analysis_fingerprint || ""),
      productHash: String(session.product_hash || ""),
      referenceHash: String(session.reference_hash || ""),
      productIdentity: data.productIdentity,
      creativeDirection: data.creativeDirection || {},
      modelIdentity: data.modelIdentity || {},
      stylingPlan: data.stylingPlan,
      posePlan: data.posePlan,
      posePlanning: data.posePlanning,
      cacheHit: true,
      analysisProvider: String(data.analysisProvider || ""),
      analysisModel: String(data.analysisModel || ""),
    },
  };
}

async function cloneJob(request: Request, args: JsonRecord) {
  const { workspace } = await workspaceFor(request, "studio.generate");
  const jobId = String(args.jobId || "");
  const { data: sourceJob, error: jobError } = await service.from("generation_jobs").select("*").eq("job_id", jobId).eq("org_id", workspace.organization.id).single();
  if (jobError || !sourceJob) throw new Error("Source job not found or access denied.");
  
  const { data: sourceSession, error: sessionError } = await service.from("catalog_sessions").select("*").eq("session_id", sourceJob.session_id).single();
  if (sessionError || !sourceSession) throw new Error("Source session not found.");
  
  const newSessionId = `session_${crypto.randomUUID()}`;
  
  const { data: planningRequest, error: planningError } = await service.from("planning_requests").insert({
    organization_id: workspace.organization.id,
    created_by_member_id: workspace.member.id,
    sku_name: String(sourceJob.sku_name || "Cloned product"),
    product_description: "Cloned from " + sourceJob.job_id,
    photoshoot_type: "ai_catalog_5_pose",
    category: (sourceSession.session_data as JsonRecord)?.category || "ethnic/fusion",
    status: "analyzed",
    request_code: `STUDIO-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
    generation_status: "ready",
    completion_status: "pending",
    validation_status: "ready"
  }).select("id").single();
  
  if (planningError || !planningRequest) throw new Error("Could not create planning request for cloned session.");
  
  const sourceData = (sourceSession.session_data || {}) as JsonRecord;
  // skuId becomes the new planning request id; the source shoot's real SKU code is kept (through clones
  // of clones) so the Studio shows it and approved Product DNA still locks the shoot.
  const sourceSkuId = sessionSkuCode(sourceData, sourceSession.planning_request_id);
  const newSessionData = {
    ...sourceData,
    skuId: planningRequest.id,
    ...(sourceSkuId ? { sourceSkuId } : {}),
    generatedAssets: [],
    approvedAssets: [],
    generationMemory: resetGenerationMemoryForClone((sourceSession.session_data as JsonRecord)?.generationMemory),
  };
  
  const { error: newSessionError } = await service.from("catalog_sessions").insert({
    session_id: newSessionId,
    job_id: "",
    user_id: workspace.user.firebaseUid,
    organization_id: workspace.organization.id,
    planning_request_id: planningRequest.id,
    status: "ready",
    analysis_fingerprint: sourceSession.analysis_fingerprint,
    product_hash: sourceSession.product_hash,
    reference_hash: sourceSession.reference_hash,
    session_data: newSessionData
  });
  if (newSessionError) throw new Error("Could not create cloned session.");
  
  return { sessionId: newSessionId };
}

async function approvePose(request: Request, args: JsonRecord) {
  const { workspace } = await workspaceFor(request, "planning.manage");
  const generationId = String(args.generationId || "");
  const status = String(args.status || "approved");
  const notes = String(args.notes || "");
  
  if (!["approved", "rejected", "pending"].includes(status)) {
    throw new Error("Invalid approval status");
  }

  // The service client bypasses RLS, so confirm the pose belongs to this
  // organization before writing; the old order updated first and checked after.
  const { data: ownedPose, error: ownedPoseError } = await service.from("session_generations")
    .select("session_id,approval_status").eq("generation_id", generationId).maybeSingle();
  if (ownedPoseError || !ownedPose) throw new Error("Could not update approval status or pose not found.");
  const { data: ownerSession, error: ownerSessionError } = await service.from("catalog_sessions")
    .select("session_id").eq("session_id", ownedPose.session_id).eq("organization_id", workspace.organization.id).maybeSingle();
  if (ownerSessionError || !ownerSession) throw new Error("Could not update approval status or pose not found.");

  // Compare-and-set on the status read above: a concurrent review cannot be counted twice.
  const approvalUpdate = service.from("session_generations")
    .update({
      approval_status: status,
      approved_by: workspace.member.id,
      approved_at: new Date().toISOString(),
      approval_notes: notes
    })
    .eq("generation_id", generationId);
  const { data: pose, error: poseError } = await (ownedPose.approval_status == null
    ? approvalUpdate.is("approval_status", null)
    : approvalUpdate.eq("approval_status", ownedPose.approval_status))
    .select("generation_id,session_id,pose_index,pose_type,output_url,storage_path,qa_status,generation_data")
    .maybeSingle();

  if (poseError) throw new Error("Could not update approval status or pose not found.");
  if (!pose) throw new Error("This pose was reviewed by someone else just now. Reload to see the latest decision.");

  const { data: session, error: sessionError } = await service.from("catalog_sessions")
    .select("session_id,planning_request_id,reference_hash,session_data")
    .eq("session_id", pose.session_id)
    .eq("organization_id", workspace.organization.id)
    .maybeSingle();
  if (sessionError) console.error(`Could not load the approved pose session: ${sessionError.message}`);
  const sessionData = (session?.session_data || {}) as JsonRecord;
  if (session?.session_id) {
    const approvalAsset = {
      poseIndex: Number(pose.pose_index || 0),
      url: String(pose.output_url || ""),
      storagePath: String(pose.storage_path || ""),
      qaStatus: status === "approved" ? "human_approved" : status === "rejected" ? "human_rejected" : String(pose.qa_status || ""),
      approvalStatus: status,
    };
    const { error: memoryError } = await service.from("catalog_sessions").update({
      session_data: {
        ...sessionData,
        generationMemory: sessionGenerationMemory(sessionData, {
          upsertApprovedAssets: status === "approved" ? [approvalAsset] : undefined,
          revokeApprovedPoseIndexes: status === "rejected" ? [Number(pose.pose_index || 0)] : undefined,
          corrections: status === "rejected" && notes.trim()
            ? [{ poseIndex: Number(pose.pose_index || 0), text: notes.trim() }]
            : [],
          referenceFingerprint: String(session.reference_hash || ""),
        }),
      },
      updated_at: new Date().toISOString(),
    }).eq("session_id", session.session_id);
    if (memoryError) console.error(`Could not persist approval generation memory: ${memoryError.message}`);
    // A human verdict on Pose 4 / Pose 6 teaches the pose planner (best-effort), once per
    // status transition: the same status again writes nothing, a flip moves both counters.
    const humanObservation = humanVerdictTransition(ownedPose.approval_status, status);
    if (humanObservation) {
      await recordPosePlanOutcome(service, {
        organizationId: workspace.organization.id,
        sessionId: String(session.session_id),
        slot: String(pose.pose_type || jsonRecord(pose.generation_data).id || ""),
        observation: humanObservation,
        sessionData,
        jobId: poseOwnerJobId(pose),
      });
    }
  }
  if (status === "rejected" && notes.trim() && session?.planning_request_id) {
    await recordHumanProductLearningRule({
      service,
      workspace,
      planningRequestId: String(session.planning_request_id),
      assetVersionId: generationId,
      sourceQaReviewId: "",
      poseIndex: Number(pose.pose_index || 1),
      comments: notes.trim(),
      now: new Date().toISOString(),
    });
  }

  return { success: true, generationId: pose.generation_id, status };
}

async function batchUpload(request: Request, args: JsonRecord) {
  const { workspace } = await workspaceFor(request, "planning.manage");
  const fileName = String(args.fileName || "batch.csv");
  const rows = Array.isArray(args.rows) ? args.rows : [];
  if (rows.length === 0) throw new Error("No rows provided for batch upload.");

  const { data: batch, error: batchError } = await service.from("batch_upload_jobs").insert({
    organization_id: workspace.organization.id,
    file_name: fileName,
    total_rows: rows.length,
    status: "processing",
    created_by: workspace.member.id
  }).select("id").single();

  if (batchError || !batch) throw new Error("Could not create batch upload job.");

  scheduleBackground((async () => {
    let completed = 0;
    let failed = 0;
    for (const row of rows) {
      try {
        const sku = String(row.sku || "");
        if (!sku) throw new Error("Missing SKU");
        
        const { error } = await service.from("planning_requests").insert({
          organization_id: workspace.organization.id,
          created_by_member_id: workspace.member.id,
          sku_name: sku,
          category: "ethnic/fusion",
          status: "ready",
          request_code: `BATCH-${crypto.randomUUID().slice(0,8).toUpperCase()}`,
        });
        if (error) throw error;
        completed++;
      } catch (err) {
        failed++;
        console.error(`Row failed:`, err);
      }
    }
    
    await service.from("batch_upload_jobs").update({
      completed_rows: completed,
      failed_rows: failed,
      status: failed === rows.length ? "failed" : "completed",
      updated_at: new Date().toISOString()
    }).eq("id", batch.id);
  })());

  return { batchId: batch.id, total: rows.length };
}

async function exportZip(request: Request, args: JsonRecord) {
  const { workspace } = await workspaceFor(request, "planning.view");
  const jobId = String(args.jobId || "");
  const { data: job, error: jobError } = await service.from("generation_jobs").select("*").eq("job_id", jobId).eq("org_id", workspace.organization.id).single();
  if (jobError || !job) throw new Error("Job not found.");
  
  const { data: poses, error: posesError } = await service.from("session_generations").select("*").eq("session_id", job.session_id).eq("status", "completed");
  if (posesError || !poses || poses.length === 0) throw new Error("No completed poses found for this job.");

  const files = [];
  for (const pose of poses) {
    if (pose.storage_path) {
      const url = await signCatalogObject(workspace.organization.id, pose.storage_path, "supabase");
      files.push({ name: `${job.sku_name.replace(/[^a-zA-Z0-9]/g, "_")}_pose${pose.pose_index}.jpg`, url });
    }
  }
  return { files };
}

async function cancelJob(request: Request, args: JsonRecord) {
  const { workspace } = await workspaceFor(request, "studio.generate");
  const jobId = String(args.jobId || "");
  const { data: job, error: jobError } = await service.from("generation_jobs").select("*").eq("job_id", jobId).eq("org_id", workspace.organization.id).single();
  if (jobError) throw new Error(jobError.message);
  if (!job) throw new Error("Generation job not found.");
  if (!workspace.isAdmin && job.user_id !== workspace.user.firebaseUid) throw new Error("You can cancel only your own generation jobs.");
  if (["completed", "failed", "cancelled"].includes(String(job.status))) return { success: true };
  await service.from("generation_jobs").update({ status: "cancelling", updated_at: new Date().toISOString() }).eq("job_id", jobId);
  await finalizeCancelledJob({ ...job, status: "cancelling" });
  return { success: true };
}

// A session can hold several jobs once it has been re-run, so ".single()" on
// session_id threw "multiple rows" and broke regenerate/QA for that session.
// Resolve the job that produced this pose, falling back to the newest one.
function poseOwnerJobId(pose: JsonRecord) {
  const generationId = String(pose.generation_id || "");
  return String(((pose.generation_data || {}) as JsonRecord).jobId || "")
    || (generationId.includes(":pose:") ? generationId.split(":pose:")[0] : "");
}

async function jobForPose(pose: JsonRecord, organizationId: string) {
  const ownerJobId = poseOwnerJobId(pose);
  if (ownerJobId) {
    const { data, error } = await service.from("generation_jobs").select("*").eq("job_id", ownerJobId).eq("org_id", organizationId).maybeSingle();
    if (error) throw new Error(error.message);
    if (data) return data as JsonRecord;
  }
  const { data, error } = await service.from("generation_jobs").select("*").eq("session_id", String(pose.session_id || "")).eq("org_id", organizationId)
    .order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (error) throw new Error(error.message);
  return data as JsonRecord | null;
}

async function regeneratePose(request: Request, args: JsonRecord, options: { allowManagedCatalog?: boolean } = {}) {
  const { workspace } = await workspaceFor(request, options.allowManagedCatalog ? undefined : "studio.generate");
  if (options.allowManagedCatalog && !workspace.isAdmin
    && !workspace.permissions.includes("planning.approve")
    && !workspace.permissions.includes("planning.generate_images")) {
    throw new Error("Permission required: planning.approve or planning.generate_images");
  }
  // A batch (poseIds) is queued in one request: the worker runs queued poses in pose order,
  // so a regenerated Pose 1 finishes and anchors the rest without the browser staying open.
  const generationIds = Array.isArray(args.poseIds)
    ? [...new Set(args.poseIds.map((id) => String(id || "").trim()).filter(Boolean))]
    : [String(args.poseId || args.generationId || "")];
  if (!generationIds.length || !generationIds[0]) throw new Error("Pose not found.");
  if (generationIds.length > 12) throw new Error("Select at most 12 poses to regenerate at once.");
  const { data: poseRows, error: poseError } = await service.from("session_generations").select("*").in("generation_id", generationIds);
  if (poseError) throw new Error(poseError.message);
  const poses = (poseRows || []) as JsonRecord[];
  if (poses.length !== generationIds.length) throw new Error("Pose not found.");
  const pose = poses[0];
  if (poses.some((entry) => entry.session_id !== pose.session_id)) throw new Error("Regenerate poses from one photoshoot at a time.");
  const job = await jobForPose(pose, workspace.organization.id);
  if (!job) throw new Error("Generation job not found.");
  // A session can hold rows from several runs; every pose must belong to the job checked and billed here.
  if (scopePoseRowsToJob(poses as PoseRowLike[], String(job.job_id)).length !== poses.length) {
    throw new Error("Regenerate poses from one photoshoot run at a time.");
  }
  const { data: activeJobs, error: activeJobsError } = await service.from("generation_jobs").select("job_id")
    .eq("session_id", pose.session_id).eq("org_id", workspace.organization.id).in("status", ["queued", "processing", "cancelling"]).limit(1);
  if (activeJobsError) throw new Error(activeJobsError.message);
  if (["queued", "processing", "cancelling"].includes(String(job.status)) || activeJobs?.length) throw new Error("Wait for the current photoshoot to finish before regenerating a pose.");
  if (!workspace.isAdmin && job.user_id !== workspace.user.firebaseUid && !options.allowManagedCatalog) throw new Error("You can regenerate only your own generation jobs.");
  const extraInstructions = String(args.extraInstructions || "").trim();
  if (extraInstructions.length > 1000) throw new Error("Regeneration instructions must be 1,000 characters or fewer.");
  const regenerationRequestedAt = new Date().toISOString();
  await Promise.all(poses.map((entry) => recordShowcaseFeatureOutcome(service, {
    organizationId: workspace.organization.id,
    sessionId: String(entry.session_id || ""),
    poseIndex: Number(entry.pose_index),
    poseType: String(entry.pose_type || ""),
    outcome: "regenerated",
  })));
  const queuePose = (entry: JsonRecord) => {
    const history = Array.isArray(entry.regeneration_history) ? entry.regeneration_history as JsonRecord[] : [];
    const previousOutputRetained = Boolean(entry.output_url || entry.storage_path);
    return service.from("session_generations").update({
      status: "queued", attempt_count: 0, qa_status: "pending", error: "",
      // Never clear paid output before the replacement has actually been
      // generated and stored. A failed preflight must leave the prior version
      // visible and downloadable for human review.
      generation_epoch: Math.max(1, Number(entry.generation_epoch || 1)) + 1,
      regeneration_instructions: extraInstructions,
      regeneration_history: [...history, {
        instructions: extraInstructions,
        previousOutputUrl: entry.output_url || "",
        previousStoragePath: entry.storage_path || "",
        previousStorageBackend: entry.storage_backend || "firebase",
        requestedAt: regenerationRequestedAt,
        requestedByMemberId: workspace.member.id,
        previousOutputRetained,
        previousApprovalStatus: String(entry.approval_status || "pending"),
        previousGenerationEpoch: Math.max(1, Number(entry.generation_epoch || 1)),
        // Restored if this run is skipped because Pose 1 could not be produced.
        previousStatus: String(entry.status || ""),
        previousQaStatus: String(entry.qa_status || ""),
      }],
      generation_data: {
        ...((entry.generation_data || {}) as JsonRecord),
        previousOutputRetained,
        regenerationQueuedAt: regenerationRequestedAt,
        // The dialog's "Run Gemini consistency QA" checkbox. It checks this
        // pose even when the job itself was queued without QA.
        poseQaRequested: args.poseQa === true,
      },
      updated_at: regenerationRequestedAt,
    }).eq("generation_id", String(entry.generation_id));
  };
  const countStatus = (status: string) => poses.filter((entry) => entry.status === status).length;
  const regenerationResults = await Promise.all([
    ...poses.map(queuePose),
    service.from("generation_jobs").update({
      status: "queued", readiness_status: "ready", readiness_reasons: [], attempt_count: 0,
      completed_poses: Math.max(0, Number(job.completed_poses || 0) - countStatus("completed")),
      failed_poses: Math.max(0, Number(job.failed_poses || 0) - countStatus("failed")),
      current_pose: null, available_at: regenerationRequestedAt, error_code: "", error_message: "", completed_at: null,
      lock_expires_at: null, locked_at: null, updated_at: regenerationRequestedAt,
      // Replace the last run's stage ("Pose 2 generating"): until the worker reaches the pose, History
      // would show that stale text for the pose queued now.
      job_data: { ...jsonRecord(job.job_data), detailedStatus: regenerationQueuedStatus(poses.map((entry) => Number(entry.pose_index))) },
    }).eq("job_id", job.job_id),
    service.from("catalog_sessions").update({ status: "generating", updated_at: regenerationRequestedAt }).eq("session_id", pose.session_id),
    service.from("audit_logs").insert(poses.map((entry) => ({
      organization_id: workspace.organization.id, actor_member_id: workspace.member.id, actor_email: workspace.user.email,
      action: "generation.pose.regenerated", resource_type: "session_generation", resource_id: String(entry.generation_id),
      metadata: { jobId: job.job_id, poseIndex: entry.pose_index, extraInstructions, ...(poses.length > 1 ? { batchSize: poses.length } : {}) },
    }))),
  ]);
  assertSupabaseResults(regenerationResults, "Could not queue the pose re-generation");
  scheduleBackground(kickWorker());
  return { success: true, queued: poses.length };
}

async function syncCatalogAnchorQa(
  job: JsonRecord,
  pose: JsonRecord,
  sessionData: JsonRecord,
  outcome: string,
  /** The pose's DNA verdict after this review; undefined leaves the stored anchorDna as is. */
  dna?: unknown,
) {
  if (!job.batch_id || Number(pose.pose_index) !== 1) return;
  const { data: batch, error: batchError } = await service.from("planning_batches")
    .select("catalog_memory").eq("id", String(job.batch_id)).maybeSingle();
  if (batchError) throw new Error(batchError.message);
  const memory = (batch?.catalog_memory || {}) as JsonRecord;
  const ownsCurrentAnchor = String(memory.anchorJobId || "") === String(job.job_id);
  const hasAnchor = Boolean(memory.anchorOutputUrl || memory.anchorStoragePath);
  const garmentFamily = String((sessionData.productIdentity as JsonRecord | undefined)?.garmentFamily || "");
  const canPromote = !hasAnchor && canUsePoseOneAnchor(garmentFamily, outcome, Boolean(job.pose_qa)) && !dnaHoldsForReview(outcome, dna);
  if (!ownsCurrentAnchor && !canPromote) return;
  const patch = canPromote
    ? {
      anchorOutputUrl: pose.output_url,
      anchorStoragePath: pose.storage_path,
      anchorStorageBackend: pose.storage_backend || "firebase",
      anchorJobId: job.job_id,
      anchorQaStatus: outcome,
      anchorQaVersion: QA_VERSION,
      anchorGarmentFamily: garmentFamily,
      anchorDna: dna ?? null,
    }
    : { anchorQaStatus: outcome, anchorQaVersion: QA_VERSION, ...(dna !== undefined ? { anchorDna: dna } : {}) };
  const { error } = await service.rpc("merge_catalog_memory", {
    p_batch_id: job.batch_id,
    p_patch: patch,
    p_require_absent: canPromote ? "anchorOutputUrl" : null,
  });
  if (error) throw new Error(error.message);
}

async function rerunPoseQa(request: Request, args: JsonRecord) {
  const { workspace } = await workspaceFor(request);
  if (!workspace.isAdmin && !workspace.permissions.includes("admin.settings")) {
    throw new Error("Only an administrator can re-run automatic QA.");
  }
  const generationId = String(args.poseId || args.generationId || "");
  const { data: pose, error: poseError } = await service.from("session_generations").select("*").eq("generation_id", generationId).single();
  if (poseError || !pose) throw new Error(poseError?.message || "Pose not found.");
  if (!pose.output_url && !pose.storage_path) throw new Error("This pose has no preserved generated image to review.");
  const [job, { data: session, error: sessionError }] = await Promise.all([
    jobForPose(pose as JsonRecord, workspace.organization.id),
    service.from("catalog_sessions").select("*").eq("session_id", pose.session_id).eq("organization_id", workspace.organization.id).single(),
  ]);
  if (!job) throw new Error("Generation job not found.");
  if (sessionError || !session) throw new Error(sessionError?.message || "Generation session not found.");
  const sessionData = session.session_data as JsonRecord;
  const references = await loadAvailableReferences(
    (Array.isArray(sessionData.references) ? sessionData.references : []) as ReferenceInput[],
    workspace.organization.id,
    String((sessionData.productIdentity as JsonRecord | undefined)?.garmentFamily || ""),
  );
  const generated = await loadReference({
    role: "generated", downloadUrl: pose.output_url, storagePath: pose.storage_path,
    storageBackend: pose.storage_backend as CatalogStorageBackend, hash: smallHash(String(pose.output_url || pose.storage_path)),
    filename: `pose-${pose.pose_index}.${extensionForMimeType(String((pose.generation_data as JsonRecord | undefined)?.mimeType || "image/jpeg"))}`,
    mimeType: String((pose.generation_data as JsonRecord | undefined)?.mimeType || ""), size: 0,
  }, workspace.organization.id);
  const poseData = { ...((pose.generation_data || {}) as StudioPose), poseNumber: Number(pose.pose_index) } as StudioPose & { poseNumber: number };
  const reviewedAt = new Date().toISOString();
  // The worker's Product DNA verdict survives a QA rerun, so History and finalize keep it.
  const priorDna = jsonRecord(pose.qa_payload).dna;
  const keptDna = priorDna ? { dna: priorDna } : {};
  let qa: Awaited<ReturnType<typeof validatePose>>;
  try {
    qa = await validatePose({
      generated, references, approved: [], session: sessionData, pose: poseData, organizationId: workspace.organization.id, aspectRatio: String(job.aspect_ratio || "3:4"),
      skuName: String((job.job_data as JsonRecord | undefined)?.skuName || job.sku_name || "Untitled product"),
      productDetails: String((job.job_data as JsonRecord | undefined)?.productDetails || ""),
      bottomWearMode: sessionData.bottomWearMode ?? (job.job_data as JsonRecord | undefined)?.bottomWearMode,
    });
  } catch (error) {
    const message = errorMessage(error);
    const unavailable = unavailableQaResult(`Automatic consistency QA could not run: ${message}`);
    const results = await Promise.all([
      service.from("qa_reviews").insert({
        organization_id: workspace.organization.id, planning_request_id: job.planning_request_id,
        generation_job_id: job.job_id, pose_index: pose.pose_index, reviewer_type: "gemini_admin_rerun",
        score: 0, passed: false, issues: ["qa_unavailable"], notes: message,
        qa_version: QA_VERSION, outcome: "unverified", generation_epoch: Number(pose.generation_epoch || 1),
        attempt_number: Number(pose.attempt_count || 1), metadata: { error: message, rerunByMemberId: workspace.member.id },
      }),
      service.from("session_generations").update({
        qa_status: "unverified",
        qa_payload: { ...unavailable, ...keptDna, qaVersion: QA_VERSION, rerunAt: reviewedAt, previousQa: pose.qa_payload || null },
        updated_at: reviewedAt,
      }).eq("generation_id", generationId),
      service.from("audit_logs").insert({
        organization_id: workspace.organization.id, actor_member_id: workspace.member.id, actor_email: workspace.user.email,
        action: "generation.qa.rerun_unavailable", resource_type: "session_generation", resource_id: generationId,
        metadata: { jobId: job.job_id, poseIndex: pose.pose_index, qaVersion: QA_VERSION, error: message },
      }),
    ]);
    assertSupabaseResults(results, "Could not save the unavailable QA attempt");
    await syncCatalogAnchorQa(job as JsonRecord, pose as JsonRecord, sessionData, "unverified", priorDna);
    return { success: false, outcome: "unverified", error: message, qaVersion: QA_VERSION };
  }
  // Fresh QA scores re-derive the DNA verdict; without them the worker's verdict stands.
  // A failing DNA verdict keeps the frame out of automatic verification.
  const derivedDna = dnaConsistencyFromQaScores((qa as { scores?: Record<string, number> }).scores || {});
  const rerunDna = derivedDna.unavailable ? priorDna : derivedDna;
  const dnaFailed = jsonRecord(rerunDna).pass === false && jsonRecord(rerunDna).unavailable !== true;
  const rerunOutcome = dnaFailed && qa.outcome === "automatically_verified" ? "requires_human_review" : qa.outcome;
  const rerunDnaPayload = rerunDna ? { dna: rerunDna } : {};
  const results = await Promise.all([
    service.from("qa_reviews").insert({
      organization_id: workspace.organization.id, planning_request_id: job.planning_request_id,
      generation_job_id: job.job_id, pose_index: pose.pose_index, reviewer_type: "gemini_admin_rerun",
      score: qa.score, passed: qa.automaticallyVerified && !dnaFailed, issues: qa.failed, notes: qa.reason,
      qa_version: QA_VERSION, outcome: qa.outcome, generation_epoch: Number(pose.generation_epoch || 1),
      attempt_number: Number(pose.attempt_count || 1), metadata: { qa, dna: rerunDna ?? null, rerunOutcome, rerunByMemberId: workspace.member.id },
    }),
    service.from("session_generations").update({
      qa_status: rerunOutcome, qa_payload: { ...qa, ...rerunDnaPayload, qaVersion: QA_VERSION, rerunAt: reviewedAt }, updated_at: reviewedAt,
    }).eq("generation_id", generationId),
    service.from("audit_logs").insert({
      organization_id: workspace.organization.id, actor_member_id: workspace.member.id, actor_email: workspace.user.email,
      action: "generation.qa.rerun", resource_type: "session_generation", resource_id: generationId,
      metadata: { jobId: job.job_id, poseIndex: pose.pose_index, qaVersion: QA_VERSION, outcome: rerunOutcome, qaOutcome: qa.outcome },
    }),
  ]);
  assertSupabaseResults(results, "Could not save the QA rerun");
  const qaUsage = ((qa as { usageMetadata?: JsonRecord }).usageMetadata || {}) as JsonRecord;
  const policy = (qa as { policy?: VisionPolicy }).policy;
  const calculated = await pricedVisionUsage({ usageMetadata: qaUsage }, policy?.provider || "openai", policy?.model || "gpt-5.6-luna");
  await recordAiRun({
    organization_id: workspace.organization.id,
    planning_request_id: job.planning_request_id,
    job_id: job.job_id,
    session_id: job.session_id,
    pose_index: pose.pose_index,
    run_kind: "quality_assurance",
    model: policy?.model || "gpt-5.6-luna",
    provider: policy?.provider || "openai",
    purpose: policy?.purpose || "qa",
    thinking_level: policy?.thinkingLevel || "high",
    input_fingerprint: smallHash(String(pose.full_prompt || pose.generation_id)),
    input_summary: { pose: pose.pose_index, rerun: true, policy: policy ? visionPolicySnapshot(policy, (qa as { visionAttempts?: VisionAttempt[] }).visionAttempts || []) : null },
    output_json: { qa, qaVersion: QA_VERSION, rerun: true },
    status: qa.outcome,
    cost_usd: calculated.costUsd,
    cost_source: calculated.costSource,
    input_tokens: calculated.inTok,
    input_text_tokens: calculated.inTok,
    output_tokens: calculated.outTok,
    total_tokens: calculated.totalTok,
    thoughts_token_count: calculated.thoughtsTok,
    cached_content_token_count: calculated.cachedTok,
    usage_payload: { providerQa: qaUsage, attempts: (qa as { visionAttempts?: VisionAttempt[] }).visionAttempts || [] },
  });
  if (calculated.costUsd > 0) {
    await service.from("generation_jobs").update({
      actual_cost_usd: Number(job.actual_cost_usd || 0) + calculated.costUsd,
      updated_at: reviewedAt,
    }).eq("job_id", job.job_id);
  }
  await syncCatalogAnchorQa(job as JsonRecord, pose as JsonRecord, sessionData, rerunOutcome, rerunDna);
  return { success: true, outcome: rerunOutcome, score: qa.score, qaVersion: QA_VERSION, costUsd: calculated.costUsd };
}

// Requeues every pose in a failed job that didn't complete, so one bad pose (or the cascading
// "skipped because another required pose failed" poses that follow it) doesn't force the user
// to click "Regenerate" one pose at a time. Poses that already completed are left untouched -
// cheaper, and preserves the pose-1 identity anchor when it's one of the survivors.
async function regenerateSession(request: Request, args: JsonRecord) {
  const { workspace } = await workspaceFor(request, "studio.generate");
  const jobId = String(args.jobId || "");
  const { data: job, error: jobError } = await service.from("generation_jobs").select("*").eq("job_id", jobId).eq("org_id", workspace.organization.id).single();
  if (jobError) throw new Error(jobError.message);
  if (!job) throw new Error("Generation job not found.");
  if (!workspace.isAdmin && job.user_id !== workspace.user.firebaseUid) throw new Error("You can regenerate only your own generation jobs.");
  if (job.status !== "failed") throw new Error("Only a failed generation can be regenerated as a whole session.");
  const { data: poses, error: posesError } = await service.from("session_generations").select("generation_id,status").eq("session_id", job.session_id);
  if (posesError) console.error(posesError.message);
  const incomplete = (poses || []).filter((pose) => pose.status !== "completed");
  if (!incomplete.length) throw new Error("Every pose in this generation already completed - nothing to regenerate.");
  const now = new Date().toISOString();
  await Promise.all([
    service.from("session_generations").update({
      status: "queued", attempt_count: 0, qa_status: "pending", error: "", regeneration_instructions: "",
      output_url: "", storage_path: "", updated_at: now,
    }).eq("session_id", job.session_id).neq("status", "completed"),
    service.from("generation_jobs").update({
      status: "queued", readiness_status: "ready", readiness_reasons: [], attempt_count: 0, failed_poses: 0,
      current_pose: null, available_at: now, error_code: "", error_message: "", completed_at: null,
      lock_expires_at: null, locked_at: null, updated_at: now,
      // Replace the last run's stage text (see regeneratePose): this retry has not reached a pose yet.
      job_data: { ...jsonRecord(job.job_data), detailedStatus: "Queued to retry the poses that did not complete" },
    }).eq("job_id", job.job_id),
    service.from("catalog_sessions").update({ status: "generating", updated_at: now }).eq("session_id", job.session_id),
    service.from("audit_logs").insert({
      organization_id: workspace.organization.id, actor_member_id: workspace.member.id, actor_email: workspace.user.email,
      action: "generation.session.regenerated", resource_type: "generation_job", resource_id: jobId,
      metadata: { posesReset: incomplete.length },
    }),
  ]);
  scheduleBackground(kickWorker());
  return { success: true, posesReset: incomplete.length };
}

// A pose owns more than its final image: attempts rejected by consistency QA are
// archived so nothing the organization paid for is destroyed. Ownership checks and
// deletion therefore have to cover that archive as well as the delivered image.
function rejectedAttemptAssets(rows: JsonRecord[]) {
  return rows.flatMap((row) => {
    const data = (row.generation_data || {}) as JsonRecord;
    return (Array.isArray(data.rejectedAttempts) ? data.rejectedAttempts as JsonRecord[] : []).map((entry) => ({
      storagePath: String(entry.storagePath || ""),
      storageBackend: String(entry.storageBackend || row.storage_backend || "firebase"),
      fallbackUrl: String(entry.url || ""),
    }));
  });
}

async function jobImageAssets(job: JsonRecord) {
  const [{ data: poses }, { data: generatedAssets }] = await Promise.all([
    service.from("session_generations").select("storage_path,storage_backend,generation_data,output_url").eq("session_id", job.session_id),
    service.from("planning_assets").select("storage_path,storage_backend,image_url").eq("generation_job_id", job.job_id).eq("asset_role", "generated"),
  ]);
  const assets = [
    ...(poses || []).map((row) => ({
      storagePath: String(row.storage_path || row.output_url || ""),
      storageBackend: String(row.storage_backend || "firebase"),
      fallbackUrl: String(row.output_url || "")
    })),
    ...rejectedAttemptAssets((poses || []) as JsonRecord[]),
    ...(generatedAssets || []).map((row) => ({
      storagePath: String(row.storage_path || row.image_url || ""),
      storageBackend: String(row.storage_backend || "firebase"),
      fallbackUrl: String(row.image_url || "")
    })),
  ].filter((asset) => asset.storagePath || asset.fallbackUrl);
  return [...new Map(assets.map((asset) => [asset.storagePath || asset.fallbackUrl, asset])).values()];
}

async function removeJob(request: Request, args: JsonRecord) {
  const { workspace } = await workspaceFor(request, "studio.generate");
  const jobId = String(args.jobId || "");
  const { data: job, error: jobError } = await service.from("generation_jobs").select("*").eq("job_id", jobId).eq("org_id", workspace.organization.id).single();
  if (jobError) throw new Error(jobError.message);
  if (!job) throw new Error("Generation job not found.");
  if (["queued", "processing", "cancelling"].includes(job.status)) throw new Error("Cancel the active generation before deleting it.");
  if (!workspace.isAdmin && job.user_id !== workspace.user.firebaseUid) throw new Error("You can delete only your own generation jobs.");
  const generatedAssets = await jobImageAssets(job);
  await service.from("planning_assets").delete().eq("generation_job_id", jobId).eq("asset_role", "generated");
  await service.from("catalog_sessions").delete().eq("session_id", job.session_id);
  await service.from("generation_jobs").delete().eq("job_id", jobId);
  const deletionResults = await Promise.allSettled(generatedAssets.map((asset) => deleteCatalogObject(workspace.organization.id, asset.storagePath, asset.storageBackend)));
  const storageDeleteFailures = deletionResults.filter((result) => result.status === "rejected").length;
  return { success: true, deletedImages: generatedAssets.length - storageDeleteFailures, storageDeleteFailures };
}

// Browsers can render Firebase Storage download URLs directly in <img> tags without any
// CORS setup, but a client-side fetch()/getBytes() of that same URL is subject to CORS —
// and the bucket has no CORS configuration for this app's origin. That silently breaks the
// History page's image/ZIP downloads (each fetch rejects and is swallowed, so the ZIP comes
// back empty). Proxy the bytes through this already-authenticated, same-origin function
// instead, using the Firebase Admin credentials this worker already holds.
async function downloadGeneratedAsset(request: Request, args: JsonRecord) {
  const { workspace } = await workspaceFor(request, "planning.view");
  const jobId = String(args.jobId || "");
  const storagePath = String(args.storagePath || args.fallbackUrl || args.url || "");
  if (!jobId || !storagePath) throw new Error("jobId and storagePath are required.");
  const { data: job, error: jobError } = await service.from("generation_jobs").select("job_id,session_id,org_id").eq("job_id", jobId).eq("org_id", workspace.organization.id).single();
  if (jobError) throw new Error(jobError.message);
  if (!job) throw new Error("Generation job not found.");
  const allowed = await jobImageAssets(job);
  const asset = matchImageAsset(allowed, storagePath);
  if (!asset) throw new Error("This image does not belong to the requested generation job.");
  const blob = await downloadCatalogObject(workspace.organization.id, asset.storagePath, asset.storageBackend, asset.fallbackUrl);
  return { base64: await blobToBase64(blob), mimeType: blob.type || "image/png" };
}

// Batched sibling of downloadGeneratedAsset for the "Download ZIP" flow. Calling the
// single-asset operation once per pose meant N separate function invocations - each paying
// its own cold-start and Google OAuth token exchange - which is what made ZIP downloads slow.
// This does one job lookup, one batched ownership check, and fetches every image in parallel
// within a single invocation (one shared token), so the client makes exactly one round trip.
async function downloadGeneratedAssets(request: Request, args: JsonRecord) {
  const { workspace } = await workspaceFor(request, "planning.view");
  const jobId = String(args.jobId || "");
  const storagePaths = [...new Set((Array.isArray(args.storagePaths) ? args.storagePaths : Array.isArray(args.urls) ? args.urls : []).map((value) => String(value || "")).filter(Boolean))];
  if (!jobId || !storagePaths.length) throw new Error("jobId and storagePaths are required.");
  const { data: job, error: jobError } = await service.from("generation_jobs").select("job_id,session_id,org_id").eq("job_id", jobId).eq("org_id", workspace.organization.id).single();
  if (jobError) throw new Error(jobError.message);
  if (!job) throw new Error("Generation job not found.");
  const allowed = await jobImageAssets(job);
  const assetResults = await Promise.all(storagePaths.map(async (storagePath) => {
    const asset = matchImageAsset(allowed, storagePath);
    if (!asset) return { storagePath, error: "This image does not belong to the requested generation job." };
    try {
      const blob = await downloadCatalogObject(workspace.organization.id, asset.storagePath, asset.storageBackend, asset.fallbackUrl);
      return { storagePath, base64: await blobToBase64(blob), mimeType: blob.type || "image/png" };
    } catch (error) {
      return { storagePath, error: errorMessage(error) };
    }
  }));
  return { assets: assetResults };
}

async function downloadCatalogProductionAssets(request: Request, args: JsonRecord) {
  const { workspace } = await workspaceFor(request, "planning.view");
  const workItemId = String(args.workItemId || "");
  const requestedPaths = new Set(
    (Array.isArray(args.storagePaths) ? args.storagePaths : [])
      .map((value) => String(value || "").trim().replace(/^\/+/, ""))
      .filter(Boolean),
  );
  const requestedPoseIndexes = new Set(
    (Array.isArray(args.poseIndexes) ? args.poseIndexes : [])
      .map((value) => Number(value || 0))
      .filter((value) => Number.isInteger(value) && value > 0),
  );
  if (!workItemId) throw new Error("A catalog work item is required.");
  const { data: workItem, error: workItemError } = await service.from("catalog_work_items")
    .select("id,catalog_session_id,generation_job_id")
    .eq("id", workItemId)
    .eq("organization_id", workspace.organization.id)
    .maybeSingle();
  if (workItemError) throw new Error(workItemError.message);
  if (!workItem?.catalog_session_id) throw new Error("This work item has no generated session assets.");
  const { data: poses, error: posesError } = await service.from("session_generations")
    .select("generation_id,pose_index,title,storage_path,storage_backend,output_url,status,generation_data")
    .eq("session_id", workItem.catalog_session_id)
    .eq("status", "completed")
    .order("pose_index");
  if (posesError) throw new Error(posesError.message);
  const scopedPoses = workItem.generation_job_id
    ? scopePoseRowsToJob(poses || [], workItem.generation_job_id)
    : (poses || []);
  const selected = scopedPoses.filter((pose) => {
    const storagePath = String(pose.storage_path || "").trim().replace(/^\/+/, "");
    if (requestedPoseIndexes.size && !requestedPoseIndexes.has(Number(pose.pose_index || 0))) return false;
    return !requestedPaths.size || requestedPaths.has(storagePath) || (pose.output_url && requestedPaths.has(String(pose.output_url).trim()));
  });
  if (!selected.length) throw new Error("No completed generated assets were selected.");

  const assets = await Promise.all(selected.map(async (pose) => {
    const storagePath = String(pose.storage_path || "");
    const outputUrl = String(pose.output_url || "");
    try {
      const blob = storagePath
        ? await downloadCatalogObject(workspace.organization.id, storagePath, pose.storage_backend, outputUrl)
        : await downloadCatalogObject(workspace.organization.id, outputUrl, "external", outputUrl);
      return {
        storagePath,
        poseIndex: Number(pose.pose_index || 0),
        title: String(pose.title || ""),
        base64: await blobToBase64(blob),
        mimeType: blob.type || "image/png",
      };
    } catch (error) {
      return {
        storagePath,
        poseIndex: Number(pose.pose_index || 0),
        title: String(pose.title || ""),
        error: errorMessage(error),
      };
    }
  }));
  return { assets };
}

async function adminGenerationFlowList(request: Request) {
  const { workspace } = await workspaceFor(request);
  if (!workspace.isAdmin && !workspace.permissions.includes("admin.settings")) throw new Error("You do not have access to the admin console.");
  
  const { data: jobs, error } = await service.from("generation_jobs")
    .select("job_id, session_id, sku_name, status, model, provider, actual_cost_usd, started_at, batch_id, current_pose")
    .eq("org_id", workspace.organization.id)
    .order("started_at", { ascending: false })
    .limit(50);
  if (error) throw new Error(error.message);

  const { data: sessions, error: sessionError } = await service.from("catalog_sessions")
    .select("session_id, planning_request_id, status, created_at, session_data")
    .eq("organization_id", workspace.organization.id)
    .order("created_at", { ascending: false })
    .limit(50);
  if (sessionError) throw new Error(sessionError.message);
  
  // Combine both V1 jobs and V2 sessions. Map V2 sessions to look like jobs for the UI list.
  const mappedSessions = (sessions || []).map((s: any) => {
    const data = s.session_data || {};
    return {
      job_id: s.session_id, // Reuse job_id field for session_id to satisfy frontend
      session_id: s.session_id,
      sku_name: data.skuName || data.skuId || "Unknown",
      status: s.status,
      model: "V2 Node Graph",
      provider: "Antigravity Node Engine",
      actual_cost_usd: 0,
      started_at: s.created_at,
      batch_id: s.planning_request_id, // Close enough for the list UI
      current_pose: null,
      is_v2: true
    };
  });

  const combined = [...(jobs || []), ...mappedSessions].sort((a, b) => new Date(b.started_at).getTime() - new Date(a.started_at).getTime()).slice(0, 50);

  return { jobs: combined };
}

async function buildGenerationFlowTrace(job: JsonRecord, organizationId: string) {
  const [session, poses, aiRuns, qaReviews, learning] = await Promise.all([
    service.from("catalog_sessions").select("*").eq("session_id", job.session_id).maybeSingle(),
    service.from("session_generations").select("*").eq("session_id", job.session_id).order("pose_index"),
    service.from("ai_runs").select("*").eq("job_id", String(job.job_id)).order("created_at"),
    service.from("qa_reviews").select("*").eq("generation_job_id", String(job.job_id)).order("created_at"),
    service.from("generation_learnings").select("*").eq("job_id", String(job.job_id)).order("created_at", { ascending: false }),
  ]);

  for (const result of [session, poses, aiRuns, qaReviews, learning]) {
    if (result.error) throw new Error(result.error.message);
  }

  const rawSessionData = session.data?.session_data ? { ...(session.data.session_data as JsonRecord) } : null;
  if (rawSessionData && Array.isArray(rawSessionData.references)) {
    rawSessionData.references = await Promise.all(
      (rawSessionData.references as JsonRecord[]).map(async (ref) => ({
        ...ref,
        downloadUrl: ref.storagePath
          ? await signCatalogObject(organizationId, String(ref.storagePath), ref.storageBackend, String(ref.downloadUrl || ref.url || ""))
          : (ref.downloadUrl || ref.url || ""),
      })),
    );
  }

  const scopedPoseRows = scopePoseRowsToJob((poses.data || []) as PoseRowLike[], String(job.job_id)) as JsonRecord[];
  const signedPoses = await Promise.all(scopedPoseRows.map(async (pose) => {
    const outputUrl = pose.storage_path
      ? await signCatalogObject(organizationId, String(pose.storage_path), pose.storage_backend, String(pose.output_url || ""))
      : String(pose.output_url || "");
    const genData = pose.generation_data && typeof pose.generation_data === "object" ? { ...(pose.generation_data as JsonRecord) } : {};
    if (Array.isArray(genData.rejectedAttempts)) {
      genData.rejectedAttempts = await Promise.all(
        (genData.rejectedAttempts as JsonRecord[]).map(async (attempt) => ({
          ...attempt,
          url: attempt.storagePath
            ? await signCatalogObject(organizationId, String(attempt.storagePath), attempt.storageBackend || pose.storage_backend, String(attempt.url || ""))
            : String(attempt.url || ""),
        })),
      );
    }
    return { ...pose, output_url: outputUrl, generation_data: genData };
  }));

  return {
    summary: job,
    session: rawSessionData,
    poses: signedPoses,
    aiRuns: aiRuns.data || [],
    qaReviews: qaReviews.data || [],
    learnings: learning.data || [],
    learning: learning.data?.[0] ?? null,
  };
}

async function historyGenerationFlowGet(request: Request, args: JsonRecord) {
  const { workspace } = await workspaceFor(request);
  
  const jobId = String(args.jobId || "");
  if (!jobId) throw new Error("jobId is required.");

  const operationalWorkflow = await getCatalogWorkflowDetail(service, workspace, { jobId });
  if (operationalWorkflow) return operationalWorkflow;

  if (jobId.startsWith("session_")) {
    const [session, nodes, edges] = await Promise.all([
      service.from("catalog_sessions").select("*").eq("session_id", jobId).eq("organization_id", workspace.organization.id).single(),
      service.from("generation_flow_nodes").select("*").eq("session_id", jobId).order("created_at"),
      service.from("generation_flow_edges").select("*").eq("session_id", jobId)
    ]);
    
    if (session.error) throw new Error("Session not found.");
    if (nodes.error) throw new Error(nodes.error.message);
    if (edges.error) throw new Error(edges.error.message);
    
    return {
      is_v2: true,
      session: session.data,
      nodes: nodes.data || [],
      edges: edges.data || []
    };
  }

  const { data: job, error: jobError } = await service.from("generation_jobs").select("*").eq("job_id", jobId).eq("org_id", workspace.organization.id).single();
  if (jobError || !job) throw new Error("Job not found.");
  
  if (!workspace.isAdmin && !workspace.permissions.includes("admin.settings") && job.user_id !== workspace.user.firebaseUid) {
    throw new Error("You do not have permission to view diagnostics for this job.");
  }

  return buildGenerationFlowTrace(job as JsonRecord, workspace.organization.id);
}

async function adminGenerationFlowGet(request: Request, args: JsonRecord) {
  const { workspace } = await workspaceFor(request);
  if (!workspace.isAdmin && !workspace.permissions.includes("admin.settings")) throw new Error("You do not have access to the admin console.");
  
  const jobId = String(args.jobId || "");
  if (!jobId) throw new Error("jobId is required.");

  if (jobId.startsWith("session_")) {
    const [session, nodes, edges] = await Promise.all([
      service.from("catalog_sessions").select("*").eq("session_id", jobId).eq("organization_id", workspace.organization.id).single(),
      service.from("generation_flow_nodes").select("*").eq("session_id", jobId).order("created_at"),
      service.from("generation_flow_edges").select("*").eq("session_id", jobId)
    ]);
    
    if (session.error) throw new Error("Session not found.");
    if (nodes.error) throw new Error(nodes.error.message);
    if (edges.error) throw new Error(edges.error.message);
    
    return {
      is_v2: true,
      session: session.data,
      nodes: nodes.data || [],
      edges: edges.data || []
    };
  }

  const { data: job, error: jobError } = await service.from("generation_jobs").select("*").eq("job_id", jobId).eq("org_id", workspace.organization.id).single();
  if (jobError || !job) throw new Error("Job not found.");

  return buildGenerationFlowTrace(job as JsonRecord, workspace.organization.id);
}

const ADMIN_MANAGED_VISION_PURPOSES: VisionPurpose[] = ["product_truth", "qa"];
const ADMIN_MANAGED_AI_PURPOSES: AiModelPurpose[] = [
  "product_truth",
  "qa",
  "image_generation",
];

function visionProviderConfigured(provider: AiProvider) {
  return Boolean(Deno.env.get(providerSecretName(provider))?.trim());
}

function aiModelRegistryForAdmin() {
  type RegistryModel = {
    id: string;
    label: string;
    help?: string;
    purposes: string[];
    thinkingLevels: string[];
  };
  return AI_PROVIDERS.map((provider) => {
    const models = new Map<string, RegistryModel>();
    for (const purpose of ADMIN_MANAGED_AI_PURPOSES) {
      for (const model of AI_MODEL_REGISTRY[provider][purpose] || []) {
        const existing: RegistryModel = models.get(model) || {
          id: model,
          label: aiModelDisplayLabel(model),
          help: aiModelHelpText(model),
          purposes: [],
          thinkingLevels: [],
        };
        if (!existing.purposes.includes(purpose)) existing.purposes.push(purpose);
        for (const thinking of allowedThinkingLevels({ provider, model }, purpose, { strictJson: true })) {
          if (!existing.thinkingLevels.includes(thinking)) existing.thinkingLevels.push(thinking);
        }
        models.set(model, existing);
      }
    }
    return { provider, configured: visionProviderConfigured(provider), models: [...models.values()] };
  });
}

function defaultAdminAiPolicyRow(purpose: AiModelPurpose) {
  if (purpose === "image_generation") {
    const route = defaultImageGenerationPolicy();
    return {
      purpose,
      primaryProvider: route.provider,
      primaryModel: route.model,
      primaryThinking: route.thinkingLevel,
      fallbackEnabled: false,
      fallbackProvider: "",
      fallbackModel: "",
      fallbackThinking: "",
      revision: route.revision,
    };
  }
  const defaultPrimary = defaultVisionRoute({ purpose });
  const defaultFallback = defaultVisionFallback({ purpose });
  return {
    purpose,
    primaryProvider: defaultPrimary.provider,
    primaryModel: defaultPrimary.model,
    primaryThinking: defaultPrimary.thinkingLevel,
    fallbackEnabled: true,
    fallbackProvider: defaultFallback.provider,
    fallbackModel: defaultFallback.model,
    fallbackThinking: defaultFallback.thinkingLevel,
    revision: 0,
  };
}

/**
 * Legacy policy rows predate the strict provider/model registry. Never echo a
 * mismatched pair into a select box: present a safe, editable default and make
 * the repair explicit. Runtime resolution remains fail-closed until an admin
 * saves the repaired configuration.
 */
function adminAiPolicyRow(purpose: AiModelPurpose, row?: JsonRecord | null) {
  const fallback = defaultAdminAiPolicyRow(purpose);
  if (!row) return fallback;
  let primary: NormalizedAiModelRoute;
  try {
    primary = assertAllowedAiModelRoute({
      provider: String(row.primary_provider || ""),
      model: String(row.primary_model || ""),
      thinkingLevel: String(row.primary_reasoning || ""),
    }, purpose, { strictJson: true });
  } catch {
    return {
      ...fallback,
      repairRequired: true,
      repairMessage: "This stored provider/model pair is no longer valid. The form shows a safe default; review it and save the repaired policy.",
    };
  }
  if (purpose === "image_generation") {
    if (row.fallback_enabled === true) {
      return {
        purpose,
        primaryProvider: primary.provider,
        primaryModel: primary.model,
        primaryThinking: primary.thinkingLevel,
        fallbackEnabled: false,
        fallbackProvider: "",
        fallbackModel: "",
        fallbackThinking: "",
        revision: Math.max(1, Number(row.revision || 1)),
        repairRequired: true,
        repairMessage: "Image generation cannot use a fallback provider. The fallback has been cleared in this form; save to repair the stored policy.",
      };
    }
    return {
      purpose,
      primaryProvider: primary.provider,
      primaryModel: primary.model,
      primaryThinking: primary.thinkingLevel,
      fallbackEnabled: false,
      fallbackProvider: "",
      fallbackModel: "",
      fallbackThinking: "",
      revision: Math.max(1, Number(row.revision || 1)),
    };
  }
  if (row.fallback_enabled !== true) {
    return {
      purpose,
      primaryProvider: primary.provider,
      primaryModel: primary.model,
      primaryThinking: primary.thinkingLevel,
      fallbackEnabled: false,
      fallbackProvider: "",
      fallbackModel: "",
      fallbackThinking: "",
      revision: Math.max(1, Number(row.revision || 1)),
    };
  }
  try {
    const secondary = assertAllowedAiModelRoute({
      provider: String(row.fallback_provider || ""),
      model: String(row.fallback_model || ""),
      thinkingLevel: String(row.fallback_reasoning || ""),
    }, purpose, { strictJson: true });
    return {
      purpose,
      primaryProvider: primary.provider,
      primaryModel: primary.model,
      primaryThinking: primary.thinkingLevel,
      fallbackEnabled: true,
      fallbackProvider: secondary.provider,
      fallbackModel: secondary.model,
      fallbackThinking: secondary.thinkingLevel,
      revision: Math.max(1, Number(row.revision || 1)),
    };
  } catch {
    return {
      purpose,
      primaryProvider: primary.provider,
      primaryModel: primary.model,
      primaryThinking: primary.thinkingLevel,
      fallbackEnabled: false,
      fallbackProvider: "",
      fallbackModel: "",
      fallbackThinking: "",
      revision: Math.max(1, Number(row.revision || 1)),
      repairRequired: true,
      repairMessage: "The stored fallback provider/model pair is no longer valid. It has been removed in this form; save to repair the policy.",
    };
  }
}

// Credits and prepaid recharge requests. credit_recharges is server-only: every read and write
// goes through the service client with the organization and member taken from the verified
// workspace, never from the request arguments.
const RECHARGE_COLUMNS = "id, pack_skus, amount_inr, status, provider, created_at, paid_at";

function rechargeIdFrom(value: unknown) {
  const id = String(value || "");
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) throw new Error("Unknown recharge request.");
  return id;
}

async function billingOverviewOperation(request: Request) {
  const { workspace } = await workspaceFor(request);
  const { data, error } = await service.from("credit_recharges")
    .select(RECHARGE_COLUMNS)
    .eq("organization_id", workspace.organization.id)
    .order("created_at", { ascending: false })
    .limit(20);
  if (error) throw new Error("Could not load your recharge history.");
  return {
    usesCredits: isExternalSeller(workspace.organization.settings),
    credits: Number(workspace.organization.credits ?? 0),
    recharges: data || [],
  };
}

async function requestRechargeOperation(request: Request, args: JsonRecord) {
  const { workspace } = await workspaceFor(request, "studio.generate");
  if (!isExternalSeller(workspace.organization.settings)) {
    throw new Error("This workspace has full access and does not use recharge packs.");
  }
  const { data, error } = await service.rpc("app_request_credit_recharge", {
    p_org_id: workspace.organization.id,
    p_member_id: workspace.member.id,
    p_pack_skus: Math.trunc(Number(args.skus)) || 0,
  });
  if (error) throw new Error(error.message || "Could not send the recharge request.");
  return data;
}

async function cancelRechargeOperation(request: Request, args: JsonRecord) {
  const { workspace } = await workspaceFor(request, "studio.generate");
  const { data, error } = await service.from("credit_recharges")
    .update({ status: "cancelled", updated_at: new Date().toISOString() })
    .eq("id", rechargeIdFrom(args.id))
    .eq("organization_id", workspace.organization.id)
    .eq("status", "requested")
    .select("id");
  if (error) throw new Error("Could not cancel the recharge request.");
  return { cancelled: (data || []).length > 0 };
}

async function rechargeApproverFor(request: Request) {
  const { workspace } = await workspaceFor(request);
  if (!canApproveRecharges(workspace)) {
    throw new Error("Only administrators of the primary organization can manage recharges.");
  }
  return workspace;
}

async function adminRechargesListOperation(request: Request) {
  await rechargeApproverFor(request);
  const { data, error } = await service.from("credit_recharges")
    .select(`${RECHARGE_COLUMNS}, organization_id, organization:organizations(name, credits)`)
    .order("created_at", { ascending: false })
    .limit(100);
  if (error) throw new Error("Could not load recharge requests.");
  return { recharges: data || [] };
}

async function adminRechargesApproveOperation(request: Request, args: JsonRecord) {
  const workspace = await rechargeApproverFor(request);
  const { data, error } = await service.rpc("app_approve_credit_recharge", {
    p_recharge_id: rechargeIdFrom(args.id),
    p_approved_by: workspace.member.id,
  });
  if (error) throw new Error(error.message || "Could not approve the recharge.");
  return data;
}

const CATALOG_API_BASE = "https://aistudio-api.youthnic.shop";

async function requireApiAccess(request: Request) {
  const { workspace } = await workspaceFor(request);
  if (!workspace.isAdmin && !workspace.permissions.includes("admin.settings")) {
    throw new Error("Permission required: admin.settings");
  }
  return workspace;
}

async function adminApiAccessList(request: Request) {
  const workspace = await requireApiAccess(request);
  const orgId = workspace.organization.id;
  const [keysResult, sessionsResult] = await Promise.all([
    service.from("organization_api_keys").select("id,name,key_prefix,scopes,created_at,expires_at,revoked_at,last_used_at").eq("organization_id", orgId).order("created_at", { ascending: false }),
    service.from("organization_api_sessions").select("id,api_key_id,token_prefix,label,expires_at,created_at,revoked_at,last_used_at").eq("organization_id", orgId).order("created_at", { ascending: false }).limit(50),
  ]);
  if (keysResult.error) throw new Error(keysResult.error.message);
  if (sessionsResult.error) throw new Error(sessionsResult.error.message);
  return {
    apiBaseUrl: CATALOG_API_BASE,
    docsUrl: `${CATALOG_API_BASE}/docs`,
    keys: keysResult.data || [],
    sessions: sessionsResult.data || [],
  };
}

async function adminApiAccessCreateKey(request: Request, args: JsonRecord) {
  const workspace = await requireApiAccess(request);
  const name = cleanKeyName(args.name);
  const expiresAt = keyExpiresAt(args.expiresInDays ?? args.expires_in_days);
  const nowIso = new Date().toISOString();
  const { count, error: countError } = await service.from("organization_api_keys").select("id", { count: "exact", head: true }).eq("organization_id", workspace.organization.id).is("revoked_at", null).or(`expires_at.is.null,expires_at.gt.${nowIso}`);
  if (countError) throw new Error(countError.message);
  assertCapacity(count || 0, MAX_ACTIVE_API_KEYS, "This organization already has 20 active API keys. Revoke one first.");
  const secret = mintToken(API_KEY_PREFIX);
  const { data, error } = await service.from("organization_api_keys").insert({
    organization_id: workspace.organization.id,
    name,
    key_prefix: tokenPrefix(secret),
    key_hash: await sha256Hex(secret),
    scopes: ["catalog.read"],
    expires_at: expiresAt,
    created_by_member_id: workspace.member.id,
  }).select("id,name,key_prefix,scopes,expires_at,created_at").single();
  if (error || !data) throw new Error(error?.message || "Could not create the API key.");
  await service.from("audit_logs").insert({
    organization_id: workspace.organization.id, actor_member_id: workspace.member.id, actor_email: workspace.user.email,
    action: "admin.api_key.created", resource_type: "organization_api_key", resource_id: data.id,
    metadata: { name, keyPrefix: data.key_prefix, expiresAt },
  });
  return { ...data, secret };
}

async function adminApiAccessRevokeKey(request: Request, args: JsonRecord) {
  const workspace = await requireApiAccess(request);
  const keyId = String(args.keyId || args.key_id || "");
  if (!keyId) throw new Error("API key not found.");
  const { data: key, error } = await service.from("organization_api_keys").select("id,name,key_prefix,revoked_at").eq("id", keyId).eq("organization_id", workspace.organization.id).maybeSingle();
  if (error) throw new Error(error.message);
  if (!key) throw new Error("API key not found.");
  if (!key.revoked_at) {
    const now = new Date().toISOString();
    const [keyUpdate, sessionUpdate] = await Promise.all([
      service.from("organization_api_keys").update({ revoked_at: now }).eq("id", keyId).eq("organization_id", workspace.organization.id),
      service.from("organization_api_sessions").update({ revoked_at: now }).eq("api_key_id", keyId).eq("organization_id", workspace.organization.id).is("revoked_at", null),
    ]);
    if (keyUpdate.error) throw new Error(keyUpdate.error.message);
    if (sessionUpdate.error) throw new Error(sessionUpdate.error.message);
    await service.from("audit_logs").insert({
      organization_id: workspace.organization.id, actor_member_id: workspace.member.id, actor_email: workspace.user.email,
      action: "admin.api_key.revoked", resource_type: "organization_api_key", resource_id: keyId,
      metadata: { name: key.name, keyPrefix: key.key_prefix },
    });
  }
  return { revoked: true, id: keyId };
}

async function adminApiAccessCreateSession(request: Request, args: JsonRecord) {
  const workspace = await requireApiAccess(request);
  const keyId = String(args.keyId || args.key_id || "");
  const label = cleanSessionLabel(args.label);
  const ttlHours = clampTtlHours(args.ttlHours ?? args.ttl_hours);
  const expiresAt = ttlHours === null ? null : new Date(Date.now() + ttlHours * 3_600_000).toISOString();
  const { data: key, error } = await service.from("organization_api_keys").select("id,revoked_at").eq("id", keyId).eq("organization_id", workspace.organization.id).maybeSingle();
  if (error) throw new Error(error.message);
  if (!key || key.revoked_at) throw new Error("Choose an active API key.");
  const { count, error: countError } = await service.from("organization_api_sessions").select("id", { count: "exact", head: true }).eq("organization_id", workspace.organization.id).is("revoked_at", null).or(`expires_at.is.null,expires_at.gt.${new Date().toISOString()}`);
  if (countError) throw new Error(countError.message);
  assertCapacity(count || 0, MAX_LIVE_SESSIONS, "This organization already has 50 live sessions. Revoke one first.");
  const secret = mintToken(API_SESSION_PREFIX);
  const { data, error: insertError } = await service.from("organization_api_sessions").insert({
    organization_id: workspace.organization.id,
    api_key_id: keyId,
    token_hash: await sha256Hex(secret),
    token_prefix: tokenPrefix(secret),
    label,
    expires_at: expiresAt,
    created_by_member_id: workspace.member.id,
  }).select("id,api_key_id,token_prefix,label,expires_at,created_at").single();
  if (insertError || !data) throw new Error(insertError?.message || "Could not create the session.");
  await service.from("audit_logs").insert({
    organization_id: workspace.organization.id, actor_member_id: workspace.member.id, actor_email: workspace.user.email,
    action: "admin.api_session.created", resource_type: "organization_api_session", resource_id: data.id,
    metadata: { keyId, label, expiresAt },
  });
  return { ...data, secret };
}

async function adminApiAccessRevokeSession(request: Request, args: JsonRecord) {
  const workspace = await requireApiAccess(request);
  const sessionId = String(args.sessionId || args.session_id || "");
  if (!sessionId) throw new Error("Session not found.");
  const { data: row, error } = await service.from("organization_api_sessions").select("id,revoked_at").eq("id", sessionId).eq("organization_id", workspace.organization.id).maybeSingle();
  if (error) throw new Error(error.message);
  if (!row) throw new Error("Session not found.");
  if (!row.revoked_at) {
    const { error: updateError } = await service.from("organization_api_sessions").update({ revoked_at: new Date().toISOString() }).eq("id", sessionId).eq("organization_id", workspace.organization.id);
    if (updateError) throw new Error(updateError.message);
    await service.from("audit_logs").insert({
      organization_id: workspace.organization.id, actor_member_id: workspace.member.id, actor_email: workspace.user.email,
      action: "admin.api_session.revoked", resource_type: "organization_api_session", resource_id: sessionId,
      metadata: {},
    });
  }
  return { revoked: true, id: sessionId };
}

async function adminOverview(request: Request) {
  const { workspace } = await workspaceFor(request);
  if (!workspace.isAdmin && !workspace.permissions.some((permission) => permission.startsWith("admin."))) throw new Error("You do not have access to the admin console.");
  const orgId = workspace.organization.id;
  const [membersResult, rolesResult, permissionsResult, rolePermissionsResult, memberRolesResult, teamsResult, teamMembershipsResult, auditsResult, automationResult, deliveriesResult, usageResult, aiRunsResult, aiPoliciesResult] = await Promise.all([
    service.from("organization_members").select("*").eq("organization_id", orgId).order("display_name"),
    service.from("roles").select("*").eq("organization_id", orgId).order("name"),
    service.from("permissions").select("*").order("module").order("key"),
    service.from("role_permissions").select("*"),
    service.from("member_roles").select("*"),
    service.from("organization_teams").select("*").eq("organization_id", orgId).order("active", { ascending: false }).order("name"),
    service.from("organization_team_memberships").select("*").eq("organization_id", orgId),
    service.from("audit_logs").select("*").eq("organization_id", orgId).order("created_at", { ascending: false }).limit(30),
    service.from("event_automation_settings").select("*").eq("organization_id", orgId).maybeSingle(),
    service.from("event_email_deliveries").select("*").eq("organization_id", orgId).order("created_at", { ascending: false }).limit(10),
    service.from("openai_usage_daily").select("usage_date,image_count,request_count,actual_cost_usd,synced_at").eq("organization_id", orgId).order("usage_date", { ascending: false }).limit(100),
    service.from("ai_runs").select("job_id, session_id, pose_index, run_kind, provider, model, input_tokens, output_tokens, cost_usd, created_at").eq("organization_id", orgId).order("created_at", { ascending: false }).limit(200),
    service.from("organization_ai_model_policies").select("purpose,primary_provider,primary_model,primary_reasoning,fallback_enabled,fallback_provider,fallback_model,fallback_reasoning,revision")
      .eq("organization_id", orgId).in("purpose", ADMIN_MANAGED_AI_PURPOSES),
  ]);
  for (const result of [membersResult, rolesResult, permissionsResult, rolePermissionsResult, memberRolesResult, teamsResult, teamMembershipsResult, auditsResult, automationResult, deliveriesResult, usageResult, aiRunsResult]) if (result.error) throw new Error(result.error.message);
  if (aiPoliciesResult.error && aiPoliciesResult.error.code !== "42P01") throw new Error(aiPoliciesResult.error.message);
  const permissions = permissionsResult.data || [];
  const roles = (rolesResult.data || []).map((role) => ({
    ...role,
    permissions: (rolePermissionsResult.data || []).filter((link) => link.role_id === role.id).map((link) => permissions.find((permission) => permission.id === link.permission_id)?.key).filter(Boolean),
  }));
  const members = (membersResult.data || []).map((member) => ({
    ...member,
    user: { id: member.id, firebaseUid: member.firebase_uid, email: member.email, name: member.display_name, displayName: member.display_name, status: member.status },
    roles: (memberRolesResult.data || []).filter((link) => link.member_id === member.id).map((link) => roles.find((role) => role.id === link.role_id)).filter(Boolean),
  }));
  const teams = (teamsResult.data || []).map((team) => ({
    ...team,
    memberships: (teamMembershipsResult.data || [])
      .filter((membership) => membership.team_id === team.id && membership.active)
      .map((membership) => ({
        ...membership,
        member: members.find((member) => member.id === membership.member_id) || null,
      }))
      .sort((left, right) => {
        if (left.membership_role !== right.membership_role) return left.membership_role === "lead" ? -1 : 1;
        return String(left.member?.display_name || "").localeCompare(String(right.member?.display_name || ""));
      }),
  }));
  return {
    capabilities: {
      canManageUsers: workspace.isAdmin || workspace.permissions.includes("admin.users.manage"),
      canManageRoles: workspace.isAdmin || workspace.permissions.includes("admin.roles.manage"),
      canManageSettings: workspace.isAdmin || workspace.permissions.includes("admin.settings"),
      canManageApiAccess: workspace.isAdmin || workspace.permissions.includes("admin.settings"),
    },
    health: {
      supabase: true, firebaseConfigured: Boolean(Deno.env.get("FIREBASE_SERVICE_ACCOUNT")),
      openaiConfigured: visionProviderConfigured("openai"), geminiConfigured: visionProviderConfigured("gemini"),
      qwenConfigured: visionProviderConfigured("qwen"), metaConfigured: visionProviderConfigured("meta"),
      zaiConfigured: visionProviderConfigured("zai"),
      openaiAdminConfigured: Boolean(Deno.env.get("OPENAI_ADMIN_KEY")), emailConfigured: Boolean(Deno.env.get("RESEND_API_KEY") && Deno.env.get("RESEND_FROM")),
      memberCount: members.length, settingsCount: automationResult.data ? 1 : 0,
    },
    members, roles, teams, permissions, recentAuditLogs: auditsResult.data || [],
    automationSettings: automationResult.data,
    recentEventDeliveries: deliveriesResult.data || [],
    openaiUsage: {
      images: (usageResult.data || []).reduce((total, row) => total + Number(row.image_count || 0), 0),
      requests: (usageResult.data || []).reduce((total, row) => total + Number(row.request_count || 0), 0),
      costUsd: (usageResult.data || []).reduce((total, row) => total + Number(row.actual_cost_usd || 0), 0),
      lastSyncedAt: (usageResult.data || []).map((row) => row.synced_at).filter(Boolean).sort().at(-1) || null,
    },
    recentAiRuns: aiRunsResult.data || [],
    aiModelPolicies: ADMIN_MANAGED_AI_PURPOSES.map((purpose) => adminAiPolicyRow(
      purpose,
      ((aiPoliciesResult.data || []) as JsonRecord[]).find((entry) => entry.purpose === purpose),
    )),
    aiModelRegistry: aiModelRegistryForAdmin(),
  };
}

async function ensureRoles(orgId: string, roleIds: string[]) {
  if (!roleIds.length) throw new Error("Select at least one valid role.");
  const { data: roles, error } = await service.from("roles").select("*").eq("organization_id", orgId).in("id", roleIds);
  if (error || !roles || roles.length !== new Set(roleIds).size) throw new Error("One or more selected roles are invalid.");
  return roles;
}

async function upsertOrganizationTeamOperation(request: Request, args: JsonRecord) {
  const { workspace } = await workspaceFor(request, "admin.users.manage");
  const orgId = workspace.organization.id;
  const teamId = String(args.teamId || "").trim();
  const name = String(args.name || "").trim().replace(/\s+/g, " ");
  const description = String(args.description || "").trim().slice(0, 500);
  const teamType = ["planning", "generation", "review", "listing", "general"].includes(String(args.teamType))
    ? String(args.teamType)
    : "general";
  const active = args.active !== false;
  const memberIds = [...new Set((Array.isArray(args.memberIds) ? args.memberIds : []).map(String).filter(Boolean))];
  const requestedLeadMemberId = String(args.leadMemberId || "").trim();
  const leadMemberId = active && requestedLeadMemberId ? requestedLeadMemberId : null;
  if (name.length < 2 || name.length > 100) throw new Error("Team name must contain between 2 and 100 characters.");
  if (teamId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(teamId)) throw new Error("Choose a valid organization team.");
  if (leadMemberId && !memberIds.includes(leadMemberId)) throw new Error("The team lead must also be selected as a team member.");

  let slug = slugify(name).slice(0, 80).replace(/-+$/g, "");
  if (!slug) throw new Error("Team name must contain at least one letter or number.");
  if (teamId) {
    const { data: current, error: currentError } = await service.from("organization_teams")
      .select("id,slug,is_system").eq("organization_id", orgId).eq("id", teamId).maybeSingle();
    if (currentError) throw new Error(currentError.message);
    if (!current) throw new Error("Organization team not found.");
    if (current.is_system && !active) throw new Error("Built-in workflow teams cannot be archived.");
    slug = String(current.slug);
  }

  const effectiveMemberIds = active ? memberIds : [];
  if (effectiveMemberIds.length) {
    const { data: members, error: membersError } = await service.from("organization_members")
      .select("id").eq("organization_id", orgId).eq("status", "active").in("id", effectiveMemberIds);
    if (membersError) throw new Error(membersError.message);
    if ((members || []).length !== effectiveMemberIds.length) throw new Error("Every team member must be active in this workspace.");
  }

  const { data: savedTeamId, error } = await service.rpc("upsert_organization_team", {
    p_organization_id: orgId,
    p_team_id: teamId || null,
    p_name: name,
    p_slug: slug,
    p_description: description,
    p_team_type: teamType,
    p_active: active,
    p_member_ids: effectiveMemberIds,
    p_lead_member_id: leadMemberId,
    p_actor_member_id: workspace.member.id,
    p_actor_email: workspace.user.email,
  });
  if (error) {
    if (error.code === "23505") throw new Error("A team with this name already exists in the workspace.");
    throw new Error(error.message);
  }
  return { success: true, teamId: String(savedTeamId), memberCount: effectiveMemberIds.length };
}

async function countActiveAdmins(orgId: string) {
  const { data: adminRole, error: adminRoleError } = await service.from("roles").select("id").eq("organization_id", orgId).eq("slug", "admin").maybeSingle();
  if (adminRoleError) throw new Error(adminRoleError.message);
  if (!adminRole) return 0;
  const { data: links, error: linksError } = await service.from("member_roles").select("member_id").eq("role_id", adminRole.id);
  if (linksError) console.error(linksError.message);
  const memberIds = (links || []).map((link) => link.member_id);
  if (!memberIds.length) return 0;
  const { count } = await service.from("organization_members").select("id", { count: "exact", head: true }).eq("organization_id", orgId).eq("status", "active").in("id", memberIds);
  return count || 0;
}

async function createUserOperation(request: Request, args: JsonRecord) {
  const { workspace } = await workspaceFor(request, "admin.users.manage");
  const displayName = String(args.displayName || "").trim();
  const email = String(args.email || "").trim().toLowerCase();
  const password = String(args.password || "");
  const roleIds = (Array.isArray(args.roleIds) ? args.roleIds : []).map(String);
  if (!displayName) throw new Error("A full name is required.");
  if (!/^\S+@\S+\.\S+$/.test(email)) throw new Error("Enter a valid email address.");
  if (password.length < 8) throw new Error("Password must contain at least 8 characters.");
  const roles = await ensureRoles(workspace.organization.id, roleIds);
  const firebaseUser = await createFirebaseUser({ email, password, displayName }).catch((error) => {
    if (errorMessage(error).includes("EMAIL_EXISTS")) throw new Error("A Firebase account already exists for this email address.");
    throw error;
  });
  try {
    await updateFirebaseUser({
      uid: firebaseUser.localId,
      customClaims: { role: "authenticated", organizationId: workspace.organization.id, roleIds },
    });
    const { data: member, error: memberError } = await service.from("organization_members").insert({
      organization_id: workspace.organization.id, firebase_uid: firebaseUser.localId, email, display_name: displayName,
      status: "active", profile: {}, notification_preferences: {},
    }).select("id").single();
    if (memberError || !member) throw new Error(memberError?.message || "Could not create the organization member.");
    const { error: roleError } = await service.from("member_roles").insert(roleIds.map((roleId) => ({ member_id: member.id, role_id: roleId, assigned_by_member_id: workspace.member.id })));
    if (roleError) console.error(roleError.message);
    await service.from("audit_logs").insert({
      organization_id: workspace.organization.id, actor_member_id: workspace.member.id, actor_email: workspace.user.email,
      action: "admin.user.created", resource_type: "organization_member", resource_id: member.id,
      metadata: { firebaseUid: firebaseUser.localId, roleIds, roleNames: roles.map((role) => role.name) },
    });
    
    let welcomeEmailSent = false;
    try {
      const loginUrl = Deno.env.get("FRONTEND_URL") || "https://aistudio.youthnic.shop";
      const html = `
<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 600px; margin: 0 auto; background: #ffffff; padding: 32px; border: 1px solid #e5e7eb; border-radius: 8px;">
  <div style="text-align: center; margin-bottom: 32px;">
    <img src="https://aistudio.youthnic.shop/logo.png" alt="Youthnic AI Studio" style="max-height: 48px; width: auto;" />
  </div>
  <h2 style="color: #111827; font-size: 24px; font-weight: 600; margin-top: 0; margin-bottom: 16px; text-align: center;">Welcome to Youthnic AI Studio</h2>
  <div style="color: #374151; font-size: 16px; line-height: 1.6; margin-bottom: 32px; text-align: center;">
    Hi ${escapeHtml(displayName)},<br><br>
    An administrator has created an account for you at Youthnic AI Studio. You can now log in using this email address.
  </div>
  <div style="text-align: center; margin-bottom: 32px;">
    <a href="${loginUrl}" style="display: inline-block; background-color: #000000; color: #ffffff; font-weight: 600; font-size: 16px; text-decoration: none; padding: 12px 24px; border-radius: 6px;">
      Log In Now
    </a>
  </div>
  <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 24px 0;" />
  <p style="color: #6b7280; font-size: 14px; margin: 0; text-align: center;">Youthnic AI Studio Administration</p>
</div>
`;
      await sendEmail({
        recipients: [email],
        subject: "Welcome to Youthnic AI Studio",
        html
      });
      welcomeEmailSent = true;
    } catch (emailError) {
      console.error("Failed to send welcome email", emailError);
    }

    return { userId: member.id, firebaseUid: firebaseUser.localId, welcomeEmailSent };
  } catch (error) {
    await deleteFirebaseUser(firebaseUser.localId).catch(() => undefined);
    throw error;
  }
}

async function updateMemberOperation(request: Request, args: JsonRecord) {
  const { workspace } = await workspaceFor(request, "admin.users.manage");
  const memberId = String(args.memberId || "");
  const roleIds = (Array.isArray(args.roleIds) ? args.roleIds : []).map(String);
  const status = args.status === "disabled" ? "disabled" : "active";
  const roles = await ensureRoles(workspace.organization.id, roleIds);
  const { data: member, error: memberError } = await service.from("organization_members").select("*").eq("id", memberId).eq("organization_id", workspace.organization.id).single();
  if (memberError) throw new Error(memberError.message);
  if (!member) throw new Error("Organization member not found.");
  if (member.id === workspace.member.id && status !== "active") throw new Error("You cannot disable your own administrator account.");
  const { data: currentLinks, error: currentLinksError } = await service.from("member_roles").select("role_id,roles(slug)").eq("member_id", memberId);
  if (currentLinksError) console.error(currentLinksError.message);
  const currentAdmin = (currentLinks || []).some((link) => (link.roles as unknown as { slug?: string })?.slug === "admin");
  const nextAdmin = roles.some((role) => role.slug === "admin");
  if (currentAdmin && (!nextAdmin || status === "disabled") && await countActiveAdmins(workspace.organization.id) <= 1) throw new Error("At least one active administrator must remain.");
  await updateFirebaseUser({
    uid: member.firebase_uid, disabled: status === "disabled",
    ...(args.displayName ? { displayName: String(args.displayName).trim() } : {}),
    customClaims: { role: "authenticated", organizationId: workspace.organization.id, roleIds },
  });
  await service.from("member_roles").delete().eq("member_id", memberId);
  await service.from("member_roles").insert(roleIds.map((roleId) => ({ member_id: memberId, role_id: roleId, assigned_by_member_id: workspace.member.id })));
  await service.from("organization_members").update({ status, ...(args.displayName ? { display_name: String(args.displayName).trim() } : {}), updated_at: new Date().toISOString() }).eq("id", memberId);
  await service.from("audit_logs").insert({
    organization_id: workspace.organization.id, actor_member_id: workspace.member.id, actor_email: workspace.user.email,
    action: "admin.user.access_updated", resource_type: "organization_member", resource_id: memberId,
    metadata: { status, roleIds },
  });
  return { success: true };
}

async function updateOwnProfileOperation(request: Request, args: JsonRecord) {
  const { workspace } = await workspaceFor(request);
  const displayName = String(args.displayName || "").trim().replace(/\s+/g, " ");
  const jobTitle = String(args.jobTitle || "").trim().slice(0, 100);
  const phone = String(args.phone || "").trim().slice(0, 30);
  if (displayName.length < 2 || displayName.length > 80) throw new Error("Your name must contain between 2 and 80 characters.");
  const { data: member, error } = await service.from("organization_members").select("profile,notification_preferences").eq("id", workspace.member.id).eq("organization_id", workspace.organization.id).single();
  if (error || !member) throw new Error("Your organization profile could not be loaded.");
  const currentProfile = member.profile && typeof member.profile === "object" ? member.profile as JsonRecord : {};
  const currentNotifications = member.notification_preferences && typeof member.notification_preferences === "object" ? member.notification_preferences as JsonRecord : {};
  const notificationPreferences = {
    ...currentNotifications,
    catalog_assignments_in_app: args.catalogAssignmentsInApp !== false,
    catalog_handoff_email: args.catalogHandoffEmail !== false,
  };
  const updatedAt = new Date().toISOString();
  const [, memberUpdate, preferenceUpdate, auditInsert] = await Promise.all([
    updateFirebaseUser({ uid: workspace.user.firebaseUid, displayName }),
    service.from("organization_members").update({
      display_name: displayName,
      profile: { ...currentProfile, jobTitle, phone },
      notification_preferences: notificationPreferences,
      updated_at: updatedAt,
    }).eq("id", workspace.member.id).eq("organization_id", workspace.organization.id),
    service.from("organization_member_notification_preferences").upsert({
      organization_id: workspace.organization.id,
      member_id: workspace.member.id,
      catalog_assignments_in_app: notificationPreferences.catalog_assignments_in_app,
      catalog_handoff_email: notificationPreferences.catalog_handoff_email,
      updated_by_member_id: workspace.member.id,
      updated_at: updatedAt,
    }, { onConflict: "organization_id,member_id" }),
    service.from("audit_logs").insert({
      organization_id: workspace.organization.id, actor_member_id: workspace.member.id, actor_email: workspace.user.email,
      action: "profile.updated", resource_type: "organization_member", resource_id: workspace.member.id,
      metadata: { changed: ["displayName", "jobTitle", "phone", "catalogAssignmentsInApp", "catalogHandoffEmail"] },
    }),
  ]);
  if (memberUpdate.error) throw new Error(memberUpdate.error.message);
  if (preferenceUpdate.error) throw new Error(preferenceUpdate.error.message);
  if (auditInsert.error) throw new Error(auditInsert.error.message);
  return { success: true, displayName, jobTitle, phone, notificationPreferences };
}

async function deleteMemberOperation(request: Request, args: JsonRecord) {
  const { workspace } = await workspaceFor(request, "admin.users.manage");
  const memberId = String(args.memberId || "");
  if (memberId === workspace.member.id) throw new Error("You cannot delete your own administrator account.");
  const { data: member, error: memberError } = await service.from("organization_members").select("*").eq("id", memberId).eq("organization_id", workspace.organization.id).single();
  if (memberError) throw new Error(memberError.message);
  if (!member) throw new Error("Organization member not found.");
  const { data: links, error: linksError } = await service.from("member_roles").select("role_id,roles(slug)").eq("member_id", memberId);
  if (linksError) console.error(linksError.message);
  const isAdmin = (links || []).some((link) => (link.roles as unknown as { slug?: string })?.slug === "admin");
  if (isAdmin && await countActiveAdmins(workspace.organization.id) <= 1) throw new Error("At least one active administrator must remain.");
  await deleteFirebaseUser(member.firebase_uid).catch(() => undefined);
  await service.from("organization_members").delete().eq("id", memberId);
  await service.from("audit_logs").insert({
    organization_id: workspace.organization.id, actor_member_id: workspace.member.id, actor_email: workspace.user.email,
    action: "admin.user.deleted", resource_type: "organization_member", resource_id: memberId, metadata: { provider: "firebase" },
  });
  return { success: true };
}

async function updateRolePermissionsOperation(request: Request, args: JsonRecord) {
  const { workspace } = await workspaceFor(request, "admin.roles.manage");
  const roleId = String(args.roleId || "");
  const keys = [...new Set((Array.isArray(args.permissionKeys) ? args.permissionKeys : []).map(String))];
  const { data: role, error: roleError } = await service.from("roles").select("*").eq("id", roleId).eq("organization_id", workspace.organization.id).single();
  if (roleError) throw new Error(roleError.message);
  if (!role) throw new Error("Role not found.");
  if (role.slug === "admin") throw new Error("The Admin role always has full access and cannot be restricted.");
  const { data: permissions, error: permissionsError } = await service.from("permissions").select("id,key").in("key", keys);
  if (permissionsError) console.error(permissionsError.message);
  if ((permissions || []).length !== keys.length) throw new Error("One or more permissions are invalid.");
  await service.from("role_permissions").delete().eq("role_id", roleId);
  if (permissions?.length) await service.from("role_permissions").insert(permissions.map((permission) => ({ role_id: roleId, permission_id: permission.id })));
  await service.from("roles").update({ updated_at: new Date().toISOString() }).eq("id", roleId);
  await service.from("audit_logs").insert({
    organization_id: workspace.organization.id, actor_member_id: workspace.member.id, actor_email: workspace.user.email,
    action: "admin.role.permissions_updated", resource_type: "role", resource_id: roleId,
    metadata: { role: role.slug, permissionKeys: keys },
  });
  return { success: true };
}

function hasAnyPermission(workspace: Awaited<ReturnType<typeof workspaceFor>>["workspace"], permissions: string[]) {
  return workspace.isAdmin || permissions.some((permission) => workspace.permissions.includes(permission));
}

async function catalogBatch(workspace: Awaited<ReturnType<typeof workspaceFor>>["workspace"], batchId: string) {
  const { data, error } = await service.from("planning_batches").select("*").eq("id", batchId).eq("organization_id", workspace.organization.id).single();
  if (error || !data) throw new Error("Catalog not found.");
  return data as JsonRecord;
}

async function assertActiveCatalogMembers(orgId: string, memberIds: unknown[]) {
  const uniqueIds = [...new Set(memberIds.map((id) => String(id || "").trim()).filter(Boolean))];
  if (!uniqueIds.length) return;
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (uniqueIds.some((id) => !uuid.test(id))) throw new Error("One or more selected catalog owners are invalid.");
  const { data, error } = await service.from("organization_members").select("id")
    .eq("organization_id", orgId).eq("status", "active").in("id", uniqueIds);
  if (error) throw new Error(error.message);
  if ((data || []).length !== uniqueIds.length) throw new Error("Every catalog owner must be an active member of this workspace.");
}

async function assertCatalogEvent(orgId: string, eventId: unknown) {
  const id = String(eventId || "").trim();
  if (!id) return;
  const { data, error } = await service.from("marketing_events").select("id")
    .eq("id", id).eq("organization_id", orgId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("The selected campaign event does not belong to this workspace.");
}

function optionalCatalogTimestamp(value: unknown, label: string) {
  if (value === null || value === undefined || value === "") return null;
  const raw = typeof value === "number" || /^\d+$/.test(String(value)) ? Number(value) : String(value);
  const date = new Date(raw);
  if (!Number.isFinite(date.getTime())) throw new Error(`${label} must be a valid date and time.`);
  return date.toISOString();
}

// Best-effort cleanup for the batch-level reference entries mutate_planning_batch_reference_images
// just replaced or removed from planning_batches.reference_images. A failure here never rolls
// back or blocks the reference-image update that already committed - it only leaves an orphaned
// object. Existing Firebase references and new Supabase references share this cleanup path.
async function cleanupOrphanedBatchReferences(orgId: string, removed: unknown) {
  const entries = Array.isArray(removed) ? removed as JsonRecord[] : [];
  const assetsByPath = new Map<string, { storagePath: string; storageBackend: string }>();
  for (const entry of entries) {
    const storagePath = String(entry.storagePath || entry.storage_path || "");
    if (storagePath) assetsByPath.set(storagePath, { storagePath, storageBackend: String(entry.storageProvider || entry.storageBackend || entry.storage_backend || "firebase") });
  }
  const assets = [...assetsByPath.values()];
  if (!assets.length) return;
  const results = await Promise.allSettled(assets.map((asset) => deleteCatalogObject(orgId, asset.storagePath, asset.storageBackend)));
  const failures = results.filter((result) => result.status === "rejected").length;
  if (failures) console.warn(`Could not delete ${failures} orphaned catalog reference object(s) from catalog storage.`);
}

async function saveReferenceOperation(request: Request, args: JsonRecord) {
  const { workspace } = await workspaceFor(request);
  if (!hasAnyPermission(workspace, ["studio.generate", "planning.manage"])) throw new Error("You do not have permission to upload product references.");
  const batchId = String(args.catalogId || "");
  const role = String(args.role || "reference");
  const storageProvider = ["firebase", "supabase", "external"].includes(String(args.storageProvider))
    ? String(args.storageProvider) as CatalogStorageBackend
    : "firebase";
  const reference = {
    id: crypto.randomUUID(), role, downloadUrl: String(args.downloadUrl || ""), storagePath: String(args.storagePath || ""),
    hash: String(args.hash || ""), filename: String(args.filename || "reference.jpg"), mimeType: String(args.mimeType || "image/jpeg"),
    size: Number(args.size || 0), storageProvider,
  };
  assertCatalogReferenceOwnership(workspace.organization.id, { ...reference, storageBackend: storageProvider });
  if (!batchId) return reference.id;
  await catalogBatch(workspace, batchId); // Org-scoped access check; throws if not found/accessible.
  // Batch-level shared references (visible to every variant in the catalog, not tied to one
  // colourway's own front/back/fabric assets). style_reference: up to a few, creative direction
  // only. model_identity: the one face this whole catalog run should lock to - replace rather
  // than accumulate a second, conflicting one, since a batch only has one model.
  if (role === "style_reference" || role === "model_identity") {
    // Read-modify-write happens atomically in the database (one UPDATE, one row lock) instead
    // of here in app code, so a concurrent upload/removal against the same batch can't silently
    // clobber this change or vice versa.
    const { data: removed, error } = await service.rpc("mutate_planning_batch_reference_images", {
      p_batch_id: batchId, p_add: reference, p_replace_role: role === "model_identity" ? "model_identity" : null, p_remove_id: null,
    });
    if (error) throw new Error(error.message);
    scheduleBackground(cleanupOrphanedBatchReferences(workspace.organization.id, removed));
    // The batch memory holds the scene, model and anchor frame derived from the
    // previous references, and applyCatalogMemory replays it over every later
    // analysis. Leaving it in place is why uploading a new reference appeared to
    // change nothing: the catalog kept photographing the old set.
    await Promise.all([
      service.from("planning_requests").update({ analysis_status: "stale", updated_at: new Date().toISOString() }).eq("batch_id", batchId).not("front_image_url", "is", null).not("back_image_url", "is", null),
      service.from("planning_batches").update({ catalog_memory: {}, memory_source_request_id: null, memory_updated_at: null }).eq("id", batchId),
    ]);
    scheduleBackground(kickCatalogPreflight(batchId));
    return `${role}:${reference.id}`;
  }
  const { data: planningRequest, error: planningRequestError } = await service.from("planning_requests").select("id").eq("batch_id", batchId).eq("sku_name", String(args.skuId || "")).maybeSingle();
  if (planningRequestError) throw new Error(planningRequestError.message);
  if (!planningRequest) throw new Error("The catalog colourway was not found for this upload.");
  const { data: asset, error } = await service.from("planning_assets").insert({
    organization_id: workspace.organization.id, planning_request_id: planningRequest.id, sku_name: String(args.skuId || ""), prompt: "",
    image_url: reference.downloadUrl, storage_path: reference.storagePath, sku_matched: true, asset_role: role,
    storage_backend: reference.storageProvider, metadata: reference,
  }).select("id").single();
  if (error || !asset) throw new Error(error?.message || "Could not save the product reference.");
  return asset.id;
}

async function createCatalogOperation(request: Request, args: JsonRecord) {
  const { workspace } = await workspaceFor(request, "planning.manage");
  const name = String(args.name || "").trim();
  if (!name) throw new Error("A catalog name is required.");
  await Promise.all([
    assertActiveCatalogMembers(workspace.organization.id, [args.generationAssignedMemberId, args.listingAssignedMemberId]),
    assertCatalogEvent(workspace.organization.id, args.eventId),
  ]);
  const now = new Date().toISOString();
  const deadlineAt = optionalCatalogTimestamp(args.deadlineAt, "Listing deadline");
  const preferredGenerationAt = optionalCatalogTimestamp(args.preferredGenerationAt, "Preferred generation time");
  const generationSettings = {
    modelDirection: String(args.modelDirection || ""), sceneDirection: String(args.sceneDirection || ""),
    category: String(args.category || "ethnic/fusion"), aspectRatio: String(args.aspectRatio || "3:4"),
    imageSize: String(args.imageSize || "2K"), quality: ["low", "medium", "high"].includes(String(args.quality)) ? String(args.quality) : DEFAULT_IMAGE_QUALITY, poseQa: Boolean(args.poseQa),
    bottomWear: normalizeBottomWearMode(args.bottomWear),
    lookAndMood: String(args.lookAndMood || ""), stylingRequirements: String(args.stylingRequirements || ""),
    lighting: String(args.lighting || ""), composition: String(args.composition || ""),
    poseDirection: String(args.poseDirection || ""),
    marketplaceRequirements: String(args.marketplaceRequirements || ""),
    marketplaces: Array.isArray(args.marketplaces) ? args.marketplaces.map(String).filter(Boolean).slice(0, 20) : [],
    specialInstructions: String(args.specialInstructions || ""), deadlineAt,
    listingAssignedMemberId: args.listingAssignedMemberId || null,
  };
  const { data, error } = await service.from("planning_batches").insert({
    organization_id: workspace.organization.id, batch_code: `CAT-${crypto.randomUUID().slice(0, 8).toUpperCase()}`, name,
    total_skus: 0, generated_count: 0, pending_count: 0, failed_count: 0, status: "active", created_by_member_id: workspace.member.id,
    catalog_key: name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""), queue_status: "idle",
    campaign_season: String(args.campaign || ""), scheduled_at: preferredGenerationAt,
    schedule_status: "none", source_event_id: args.eventId || null, event_id: args.eventId || null, generation_settings: generationSettings,
    priority: ["low", "normal", "high", "urgent"].includes(String(args.priority)) ? String(args.priority) : "normal",
    assigned_member_id: args.generationAssignedMemberId || null,
    created_at: now, updated_at: now,
  }).select("id").single();
  if (error || !data) throw new Error(error?.message || "Could not create the catalog.");
  return data.id;
}

async function bulkAddVariantsOperation(request: Request, args: JsonRecord) {
  const { workspace } = await workspaceFor(request, "planning.manage");
  const batchId = String(args.catalogId || "");
  const batch = await catalogBatch(workspace, batchId);
  const variants = Array.isArray(args.variants) ? args.variants as JsonRecord[] : [];
  if (!variants.length) return { created: 0 };
  if (variants.length > 1_000) throw new Error("A catalog can add at most 1,000 SKUs in one request.");
  const { data: existing, error: existingError } = await service.from("planning_requests").select("sku_name").eq("batch_id", batchId);
  if (existingError) throw new Error(existingError.message);
  const existingSkus = new Set((existing || []).map((row) => String(row.sku_name).toLowerCase()));
  const clean: JsonRecord[] = [];
  for (const variant of variants) {
    const sku = String(variant.sku || "").trim();
    const normalizedSku = sku.toLowerCase();
    if (!sku || existingSkus.has(normalizedSku)) continue;
    existingSkus.add(normalizedSku);
    clean.push(variant);
  }
  if (!clean.length) return { created: 0 };
  const basePosition = existing?.length || 0;
  const settings = (batch.generation_settings || {}) as JsonRecord;
  const defaultPriority = ["low", "normal", "high", "urgent"].includes(String(args.priority || batch.priority)) ? String(args.priority || batch.priority) : "normal";
  const defaultAssignee = args.generationAssignedMemberId || batch.assigned_member_id || null;
  await assertActiveCatalogMembers(workspace.organization.id, [
    defaultAssignee,
    ...clean.map((variant) => variant.generationAssignedMemberId),
  ]);
  const defaultNotes = String(args.specialInstructions || settings.specialInstructions || "");
  const deadlineAt = optionalCatalogTimestamp(args.deadlineAt || settings.deadlineAt, "Listing deadline");
  const { error } = await service.from("planning_requests").insert(clean.map((variant, index) => ({
    organization_id: workspace.organization.id, created_by_member_id: workspace.member.id, batch_id: batchId,
    sku_name: String(variant.sku).trim(), color_label: String(variant.colorLabel || ""), product_description: "",
    photoshoot_type: "catalog_colourway_5_pose", category: "", status: "draft", request_code: `SKU-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
    generation_status: "pending", completion_status: "pending", validation_status: "pending", queue_position: basePosition + index + 1,
    priority: ["low", "normal", "high", "urgent"].includes(String(variant.priority)) ? String(variant.priority) : defaultPriority,
    assigned_member_id: variant.generationAssignedMemberId || defaultAssignee,
    notes: String(variant.specialInstructions || defaultNotes),
    expected_shoot_date: deadlineAt ? deadlineAt.slice(0, 10) : null,
  })));
  if (error) throw new Error(error.message);
  const total = basePosition + clean.length;
  await service.from("planning_batches").update({ total_skus: total, pending_count: total, updated_at: new Date().toISOString() }).eq("id", batchId);
  return { created: clean.length };
}

async function setVariantReferencesOperation(request: Request, args: JsonRecord) {
  const { workspace } = await workspaceFor(request, "planning.manage");
  const requestId = String(args.skuId || "");
  const { data: variant, error: variantError } = await service.from("planning_requests").select("*").eq("id", requestId).eq("organization_id", workspace.organization.id).single();
  if (variantError) throw new Error(variantError.message);
  if (!variant) throw new Error("Colourway not found.");
  const roleArgs: Array<[string, string, string, readonly string[]]> = [
    ["frontReferenceId", "front_image_url", "front_image_path", ["front"]], ["backReferenceId", "back_image_url", "back_image_path", ["back"]],
    ["fabricPatternReferenceId", "", "", ["fabric_pattern"]], ["bottomReferenceId", "", "", ["bottom"]], ["additionalProductReferenceId", "", "", ["additional_product"]],
    ["sareeFrontDrapeReferenceId", "front_image_url", "front_image_path", ["saree_front_drape"]], ["sareeBackDrapeReferenceId", "back_image_url", "back_image_path", ["saree_back_drape"]],
    ["sareeBodyDetailReferenceId", "", "", ["saree_body_detail"]], ["sareePalluSpreadReferenceId", "", "", ["saree_pallu_spread"]],
    ["sareeBorderTasselsReferenceId", "", "", ["saree_border_tassels"]], ["sareeBlouseFrontReferenceId", "", "", ["saree_blouse_front"]], ["sareeBlouseBackPieceReferenceId", "", "", ["saree_blouse_back_piece"]],
  ];
  if (args.referenceId) roleArgs.push(["referenceId", "", "", []]);
  const patch: JsonRecord = { updated_at: new Date().toISOString() };
  for (const [key, urlColumn, pathColumn, allowedRoles] of roleArgs) {
    if (!args[key]) continue;
    const { data: asset, error: assetError } = await service.from("planning_assets").select("*")
      .eq("id", String(args[key]))
      .eq("planning_request_id", requestId)
      .eq("organization_id", workspace.organization.id)
      .single();
    if (assetError) throw new Error(assetError.message);
    if (!asset) throw new Error("Uploaded reference not found.");
    if (allowedRoles.length && !allowedRoles.includes(String(asset.asset_role))) throw new Error(`The selected ${key} upload has role ${asset.asset_role}, not ${allowedRoles.join(" or ")}.`);
    const isFrontRole = ["front", "saree_front_drape"].includes(String(asset.asset_role));
    const isBackRole = ["back", "saree_back_drape"].includes(String(asset.asset_role));
    // Planning's legacy `referenceId` route is used by the current UI. It must
    // still advance the canonical pointer for generic front/back uploads; not
    // doing so left hundreds of valid rear assets unselectable by Bulk.
    const resolvedUrlColumn = urlColumn || (isFrontRole ? "front_image_url" : isBackRole ? "back_image_url" : "");
    const resolvedPathColumn = pathColumn || (isFrontRole ? "front_image_path" : isBackRole ? "back_image_path" : "");
    if (resolvedUrlColumn) patch[resolvedUrlColumn] = asset.image_url;
    if (resolvedPathColumn) patch[resolvedPathColumn] = asset.storage_path;
  }
  const front = String(patch.front_image_url || variant.front_image_url || "");
  const frontPath = String(patch.front_image_path || variant.front_image_path || "");
  const back = String(patch.back_image_url || variant.back_image_url || "");
  const backPath = String(patch.back_image_path || variant.back_image_path || "");
  const { data: referenceAssets, error: referenceAssetsError } = await service.from("planning_assets").select("asset_role,image_url,storage_path")
    .eq("planning_request_id", requestId)
    .eq("organization_id", workspace.organization.id)
    .in("asset_role", [...PRODUCT_REFERENCE_ROLES])
    .order("created_at");
  if (referenceAssetsError) throw new Error(referenceAssetsError.message);
  const inputRoles = selectCurrentCatalogProductReferences((referenceAssets || []).map((asset) => ({
    role: String(asset.asset_role), downloadUrl: String(asset.image_url || ""), storagePath: String(asset.storage_path || ""), hash: "", filename: "", mimeType: "", size: 0,
  })), {
    frontDownloadUrl: front,
    frontStoragePath: frontPath,
    backDownloadUrl: back,
    backStoragePath: backPath,
  });
  const missingReferences = missingRequiredReferenceLabels(inputRoles, isSareeReferenceSet(inputRoles) ? "saree" : String(variant.category || ""));
  const referencesReady = missingReferences.length === 0 && Boolean((front || frontPath) && (back || backPath));
  patch.validation_status = referencesReady ? "ready" : "pending";
  patch.validation_report = referencesReady ? { ready: true, reasons: [] } : { ready: false, reasons: missingReferences.map((label) => `${label} image is required.`) };
  patch.analysis_status = referencesReady ? "stale" : "pending";
  patch.analysis_fingerprint = "";
  const { error } = await service.from("planning_requests").update(patch).eq("id", requestId);
  if (error) throw new Error(error.message);
  if (referencesReady) {
    const batchId = String(variant.batch_id || "");
    scheduleBackground(kickCatalogPreflight(batchId, requestId));
    const [{ data: batch }, { data: batchVariants }] = await Promise.all([
      service.from("planning_batches").select("scheduled_at,schedule_status").eq("id", batchId).maybeSingle(),
      service.from("planning_requests").select("validation_status").eq("batch_id", batchId),
    ]);
    const allReady = Boolean(batchVariants?.length) && (batchVariants || []).every((entry) => entry.validation_status === "ready");
    if (batch?.scheduled_at && String(batch.schedule_status || "none") === "none" && allReady) {
      await service.from("planning_batches").update({
        schedule_status: "scheduled", queue_status: "idle", schedule_error: "", status: "active", updated_at: new Date().toISOString(),
      }).eq("id", batchId);
      if (Date.parse(String(batch.scheduled_at)) <= Date.now() + 1000) scheduleBackground(kickCatalogProcessor(batchId));
    }
  }
  return { success: true };
}

async function removeVariantOperation(request: Request, args: JsonRecord) {
  const { workspace } = await workspaceFor(request, "planning.manage");
  const requestId = String(args.skuId || "");
  const { data: variant, error: variantError } = await service.from("planning_requests").select("batch_id,status").eq("id", requestId).eq("organization_id", workspace.organization.id).single();
  if (variantError) throw new Error(variantError.message);
  if (!variant) return { success: true };
  if (["generating", "queued"].includes(variant.status)) throw new Error("An active colourway cannot be removed.");
  await service.from("planning_requests").delete().eq("id", requestId);
  const { count } = await service.from("planning_requests").select("id", { count: "exact", head: true }).eq("batch_id", variant.batch_id);
  await service.from("planning_batches").update({ total_skus: count || 0, updated_at: new Date().toISOString() }).eq("id", variant.batch_id);
  return { success: true };
}

async function addCatalogStyleReferenceOperation(request: Request, args: JsonRecord) {
  const { workspace } = await workspaceFor(request, "planning.manage");
  await catalogBatch(workspace, String(args.catalogId || ""));
  return { success: true, referenceId: String(args.referenceId || "") };
}

async function removeCatalogStyleReferenceOperation(request: Request, args: JsonRecord) {
  const { workspace } = await workspaceFor(request, "planning.manage");
  const catalogId = String(args.catalogId || "");
  await catalogBatch(workspace, catalogId); // Org-scoped access check; throws if not found/accessible.
  // Removes any batch-level shared reference by id, regardless of which role prefix
  // saveReferenceOperation returned it with (style_reference or model_identity). Same atomic
  // RPC as the add/replace path above, so a concurrent add/remove against this batch can't
  // race with this removal.
  const referenceId = String(args.referenceId || "").replace(/^(style|model_identity):/, "");
  const { data: removed, error } = await service.rpc("mutate_planning_batch_reference_images", {
    p_batch_id: catalogId, p_add: null, p_replace_role: null, p_remove_id: referenceId,
  });
  if (error) throw new Error(error.message);
  scheduleBackground(cleanupOrphanedBatchReferences(workspace.organization.id, removed));
  await service.from("planning_requests").update({ analysis_status: "stale", analysis_fingerprint: "", updated_at: new Date().toISOString() }).eq("batch_id", catalogId).not("front_image_url", "is", null).not("back_image_url", "is", null);
  scheduleBackground(kickCatalogPreflight(catalogId));
  return { success: true };
}

function internalWorkerAuthorized(request: Request) {
  const bearer = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  const catalogSecret = Deno.env.get("CATALOG_WORKER_SECRET")?.trim();
  return bearer === SERVICE_ROLE_KEY || Boolean(catalogSecret && bearer === catalogSecret);
}

async function kickCatalogProcessor(batchId?: string) {
  return fetch(FUNCTION_URL, {
    method: "POST", headers: { Authorization: `Bearer ${SERVICE_ROLE_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ operation: "catalog.process", args: batchId ? { batchId } : {} }),
  });
}

async function kickCatalogPreflight(batchId: string, requestId?: string) {
  if (!batchId) return new Response(null, { status: 204 });
  return fetch(FUNCTION_URL, {
    method: "POST", headers: { Authorization: `Bearer ${SERVICE_ROLE_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ operation: "catalog.preflight", args: { batchId, ...(requestId ? { requestId } : {}) } }),
  });
}

async function scheduleCatalogOperation(request: Request, args: JsonRecord) {
  const { workspace } = await workspaceFor(request, "planning.manage");
  const batchId = String(args.catalogId || "");
  await catalogBatch(workspace, batchId);
  const scheduledAt = new Date(Number(args.scheduledAt || Date.now())).toISOString();
  const { data: variants, error: variantsError } = await service.from("planning_requests").select("id,validation_status").eq("batch_id", batchId);
  if (variantsError) console.error(variantsError.message);
  const readyCount = (variants || []).filter((variant) => variant.validation_status === "ready").length;
  if (!readyCount) throw new Error("Upload the required product evidence for at least one colourway before scheduling.");
  await service.from("planning_batches").update({
    scheduled_at: scheduledAt, schedule_status: "scheduled", queue_status: "idle", schedule_error: "", status: "active", updated_at: new Date().toISOString(),
  }).eq("id", batchId);
  if (Date.parse(scheduledAt) <= Date.now() + 1000) scheduleBackground(kickCatalogProcessor(batchId));
  return { scheduledAt: Date.parse(scheduledAt), readyCount };
}

async function cancelScheduledCatalogOperation(request: Request, args: JsonRecord) {
  const { workspace } = await workspaceFor(request, "planning.manage");
  const batch = await catalogBatch(workspace, String(args.catalogId || ""));
  if (String(batch.queue_status) === "running") throw new Error("A catalog that has started generation cannot be cancelled from Planning. Cancel its active job in History first.");
  await service.from("planning_batches").update({ schedule_status: "cancelled", scheduled_at: null, queue_status: "idle", updated_at: new Date().toISOString() }).eq("id", String(args.catalogId));
  return { success: true };
}

async function deleteCatalogOperation(request: Request, args: JsonRecord) {
  const { workspace } = await workspaceFor(request, "planning.manage");
  const batchId = String(args.catalogId || "");
  // Ensure the batch belongs to this workspace before deleting
  const batch = await catalogBatch(workspace, batchId);
  
  if (String(batch.queue_status) === "running") throw new Error("A catalog that is currently scheduling cannot be deleted. Wait for it to finish or stall.");
  
  // Check for active generation jobs that might be currently running in workers
  // generation_jobs is keyed by job_id: selecting "id" failed, and the failure was only logged, so this guard never fired.
  const { data: activeJobs, error: activeJobsError } = await service.from("generation_jobs").select("job_id").eq("batch_id", batchId).in("status", ["queued", "processing"]).limit(1);
  if (activeJobsError) throw new Error(`Could not check this catalog for active generation jobs: ${activeJobsError.message}`);
  if (activeJobs && activeJobs.length > 0) {
    throw new Error("This catalog currently has active generation jobs. Please cancel them in the History tab before deleting.");
  }
  
  // Delete all associated generation jobs to prevent orphaned job history
  const { error: jobsError } = await service.from("generation_jobs").delete().eq("batch_id", batchId);
  if (jobsError) console.error("Could not delete associated jobs: " + jobsError.message);
  
  // Delete all colorway requests
  const { error: requestsError } = await service.from("planning_requests").delete().eq("batch_id", batchId);
  if (requestsError) console.error("Could not delete associated requests: " + requestsError.message);
  
  const { error } = await service.from("planning_batches").delete().eq("id", batchId);
  if (error) throw new Error("Could not delete catalog: " + error.message);
  return { success: true };
}

async function stopCatalogGenerationOperation(request: Request, args: JsonRecord) {
  const { workspace } = await workspaceFor(request, "planning.manage");
  const batchId = String(args.catalogId || "");
  await catalogBatch(workspace, batchId);
  
  const b = await service.from("planning_batches").update({ queue_status: "idle", updated_at: new Date().toISOString() }).eq("id", batchId);
  if (b.error) throw new Error(b.error.message);

  const j = await service.from("generation_jobs").update({ status: "cancelled", error_message: "Force stopped from Planning tab.", updated_at: new Date().toISOString() }).eq("batch_id", batchId).in("status", ["queued", "processing"]);
  if (j.error) throw new Error(j.error.message);

  const r = await service.from("planning_requests").update({ generation_status: "failed", error_message: "Force stopped from Planning tab.", updated_at: new Date().toISOString() }).eq("batch_id", batchId).in("generation_status", ["pending", "processing"]);
  if (r.error) throw new Error(r.error.message);
  
  return { success: true };
}

async function retryVariantOperation(request: Request, args: JsonRecord) {
  const { workspace } = await workspaceFor(request, "planning.manage");
  const requestId = String(args.skuId || "");
  const { data: variant, error: variantError } = await service.from("planning_requests").select("batch_id,retry_count").eq("id", requestId).eq("organization_id", workspace.organization.id).single();
  if (variantError) throw new Error(variantError.message);
  if (!variant) throw new Error("Colourway not found.");
  await service.from("planning_requests").update({ status: "draft", generation_status: "pending", completion_status: "pending", error_message: "", retry_count: Number(variant.retry_count || 0) + 1, updated_at: new Date().toISOString() }).eq("id", requestId);
  scheduleBackground(kickCatalogProcessor(variant.batch_id));
  return { success: true };
}

function catalogVariantCategory(batch: JsonRecord, variant: JsonRecord) {
  const storedAnalysis = (variant.ai_analysis || variant.garment_analysis || {}) as JsonRecord;
  const storedProduct = (storedAnalysis.productIdentity || storedAnalysis.product_identity || {}) as JsonRecord;
  const detectedFamily = String(storedProduct.garmentFamily || storedProduct.garment_family || "").trim().toLowerCase();
  // A product analysis is stronger evidence than a broad batch default. This is
  // especially important for a mixed "Ethnic / fusion" catalog that contains a
  // saree: its reference requirements must immediately become saree-specific.
  if (detectedFamily === "saree") return "saree";
  const variantCategory = String(variant.category || "").trim();
  if (variantCategory) return variantCategory;
  const settings = (batch.generation_settings || {}) as JsonRecord;
  return String(settings.category || "ethnic/fusion");
}

function sareeReferenceRequirementMessage(missing: string[]) {
  return `Saree detected. Add or map: ${missing.join(", ")}. A full pallu-spread image is required before generation.`;
}

async function analyzeCatalogVariant(
  batch: JsonRecord,
  variant: JsonRecord,
  references: ReferenceInput[],
  suppliedPolicy?: VisionPolicy,
  onAttempt?: (attempt: VisionHopAttempt) => Promise<void>,
  /** catalogAnalysisFingerprint(...).fingerprint: the LangGraph planner thread key. */
  analysisFingerprint?: string,
) {
  const settings = (batch.generation_settings || {}) as JsonRecord;
  const orgId = String(batch.organization_id || "");
  const category = catalogVariantCategory(batch, variant);
  const memory = (batch.catalog_memory || {}) as JsonRecord;
  const baseAnalysis = memory.baseAnalysis as ReturnType<typeof normalizeAnalysis> | undefined;
  const policy = suppliedPolicy || await resolveVisionPolicy(orgId, { purpose: "product_truth", garmentFamily: category });

  // OPTIMIZATION: If the catalog batch already has an analyzed base product,
  // do not waste tokens re-analyzing the identical cut, silhouette, structure, and pose plan.
  // Instead, run a lightweight colorway analysis and merge into the base garment!
  if (baseAnalysis && baseAnalysis.productIdentity?.garmentFamily) {
    const loadedRefs = await loadAvailableReferences(collapseDuplicateUploads(colorwayCheckReferences(references)), String(batch.organization_id), category, { retainBlob: false });
    if (loadedRefs.length > 0) {
      const manifest = loadedRefs.map((reference, index) => ({ number: index + 1, role: roleLabel(reference.role) }));
      const parts: JsonRecord[] = [
        ...loadedRefs.flatMap((reference, index) => ([
          { text: `IMAGE ${index + 1}: ${roleLabel(reference.role)}` },
          { inlineData: { mimeType: reference.mimeType, data: reference.base64 } },
        ])),
        {
          text: buildColorwayAnalysisPrompt({
            skuName: String(variant.sku_name || "Variant"),
            garmentFamily: baseAnalysis.productIdentity.garmentFamily,
            referenceManifest: manifest,
            baseMainColor: baseAnalysis.productIdentity.mainColor,
            baseSecondaryColors: baseAnalysis.productIdentity.secondaryColors,
          }),
        },
      ];
      releaseLoadedReferences(loadedRefs);
      let result: VisionResult;
      try {
        result = await visionLimiter.run(() => visionJson(policy, parts, { onAttempt }));
      } finally {
        releaseLoadedReferences(loadedRefs);
        parts.length = 0;
      }
      const delta = colorwayDeltaIsSafe(result.json);
      if (!delta.safe) {
        // The variant is not just a recolour, so the collection's truth would
        // describe a garment this SKU is not. Fall through to the full analysis.
        console.log(`Colorway shortcut declined for ${String(variant.sku_name || "variant")}: ${delta.differences.join("; ") || "structure match not confirmed"}`);
      } else {
      const merged = mergeVariantColorways(baseAnalysis, result.json, String(variant.sku_name || ""));
      const normalized = applyCatalogMemory(batch, merged);

      // Record colorway learning in catalog_memory asynchronously
      try {
        if (batch.id) {
          const colorways = { ...((memory.colorways || {}) as JsonRecord) };
          colorways[String(variant.id)] = {
            sku: variant.sku_name,
            mainColor: merged.productIdentity.mainColor,
            secondaryColors: merged.productIdentity.secondaryColors,
            analyzedAt: new Date().toISOString(),
          };
          await service.rpc("merge_catalog_memory", {
            p_batch_id: String(batch.id),
            p_patch: { colorways },
          });
        }
      } catch (err) {
        console.error("Could not record colorway in catalog memory:", errorMessage(err));
      }

      return {
        normalized,
        policy: result.policy,
        attempts: result.attempts,
        usage: result.raw.usageMetadata || result.raw.usage,
        isColorwayDelta: true,
        styleProfileCacheHit: false,
      };
      }
    }
  }

  // Full base analysis for the first SKU in the batch (check persistent analysis_cache first)
  const analysisStarted = Date.now();
  const catalogCutHint = explicitBottomCutHint(
    settings.bottomWear ?? settings.bottomWearMode,
    variant.product_description,
    variant.sku_name,
  );
  const [housePreferences, fashionKnowledge, analysisLearning, showcaseFeedback] = await Promise.all([
    stylingPreferenceBrief(orgId, category),
    fashionKnowledgeBrief(orgId, category, String(asBaseAnalysisGarmentFamily(batch)), catalogCutHint),
    analysisLearningBrief(orgId, category),
    showcaseFeedbackBrief(orgId, category, String(asBaseAnalysisGarmentFamily(batch))),
  ]);
  const policyFingerprint = visionPolicyFingerprint(policy);
  const cHash = productHash({
    skuName: variant.sku_name,
    productDetails: variant.product_description || "",
    category,
    bottomWear: settings.bottomWear ?? settings.bottomWearMode ?? "",
    modelDirection: settings.modelDirection || "",
    sceneDirection: settings.sceneDirection || "",
  });
  const rHash = referenceHash(references);
  const catalogCacheKey = `${cHash}:${rHash}:${ANALYSIS_VERSION}:${policyFingerprint}:${smallHash(housePreferences)}:${smallHash(fashionKnowledge)}:${smallHash(analysisLearning)}:${smallHash(showcaseFeedback)}`;
  const forceRefresh = settings.forceRefresh === true;

  let normalized: ReturnType<typeof normalizeAnalysis> | null = null;
  let usedPolicy = policy;
  let attempts: VisionHopAttempt[] = [];
  let usage: unknown = {};
  let styleProfileCacheHit = false;
  const analysisOptions = {
    bottomWearMode: settings.bottomWear ?? settings.bottomWearMode,
    skuName: String(variant.sku_name || ""),
    productDetails: String(variant.product_description || ""),
    modelDirection: String(settings.modelDirection || ""),
    hasBottomReference: references.some((reference) => reference.role === "bottom"),
  };

  if (!forceRefresh && orgId) {
    const { data: cached, error: cachedError } = await service
      .from("analysis_cache")
      .select("payload")
      .eq("org_key", orgId)
      .eq("cache_kind", "catalog_product_analysis")
      .eq("cache_key", catalogCacheKey)
      .gt("expires_at", new Date().toISOString())
      .maybeSingle();
    if (!cachedError && cached?.payload) {
      normalized = normalizeAnalysis(cached.payload as JsonRecord, category, analysisOptions);
    }
  }

  if (!normalized) {
    const fastApi = optionalFastApiTarget();
    // Wakes the scale-to-zero pose planner now, so it is warm when the vision call returns.
    void wakeFastApi(fastApi);
    const rawHasModelReference = hasExplicitModelIdentity(references);
    const useStyleAsModelFace = hasCollapsedModelIdentity(references);
    const styleCacheKey = orgId
      ? styleProfileCacheKey(references, { sceneDirection: settings.sceneDirection, modelDirection: settings.modelDirection })
      : "";
    // forceRefresh skips only the lookup: the fresh profile below still overwrites the row.
    const cachedStyleProfile = styleCacheKey && !forceRefresh
      ? await withDeadline(cachedStyleReferenceProfile(orgId, styleCacheKey), ANALYSIS_PREP_QUERY_MS, null)
      : null;
    styleProfileCacheHit = Boolean(cachedStyleProfile);
    let styleReferencesLoaded = false;
    const result = await visionLimiter.run(async () => {
      const { manifest, parts, styleReferencesLoaded: allStyleLoaded } = await loadVisionReferenceParts(
        // A cached style profile stands in for the style image (token reduction).
        cachedStyleProfile ? references.filter((reference) => reference.role !== "style_reference") : references,
        orgId,
        category,
        { useStyleAsModelFace, hasModelReference: rawHasModelReference },
      );
      styleReferencesLoaded = allStyleLoaded;
      parts.push({ text: buildCombinedAnalysisPrompt({
        skuName: String(variant.sku_name), productDetails: String(variant.product_description || ""), category,
        modelDirection: String(settings.modelDirection || ""), sceneDirection: String(settings.sceneDirection || ""), referenceManifest: manifest,
        housePreferences,
        fashionKnowledge,
        analysisLearning,
        showcaseFeedback,
        hasModelReference: rawHasModelReference,
        useStyleAsModelFace,
        cachedStyleProfile: cachedStyleProfile ?? undefined,
      }) });
      try {
        return await visionJson(policy, parts, { onAttempt });
      } finally {
        parts.length = 0;
      }
    });
    normalized = await withGraphPosePlanning({
      target: fastApi,
      normalized: normalizeAnalysis(result.json, category, analysisOptions),
      rawAnalysis: result.json,
      category,
      options: analysisOptions,
      organizationId: orgId,
      threadKey: analysisFingerprint || smallHash(catalogCacheKey),
      remainingBudgetMs: productTruthRemainingBudgetMs(Date.now() - analysisStarted, Number(Deno.env.get("VISION_GATEWAY_BUDGET_MS") || "")),
    });
    if (styleCacheKey && !cachedStyleProfile && styleReferencesLoaded) await saveStyleReferenceProfile(orgId, styleCacheKey, normalized);
    usedPolicy = result.policy;
    attempts = result.attempts;
    usage = result.raw.usageMetadata || result.raw.usage || {};

    if (orgId) {
      await service.from("analysis_cache").upsert({
        organization_id: orgId,
        org_key: orgId,
        cache_kind: "catalog_product_analysis",
        cache_key: catalogCacheKey,
        sku_name: String(variant.sku_name || ""),
        product_category: category,
        payload: normalized,
        expires_at: new Date(Date.now() + 3 * 365 * 86400_000).toISOString(),
        updated_at: new Date().toISOString(),
      }, { onConflict: "org_key,cache_kind,cache_key" });
    }
  }

  // Store baseAnalysis into catalog_memory so subsequent SKUs reuse it
  try {
    if (batch.id) {
      await service.rpc("merge_catalog_memory", {
        p_batch_id: String(batch.id),
        p_patch: {
          baseAnalysis: normalized,
          baseGarmentFamily: normalized.productIdentity.garmentFamily,
          baseAnalysisVariantId: variant.id,
        },
        p_require_absent: "baseAnalysis",
      });
    }
  } catch (err) {
    console.error("Could not save baseAnalysis in catalog memory:", errorMessage(err));
  }

  // Sync catalog base SKU into FastAPI Product DNA V2 & LangGraph Valkey/PostgresSaver caches (best-effort)
  await warmFastApiProductDna({
    organizationId: orgId,
    skuId: String(variant.sku_name || variant.id || ""),
    skuName: String(variant.sku_name || "Catalog Variant"),
    category,
    garmentFamily: String(normalized.productIdentity.garmentFamily || category),
    mainColor: String(normalized.productIdentity.mainColor || ""),
    references,
  });

  return {
    normalized: applyCatalogMemory(batch, normalized),
    policy: usedPolicy,
    attempts,
    usage,
    isColorwayDelta: false,
    styleProfileCacheHit,
  };
}

async function catalogReferenceInputs(batch: JsonRecord, variant: JsonRecord) {
  const organizationId = String(batch.organization_id || variant.organization_id || "");
  if (!organizationId) throw new Error("Catalog reference lookup is missing tenant context.");
  const { data: assets, error: assetsError } = await service.from("planning_assets").select("*")
    .eq("planning_request_id", variant.id)
    .eq("organization_id", organizationId)
    .order("created_at");
  if (assetsError) throw new Error(`Could not load catalog references: ${assetsError.message}`);
  const rawProductRefs: ReferenceInput[] = (assets || [])
    .filter((asset) => (PRODUCT_REFERENCE_ROLES as readonly string[]).includes(asset.asset_role))
    .map((asset) => ({
      id: asset.id, role: asset.asset_role, downloadUrl: asset.image_url, storagePath: asset.storage_path, storageBackend: asset.storage_backend as CatalogStorageBackend,
      hash: String((asset.metadata as JsonRecord)?.hash || asset.id), filename: String((asset.metadata as JsonRecord)?.filename || `${asset.asset_role}.jpg`),
      mimeType: String((asset.metadata as JsonRecord)?.mimeType || "image/jpeg"), size: Number((asset.metadata as JsonRecord)?.size || 0),
    }));
  // Historical planning_assets rows remain available for audit, but a queued
  // Catalog session is an immutable snapshot of the *current* uploaded front
  // and rear files. Do not let a replaced rear image slip back into the input
  // set merely because it is still retained in the history table.
  const productRefs: ReferenceInput[] = selectCurrentCatalogProductReferences(rawProductRefs, {
    frontDownloadUrl: String(variant.front_image_url || ""),
    frontStoragePath: String(variant.front_image_path || ""),
    backDownloadUrl: String(variant.back_image_url || ""),
    backStoragePath: String(variant.back_image_path || ""),
  });
  for (const [role, urlKey, pathKey] of [
    ["front", "front_image_url", "front_image_path"],
    ["back", "back_image_url", "back_image_path"],
  ] as const) {
    const aliases = role === "front" ? ["front", "saree_front_drape"] : ["back", "saree_back_drape"];
    if (productRefs.some((reference) => aliases.includes(reference.role))) continue;
    const downloadUrl = String(variant[urlKey] || "");
    const storagePath = String(variant[pathKey] || "");
    if (!downloadUrl && !storagePath) continue;
    const matchedStoredReference = rawProductRefs.find((reference) => (
      aliases.includes(reference.role)
      && ((storagePath && reference.storagePath === storagePath) || (downloadUrl && reference.downloadUrl === downloadUrl))
    ));
    productRefs.push({
      id: `${variant.id}:${role}`,
      role,
      downloadUrl,
      storagePath,
      storageBackend: matchedStoredReference?.storageBackend || "firebase",
      hash: smallHash(`${downloadUrl}|${storagePath}`),
      filename: `${role}.jpg`,
      mimeType: "image/jpeg",
      size: 0,
    });
  }
  // batch.reference_images holds every batch-level shared reference (style_reference and, now,
  // model_identity) tagged with its own role - preserve that tag instead of collapsing
  // everything to "style_reference", or a model-identity upload would silently be treated as
  // creative direction only and never reach the FACE & IDENTITY LOCK in the generation prompt.
  const sharedRefs: ReferenceInput[] = (Array.isArray(batch.reference_images) ? batch.reference_images as JsonRecord[] : []).map((entry) => ({
    id: String(entry.id || ""), role: String(entry.role || "style_reference"), downloadUrl: String(entry.downloadUrl || entry.image_url || ""), storagePath: String(entry.storagePath || entry.storage_path || ""), storageBackend: String(entry.storageProvider || entry.storageBackend || entry.storage_backend || "firebase") as CatalogStorageBackend,
    hash: String(entry.hash || entry.id || ""), filename: String(entry.filename || "style-reference.jpg"), mimeType: String(entry.mimeType || "image/jpeg"), size: Number(entry.size || 0),
  }));
  return { productRefs, references: canonicalReferences([...productRefs, ...sharedRefs]) };
}

async function catalogAnalysisFingerprint(batch: JsonRecord, variant: JsonRecord, references: ReferenceInput[]) {
  const settings = (batch.generation_settings || {}) as JsonRecord;
  const pHash = smallHash([
    variant.sku_name, variant.product_description, catalogVariantCategory(batch, variant), settings.modelDirection, settings.sceneDirection,
  ].map((value) => String(value || "")).join("|"));
  const rHash = referenceHash(references);
  const policy = await resolveVisionPolicy(String(batch.organization_id), {
    purpose: "product_truth",
    garmentFamily: catalogVariantCategory(batch, variant),
  });
  return { pHash, rHash, policy, fingerprint: smallHash(`${ANALYSIS_VERSION}|${pHash}|${rHash}|${visionPolicyFingerprint(policy)}`) };
}

function applyCatalogMemory(batch: JsonRecord, normalized: ReturnType<typeof normalizeAnalysis>) {
  const memory = (batch.catalog_memory || {}) as JsonRecord;
  if (memory.modelIdentity) normalized.modelIdentity = memory.modelIdentity as typeof normalized.modelIdentity;
  if (memory.creativeDirection) {
    const skuShowcasePlan = normalized.creativeDirection.showcasePlan;
    const skuCloseupHeroDetail = normalized.creativeDirection.closeupHeroDetail;
    const skuCloseupMode = normalized.creativeDirection.closeupMode;
    const skuShowcaseIntent = normalized.creativeDirection.showcaseIntent;
    const memCreative = memory.creativeDirection as typeof normalized.creativeDirection;
    normalized.creativeDirection = {
      ...memCreative,
      closeupMode: skuCloseupMode || memCreative.closeupMode,
      // Craftsmanship, bottom specifications and garment-led showcase intent
      // belong to this SKU. Missing current analysis must stay missing, not be
      // filled from another product in the catalogue.
      closeupHeroDetail: skuCloseupHeroDetail,
      showcaseIntent: skuShowcaseIntent,
      showcasePlan: skuShowcasePlan ?? null,
    };
  }
  // The catalogue's approved styling plan outranks whatever this SKU's own
  // analysis proposed: one catalogue is one stylist's set of decisions, and a
  // per-SKU proposal is exactly the drift the plan exists to prevent.
  if (memory.stylingPlan) normalized.stylingPlan = normalizeStylingPlan(memory.stylingPlan);
  if (Array.isArray(memory.posePlan) && memory.posePlan.length > 0) {
    const memoryPoses = memory.posePlan as StudioPose[];
    normalized.posePlan = normalized.posePlan.map(skuPose => {
      // Pose 6 framing is derived from this SKU's hero feature. Sharing another
      // SKU's direction would contradict the preserved showcasePlan above.
      if (skuPose.id === "showcase") return skuPose;
      const catPose = memoryPoses.find(p => p.id === skuPose.id);
      if (!catPose) return skuPose;
      // Lock shared shoot identity but preserve SKU-specific facts (visibility, reference, details)
      return {
        ...skuPose,
        framing: catPose.framing !== undefined ? catPose.framing : skuPose.framing,
        cameraAngle: catPose.cameraAngle !== undefined ? catPose.cameraAngle : skuPose.cameraAngle,
        bodyPosition: catPose.bodyPosition !== undefined ? catPose.bodyPosition : skuPose.bodyPosition,
        expression: catPose.expression !== undefined ? catPose.expression : skuPose.expression,
        consistencyNotes: catPose.consistencyNotes !== undefined ? catPose.consistencyNotes : skuPose.consistencyNotes,
        purpose: catPose.purpose !== undefined ? catPose.purpose : skuPose.purpose,
      };
    });
  }
  return normalized;
}

async function proposeCatalogStylingPlan(
  batchId: string,
  _batch: JsonRecord,
  stylingPlan: StylingPlanProfile,
  variantId: string,
  posePlan?: readonly StudioPose[],
) {
  // Guarded in the database, not here: two colourways can reach preflight at the
  // same time, and a read-then-write would let the second overwrite the first
  // one's proposal - or clobber an anchor frame recorded in between.
  const patch: JsonRecord = {
    stylingPlan,
    // Kept unedited alongside the working copy: comparing what the AI proposed
    // with what the stylist approved is the raw material the memory needs, and
    // it is unrecoverable once the plan is edited in place.
    stylingPlanProposed: stylingPlan,
    stylingPlanProposedAt: new Date().toISOString(),
    stylingPlanSourceRequestId: variantId,
  };
  if (Array.isArray(posePlan) && posePlan.length > 0) {
    patch.posePlan = posePlan;
    patch.posePlanProposed = posePlan;
    patch.posePlanProposedAt = new Date().toISOString();
    patch.posePlanSourceRequestId = variantId;
  }
  const { error } = await service.rpc("merge_catalog_memory", {
    p_batch_id: batchId,
    p_patch: patch,
    p_require_absent: "stylingPlan",
  });
  if (error) throw new Error(error.message);
}

const STYLING_FIELDS: Array<keyof StylingPlanProfile> = ["footwear", "jewellery", "ornaments", "makeup", "hair", "stylingNotes", "themeInterpretation"];

function stylingPlanDiff(proposed: StylingPlanProfile, approved: StylingPlanProfile) {
  return STYLING_FIELDS.filter((field) => String(proposed[field] || "").trim() !== String(approved[field] || "").trim());
}

async function recordStylingDecision(args: {
  orgId: string; scope: "studio" | "catalog"; batchId?: string | null; planningRequestId?: string | null;
  sessionId?: string; category: string; themeSummary: string; proposed: StylingPlanProfile; approved: StylingPlanProfile;
  approvedFlag: boolean; memberId: string;
}) {
  const changed = stylingPlanDiff(args.proposed, args.approved);
  const { error } = await service.from("styling_decisions").insert({
    organization_id: args.orgId, scope: args.scope, batch_id: args.batchId || null, planning_request_id: args.planningRequestId || null,
    session_id: args.sessionId || "", category: args.category || "", theme_summary: args.themeSummary.slice(0, 400),
    ai_plan: args.proposed, approved_plan: args.approved, changed_fields: changed, approved: args.approvedFlag,
    decided_by_member_id: args.memberId,
  });
  // Memory is an enhancement, never a reason to fail the stylist's save.
  if (error) console.error("Could not record the styling decision", error.message);
}

// Reads the memory back. Only fields a human actually rewrote are worth carrying
// forward - an unchanged proposal says nothing about preference - and only the
// most recent correction per field, so the brief stays a few hundred characters
// no matter how long the history grows.
async function stylingPreferenceBrief(orgId: string, category: string) {
  const { data, error } = await service.from("styling_decisions")
    .select("approved_plan,ai_plan,changed_fields,created_at")
    .eq("organization_id", orgId).eq("category", category).eq("approved", true)
    .order("created_at", { ascending: false }).limit(25);
  if (error || !data?.length) return "";
  const preferences: string[] = [];
  const counts = new Map<string, number>();
  for (const row of data) {
    for (const field of (row.changed_fields || []) as string[]) counts.set(field, (counts.get(field) || 0) + 1);
  }
  for (const field of STYLING_FIELDS) {
    if (!counts.get(field)) continue;
    const latest = data.find((row) => ((row.changed_fields || []) as string[]).includes(field));
    const approved = String(((latest?.approved_plan || {}) as JsonRecord)[field] || "").trim();
    const proposed = String(((latest?.ai_plan || {}) as JsonRecord)[field] || "").trim();
    if (!approved) continue;
    preferences.push(`- ${field}: the stylist has rewritten this ${counts.get(field)} time(s); most recently "${proposed.slice(0, 120)}" became "${approved.slice(0, 160)}".`);
  }
  return preferences.length ? preferences.join("\n") : "";
}

async function fashionKnowledgeBrief(orgId: string, category = "", garmentFamily = "", bottomCutClass = "") {
  try {
    const orgFilter = /^[0-9a-f-]{36}$/i.test(orgId)
      ? `organization_id.eq.${orgId},organization_id.is.null`
      : "organization_id.is.null";
    const { data, error } = await service.from("fashion_knowledge_base")
      .select("id,organization_id,category,topic,title,guidance,tags,priority,source,is_active")
      .eq("is_active", true)
      .neq("category", "event_intelligence")
      .or(orgFilter)
      .order("priority", { ascending: false })
      .limit(100);
    if (error) {
      console.error(`Could not load fashion knowledge: ${error.message}`);
      return "";
    }
    return selectFashionKnowledgeGuidance(data || [], {
      organizationId: orgId,
      category,
      garmentFamily,
      bottomCutClass,
    }).guidance;
  } catch (error) {
    console.error(`Could not load fashion knowledge: ${error instanceof Error ? error.message : String(error)}`);
    return "";
  }
}

/**
 * What this team kept and threw away for the sixth frame, for the analysis that
 * is about to choose the next one. Advice only - the read failing must never
 * block an analysis, and the prompt says product references still decide.
 */
/** The family a catalog batch already established, from its base analysis. */
function asBaseAnalysisGarmentFamily(batch: JsonRecord) {
  const memory = (batch.catalog_memory || {}) as JsonRecord;
  const baseAnalysis = (memory.baseAnalysis || {}) as JsonRecord;
  return String(((baseAnalysis.productIdentity || {}) as JsonRecord).garmentFamily || "");
}

async function showcaseFeedbackBrief(orgId: string, category = "", garmentFamily = "") {
  if (!/^[0-9a-f-]{36}$/i.test(orgId) || !category.trim()) return "";
  // Before analysis has run the declared category is the only family signal, and
  // a category too broad to decide yields "" - which matches only category-wide
  // rows rather than borrowing another family's taste.
  const family = garmentFamily.trim() || coarseGarmentFamilyForCategory(category);
  try {
    const { data, error } = await service.from("showcase_feature_outcomes")
      .select("id,organization_id,product_category,garment_family,feature_region,shot_type,selected_count,rejected_count,regenerated_count,qa_failed_count,avg_quality")
      .eq("organization_id", orgId)
      .eq("product_category", category)
      .eq("garment_family", family)
      .order("last_feedback_at", { ascending: false })
      .limit(40);
    if (error) {
      console.error(`Could not load showcase feedback: ${error.message}`);
      return "";
    }
    return selectShowcaseFeedbackGuidance(data || [], {
      organizationId: orgId,
      productCategory: category,
      garmentFamily: family,
    }).guidance;
  } catch (error) {
    console.error(`Could not load showcase feedback: ${errorMessage(error)}`);
    return "";
  }
}

async function analysisLearningBrief(orgId: string, category = "") {
  const sections: string[] = [];
  const orgFilter = /^[0-9a-f-]{36}$/i.test(orgId)
    ? `organization_id.eq.${orgId},organization_id.is.null`
    : "organization_id.is.null";
  try {
    const { data, error } = await service.from("prompt_patterns")
      .select("id,organization_id,product_category,pattern_kind,title,pattern_text,success_count,failure_count,avg_quality")
      .or(orgFilter)
      .order("success_count", { ascending: false })
      .limit(40);
    if (error) console.error(`Could not load prompt patterns: ${error.message}`);
    else {
      const selected = selectPromptPatterns(data || [], {
        organizationId: orgId,
        productCategory: category,
      });
      if (selected.guidance) sections.push(selected.guidance);
    }
  } catch (error) {
    console.error(`Could not load prompt patterns: ${errorMessage(error)}`);
  }

  // Category-scoped approved rules are safe only when the declared category
  // already names the garment family. Ethnic/fusion is too broad to pick a family.
  if (/^saree$/i.test(category.trim())) {
    try {
      const { data, error } = await service.from("generation_learning_rules")
        .select("id,organization_id,garment_family,product_category,pose_id,scope,rule_kind,reference_fingerprint,guidance,status,approved_by_member_id,approved_at")
        .eq("organization_id", orgId)
        .eq("status", "approved")
        .eq("garment_family", "saree")
        .eq("product_category", category)
        .eq("scope", "category")
        .order("updated_at", { ascending: false })
        .limit(20);
      if (error) console.error(`Could not load analysis learning rules: ${error.message}`);
      else {
        const selected = selectReusableLearningRules(data || [], {
          organizationId: orgId,
          garmentFamily: "saree",
          productCategory: category,
        });
        if (selected.guidance) sections.push(selected.guidance);
      }
    } catch (error) {
      console.error(`Could not load analysis learning rules: ${errorMessage(error)}`);
    }
  }

  return sections.join("\n");
}

async function recordPromptPatternOutcomes(args: {
  organizationId: string;
  category: string;
  patterns: ReturnType<typeof extractLearnedPromptPatterns>;
  qualityScore: number | null;
}) {
  const organizationId = String(args.organizationId || "").trim();
  const category = String(args.category || "").trim();
  if (!organizationId || !category || !args.patterns.length) return;

  const matchingPatterns = () => service.from("prompt_patterns")
    .select("id,success_count,failure_count,avg_quality,created_at")
    .eq("organization_id", organizationId)
    .eq("product_category", category);

  for (const pattern of args.patterns) {
    try {
      let wrote = false;
      for (let attempt = 1; attempt <= PROMPT_PATTERN_WRITE_ATTEMPTS && !wrote; attempt++) {
        const { data, error } = await matchingPatterns()
          .eq("pattern_kind", pattern.kind)
          .eq("title", pattern.title)
          .order("created_at", { ascending: true })
          .limit(8);
        if (error) {
          console.error(`Could not load prompt pattern ${pattern.title}: ${error.message}`);
          break;
        }
        const plan = planPromptPatternWrite(data || [], pattern.outcome, args.qualityScore);
        const now = new Date().toISOString();
        if (plan.action === "skip") {
          wrote = true;
          break;
        }
        if (plan.action === "update") {
          const { data: updated, error: updateError } = await service.from("prompt_patterns").update({
            pattern_text: pattern.patternText,
            success_count: plan.next.successCount,
            failure_count: plan.next.failureCount,
            avg_quality: plan.next.avgQuality,
            last_used_at: now,
            updated_at: now,
          }).eq("id", plan.id)
            .eq("success_count", plan.expectedSuccessCount)
            .eq("failure_count", plan.expectedFailureCount)
            .select("id")
            .maybeSingle();
          if (updateError) {
            console.error(`Could not update prompt pattern ${pattern.title}: ${updateError.message}`);
            break;
          }
          if (updated?.id) wrote = true;
          continue;
        }
        const { error: insertError } = await service.from("prompt_patterns").insert({
          organization_id: organizationId,
          product_category: category,
          pattern_kind: pattern.kind,
          title: pattern.title,
          pattern_text: pattern.patternText,
          success_count: plan.next.successCount,
          failure_count: plan.next.failureCount,
          avg_quality: plan.next.avgQuality,
          last_used_at: now,
        });
        if (!insertError) {
          wrote = true;
          break;
        }
        if (attempt === PROMPT_PATTERN_WRITE_ATTEMPTS) {
          console.error(`Could not record prompt pattern ${pattern.title}: ${insertError.message}`);
        }
      }

      const { data: duplicates, error: duplicateError } = await matchingPatterns()
        .eq("pattern_kind", pattern.kind)
        .eq("title", pattern.title)
        .order("created_at", { ascending: true })
        .limit(8);
      if (duplicateError) continue;
      const folded = foldPromptPatternDuplicates(duplicates || []);
      if (folded.deleteIds.length) {
        const { error: deleteError } = await service.from("prompt_patterns").delete().in("id", folded.deleteIds);
        if (deleteError) console.error(`Could not fold duplicate prompt patterns ${pattern.title}: ${deleteError.message}`);
      }
    } catch (error) {
      console.error(`Could not record prompt pattern ${pattern.title}: ${errorMessage(error)}`);
    }
  }
}

async function saveCatalogStylingPlanOperation(request: Request, args: JsonRecord) {
  const { workspace } = await workspaceFor(request, "planning.manage");
  const batch = await catalogBatch(workspace, String(args.catalogId || ""));
  const memory = (batch.catalog_memory || {}) as JsonRecord;
  const plan = normalizeStylingPlan(args.stylingPlan ?? memory.stylingPlan, { preserveEmpty: Boolean(args.stylingPlan) });
  const approve = args.approve === true;
  const now = new Date().toISOString();
  // Whether this save revokes approval is decided inside the database, under a row
  // lock: comparing against a snapshot here let an overlapping edit and approval
  // reach different conclusions and leave an unreviewed plan marked approved.
  const { data: saveResult, error: mergeError } = await service.rpc("save_catalog_styling_plan", {
    p_batch_id: batch.id, p_plan: plan, p_approve: approve, p_member_id: workspace.member.id,
  });
  if (mergeError) throw new Error(mergeError.message);
  if (!saveResult) throw new Error("Catalog not found.");
  const revokeApproval = Boolean((saveResult as JsonRecord).revoked);
  const update: JsonRecord = { updated_at: now };
  if (approve) {
    update.schedule_error = "";
    // Releasing the gate has to hand the batch back to whichever runner owns it:
    // the scheduler only claims rows still marked scheduled.
    if (batch.schedule_status === "awaiting_styling_approval") {
      update.schedule_status = batch.scheduled_at && Date.parse(String(batch.scheduled_at)) > Date.now() ? "scheduled" : "running";
    }
  }
  if (revokeApproval) {
    update.schedule_error = "Styling plan was edited. Approve it again to resume generating.";
  }
  const { error } = await service.from("planning_batches").update(update).eq("id", batch.id);
  if (error) throw new Error(error.message);
  await service.from("audit_logs").insert({
    organization_id: workspace.organization.id, actor_member_id: workspace.member.id, actor_email: workspace.user.email,
    action: approve ? "catalog.styling_plan.approved" : "catalog.styling_plan.updated",
    resource_type: "planning_batch", resource_id: String(batch.id),
    // Diffed against the memory the write itself returned, not the pre-read
    // snapshot, so the record matches what actually landed.
    metadata: { edited: stylingPlanDiff(normalizeStylingPlan(((saveResult as JsonRecord).memory as JsonRecord)?.stylingPlanProposed), plan), revoked: revokeApproval },
  });
  await recordStylingDecision({
    orgId: workspace.organization.id, scope: "catalog", batchId: String(batch.id),
    planningRequestId: memory.stylingPlanSourceRequestId ? String(memory.stylingPlanSourceRequestId) : null,
    category: String(((batch.generation_settings || {}) as JsonRecord).category || ""),
    themeSummary: plan.themeInterpretation,
    proposed: normalizeStylingPlan(((saveResult as JsonRecord).memory as JsonRecord)?.stylingPlanProposed),
    approved: plan, approvedFlag: approve, memberId: workspace.member.id,
  });
  if (approve) scheduleBackground(kickCatalogProcessor(String(batch.id)));
  return { success: true, stylingPlan: plan, approved: approve, approvalRevoked: revokeApproval };
}

async function updateSessionStylingPlanOperation(request: Request, args: JsonRecord) {
  const { workspace } = await workspaceFor(request, "studio.generate");
  const sessionId = String(args.sessionId || "");
  const { data: session, error: sessionError } = await service.from("catalog_sessions").select("*").eq("session_id", sessionId).eq("organization_id", workspace.organization.id).maybeSingle();
  if (sessionError) throw new Error(sessionError.message);
  if (!session) throw new Error("The generation session was not found.");
  if (!["ready", "analyzed"].includes(String(session.status || "ready"))) throw new Error("This session is already generating; regenerate a pose instead.");
  const sessionData = (session.session_data || {}) as JsonRecord;
  const plan = normalizeStylingPlan(args.stylingPlan ?? sessionData.stylingPlan, { preserveEmpty: Boolean(args.stylingPlan) });
  // Styling is not part of the product analysis, so the fingerprint stays put and
  // queueing still validates against the analysis the references produced.
  const { error } = await service.from("catalog_sessions").update({
    session_data: { ...sessionData, stylingPlan: plan, stylingPlanProposed: sessionData.stylingPlanProposed || sessionData.stylingPlan || plan, stylingPlanEditedAt: new Date().toISOString() },
    updated_at: new Date().toISOString(),
  }).eq("session_id", sessionId);
  if (error) throw new Error(error.message);
  if (session.planning_request_id) {
    // Each column is patched from its own stored value: writing ai_analysis into
    // both would replace garment_analysis rather than update it.
    const { data: planningRequest, error: planningRequestError } = await service.from("planning_requests").select("ai_analysis,garment_analysis").eq("id", session.planning_request_id).maybeSingle();
    if (planningRequestError) throw new Error(planningRequestError.message);
    const analysis = (planningRequest?.ai_analysis || {}) as JsonRecord;
    const garment = (planningRequest?.garment_analysis || {}) as JsonRecord;
    if (Object.keys(analysis).length || Object.keys(garment).length) {
      await service.from("planning_requests").update({
        ...(Object.keys(analysis).length ? { ai_analysis: { ...analysis, stylingPlan: plan } } : {}),
        ...(Object.keys(garment).length ? { garment_analysis: { ...garment, stylingPlan: plan } } : {}),
        updated_at: new Date().toISOString(),
      }).eq("id", session.planning_request_id);
    }
  }
  await recordStylingDecision({
    orgId: workspace.organization.id, scope: "studio", planningRequestId: session.planning_request_id ? String(session.planning_request_id) : null,
    sessionId, category: String(sessionData.category || ""), themeSummary: plan.themeInterpretation,
    proposed: normalizeStylingPlan(sessionData.stylingPlanProposed || sessionData.stylingPlan || plan),
    approved: plan, approvedFlag: true, memberId: workspace.member.id,
  });
  return { success: true, stylingPlan: plan };
}

// A catalogue only waits when it actually has a plan to look at. Batches created
// before styling plans existed have none, and must keep running untouched.
function stylingPlanApproval(batch: JsonRecord) {
  const memory = (batch.catalog_memory || {}) as JsonRecord;
  return {
    hasPlan: Boolean(memory.stylingPlan),
    approved: Boolean(memory.stylingPlanApprovedAt),
    blocked: Boolean(memory.stylingPlan) && !memory.stylingPlanApprovedAt,
  };
}

async function processCatalogPreflight(request: Request, args: JsonRecord) {
  if (!internalWorkerAuthorized(request)) throw new Error("Catalog preflight authorization failed.");
  let batchId = String(args.batchId || "");
  let requestedId = String(args.requestId || "");
  // A failed analysis used to be retried on every 2-minute tick forever, paying
  // for a vision call each time. Retry it at most every PREFLIGHT_FAILED_RETRY_MS;
  // a reference change marks it stale, which still retries immediately.
  // Keep in sync with private.dispatch_app_worker('catalog.preflight').
  const preflightPendingFilter = `analysis_status.in.(pending,stale),and(analysis_status.eq.failed,updated_at.lt.${new Date(Date.now() - PREFLIGHT_FAILED_RETRY_MS).toISOString()})`;
  if (!batchId) {
    const { data: candidate, error: candidateError } = await service.from("planning_requests").select("id,batch_id")
      .or(preflightPendingFilter).not("batch_id", "is", null)
      .eq("validation_status", "ready").not("front_image_url", "is", null).not("back_image_url", "is", null).order("updated_at").limit(1).maybeSingle();
    if (candidateError) throw new Error(candidateError.message);
    if (!candidate?.batch_id) return { processed: false, reason: "no_pending_preflight" };
    batchId = String(candidate.batch_id);
    requestedId = String(candidate.id);
  }
  const { data: batch, error: batchError } = await service.from("planning_batches").select("*").eq("id", batchId).maybeSingle();
  if (batchError) throw new Error(batchError.message);
  if (!batch) return { processed: false, reason: "catalog_missing" };
  let variantsQuery = service.from("planning_requests").select("*").eq("batch_id", batchId).eq("validation_status", "ready").not("front_image_url", "is", null).not("back_image_url", "is", null).order("queue_position");
  if (requestedId) variantsQuery = variantsQuery.eq("id", requestedId);
  else variantsQuery = variantsQuery.or(preflightPendingFilter);
  const { data: variants } = await variantsQuery;
  const variant = (variants || []).find((entry) => !["analyzing"].includes(String(entry.analysis_status || "")));
  if (!variant) return { processed: false, reason: "no_ready_variant" };
  const { references } = await catalogReferenceInputs(batch as JsonRecord, variant as JsonRecord);
  const preflightCategory = catalogVariantCategory(batch as JsonRecord, variant as JsonRecord);
  const authorityReady = missingRequiredReferenceLabels(references, preflightCategory).length === 0;
  if (!authorityReady) {
    const missing = missingRequiredReferenceLabels(references, preflightCategory);
    if (preflightCategory === "saree") {
      await service.from("planning_requests").update({
        validation_status: "pending",
        validation_report: { ready: false, reasons: [sareeReferenceRequirementMessage(missing)] },
        analysis_status: "pending",
        error_message: sareeReferenceRequirementMessage(missing),
        updated_at: new Date().toISOString(),
      }).eq("id", variant.id);
    }
    return { processed: false, reason: "references_incomplete", requestId: variant.id, missing };
  }
  const hashes = await catalogAnalysisFingerprint(batch as JsonRecord, variant as JsonRecord, references);
  if (variant.analysis_status === "ready" && variant.analysis_fingerprint === hashes.fingerprint && variant.ai_analysis) {
    return { processed: false, reason: "analysis_current", requestId: variant.id };
  }
  const started = Date.now();
  await service.from("planning_requests").update({ analysis_status: "analyzing", updated_at: new Date().toISOString() }).eq("id", variant.id);
  const persistFailedHop = async (attempt: VisionAttempt) => {
    if (attempt.outcome !== "failed") return;
    await recordVisionHopRuns({
      organizationId: String(batch.organization_id),
      runKind: "catalog_product_preflight",
      purpose: hashes.policy.purpose,
      fingerprint: hashes.fingerprint,
      inputSummary: { referenceCount: references.length, referenceRoles: references.map((entry) => entry.role) },
      policy: hashes.policy,
      attempts: [attempt],
      planningRequestId: String(variant.id),
      batchId,
    });
  };
  try {
    const analysis = await analyzeCatalogVariant(batch as JsonRecord, variant as JsonRecord, references, hashes.policy, persistFailedHop, hashes.fingerprint);
    const normalized = analysis.normalized;
    const now = new Date().toISOString();
    const detectedSaree = String(normalized.productIdentity.garmentFamily || "").trim().toLowerCase() === "saree";
    const missingDetectedSareeEvidence = detectedSaree ? missingRequiredReferenceLabels(references, "saree") : [];
    if (missingDetectedSareeEvidence.length) {
      const message = sareeReferenceRequirementMessage(missingDetectedSareeEvidence);
      const calculatedIncomplete = await pricedVisionUsage({ usage: analysis.usage }, analysis.policy.provider, analysis.policy.model);
      await Promise.all([
        service.from("planning_requests").update({
          category: "saree",
          analysis_status: "pending",
          analysis_fingerprint: "",
          analysis_updated_at: now,
          garment_analysis: normalized,
          ai_analysis: normalized,
          pose_plan: normalized.posePlan,
          validation_status: "pending",
          validation_report: { ready: false, reasons: [message] },
          error_message: message,
          updated_at: now,
        }).eq("id", variant.id),
        recordAiRun({
          organization_id: batch.organization_id, planning_request_id: variant.id, batch_id: batchId,
          job_id: "", run_kind: "catalog_product_preflight", model: analysis.policy.model,
          provider: analysis.policy.provider, purpose: analysis.policy.purpose, thinking_level: analysis.policy.thinkingLevel, input_fingerprint: hashes.fingerprint,
          input_summary: { referenceCount: references.length, referenceRoles: references.map((entry) => entry.role), policy: visionPolicySnapshot(hashes.policy, analysis.attempts), isColorwayDelta: analysis.isColorwayDelta, styleProfileCacheHit: analysis.styleProfileCacheHit, posePlanner: normalized.posePlanning?.planner, posePlanThreadId: normalized.posePlanning?.threadId },
          output_json: normalized, status: "completed", latency_ms: Date.now() - started,
          cost_usd: calculatedIncomplete.costUsd, cost_source: calculatedIncomplete.costSource,
          input_tokens: calculatedIncomplete.inTok, input_text_tokens: calculatedIncomplete.inTok, input_image_tokens: 0, output_tokens: calculatedIncomplete.outTok,
          total_tokens: calculatedIncomplete.totalTok, thoughts_token_count: calculatedIncomplete.thoughtsTok,
          cached_content_token_count: calculatedIncomplete.cachedTok,
          usage_payload: { providerAnalysis: analysis.usage || {}, attempts: analysis.attempts, isColorwayDelta: analysis.isColorwayDelta },
        }),
      ]);
      return { processed: false, reason: "saree_references_incomplete", requestId: variant.id, missing: missingDetectedSareeEvidence };
    }
    const calculated = await pricedVisionUsage({ usage: analysis.usage }, analysis.policy.provider, analysis.policy.model);
    await Promise.all([
      service.from("planning_requests").update({
        analysis_status: "ready", analysis_fingerprint: hashes.fingerprint, analysis_updated_at: now,
        garment_analysis: normalized, ai_analysis: normalized, pose_plan: normalized.posePlan,
        validation_status: "ready", error_message: "", updated_at: now,
      }).eq("id", variant.id),
      recordAiRun({
        organization_id: batch.organization_id, planning_request_id: variant.id, batch_id: batchId,
        job_id: "", run_kind: "catalog_product_preflight", model: analysis.policy.model,
        provider: analysis.policy.provider, purpose: analysis.policy.purpose, thinking_level: analysis.policy.thinkingLevel, input_fingerprint: hashes.fingerprint,
        input_summary: { referenceCount: references.length, referenceRoles: references.map((entry) => entry.role), policy: visionPolicySnapshot(hashes.policy, analysis.attempts), isColorwayDelta: analysis.isColorwayDelta, styleProfileCacheHit: analysis.styleProfileCacheHit, posePlanner: normalized.posePlanning?.planner, posePlanThreadId: normalized.posePlanning?.threadId },
        output_json: normalized, status: "completed", latency_ms: Date.now() - started,
        cost_usd: calculated.costUsd, cost_source: calculated.costSource,
        input_tokens: calculated.inTok, input_text_tokens: calculated.inTok, input_image_tokens: 0, output_tokens: calculated.outTok,
        total_tokens: calculated.totalTok, thoughts_token_count: calculated.thoughtsTok,
        cached_content_token_count: calculated.cachedTok,
        usage_payload: { providerAnalysis: analysis.usage || {}, attempts: analysis.attempts, isColorwayDelta: analysis.isColorwayDelta },
      }),
    ]);
    // Proposed after the analysis is safely stored, and never inside its Promise.all:
    // a failed proposal used to reject alongside it, marking a successful analysis as
    // a Gemini failure and buying a second one on the next run.
    try {
      await proposeCatalogStylingPlan(batchId, batch as JsonRecord, normalized.stylingPlan, variant.id, normalized.posePlan);
    } catch (error) {
      console.error("Could not propose the catalogue styling plan", errorMessage(error));
    }
    if (!args.requestId) scheduleBackground(kickCatalogPreflight(batchId));
    return { processed: true, requestId: variant.id, fingerprint: hashes.fingerprint };
  } catch (error) {
    reportSentryException(error, {
      operation: "catalog.preflight",
      organizationId: String(batch.organization_id || ""),
      skuId: String(variant.sku_name || variant.id || ""),
      provider: hashes.policy.provider,
      model: hashes.policy.model,
    });
    const attempts = error instanceof VisionProviderError ? error.attempts : [];
    if (!attempts.length) {
      const failure = visionFailureRecord(error, hashes.policy);
      await recordAiRun({
        organization_id: batch.organization_id,
        planning_request_id: variant.id,
        batch_id: batchId,
        job_id: "",
        run_kind: "catalog_product_preflight",
        purpose: hashes.policy.purpose,
        input_fingerprint: hashes.fingerprint,
        input_summary: { referenceCount: references.length, referenceRoles: references.map((entry) => entry.role), policy: visionPolicySnapshot(hashes.policy, []) },
        status: "failed",
        latency_ms: Date.now() - started,
        cost_usd: 0,
        cost_source: "provider_cost_not_available",
        ...failure,
      });
    }
    await service.from("planning_requests").update({
      analysis_status: "failed", error_message: `Automatic vision preflight failed: ${errorMessage(error)}`.slice(0, 1000), updated_at: new Date().toISOString(),
    }).eq("id", variant.id);
    return { processed: false, reason: "analysis_failed", requestId: variant.id, error: errorMessage(error) };
  }
}

async function generateCatalogFlowGraph(batch: JsonRecord, variant: JsonRecord, references: ReferenceInput[], sessionId: string) {
  const nodes: any[] = [];
  const edges: any[] = [];

  const addNode = (type: string, inputs: any = {}) => {
    const id = crypto.randomUUID();
    nodes.push({ id, session_id: sessionId, node_type: type, inputs, status: "pending" });
    return id;
  };

  const addEdge = (source: string, target: string) => {
    edges.push({ id: crypto.randomUUID(), session_id: sessionId, source_node_id: source, target_node_id: target });
  };

  const analysisId = addNode("ai_visual_analysis", { references, batchId: batch.id, variantId: variant.id });
  const truthId = addNode("product_truth", { variantId: variant.id });
  addEdge(analysisId, truthId);

  const memoryId = addNode("memory_and_planning", { batchId: batch.id, variantId: variant.id });
  addEdge(truthId, memoryId);

  const settings = (batch.generation_settings || {}) as JsonRecord;
  const posePlan = Array.isArray(settings.posePlan) && settings.posePlan.length > 0
    ? settings.posePlan 
    : REQUIRED_POSE_IDS.map((id, i) => ({ title: `Pose ${i + 1}`, id, prompt: `Generate pose ${i + 1}` }));

  const poseRows = posePlan.map((pose: any, index: number) => ({
    session_id: sessionId, generation_id: `${sessionId}:pose:${index + 1}`, pose_index: index + 1,
    title: pose.title, pose_type: pose.id, instructions: pose.prompt, status: "queued", attempt_count: 0,
    generation_data: { ...pose, poseNumber: index + 1, jobId: sessionId },
  }));
  await service.from("session_generations").insert(poseRows);

  const finalImageIds: string[] = [];

  for (let i = 0; i < posePlan.length; i++) {
    const poseIndex = i + 1;
    const refId = addNode("pose_reference", { poseIndex });
    addEdge(memoryId, refId);

    const promptId = addNode("prompt_compilation", { poseIndex });
    addEdge(refId, promptId);

    const genId = addNode("gpt_image_2", { poseIndex, attempt: 1 });
    addEdge(promptId, genId);

    const qaId = addNode("gemini_qa", { poseIndex, attempt: 1 });
    addEdge(genId, qaId);

    const finalId = addNode("final_image", { poseIndex });
    addEdge(qaId, finalId);
    finalImageIds.push(finalId);
  }

  const learnId = addNode("learning", {});
  for (const finalId of finalImageIds) {
    addEdge(finalId, learnId);
  }

  if (nodes.length > 0) {
    await service.from("generation_flow_nodes").insert(nodes);
    await service.from("generation_flow_edges").insert(edges);
    // Kickstart the orchestrator without marking the node as running, so the worker can pick it up
    await kickNodeOrchestrator(sessionId);
  }
}

async function queueCatalogVariantGeneration(
  batch: JsonRecord,
  variant: JsonRecord,
  variants: JsonRecord[],
  batchId: string,
  generationSettings: JsonRecord,
) {
  const { productRefs, references } = await catalogReferenceInputs(batch, variant);
  const category = catalogVariantCategory(batch, variant);
  assertRequiredProductReferences(references, category);
  assertTrueBackReferenceAvailable(references, isSareeReferenceSet(references, category) ? "saree" : category);

  const analysisHashes = await catalogAnalysisFingerprint(batch, variant, references);
  const storedNormalized = variant.ai_analysis
    ? normalizeAnalysis(variant.ai_analysis as JsonRecord, category, {
      bottomWearMode: generationSettings.bottomWear ?? generationSettings.bottomWearMode,
      skuName: String(variant.sku_name || ""),
      productDetails: String(variant.product_description || ""),
      hasBottomReference: references.some((reference) => reference.role === "bottom"),
    })
    : null;
  const hasCurrentAnalysis = variant.analysis_status === "ready"
    && variant.analysis_fingerprint === analysisHashes.fingerprint
    && Boolean(storedNormalized)
    && sareeAnalysisIssues({ ...storedNormalized, references }).length === 0;
  const analysisStartedAt = Date.now();
  let analysisPolicy = analysisHashes.policy;
  let analysisAttempts: VisionAttempt[] = [];
  let analysisUsage: unknown = undefined;
  let styleProfileCacheHit = false;
  let normalized: ReturnType<typeof normalizeAnalysis>;
  if (hasCurrentAnalysis) {
    normalized = applyCatalogMemory(batch, storedNormalized!);
  } else {
    const analysis = await analyzeCatalogVariant(batch, variant, references, analysisHashes.policy, undefined, analysisHashes.fingerprint);
    normalized = analysis.normalized;
    analysisPolicy = analysis.policy;
    analysisAttempts = analysis.attempts;
    analysisUsage = analysis.usage;
    styleProfileCacheHit = analysis.styleProfileCacheHit;
  }

  const { data: workflowItem, error: workflowItemError } = await service.from("catalog_work_items")
    .select("id,special_instructions,campaign_season,marketplaces")
    .eq("organization_id", batch.organization_id)
    .eq("planning_request_id", variant.id)
    .maybeSingle();
  if (workflowItemError) throw new Error(workflowItemError.message);
  const { data: workflowDirection, error: workflowDirectionError } = workflowItem
    ? await service.from("catalog_creative_directions").select("*")
      .eq("organization_id", batch.organization_id).eq("work_item_id", workflowItem.id).maybeSingle()
    : { data: null, error: null };
  if (workflowDirectionError) throw new Error(workflowDirectionError.message);
  if (workflowDirection) {
    const direction = workflowDirection as JsonRecord;
    const poseDirections = Array.isArray(direction.pose_direction) ? direction.pose_direction.map((entry) => String(entry || "").trim()) : [];
    const instructionSummary = [
      workflowItem?.special_instructions ? `Special instructions: ${workflowItem.special_instructions}` : "",
      workflowItem?.campaign_season ? `Campaign or event: ${workflowItem.campaign_season}` : "",
      Array.isArray(workflowItem?.marketplaces) && workflowItem.marketplaces.length ? `Marketplaces: ${workflowItem.marketplaces.join(", ")}` : "",
      direction.marketplace_requirements ? `Marketplace requirements: ${direction.marketplace_requirements}` : "",
    ].filter(Boolean).join("\n");
    normalized.creativeDirection = {
      ...normalized.creativeDirection,
      ...(direction.background_backdrop ? { backgroundStyle: String(direction.background_backdrop), studioEnvironment: String(direction.background_backdrop) } : {}),
      ...(direction.lighting ? { lighting: String(direction.lighting) } : {}),
      ...(direction.composition ? { composition: String(direction.composition) } : {}),
      ...(direction.look_and_mood ? { mood: String(direction.look_and_mood), editorialCommercialFeel: String(direction.look_and_mood) } : {}),
      ...(direction.styling_requirements ? { modelStyling: String(direction.styling_requirements) } : {}),
    };
    normalized.stylingPlan = {
      ...normalized.stylingPlan,
      ...(direction.styling_requirements ? { stylingNotes: String(direction.styling_requirements) } : {}),
      ...(direction.model_direction ? { themeInterpretation: String(direction.model_direction) } : {}),
    };
    normalized.posePlan = normalized.posePlan.map((pose, index) => ({
      ...pose,
      prompt: [pose.prompt, poseDirections[index] ? `SKU pose direction: ${poseDirections[index]}` : "", instructionSummary].filter(Boolean).join("\n"),
    }));
  }

  if (!hasCurrentAnalysis) {
    const analyzedAt = new Date().toISOString();
    const { error: analysisUpdateError } = await service.from("planning_requests").update({
      analysis_status: "ready",
      analysis_fingerprint: analysisHashes.fingerprint,
      analysis_updated_at: analyzedAt,
      garment_analysis: normalized,
      ai_analysis: normalized,
      pose_plan: normalized.posePlan,
      validation_status: "ready",
      error_message: "",
      updated_at: analyzedAt,
    }).eq("id", variant.id);
    if (analysisUpdateError) throw new Error(analysisUpdateError.message);
    // Priced the same way as the scheduled preflight, which this run replaces.
    const inlineAnalysisCost = await pricedVisionUsage({ usage: analysisUsage }, analysisPolicy.provider, analysisPolicy.model);
    await recordAiRun({
      organization_id: batch.organization_id,
      planning_request_id: variant.id,
      batch_id: batchId,
      job_id: "",
      run_kind: "catalog_product_preflight",
      model: analysisPolicy.model,
      provider: analysisPolicy.provider,
      purpose: analysisPolicy.purpose,
      thinking_level: analysisPolicy.thinkingLevel,
      input_fingerprint: analysisHashes.fingerprint,
      input_summary: {
        referenceCount: references.length, referenceRoles: references.map((entry) => entry.role), policy: visionPolicySnapshot(analysisHashes.policy, analysisAttempts),
        styleProfileCacheHit, posePlanner: normalized.posePlanning?.planner, posePlanThreadId: normalized.posePlanning?.threadId,
      },
      output_json: normalized,
      status: "completed",
      latency_ms: Date.now() - analysisStartedAt,
      cost_usd: inlineAnalysisCost.costUsd, cost_source: inlineAnalysisCost.costSource,
      input_tokens: inlineAnalysisCost.inTok, input_text_tokens: inlineAnalysisCost.inTok, input_image_tokens: 0, output_tokens: inlineAnalysisCost.outTok,
      total_tokens: inlineAnalysisCost.totalTok, thoughts_token_count: inlineAnalysisCost.thoughtsTok,
    });
  }

  const memory = (batch.catalog_memory || {}) as JsonRecord;
  if (!memory.stylingPlan) {
    await proposeCatalogStylingPlan(batchId, batch, normalized.stylingPlan, String(variant.id), normalized.posePlan);
    const generatedAlready = variants.some((entry) => entry.generation_status === "completed");
    const { data: saveResult, error: saveError } = await service.rpc("save_catalog_styling_plan", {
      p_batch_id: batchId,
      p_plan: normalized.stylingPlan,
      p_approve: generatedAlready,
      p_member_id: null,
    });
    if (saveError) throw new Error(saveError.message);
    const savedMemory = ((saveResult || {}) as JsonRecord).memory as JsonRecord | undefined;
    batch = { ...batch, catalog_memory: savedMemory || batch.catalog_memory };
    normalized = applyCatalogMemory(batch, normalized);
    if (!generatedAlready) {
      const { error: waitingError } = await service.from("planning_batches").update({
        schedule_status: "awaiting_styling_approval",
        queue_status: "idle",
        schedule_error: "Review and approve the catalogue styling plan to start generating.",
        updated_at: new Date().toISOString(),
      }).eq("id", batchId);
      if (waitingError) throw new Error(waitingError.message);
      return { processed: false, reason: "styling_plan_approval_required", batchId, planningRequestId: variant.id };
    }
  }

  const poses = normalized.posePlan.filter((pose) => pose.enabled !== false && pose.prompt?.trim());
  if (
    poses.length !== REQUIRED_POSE_IDS.length ||
    poses.map((pose) => pose.id).join(",") !== REQUIRED_POSE_IDS.join(",")
  ) {
    throw new Error(`Catalog analysis did not produce the required ordered ${REQUIRED_POSE_IDS.length}-pose plan.`);
  }
  const bottomWearMode = normalizeBottomWearMode(generationSettings.bottomWear ?? generationSettings.bottomWearMode);

  assertSareeGenerationReady({
    productIdentity: normalized.productIdentity,
    posePlan: poses,
    references,
  });

  const sessionId = `session_${crypto.randomUUID()}`;
  const jobId = `job_${crypto.randomUUID()}`;
  const queuedAt = new Date().toISOString();
  const imageGenerationPolicy = await resolveImageGenerationPolicy(String(batch.organization_id));
  const requestedModel = String(generationSettings.model || "").trim();
  let model = imageGenerationPolicy.model;
  if (requestedModel) {
    try {
      // Validate against the organization's own provider, not a hard-coded one:
      // that is the allow-list the Studio picker is served, so a model offered
      // there is a model this path accepts instead of silently discarding.
      const validated = assertAllowedAiModelRoute({
        provider: imageGenerationPolicy.provider,
        model: requestedModel,
        thinkingLevel: "none",
      }, "image_generation");
      model = validated.model;
    } catch {
      model = imageGenerationPolicy.model;
    }
  }
  const quality = ["low", "medium", "high"].includes(String(generationSettings.quality)) ? String(generationSettings.quality) : DEFAULT_IMAGE_QUALITY;
  const sessionData = {
    skuId: String(variant.request_code || variant.id),
    skuName: String(variant.sku_name),
    productDetails: String(variant.product_description || ""),
    category,
    referenceIds: productRefs.map((entry) => entry.id),
    references,
    productIdentity: normalized.productIdentity,
    creativeDirection: normalized.creativeDirection,
    modelIdentity: normalized.modelIdentity,
    stylingPlan: normalized.stylingPlan,
    posePlan: poses,
    ...(normalized.posePlanning ? { posePlanning: normalized.posePlanning } : {}),
    bottomWearMode,
    consistencyRules: CONSISTENCY_RULES,
    workflowDirection: workflowDirection || null,
    analysisModel: analysisPolicy.model,
    analysisProvider: analysisPolicy.provider,
    analysisPolicy: visionPolicySnapshot(analysisHashes.policy, analysisAttempts),
    imageGenerationPolicy: imageGenerationPolicySnapshot(imageGenerationPolicy),
    analysisVersion: ANALYSIS_VERSION,
    generatedAssets: [],
    approvedAssets: [],
    generationMemory: buildGenerationMemory({
      references,
      productIdentity: normalized.productIdentity,
      creativeDirection: normalized.creativeDirection,
      bottomWearMode,
      referenceFingerprint: analysisHashes.rHash,
      posePlanning: normalized.posePlanning,
    }),
  };
  const { error: sessionInsertError } = await service.from("catalog_sessions").insert({
    session_id: sessionId,
    job_id: jobId,
    user_id: "catalog-worker",
    organization_id: batch.organization_id,
    planning_request_id: variant.id,
    status: "ready",
    analysis_fingerprint: analysisHashes.fingerprint,
    product_hash: analysisHashes.pHash,
    reference_hash: analysisHashes.rHash,
    session_data: sessionData,
  });
  if (sessionInsertError) throw new Error(sessionInsertError.message);
  await attachAiRunsToSession({
    organizationId: String(batch.organization_id),
    sessionId,
    planningRequestId: String(variant.id),
    fingerprint: analysisHashes.fingerprint,
  });
  const analysisCostUsd = await analysisCostUsdFor({
    organizationId: String(batch.organization_id),
    sessionId,
    planningRequestId: String(variant.id),
  });
  const adminRates = await currentAdminRates();

  const jobData = {
    skuId: String(variant.request_code || variant.id),
    skuName: String(variant.sku_name),
    productDetails: String(variant.product_description || ""),
    category,
    backgroundStyle: String((workflowDirection as JsonRecord | null)?.background_backdrop || generationSettings.sceneDirection || ""),
    modelIdentityDirection: String((workflowDirection as JsonRecord | null)?.model_direction || generationSettings.modelDirection || ""),
    references,
    analysisFingerprint: analysisHashes.fingerprint,
    imageGenerationPolicy: imageGenerationPolicySnapshot(imageGenerationPolicy),
    requestedModel: String(generationSettings.model || "").trim() || null,
    bottomWearMode,
  };
  const { error: jobInsertError } = await service.from("generation_jobs").insert({
    job_id: jobId,
    user_id: "catalog-worker",
    user_email: "",
    org_id: batch.organization_id,
    batch_id: batchId,
    status: "queued",
    readiness_status: "ready",
    readiness_reasons: [],
    sku_name: variant.sku_name,
    session_id: sessionId,
    job_data: jobData,
    planning_request_id: variant.id,
    total_poses: poses.length,
    provider: imageGenerationPolicy.provider,
    model,
    aspect_ratio: String(generationSettings.aspectRatio || "3:4"),
    image_size: String(generationSettings.imageSize || "2K"),
    quality,
    pose_qa: Boolean(generationSettings.poseQa),
    estimated_cost_usd: estimateJobCostUsd({
      posesCount: poses.length,
      imageModel: model,
      quality,
      poseQa: Boolean(generationSettings.poseQa),
      analysisCostUsd,
      adminRates,
    }),
    actual_cost_usd: Number(analysisCostUsd || 0),
    created_at: queuedAt,
    updated_at: queuedAt,
  });
  if (jobInsertError) throw new Error(jobInsertError.message);

  const { error: poseInsertError } = await service.from("session_generations").insert(poses.map((pose, index) => ({
    session_id: sessionId,
    generation_id: `${jobId}:pose:${index + 1}`,
    pose_index: index + 1,
    title: pose.title,
    pose_type: pose.id,
    instructions: pose.prompt,
    status: "queued",
    attempt_count: 0,
    generation_data: { ...pose, poseNumber: index + 1, jobId },
  })));
  if (poseInsertError) throw new Error(poseInsertError.message);

  const queueUpdates = await Promise.all([
    service.from("catalog_sessions").update({ status: "generating", updated_at: queuedAt }).eq("session_id", sessionId),
    service.from("planning_requests").update({
      status: "generating",
      generation_status: "queued",
      generation_job_id: jobId,
      queued_at: queuedAt,
      updated_at: queuedAt,
    }).eq("id", variant.id),
    service.from("catalog_work_items").update({
      generation_job_id: jobId,
      catalog_session_id: sessionId,
      generation_status: "queued",
      generation_started_at: queuedAt,
      generation_completed_at: null,
      qc_status: "not_started",
      listing_status: "not_required",
    }).eq("organization_id", batch.organization_id).eq("planning_request_id", variant.id),
  ]);
  const queueError = queueUpdates.find((result) => result.error)?.error;
  if (queueError) throw new Error(queueError.message);

  scheduleBackground(kickWorker());
  return { processed: true, sessionId, jobId, planningRequestId: variant.id };
}

async function processCatalog(request: Request, args: JsonRecord) {
  if (!internalWorkerAuthorized(request)) throw new Error("Catalog worker authorization failed.");
  let batch: JsonRecord | null = null;
  const requestedBatchId = String(args.batchId || "");
  if (requestedBatchId) {
    const { data } = await service.from("planning_batches").select("*").eq("id", requestedBatchId).maybeSingle();
    batch = data as JsonRecord | null;
    if (batch && String(batch.schedule_status) === "scheduled" && Date.parse(String(batch.scheduled_at || 0)) <= Date.now()) {
      await service.from("planning_batches").update({ schedule_status: "running", queue_status: "running", schedule_started_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq("id", requestedBatchId);
      batch = { ...batch, schedule_status: "running", queue_status: "running" };
    }
  } else {
    // Recover stalled cron runs: if a batch has been 'running' for more than 5 minutes (Edge Functions time out at 60s),
    // it means the worker crashed or timed out. Reset it to 'scheduled' so it can be claimed again.
    const { error: recoveryError } = await service.from("planning_batches")
      .update({ schedule_status: "scheduled", queue_status: "idle", schedule_started_at: null })
      .eq("schedule_status", "running")
      .lt("schedule_started_at", new Date(Date.now() - 5 * 60000).toISOString());
    if (recoveryError) console.error("Could not recover stalled catalog batches", recoveryError);

    const { data } = await service.rpc("claim_due_catalog_batch");
    batch = Array.isArray(data) ? (data[0] as JsonRecord | undefined) || null : data as JsonRecord | null;
  }
  if (!batch || !["running", "scheduled"].includes(String(batch.schedule_status))) return { processed: false, reason: "no_due_catalog" };
  const batchId = String(batch.id);
  const generationSettings = (batch.generation_settings || {}) as JsonRecord;
  const selectedRequestIds = Array.isArray(generationSettings.catalogProductionRequestIds)
    ? [...new Set((generationSettings.catalogProductionRequestIds as unknown[]).map(String).filter(Boolean))]
    : [];
  const selectedRequestIdSet = new Set(selectedRequestIds);
  const { data: activeJobs, error: activeJobsError } = await service.from("generation_jobs").select("job_id").eq("batch_id", batchId).in("status", ["queued", "processing", "cancelling"]).limit(1);
  if (activeJobsError) console.error(activeJobsError.message);
  if (activeJobs?.length) return { processed: false, reason: "active_job" };
  const { data: variants, error: variantsError } = await service.from("planning_requests").select("*").eq("batch_id", batchId).order("queue_position", { ascending: true });
  if (variantsError) console.error(variantsError.message);
  const targetVariants = selectedRequestIds.length
    ? (variants || []).filter((row) => selectedRequestIdSet.has(String(row.id)))
    : variants || [];
  if (selectedRequestIds.length && targetVariants.length !== selectedRequestIds.length) {
    const missingIds = selectedRequestIds.filter((id) => !targetVariants.some((v) => String(v.id) === id));
    await service.from("planning_batches").update({
      schedule_error: `Skipped ${missingIds.length} missing or moved request(s) from this batch selection.`,
      updated_at: new Date().toISOString(),
    }).eq("id", batchId);
  }
  const batchRequestIds = (variants || []).map((row) => String(row.id));
  const { data: activeSessions, error: activeSessionsError } = batchRequestIds.length
    ? await service.from("catalog_sessions").select("session_id").in("planning_request_id", batchRequestIds).eq("status", "generating").limit(1)
    : { data: [], error: null };
  if (activeSessionsError) console.error(activeSessionsError.message);
  if (activeSessions?.length) return { processed: false, reason: "active_session" };

  // A variant another worker claimed moments ago has no job yet and looks stale
  // here; only recover rows that have sat in queued/processing for a while.
  const staleCutoff = Date.now() - 10 * 60_000;
  const staleVariantIds = targetVariants
    .filter((row) => ["queued", "processing"].includes(String(row.generation_status)))
    .filter((row) => (Date.parse(String(row.updated_at || "")) || 0) < staleCutoff)
    .map((row) => row.id);
  if (staleVariantIds.length) {
    await service.from("planning_requests").update({
      status: "draft", generation_status: "pending", completion_status: "pending",
      generation_job_id: null, error_message: "Recovered a stale catalog queue state; generation will resume automatically.",
      generation_started_at: null, generation_finished_at: null, updated_at: new Date().toISOString(),
    }).in("id", staleVariantIds);
    for (const row of variants || []) {
      if (!staleVariantIds.includes(row.id)) continue;
      row.status = "draft";
      row.generation_status = "pending";
      row.completion_status = "pending";
      row.generation_job_id = null;
    }
  }
  const variant = targetVariants.find((row) =>
    row.validation_status === "ready" &&
    row.front_image_url &&
    row.back_image_url &&
    !["completed", "queued", "processing", "failed"].includes(String(row.generation_status)),
  );
  if (!variant) {
    const completed = (variants || []).filter((row) => row.generation_status === "completed").length;
    const failed = (variants || []).filter((row) => row.generation_status === "failed").length;
    const pending = Math.max(0, (variants || []).length - completed - failed);
    const batchUpdate: JsonRecord = {
      generated_count: completed,
      failed_count: failed,
      pending_count: pending,
      queue_status: failed ? "failed" : pending ? "idle" : "completed",
      schedule_status: failed ? "failed" : pending ? "none" : "completed",
      schedule_finished_at: new Date().toISOString(),
      status: failed || pending ? "active" : "completed",
      updated_at: new Date().toISOString(),
    };
    if (selectedRequestIds.length) {
      const nextGenerationSettings = { ...generationSettings };
      delete nextGenerationSettings.catalogProductionRequestIds;
      batchUpdate.generation_settings = nextGenerationSettings;
    }
    await service.from("planning_batches").update(batchUpdate).eq("id", batchId);
    return { processed: false, reason: "catalog_complete" };
  }
  // Nothing is generated against a styling plan nobody has seen. The batch waits
  // here, with the reason surfaced on the row, until the plan is approved.
  const approval = stylingPlanApproval(batch);
  if (approval.blocked) {
    await service.from("planning_batches").update({
      schedule_status: "awaiting_styling_approval",
      // Left at "running" by the claim RPC, a paused batch reads as generating in
      // the UI while nothing is queued behind it.
      queue_status: "idle",
      schedule_error: "Review and approve the catalogue styling plan to start generating.",
      updated_at: new Date().toISOString(),
    }).eq("id", batchId);
    return { processed: false, reason: "styling_plan_unapproved", batchId };
  }
  // Claim the variant atomically before the (slow) inline analysis. Several
  // triggers can kick this processor at once; without the claim two of them
  // picked the same SKU and queued two paid shoots for it.
  const previousGenerationStatus = String(variant.generation_status || "pending");
  const { data: claimedRows, error: claimError } = await service.from("planning_requests")
    .update({ generation_status: "queued", updated_at: new Date().toISOString() })
    .eq("id", variant.id)
    .not("generation_status", "in", "(completed,queued,processing,failed)")
    .select("id");
  if (claimError) throw new Error(claimError.message);
  if (!claimedRows?.length) return { processed: false, reason: "variant_claimed_elsewhere", planningRequestId: variant.id };
  try {
    const queued = await queueCatalogVariantGeneration(batch, variant as JsonRecord, (variants || []) as JsonRecord[], batchId, generationSettings);
    if (!queued.processed) {
      // Nothing was queued (e.g. waiting for styling approval): release the claim.
      await service.from("planning_requests").update({ generation_status: previousGenerationStatus, updated_at: new Date().toISOString() })
        .eq("id", variant.id).eq("generation_status", "queued");
    }
    return queued;
  } catch (error) {
    const failedAt = new Date().toISOString();
    const failureMessage = errorMessage(error);
    await Promise.all([
      service.from("generation_jobs").update({
        status: "failed",
        error_code: "catalog_queue_failed",
        error_message: failureMessage,
        completed_at: failedAt,
        updated_at: failedAt,
      }).eq("batch_id", batchId).eq("planning_request_id", variant.id).in("status", ["queued", "processing"]),
      service.from("catalog_sessions").update({ status: "failed", updated_at: failedAt })
        .eq("planning_request_id", variant.id).in("status", ["ready", "generating"]),
      service.from("planning_requests").update({
        status: "failed",
        generation_status: "failed",
        completion_status: "failed",
        error_message: failureMessage,
        generation_finished_at: failedAt,
        updated_at: failedAt,
      }).eq("id", variant.id),
      service.from("catalog_work_items").update({
        generation_status: "failed",
        updated_at: failedAt,
      }).eq("planning_request_id", variant.id),
    ]);
    scheduleBackground(kickCatalogProcessor(batchId));
    return { processed: false, reason: "variant_failed", error: failureMessage };
  }
}

async function createEventOperation(request: Request, args: JsonRecord) {
  const { workspace } = await workspaceFor(request, "planning.manage");
  const date = new Date(Number(args.date || Date.now()));
  const leadDays = Math.max(1, Number(args.planningLeadDays || 21));
  const name = String(args.name || "").trim();
  if (!name) throw new Error("An event name is required.");
  const startDate = date.toISOString().slice(0, 10);
  const endCandidate = args.endDate ? new Date(Number(args.endDate)).toISOString().slice(0, 10) : startDate;
  const states = [...new Set((Array.isArray(args.states) ? args.states : []).map((entry) => String(entry).trim()).filter(Boolean))];
  const marketplaces = [...new Set((Array.isArray(args.marketplaces) ? args.marketplaces : []).map((entry) => String(entry).trim()).filter(Boolean))];
  const slug = `${slugify(name)}-${date.getUTCFullYear()}`;
  const { error } = await service.from("marketing_events").upsert({
    organization_id: workspace.organization.id, slug, name, category: String(args.type || "festival"), start_date: startDate,
    end_date: endCandidate >= startDate ? endCandidate : startDate, preparation_deadline: shiftIsoDate(startDate, -leadDays),
    priority: ["urgent", "high", "normal"].includes(String(args.priority)) ? String(args.priority) : "normal",
    applicable_states: states.length ? states : ["Pan-India"], target_marketplaces: marketplaces.length ? marketplaces : ["All"],
    description: String(args.description || "").trim(), source: "manual", source_detail: `Added by ${workspace.user.email}`,
    status: "active", year: date.getUTCFullYear(), is_recurring: false, confidence: 1,
    research_payload: { verificationStatus: "verified", campaignSeason: `${name} ${date.getUTCFullYear()}` },
  }, { onConflict: "organization_id,slug" });
  if (error) throw new Error(error.message);
  return { success: true };
}

// Fixed-calendar national moments. Month/day pairs recur every year, so the
// baseline always lands inside the rolling twelve-month planning horizon.
const BASELINE_EVENT_ROWS: Array<{ name: string; category: string; month: number; day: number; lead: number; priority: string; marketplaces: string[] }> = [
  { name: "Republic Day Sale", category: "marketplace_sale", month: 1, day: 26, lead: 30, priority: "high", marketplaces: ["All"] },
  { name: "Independence Day Sale", category: "marketplace_sale", month: 8, day: 15, lead: 30, priority: "high", marketplaces: ["All"] },
  { name: "Wedding Season Peak", category: "seasonal", month: 11, day: 20, lead: 45, priority: "high", marketplaces: ["All"] },
  { name: "Christmas", category: "festival", month: 12, day: 25, lead: 21, priority: "normal", marketplaces: ["All"] },
  { name: "New Year Party Edit", category: "seasonal", month: 12, day: 31, lead: 30, priority: "high", marketplaces: ["All"] },
];

function padNumber(value: number) {
  return String(Math.trunc(value)).padStart(2, "0");
}

function shiftIsoDate(iso: string, days: number) {
  return new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86400_000).toISOString().slice(0, 10);
}

function clampMonth(value: unknown, fallback: number) {
  const month = Math.round(Number(value || 0));
  return month >= 1 && month <= 12 ? month : fallback;
}

function slugify(value: string) {
  return String(value).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

// The next calendar occurrence of a fixed day, rolling into next year once the
// date is behind the organization's current date.
function nextFixedDate(month: number, day: number, todayIso: string) {
  const year = Number(todayIso.slice(0, 4));
  const candidate = `${year}-${padNumber(month)}-${padNumber(day)}`;
  return candidate >= todayIso ? candidate : `${year + 1}-${padNumber(month)}-${padNumber(day)}`;
}

// Reference catalogs describe festivals and marketplace campaigns as month
// windows. Planning needs real dates, so the window is materialized as a
// first-to-last-day range for the next occurrence still ahead of today.
function nextMonthWindow(monthStart: unknown, monthEnd: unknown, todayIso: string) {
  const start = clampMonth(monthStart, 1);
  const end = clampMonth(monthEnd, start);
  const baseYear = Number(todayIso.slice(0, 4));
  for (const offset of [0, 1, 2]) {
    const startYear = baseYear + offset;
    const endYear = end >= start ? startYear : startYear + 1;
    const startDate = `${startYear}-${padNumber(start)}-01`;
    const endDate = `${endYear}-${padNumber(end)}-${padNumber(new Date(Date.UTC(endYear, end, 0)).getUTCDate())}`;
    if (endDate >= todayIso) return { startDate, endDate, year: startYear };
  }
  const fallback = `${baseYear + 1}-${padNumber(start)}-01`;
  return { startDate: fallback, endDate: fallback, year: baseYear + 1 };
}

async function insertSeedEvent(orgId: string, row: JsonRecord) {
  const { data: existing, error: existingError } = await service.from("marketing_events").select("id").eq("organization_id", orgId).eq("slug", String(row.slug)).maybeSingle();
  if (existingError) throw new Error(existingError.message);
  if (existing) return false;
  const { error } = await service.from("marketing_events").insert({ organization_id: orgId, status: "active", is_recurring: true, ...row });
  // A concurrent seed run may win the unique slug race; that is not a failure.
  if (error && error.code !== "23505") throw new Error(error.message);
  return !error;
}

// Seeds the roadmap from the reference catalogs so state-level festivals and
// marketplace sale windows carry dates before any grounded research runs.
async function seedEventsOperation(request: Request) {
  const { workspace } = await workspaceFor(request, "planning.manage");
  const orgId = workspace.organization.id;
  const settings = await automationSettings(orgId);
  const today = localDateParts(String(settings.timezone || "Asia/Kolkata")).iso;
  const [festivalsResult, campaignsResult] = await Promise.all([
    service.from("regional_festival_catalog").select("*"),
    service.from("marketplace_campaign_catalog").select("*"),
  ]);
  if (festivalsResult.error) throw new Error(festivalsResult.error.message);
  if (campaignsResult.error) throw new Error(campaignsResult.error.message);

  let festivals = 0;
  let marketplaces = 0;
  let baseline = 0;

  for (const festival of festivalsResult.data || []) {
    const window = nextMonthWindow(festival.typical_month_start, festival.typical_month_end, today);
    const states = Array.isArray(festival.states) && festival.states.length ? festival.states.map(String) : [String(festival.region || "Pan-India")];
    const lunar = Boolean(festival.lunar_based);
    // Slugs follow the research convention (name + year) so a later grounded
    // run upserts the exact date onto this row instead of duplicating it.
    const created = await insertSeedEvent(orgId, {
      slug: `${slugify(String(festival.name || festival.festival_key))}-${window.year}`,
      name: String(festival.name),
      category: "festival",
      start_date: window.startDate,
      end_date: window.endDate,
      preparation_deadline: shiftIsoDate(window.startDate, -35),
      priority: states.includes("Pan-India") ? "high" : "normal",
      applicable_states: states,
      target_marketplaces: ["All"],
      recommended_categories: Array.isArray(festival.product_categories) ? festival.product_categories.map(String) : [],
      visual_themes: Array.isArray(festival.visual_themes) ? festival.visual_themes.map(String) : [],
      color_palette: Array.isArray(festival.color_palette) ? festival.color_palette.map(String) : [],
      styling_props: Array.isArray(festival.styling_props) ? festival.styling_props.map(String) : [],
      description: [String(festival.notes || ""), lunar ? "Lunar calendar festival — the exact date shifts every year and is confirmed by grounded research." : ""].filter(Boolean).join(" "),
      source: "regional_catalog",
      source_detail: `Seeded from the regional festival catalog (${String(festival.region || "India")}).`,
      year: window.year,
      confidence: lunar ? 0.45 : 0.6,
      research_payload: {
        verificationStatus: "estimated",
        campaignSeason: `${festival.name} ${window.year}`,
        planningWindow: `${window.startDate} → ${window.endDate}`,
        lunarBased: lunar,
        region: String(festival.region || ""),
      },
    });
    if (created) festivals += 1;
  }

  for (const campaign of campaignsResult.data || []) {
    const window = nextMonthWindow(campaign.typical_month_start, campaign.typical_month_end, today);
    const priority = ["urgent", "high", "normal"].includes(String(campaign.priority)) ? String(campaign.priority) : "high";
    const created = await insertSeedEvent(orgId, {
      slug: `${slugify(String(campaign.name || campaign.campaign_key))}-${window.year}`,
      name: String(campaign.name),
      category: "marketplace_sale",
      start_date: window.startDate,
      end_date: window.endDate,
      // Before the sale starts, like the festival and baseline rows; a positive shift put it weeks after.
      preparation_deadline: shiftIsoDate(window.startDate, priority === "urgent" ? -45 : -40),
      priority,
      applicable_states: ["Pan-India"],
      target_marketplaces: [String(campaign.marketplace || "All")],
      recommended_categories: Array.isArray(campaign.product_categories) ? campaign.product_categories.map(String) : [],
      visual_themes: Array.isArray(campaign.visual_themes) ? campaign.visual_themes.map(String) : [],
      color_palette: Array.isArray(campaign.color_palette) ? campaign.color_palette.map(String) : [],
      description: [String(campaign.recurrence_notes || ""), "Marketplace sale windows are announced late — treat this as a planning window until the platform confirms."].filter(Boolean).join(" "),
      source: "marketplace_monitor",
      source_detail: `Seeded from the marketplace campaign catalog (${String(campaign.marketplace || "All")}).`,
      year: window.year,
      confidence: 0.55,
      research_payload: {
        verificationStatus: "estimated",
        campaignSeason: `${campaign.name} ${window.year}`,
        planningWindow: `${window.startDate} → ${window.endDate}`,
        marketplace: String(campaign.marketplace || "All"),
      },
    });
    if (created) marketplaces += 1;
  }

  for (const row of BASELINE_EVENT_ROWS) {
    const startDate = nextFixedDate(row.month, row.day, today);
    const created = await insertSeedEvent(orgId, {
      slug: `${slugify(row.name)}-${startDate.slice(0, 4)}`,
      name: row.name,
      category: row.category,
      start_date: startDate,
      end_date: startDate,
      preparation_deadline: shiftIsoDate(startDate, -row.lead),
      priority: row.priority,
      applicable_states: ["Pan-India"],
      target_marketplaces: row.marketplaces,
      description: "Fixed-date commercial calendar moment.",
      source: "seed",
      source_detail: "Baseline commercial calendar",
      year: Number(startDate.slice(0, 4)),
      confidence: 0.9,
      research_payload: { verificationStatus: "verified", campaignSeason: `${row.name} ${startDate.slice(0, 4)}` },
    });
    if (created) baseline += 1;
  }

  return { created: festivals + marketplaces + baseline, festivals, marketplaces, baseline };
}

async function automationSettings(orgId: string) {
  const { data: existing, error } = await service.from("event_automation_settings").select("*").eq("organization_id", orgId).maybeSingle();
  if (error) throw new Error(error.message);
  if (existing) return existing as JsonRecord;
  const { data: adminRole, error: adminRoleError } = await service.from("roles").select("id").eq("organization_id", orgId).eq("slug", "admin").maybeSingle();
  if (adminRoleError) throw new Error(adminRoleError.message);
  const { data: links } = adminRole ? await service.from("member_roles").select("member_id").eq("role_id", adminRole.id) : { data: [] };
  const memberIds = (links || []).map((link) => link.member_id);
  const { data: admins } = memberIds.length ? await service.from("organization_members").select("email").eq("organization_id", orgId).eq("status", "active").in("id", memberIds) : { data: [] };
  const { data: created, error: createError } = await service.from("event_automation_settings").insert({
    organization_id: orgId, report_recipients: cleanEmails((admins || []).map((member) => member.email)),
  }).select("*").single();
  if (createError || !created) throw new Error(createError?.message || "Could not initialize event automation settings.");
  return created as JsonRecord;
}

async function researchEventsForOrganization(orgId: string, runKind: "manual" | "scheduled") {
  const settings = await automationSettings(orgId);
  const started = new Date().toISOString();
  const selectedStates = Array.isArray(settings.state_filters) ? settings.state_filters.map(String) : ["Pan-India", "All Indian states and union territories"];
  const model = Deno.env.get("GEMINI_RESEARCH_MODEL")?.trim() || Deno.env.get("GEMINI_ANALYSIS_MODEL")?.trim() || "gemini-3.6-flash";
  const { data: run, error: runError } = await service.from("event_research_runs").insert({ organization_id: orgId, run_kind: runKind, model, status: "running", started_at: started }).select("id").single();
  if (runError) throw new Error(runError.message);
  try {
    const response = await geminiGroundedJson(`Use Google Search to build a verified India fashion-commerce event calendar from ${new Date().toISOString().slice(0, 10)} through the next 12 months.
Cover three groups completely:
1. Festivals — national festivals plus the culturally important state and union-territory festivals for: ${selectedStates.join(", ")}. Give every state at least its major dressing-led festivals with the exact dated occurrence in this window (lunar festivals must use the year-specific date, not a generic month).
2. Marketplace sale events — the dated sale windows for Myntra (EORS, Big Fashion Festival), Amazon (Great Indian Festival, Great Freedom Festival, Prime Day), Flipkart (Big Billion Days, Big Diwali Sale, Republic Day sale), Ajio, Nykaa Fashion and Meesho.
3. Seasonal and wedding demand peaks with their dated windows.
Return ONLY valid JSON {"events":[...]}. Each event requires name, category festival|marketplace_sale|seasonal|shopping|launch, startDate YYYY-MM-DD, endDate YYYY-MM-DD, preparationDeadline YYYY-MM-DD (normally 30-45 days earlier), priority urgent|high|normal, marketplaces[], regions[] using official state names or Pan-India, recommendedCategories[], visualThemes[], colorPalette[], description, confidence 0..1, verificationStatus verified|estimated, sourceUrls[].
Use current authoritative sources. Never fabricate an exact marketplace date: if not officially announced, use a defensible planning window, mark estimated, reduce confidence, and explain that in description. Avoid duplicate events and past dates.`);
    const discovered = Array.isArray((response.json as JsonRecord).events) ? (response.json as JsonRecord).events as JsonRecord[] : [];
    let created = 0;
    let updated = 0;
    for (const event of discovered) {
      const name = String(event.name || "").trim();
      const startDate = String(event.startDate || "");
      if (!name || !/^\d{4}-\d{2}-\d{2}$/.test(startDate) || startDate < new Date().toISOString().slice(0, 10)) continue;
      const slug = `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}-${startDate.slice(0, 4)}`;
      const { data: existing, error: existingError } = await service.from("marketing_events").select("id").eq("organization_id", orgId).eq("slug", slug).maybeSingle();
      if (existingError) throw new Error(existingError.message);
      const sourceUrls = Array.isArray(event.sourceUrls) ? event.sourceUrls.map(String).filter(Boolean) : response.citations.map((citation) => citation.url);
      const row = {
        organization_id: orgId, slug, name, category: String(event.category || "seasonal"), start_date: startDate,
        end_date: /^\d{4}-\d{2}-\d{2}$/.test(String(event.endDate || "")) ? String(event.endDate) : startDate,
        preparation_deadline: /^\d{4}-\d{2}-\d{2}$/.test(String(event.preparationDeadline || "")) ? String(event.preparationDeadline) : new Date(Date.parse(`${startDate}T00:00:00Z`) - 30 * 86400_000).toISOString().slice(0, 10),
        priority: ["urgent", "high", "normal"].includes(String(event.priority)) ? String(event.priority) : "normal",
        applicable_states: Array.isArray(event.regions) && event.regions.length ? event.regions.map(String) : ["Pan-India"],
        target_marketplaces: Array.isArray(event.marketplaces) ? event.marketplaces.map(String) : [],
        recommended_categories: Array.isArray(event.recommendedCategories) ? event.recommendedCategories.map(String) : [],
        visual_themes: Array.isArray(event.visualThemes) ? event.visualThemes.map(String) : [],
        color_palette: Array.isArray(event.colorPalette) ? event.colorPalette.map(String) : [],
        description: String(event.description || ""), source: "weekly_research", source_detail: "Gemini grounded commercial-calendar research",
        status: "active", year: Number(startDate.slice(0, 4)), is_recurring: false,
        confidence: Math.max(0, Math.min(1, Number(event.confidence || 0.5))),
        research_payload: { ...event, sourceUrls, verificationStatus: String(event.verificationStatus || "estimated") }, updated_at: new Date().toISOString(),
      };
      const { error } = await service.from("marketing_events").upsert(row, { onConflict: "organization_id,slug" });
      if (error) throw new Error(error.message);
      existing ? updated++ : created++;
    }
    if (run) await service.from("event_research_runs").update({ status: "completed", events_discovered: discovered.length, events_upserted: created + updated, summary: `Created ${created}; updated ${updated}.`, payload: { result: response.json, citations: response.citations }, finished_at: new Date().toISOString() }).eq("id", run.id);
    return { created, updated, citations: response.citations.length };
  } catch (error) {
    if (run) await service.from("event_research_runs").update({ status: "failed", error: errorMessage(error), finished_at: new Date().toISOString() }).eq("id", run.id);
    throw error;
  }
}

async function runEventResearchOperation(request: Request) {
  const { workspace } = await workspaceFor(request, "planning.manage");
  return researchEventsForOrganization(workspace.organization.id, "manual");
}

// Brand tokens mirrored from tailwind.config.js so the report reads like the
// Events page it is generated from.
const REPORT_THEME = {
  primary: "#970046",
  blush: "#FBF1F5",
  line: "#F7E3EB",
  surface: "#FAF8FF",
  onSurface: "#131B2E",
  secondary: "#575F69",
  danger: "#DC2626",
  dangerSurface: "#FEF2F2",
  warning: "#D97706",
  warningSurface: "#FFF7ED",
  success: "#0F766E",
  successSurface: "#ECFDF5",
};

const REPORT_MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const REPORT_WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

type PlanningRow = {
  name: string;
  category: string;
  categoryLabel: string;
  startDate: string;
  endDate: string;
  prepDeadline: string;
  priority: string;
  states: string;
  marketplaces: string;
  categories: string;
  themes: string;
  palette: string;
  description: string;
  confidence: number;
  verification: string;
  source: string;
  daysUntil: number;
  prepDaysLeft: number;
  prepStatus: string;
  dayLabel: string;
  monthKey: string;
  monthLabel: string;
};

function daysBetweenIso(fromIso: string, toIso: string) {
  const from = Date.parse(`${fromIso}T00:00:00Z`);
  const to = Date.parse(`${toIso}T00:00:00Z`);
  if (!Number.isFinite(from) || !Number.isFinite(to)) return 0;
  return Math.round((to - from) / 86400_000);
}

function listValue(value: unknown, fallback = "") {
  const entries = Array.isArray(value) ? value.map((entry) => String(entry).trim()).filter(Boolean) : [];
  return entries.length ? entries.join(", ") : fallback;
}

// One normalized shape drives the email table and the workbook, so both always
// describe the same calendar.
function planningRows(events: JsonRecord[], todayIso: string): PlanningRow[] {
  return events
    .map((event) => {
      const startDate = String(event.start_date || "");
      const endDate = String(event.end_date || startDate);
      const prepDeadline = String(event.preparation_deadline || shiftIsoDate(startDate || todayIso, -21));
      const research = (event.research_payload && typeof event.research_payload === "object" ? event.research_payload : {}) as JsonRecord;
      const daysUntil = daysBetweenIso(todayIso, startDate);
      const prepDaysLeft = daysBetweenIso(todayIso, prepDeadline);
      const parsed = new Date(Date.parse(`${startDate}T00:00:00Z`));
      const category = String(event.category || "seasonal");
      return {
        name: String(event.name || "Untitled event"),
        category,
        categoryLabel: category.replace(/_/g, " "),
        startDate,
        endDate,
        prepDeadline,
        priority: String(event.priority || "normal"),
        states: listValue(event.applicable_states, "Pan-India"),
        marketplaces: listValue(event.target_marketplaces, "All"),
        categories: listValue(event.recommended_categories),
        themes: listValue(event.visual_themes),
        palette: listValue(event.color_palette),
        description: String(event.description || ""),
        confidence: Math.round(Math.max(0, Math.min(1, Number(event.confidence || 0))) * 100),
        verification: String(research.verificationStatus || (Number(event.confidence || 0) >= 0.9 ? "verified" : "estimated")),
        source: String(event.source || ""),
        daysUntil,
        prepDaysLeft,
        prepStatus: prepDaysLeft < 0 ? "Overdue" : prepDaysLeft <= 14 ? "Due now" : "On track",
        dayLabel: Number.isFinite(parsed.getTime()) ? REPORT_WEEKDAYS[parsed.getUTCDay()] : "",
        monthKey: startDate.slice(0, 7),
        monthLabel: Number.isFinite(parsed.getTime()) ? `${REPORT_MONTHS[parsed.getUTCMonth()]} ${parsed.getUTCFullYear()}` : "Undated",
      };
    })
    .filter((row) => row.startDate)
    .sort((left, right) => left.startDate.localeCompare(right.startDate) || left.name.localeCompare(right.name));
}

function priorityPill(priority: string) {
  if (priority === "urgent") return `background:${REPORT_THEME.dangerSurface};color:${REPORT_THEME.danger}`;
  if (priority === "high") return `background:${REPORT_THEME.warningSurface};color:${REPORT_THEME.warning}`;
  return `background:#EAEDFF;color:${REPORT_THEME.secondary}`;
}

function prepPill(row: PlanningRow) {
  if (row.prepDaysLeft < 0) return `background:${REPORT_THEME.dangerSurface};color:${REPORT_THEME.danger}`;
  if (row.prepDaysLeft <= 14) return `background:${REPORT_THEME.warningSurface};color:${REPORT_THEME.warning}`;
  return `background:${REPORT_THEME.successSurface};color:${REPORT_THEME.success}`;
}

function statCard(label: string, value: string | number, tone = REPORT_THEME.primary) {
  return `<td style="padding:4px" width="25%"><div style="border:1px solid ${REPORT_THEME.line};border-radius:12px;background:#ffffff;padding:12px 14px"><div style="font:700 20px/1.1 Arial,Helvetica,sans-serif;color:${tone}">${escapeHtml(value)}</div><div style="font:600 10px/1.4 Arial,Helvetica,sans-serif;letter-spacing:.09em;text-transform:uppercase;color:${REPORT_THEME.secondary};padding-top:4px">${escapeHtml(label)}</div></div></td>`;
}

function eventRowHtml(row: PlanningRow) {
  const day = row.startDate.slice(8, 10);
  const month = REPORT_MONTHS[Number(row.startDate.slice(5, 7)) - 1]?.slice(0, 3) || "";
  const window = row.endDate && row.endDate !== row.startDate ? ` → ${escapeHtml(row.endDate)}` : "";
  const meta = [row.states, row.marketplaces ? `Marketplaces: ${row.marketplaces}` : "", row.themes ? `Themes: ${row.themes}` : ""].filter(Boolean).join(" · ");
  return `<tr>
    <td valign="top" style="padding:12px 10px;border-bottom:1px solid ${REPORT_THEME.line};width:74px">
      <div style="border-radius:10px;background:${REPORT_THEME.blush};text-align:center;padding:8px 4px">
        <div style="font:700 20px/1 Arial,Helvetica,sans-serif;color:${REPORT_THEME.primary}">${escapeHtml(day)}</div>
        <div style="font:700 9px/1.6 Arial,Helvetica,sans-serif;letter-spacing:.12em;text-transform:uppercase;color:${REPORT_THEME.secondary}">${escapeHtml(month)}</div>
      </div>
      <div style="font:600 9px/1.6 Arial,Helvetica,sans-serif;text-align:center;color:${REPORT_THEME.secondary};padding-top:4px">${escapeHtml(row.dayLabel.slice(0, 3))}</div>
    </td>
    <td valign="top" style="padding:12px 10px;border-bottom:1px solid ${REPORT_THEME.line}">
      <div style="font:700 15px/1.3 Arial,Helvetica,sans-serif;color:${REPORT_THEME.onSurface}">${escapeHtml(row.name)}${window ? `<span style="font:600 11px/1.3 Arial,Helvetica,sans-serif;color:${REPORT_THEME.secondary}">${window}</span>` : ""}</div>
      <div style="font:600 10px/1.6 Arial,Helvetica,sans-serif;letter-spacing:.08em;text-transform:uppercase;color:${REPORT_THEME.primary};padding-top:2px">${escapeHtml(row.categoryLabel)}</div>
      ${meta ? `<div style="font:400 11px/1.5 Arial,Helvetica,sans-serif;color:${REPORT_THEME.secondary};padding-top:4px">${escapeHtml(meta)}</div>` : ""}
    </td>
    <td valign="top" align="right" style="padding:12px 10px;border-bottom:1px solid ${REPORT_THEME.line};width:190px">
      <span style="display:inline-block;border-radius:999px;padding:3px 9px;font:700 9px/1.6 Arial,Helvetica,sans-serif;letter-spacing:.09em;text-transform:uppercase;${priorityPill(row.priority)}">${escapeHtml(row.priority)}</span>
      <div style="font:400 11px/1.6 Arial,Helvetica,sans-serif;color:${REPORT_THEME.secondary};padding-top:6px">Prep by <strong style="color:${REPORT_THEME.onSurface}">${escapeHtml(row.prepDeadline)}</strong></div>
      <span style="display:inline-block;border-radius:999px;padding:3px 9px;margin-top:4px;font:700 9px/1.6 Arial,Helvetica,sans-serif;letter-spacing:.09em;text-transform:uppercase;${prepPill(row)}">${escapeHtml(row.prepStatus)} · ${row.daysUntil <= 0 ? "live" : `${row.daysUntil}d out`}</span>
    </td>
  </tr>`;
}

function eventReportHtml(organizationName: string, events: JsonRecord[], heading: string, options: { todayIso?: string; note?: string; attachmentName?: string; rangeLabel?: string } = {}) {
  const todayIso = options.todayIso || new Date().toISOString().slice(0, 10);
  const rows = planningRows(events, todayIso);
  const months = [...new Set(rows.map((row) => row.monthKey))];
  const prepDue = rows.filter((row) => row.prepDaysLeft <= 14).length;
  const festivals = rows.filter((row) => row.category === "festival").length;
  const marketplaceCount = rows.filter((row) => row.category === "marketplace_sale").length;
  const sections = months.map((monthKey) => {
    const monthRows = rows.filter((row) => row.monthKey === monthKey);
    return `<tr><td style="padding:22px 10px 6px">
        <div style="font:700 11px/1.6 Arial,Helvetica,sans-serif;letter-spacing:.16em;text-transform:uppercase;color:${REPORT_THEME.primary}">${escapeHtml(monthRows[0].monthLabel)}</div>
        <div style="font:400 11px/1.6 Arial,Helvetica,sans-serif;color:${REPORT_THEME.secondary}">${monthRows.length} event${monthRows.length === 1 ? "" : "s"}</div>
      </td></tr>
      <tr><td><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;border:1px solid ${REPORT_THEME.line};border-radius:14px;background:#ffffff">${monthRows.map(eventRowHtml).join("")}</table></td></tr>`;
  }).join("");

  return `<div style="margin:0;padding:24px 12px;background:${REPORT_THEME.surface};font-family:Arial,Helvetica,sans-serif">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:760px;margin:0 auto;border-collapse:collapse">
    <tr><td style="border-radius:18px;background:${REPORT_THEME.primary};padding:26px 24px">
      <div style="font:700 10px/1.6 Arial,Helvetica,sans-serif;letter-spacing:.2em;text-transform:uppercase;color:#FFD5DD">${escapeHtml(organizationName)} · campaign intelligence</div>
      <div style="font:700 26px/1.2 Arial,Helvetica,sans-serif;color:#ffffff;padding-top:6px">${escapeHtml(heading)}</div>
      <div style="font:400 13px/1.6 Arial,Helvetica,sans-serif;color:#FFD5DD;padding-top:6px">${escapeHtml(options.rangeLabel || `Planning calendar generated on ${todayIso}`)}</div>
    </td></tr>
    ${options.note ? `<tr><td style="padding:14px 4px 0"><div style="border-left:3px solid ${REPORT_THEME.primary};background:#ffffff;border-radius:10px;padding:12px 14px;font:400 13px/1.6 Arial,Helvetica,sans-serif;color:${REPORT_THEME.onSurface};white-space:pre-wrap">${escapeHtml(options.note)}</div></td></tr>` : ""}
    <tr><td style="padding:14px 0 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse"><tr>
      ${statCard("Events in report", rows.length)}
      ${statCard("Prep due ≤ 14 days", prepDue, prepDue ? REPORT_THEME.warning : REPORT_THEME.success)}
      ${statCard("Festivals", festivals)}
      ${statCard("Marketplace sales", marketplaceCount)}
    </tr></table></td></tr>
    ${rows.length ? sections : `<tr><td style="padding:24px 10px"><div style="border:1px dashed ${REPORT_THEME.line};border-radius:14px;background:#ffffff;padding:28px;text-align:center;font:400 13px/1.6 Arial,Helvetica,sans-serif;color:${REPORT_THEME.secondary}">No events fall inside this window. Run event research in the Events module to refresh the roadmap.</div></td></tr>`}
    <tr><td style="padding:22px 10px 0">
      <div style="border-radius:14px;background:${REPORT_THEME.blush};padding:16px 18px;font:400 12px/1.7 Arial,Helvetica,sans-serif;color:${REPORT_THEME.secondary}">
        ${options.attachmentName ? `<strong style="color:${REPORT_THEME.onSurface}">${escapeHtml(options.attachmentName)}</strong> is attached with the full date-wise plan, prep deadlines, states, marketplaces and creative direction.<br>` : ""}
        Prepare product, references and catalog uploads before each prep deadline. Dates marked <em>estimated</em> are planning windows and should be re-checked before media spend is committed.
      </div>
    </td></tr>
    <tr><td style="padding:16px 10px 4px;font:400 11px/1.6 Arial,Helvetica,sans-serif;color:${REPORT_THEME.secondary};text-align:center">Generated by Youthnic AI Studio · Events roadmap</td></tr>
  </table>
</div>`;
}

// Date-wise planning workbook attached to every event report.
async function buildEventWorkbook(organizationName: string, events: JsonRecord[], todayIso: string) {
  const rows = planningRows(events, todayIso);
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Youthnic AI Studio";
  workbook.created = new Date();

  const calendar = workbook.addWorksheet("Planning calendar", { views: [{ state: "frozen", ySplit: 1 }] });
  calendar.columns = [
    { header: "#", key: "index", width: 5 },
    { header: "Event date", key: "startDate", width: 13 },
    { header: "Day", key: "dayLabel", width: 11 },
    { header: "Window ends", key: "endDate", width: 13 },
    { header: "Days until", key: "daysUntil", width: 11 },
    { header: "Event", key: "name", width: 34 },
    { header: "Type", key: "categoryLabel", width: 18 },
    { header: "Priority", key: "priority", width: 10 },
    { header: "Prep deadline", key: "prepDeadline", width: 14 },
    { header: "Prep days left", key: "prepDaysLeft", width: 14 },
    { header: "Prep status", key: "prepStatus", width: 12 },
    { header: "States / region", key: "states", width: 30 },
    { header: "Marketplaces", key: "marketplaces", width: 20 },
    { header: "Product focus", key: "categories", width: 28 },
    { header: "Visual themes", key: "themes", width: 30 },
    { header: "Colour palette", key: "palette", width: 26 },
    { header: "Confidence %", key: "confidence", width: 13 },
    { header: "Verification", key: "verification", width: 13 },
    { header: "Source", key: "source", width: 20 },
    { header: "Notes", key: "description", width: 60 },
  ];
  rows.forEach((row, index) => calendar.addRow({ ...row, index: index + 1 }));

  const months = [...new Set(rows.map((row) => row.monthKey))];
  const summary = workbook.addWorksheet("Month summary", { views: [{ state: "frozen", ySplit: 1 }] });
  summary.columns = [
    { header: "Month", key: "month", width: 20 },
    { header: "Events", key: "events", width: 10 },
    { header: "Festivals", key: "festivals", width: 11 },
    { header: "Marketplace sales", key: "marketplace", width: 18 },
    { header: "Urgent", key: "urgent", width: 9 },
    { header: "Prep due in window", key: "prepDue", width: 19 },
    { header: "First prep deadline", key: "firstPrep", width: 19 },
  ];
  for (const monthKey of months) {
    const monthRows = rows.filter((row) => row.monthKey === monthKey);
    summary.addRow({
      month: monthRows[0].monthLabel,
      events: monthRows.length,
      festivals: monthRows.filter((row) => row.category === "festival").length,
      marketplace: monthRows.filter((row) => row.category === "marketplace_sale").length,
      urgent: monthRows.filter((row) => row.priority === "urgent").length,
      prepDue: monthRows.filter((row) => row.prepDaysLeft <= 14).length,
      firstPrep: monthRows.map((row) => row.prepDeadline).sort()[0] || "",
    });
  }

  for (const sheet of [calendar, summary]) {
    const header = sheet.getRow(1);
    header.font = { bold: true, color: { argb: "FFFFFFFF" }, size: 11 };
    header.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF970046" } };
    header.alignment = { vertical: "middle", horizontal: "left" };
    header.height = 22;
    sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: sheet.columnCount } };
    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return;
      row.alignment = { vertical: "top", wrapText: true };
      if (rowNumber % 2 === 0) row.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFBF1F5" } };
    });
  }
  calendar.getColumn("priority").eachCell((cell, rowNumber) => {
    if (rowNumber === 1) return;
    const value = String(cell.value || "");
    cell.font = { bold: value === "urgent", color: { argb: value === "urgent" ? "FFDC2626" : value === "high" ? "FFD97706" : "FF575F69" } };
  });
  calendar.getColumn("prepStatus").eachCell((cell, rowNumber) => {
    if (rowNumber === 1) return;
    const value = String(cell.value || "");
    cell.font = { bold: value !== "On track", color: { argb: value === "Overdue" ? "FFDC2626" : value === "Due now" ? "FFD97706" : "FF0F766E" } };
  });

  const buffer = await workbook.xlsx.writeBuffer();
  const filename = `${slugify(organizationName) || "youthnic"}-event-plan-${todayIso}.xlsx`;
  return { filename, content: bytesToBase64(new Uint8Array(buffer as ArrayBuffer)) };
}

async function sendTrackedEventEmail(args: { orgId: string; eventId?: string; kind: "monthly_report" | "event_reminder" | "manual_digest"; key: string; recipients: string[]; subject: string; html: string; attachments?: Array<{ filename: string; content: string }>; payload?: JsonRecord }) {
  const { data: existing, error: existingError } = await service.from("event_email_deliveries").select("id,status,updated_at").eq("organization_id", args.orgId).eq("delivery_kind", args.kind).eq("delivery_key", args.key).maybeSingle();
  if (existingError) throw new Error(existingError.message);
  if (existing?.status === "sent") return { sent: false, skipped: true, providerMessageId: "" };
  if (existing?.status === "pending" && Date.now() - Date.parse(existing.updated_at) < 10 * 60_000) return { sent: false, skipped: true, providerMessageId: "" };
  const row = { organization_id: args.orgId, event_id: args.eventId || null, delivery_kind: args.kind, delivery_key: args.key, recipients: args.recipients, subject: args.subject, status: "pending", error_message: "", payload: args.payload || {}, updated_at: new Date().toISOString() };
  const { data: delivery, error } = existing
    ? await service.from("event_email_deliveries").update(row).eq("id", existing.id).select("id").single()
    : await service.from("event_email_deliveries").insert(row).select("id").single();
  if (error || !delivery) {
    if (error?.code === "23505") return { sent: false, skipped: true, providerMessageId: "" };
    throw new Error(error?.message || "Could not reserve the event email delivery.");
  }
  try {
    const providerMessageId = await sendEmail({ recipients: args.recipients, subject: args.subject, html: args.html, attachments: args.attachments });
    await service.from("event_email_deliveries").update({ status: "sent", provider_message_id: providerMessageId, sent_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq("id", delivery.id);
    return { sent: true, skipped: false, providerMessageId };
  } catch (error) {
    await service.from("event_email_deliveries").update({ status: "failed", error_message: errorMessage(error), updated_at: new Date().toISOString() }).eq("id", delivery.id);
    throw error;
  }
}

function catalogProductionReportHtml(organizationName: string, reportDate: string, rows: JsonRecord[]) {
  const itemRows = rows.map((row) => {
    const poses = Array.isArray(row.poses) ? row.poses as JsonRecord[] : [];
    const poseLinks = poses.map((pose) => {
      const url = String(pose.finalAssetUrl || pose.originalUrl || pose.previewUrl || "");
      const label = `Pose ${Number(pose.poseIndex || 0) || ""}`.trim();
      return /^https?:\/\//i.test(url)
        ? `<a href="${escapeHtml(url)}" style="color:#970046;text-decoration:none;font-weight:700">${escapeHtml(label)}</a>`
        : escapeHtml(label);
    }).join(" · ") || "No pose links recorded";
    const folderLink = /^https?:\/\//i.test(String(row.folderLink || ""))
      ? `<a href="${escapeHtml(row.folderLink)}" style="display:inline-block;margin-top:7px;color:#970046;text-decoration:none;font-weight:700">Open approved package →</a>`
      : "";
    const campaign = [row.campaign, row.marketplaces].filter(Boolean).join(" · ") || "Not specified";
    const priorityDeadline = `${String(row.priority || "normal").toUpperCase()}${row.deadlineAt ? ` · due ${new Date(String(row.deadlineAt)).toLocaleString("en-IN")}` : ""}`;
    return `<tr>
      <td style="padding:14px;border-bottom:1px solid #e7e2ee;vertical-align:top">
        <div style="font:700 13px/1.4 Arial,sans-serif;color:#211a24">${escapeHtml(row.skuCode || "SKU")} · ${escapeHtml(row.skuName)}</div>
        <div style="padding-top:4px;font:400 11px/1.5 Arial,sans-serif;color:#655d6b">${escapeHtml(row.batchName || "Standalone requirement")}</div>
        ${folderLink}
      </td>
      <td style="padding:14px;border-bottom:1px solid #e7e2ee;vertical-align:top;font:400 12px/1.6 Arial,sans-serif;color:#655d6b">${escapeHtml(campaign)}<br><strong>${escapeHtml(priorityDeadline)}</strong></td>
      <td style="padding:14px;border-bottom:1px solid #e7e2ee;vertical-align:top;font:400 12px/1.7 Arial,sans-serif;color:#655d6b">${poseLinks}</td>
      <td style="padding:14px;border-bottom:1px solid #e7e2ee;vertical-align:top;font:400 12px/1.6 Arial,sans-serif;color:#655d6b">${escapeHtml(row.approvedAt)}<br>${escapeHtml(row.remarks || "No important remarks")}</td>
    </tr>`;
  }).join("");
  return `<div style="margin:0;padding:24px 12px;background:#faf8ff;font-family:Arial,Helvetica,sans-serif">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:960px;margin:0 auto;border-collapse:collapse">
      <tr><td style="border-radius:18px;background:#4f2457;padding:26px">
        <div style="font:700 11px/1.5 Arial,sans-serif;letter-spacing:.14em;text-transform:uppercase;color:#f0c9f2">Catalog approval handoff</div>
        <div style="font:700 24px/1.3 Arial,sans-serif;color:#ffffff;padding-top:5px">Approved pose packages</div>
        <div style="font:400 13px/1.6 Arial,sans-serif;color:#eadfea;padding-top:6px">${escapeHtml(organizationName)} · business date ${escapeHtml(reportDate)} · ${rows.length} SKU${rows.length === 1 ? "" : "s"}</div>
      </td></tr>
      <tr><td style="padding:14px 8px 0;font:400 12px/1.6 Arial,sans-serif;color:#655d6b">These SKU sets passed final human review and are ready for marketplace listing. Late, weekend, and holiday approvals are included in the next configured business-day digest.</td></tr>
      <tr><td style="padding-top:16px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;border:1px solid #e7e2ee;border-radius:14px;background:#ffffff;overflow:hidden">
        <thead><tr style="background:#f0eaf2">
          <th align="left" style="padding:12px;font:700 10px/1.4 Arial,sans-serif;letter-spacing:.08em;text-transform:uppercase;color:#655d6b">Requirement / SKU</th>
          <th align="left" style="padding:12px;font:700 10px/1.4 Arial,sans-serif;letter-spacing:.08em;text-transform:uppercase;color:#655d6b">Campaign / deadline</th>
          <th align="left" style="padding:12px;font:700 10px/1.4 Arial,sans-serif;letter-spacing:.08em;text-transform:uppercase;color:#655d6b">Approved assets</th>
          <th align="left" style="padding:12px;font:700 10px/1.4 Arial,sans-serif;letter-spacing:.08em;text-transform:uppercase;color:#655d6b">Approval / remarks</th>
        </tr></thead><tbody>${itemRows}</tbody>
      </table></td></tr>
    </table>
  </div>`;
}

async function catalogMemberHandoffEmails(orgId: string, requestedMemberIds: string[]) {
  const memberIds = [...new Set(requestedMemberIds.filter(Boolean))];
  if (!memberIds.length) return [];
  const [membersResult, preferencesResult] = await Promise.all([
    service.from("organization_members")
      .select("id,email,notification_preferences").eq("organization_id", orgId).eq("status", "active").in("id", memberIds),
    service.from("organization_member_notification_preferences")
      .select("member_id,catalog_handoff_email").eq("organization_id", orgId).in("member_id", memberIds),
  ]);
  if (membersResult.error || preferencesResult.error) throw new Error(membersResult.error?.message || preferencesResult.error?.message || "Could not resolve team notification preferences.");
  const preferenceByMember = new Map((preferencesResult.data || []).map((preference) => [String(preference.member_id), preference.catalog_handoff_email !== false]));
  return cleanEmails((membersResult.data || [])
    .filter((member) => preferenceByMember.has(String(member.id))
      ? preferenceByMember.get(String(member.id))
      : (member.notification_preferences as JsonRecord | null)?.catalog_handoff_email !== false)
    .map((member) => member.email));
}

async function catalogRoleRecipients(orgId: string, roleSlug: string) {
  const { data: roles, error: rolesError } = await service.from("roles").select("id").eq("organization_id", orgId).eq("slug", roleSlug);
  if (rolesError) throw new Error(rolesError.message);
  const roleIds = (roles || []).map((role) => role.id);
  if (!roleIds.length) return [];
  const { data: memberRoles, error: memberRolesError } = await service.from("member_roles").select("member_id").in("role_id", roleIds);
  if (memberRolesError) throw new Error(memberRolesError.message);
  const memberIds = [...new Set((memberRoles || []).map((row) => String(row.member_id)).filter(Boolean))];
  return catalogMemberHandoffEmails(orgId, memberIds);
}

async function catalogTeamRecipients(orgId: string, teamId: string) {
  if (!teamId) return [];
  const { data: team, error: teamError } = await service.from("organization_teams")
    .select("id").eq("organization_id", orgId).eq("id", teamId).eq("active", true).maybeSingle();
  if (teamError) throw new Error(teamError.message);
  if (!team) return [];
  const { data: memberships, error: membershipsError } = await service.from("organization_team_memberships")
    .select("member_id").eq("organization_id", orgId).eq("team_id", teamId).eq("active", true);
  if (membershipsError) throw new Error(membershipsError.message);
  const memberIds = [...new Set((memberships || []).map((row) => String(row.member_id)).filter(Boolean))];
  return catalogMemberHandoffEmails(orgId, memberIds);
}

async function catalogHandoffSettings(orgId: string) {
  const { data: existing, error } = await service.from("catalog_handoff_settings").select("*").eq("organization_id", orgId).maybeSingle();
  if (error) throw new Error(error.message);
  if (existing) return existing as JsonRecord;
  const legacy = await automationSettings(orgId);
  const { data: listingTeam, error: listingTeamError } = await service.from("organization_teams")
    .select("id").eq("organization_id", orgId).eq("slug", "marketplace-listing").eq("active", true).maybeSingle();
  if (listingTeamError) throw new Error(listingTeamError.message);
  const { data, error: createError } = await service.from("catalog_handoff_settings").insert({
    organization_id: orgId,
    timezone: String(legacy.timezone || "Asia/Kolkata"),
    recipient_role_slug: "listing-team",
    recipient_team_id: listingTeam?.id || null,
    custom_recipients: cleanEmails(legacy.report_recipients),
  }).select("*").single();
  if (createError || !data) throw new Error(createError?.message || "Could not initialize catalog handoff settings.");
  return data as JsonRecord;
}

async function catalogDigestRows(orgId: string, settings: JsonRecord, handoffIds?: string[]) {
  let handoffsQuery = service.from("catalog_listing_handoffs").select("*").eq("organization_id", orgId);
  if (handoffIds?.length) handoffsQuery = handoffsQuery.in("id", handoffIds);
  else handoffsQuery = handoffsQuery.eq("status", "ready");
  const { data: handoffs, error: handoffError } = await handoffsQuery.order("approved_at").limit(500);
  if (handoffError) throw new Error(handoffError.message);
  const timezone = String(settings.timezone || "Asia/Kolkata");
  const todayIso = localDateParts(timezone).iso;
  const eligible = (handoffs || []).filter((handoff) => handoffIds?.length || localDateParts(timezone, new Date(handoff.approved_at)).iso < todayIso);
  if (!eligible.length) return [];

  const eligibleIds = eligible.map((handoff) => String(handoff.id));
  const workItemIds = [...new Set(eligible.map((handoff) => String(handoff.work_item_id)))];
  const [deliveryItemsResult, workItemsResult, handoffAssetsResult] = await Promise.all([
    service.from("catalog_report_delivery_items").select("handoff_id,delivery_id,sent_at").eq("organization_id", orgId).in("handoff_id", eligibleIds),
    service.from("catalog_work_items").select("*").eq("organization_id", orgId).in("id", workItemIds),
    service.from("catalog_listing_handoff_assets").select("handoff_id,asset_version_id,pose_index").eq("organization_id", orgId).in("handoff_id", eligibleIds).order("pose_index"),
  ]);
  for (const result of [deliveryItemsResult, workItemsResult, handoffAssetsResult]) if (result.error) throw new Error(result.error.message);
  const includedHandoffs = new Set((deliveryItemsResult.data || []).map((item) => String(item.handoff_id)));
  const filtered = handoffIds?.length ? eligible : eligible.filter((handoff) => !includedHandoffs.has(String(handoff.id)));
  if (!filtered.length) return [];

  const assetVersionIds = [...new Set((handoffAssetsResult.data || []).map((asset) => String(asset.asset_version_id)))];
  const { data: versions, error: versionsError } = assetVersionIds.length
    ? await service.from("catalog_pose_asset_versions").select("*").eq("organization_id", orgId).in("id", assetVersionIds)
    : { data: [], error: null };
  if (versionsError) throw new Error(versionsError.message);
  const resolvedVersions = await Promise.all((versions || []).map(async (version) => {
    const signedUrl = await signCatalogObject(orgId, String(version.storage_path || ""), version.storage_backend, String(version.original_url || version.preview_url || ""));
    return {
      ...version,
      preview_url: signedUrl || version.preview_url,
      original_url: signedUrl || version.original_url,
      final_asset_url: version.final_asset_url ? signedUrl || version.final_asset_url : version.final_asset_url,
    };
  }));
  const batchIds = [...new Set((workItemsResult.data || []).map((item) => String(item.planning_batch_id || "")).filter(Boolean))];
  const { data: batches, error: batchesError } = batchIds.length
    ? await service.from("planning_batches").select("id,name,campaign_season").eq("organization_id", orgId).in("id", batchIds)
    : { data: [], error: null };
  if (batchesError) throw new Error(batchesError.message);
  const appUrl = (Deno.env.get("APP_URL") || Deno.env.get("SITE_URL") || "").replace(/\/$/, "");

  return filtered.map((handoff) => {
    const item = (workItemsResult.data || []).find((candidate) => candidate.id === handoff.work_item_id) || {};
    const batch = ((batches || []).find((candidate) => candidate.id === item.planning_batch_id) || {}) as JsonRecord;
    const links = (handoffAssetsResult.data || [])
      .filter((asset) => asset.handoff_id === handoff.id)
      .map((asset) => {
        const version = resolvedVersions.find((candidate) => candidate.id === asset.asset_version_id) || {};
        return {
          poseIndex: asset.pose_index,
          versionNumber: version.version_number,
          previewUrl: version.preview_url,
          originalUrl: version.original_url,
          finalAssetUrl: version.final_asset_url,
        };
      })
      .sort((left, right) => Number(left.poseIndex) - Number(right.poseIndex));
    return {
      handoffId: handoff.id,
      workItemId: item.id,
      batchName: batch.name || item.campaign_season || "Standalone requirement",
      skuCode: item.request_code,
      skuName: item.sku_name,
      campaign: item.campaign_season || batch.campaign_season || "",
      marketplaces: Array.isArray(item.marketplaces) ? item.marketplaces.join(", ") : item.portal || item.marketplace_brand || "",
      folderKey: handoff.folder_key,
      folderLink: appUrl ? `${appUrl}/planning?tab=production&workItem=${item.id}` : "",
      poses: links,
      approvedAt: new Date(handoff.approved_at).toLocaleString("en-IN", { timeZone: timezone }),
      approvedAtIso: handoff.approved_at,
      priority: item.priority,
      deadlineAt: item.deadline_at,
      remarks: item.remarks || item.special_instructions || handoff.remarks || "",
    };
  }).filter((row) => isCompleteCatalogHandoffPackage(row.poses));
}

function catalogRecipients(settings: JsonRecord, listingRecipients: string[]) {
  const custom = cleanEmails(settings.custom_recipients);
  const mode = String(settings.recipient_mode || "listing_team");
  return selectCatalogRecipients(mode, listingRecipients, custom);
}

async function sendTrackedCatalogReport(args: {
  orgId: string;
  reportDate: string;
  recipients: string[];
  subject: string;
  html: string;
  payload: JsonRecord;
  rows: JsonRecord[];
  triggerType: "scheduled" | "manual" | "retry" | "resend";
  actorMemberId?: string;
  forceResend?: boolean;
  existingDeliveryId?: string;
}) {
  const deliveryKey = `daily:${args.reportDate}`;
  let existingQuery = service.from("catalog_report_deliveries").select("*").eq("organization_id", args.orgId);
  existingQuery = args.existingDeliveryId
    ? existingQuery.eq("id", args.existingDeliveryId)
    : existingQuery.eq("delivery_key", deliveryKey);
  const { data: existing, error: existingError } = await existingQuery.maybeSingle();
  if (existingError) throw new Error(existingError.message);
  if (existing?.status === "sent" && !args.forceResend) return { sent: false, skipped: true, deliveryId: existing.id };
  if (existing?.status === "pending" && Date.now() - Date.parse(existing.updated_at) < 10 * 60_000) return { sent: false, skipped: true, deliveryId: existing.id };
  const attemptNumber = Number(existing?.attempt_count || 0) + 1;
  const now = new Date().toISOString();
  const row = {
    organization_id: args.orgId,
    report_date: args.reportDate,
    delivery_key: existing?.delivery_key || deliveryKey,
    delivery_kind: args.triggerType === "scheduled" ? "daily" : "manual",
    recipients: args.recipients,
    subject: args.subject,
    status: "pending",
    error_message: "",
    payload: args.payload,
    attempt_count: attemptNumber,
    last_attempt_at: now,
    next_retry_at: null,
    created_by_member_id: args.actorMemberId || null,
    updated_at: now,
  };
  const { data: delivery, error } = existing
    ? await service.from("catalog_report_deliveries").update(row).eq("id", existing.id).select("id").single()
    : await service.from("catalog_report_deliveries").insert(row).select("id").single();
  if (error || !delivery) {
    if (error?.code === "23505") return { sent: false, skipped: true, deliveryId: existing?.id };
    throw new Error(error?.message || "Could not reserve the catalog report delivery.");
  }

  const deliveryItems = args.rows.map((digestRow) => ({
    organization_id: args.orgId,
    delivery_id: delivery.id,
    handoff_id: digestRow.handoffId,
    work_item_id: digestRow.workItemId,
  }));
  if (deliveryItems.length && !args.forceResend) {
    const { error: itemsError } = await service.from("catalog_report_delivery_items")
      .upsert(deliveryItems, { onConflict: "handoff_id", ignoreDuplicates: true });
    if (itemsError) {
      await service.from("catalog_report_deliveries").update({ status: "failed", error_message: itemsError.message, updated_at: new Date().toISOString() }).eq("id", delivery.id);
      throw new Error(`Could not reserve idempotent handoff items: ${itemsError.message}`);
    }
  }
  if (!args.forceResend || args.triggerType === "retry") {
    const handoffIds = args.rows.map((digestRow) => String(digestRow.handoffId));
    const workItemIds = args.rows.map((digestRow) => String(digestRow.workItemId));
    const [reservedItemsResult, handoffsResult, workItemsResult] = await Promise.all([
      service.from("catalog_report_delivery_items").select("handoff_id")
        .eq("organization_id", args.orgId).eq("delivery_id", delivery.id).in("handoff_id", handoffIds),
      service.from("catalog_listing_handoffs").select("id,status")
        .eq("organization_id", args.orgId).in("id", handoffIds),
      service.from("catalog_work_items").select("id,qc_status,final_approved_at,listing_sent_at")
        .eq("organization_id", args.orgId).in("id", workItemIds),
    ]);
    assertSupabaseResults([reservedItemsResult, handoffsResult, workItemsResult], "Could not validate the catalog handoff reservation");
    const reservedIds = new Set((reservedItemsResult.data || []).map((item) => String(item.handoff_id)));
    const readyIds = new Set((handoffsResult.data || []).filter((handoff) => handoff.status === "ready").map((handoff) => String(handoff.id)));
    const approvedIds = new Set((workItemsResult.data || [])
      .filter((item) => item.qc_status === "passed" && item.final_approved_at && !item.listing_sent_at)
      .map((item) => String(item.id)));
    const reservationIsCurrent = args.rows.every((digestRow) => reservedIds.has(String(digestRow.handoffId))
      && readyIds.has(String(digestRow.handoffId)) && approvedIds.has(String(digestRow.workItemId)));
    if (!reservationIsCurrent) {
      const skippedAt = new Date().toISOString();
      const skippedResults = await Promise.all([
        service.from("catalog_report_delivery_items").delete().eq("organization_id", args.orgId).eq("delivery_id", delivery.id),
        service.from("catalog_report_deliveries").update({
          status: "skipped", error_message: "Approval state changed before delivery; no email was sent.", updated_at: skippedAt,
        }).eq("organization_id", args.orgId).eq("id", delivery.id),
        service.from("catalog_report_delivery_attempts").insert({
          organization_id: args.orgId, delivery_id: delivery.id, attempt_number: attemptNumber,
          trigger_type: args.triggerType, status: "skipped", recipients: args.recipients,
          actor_member_id: args.actorMemberId || null, completed_at: skippedAt,
          error_message: "Approval state changed before delivery; no email was sent.",
          metadata: { itemCount: args.rows.length, reason: "approval_state_changed" },
        }),
      ]);
      assertSupabaseResults(skippedResults, "Could not record the skipped catalog handoff");
      return { sent: false, skipped: true, deliveryId: delivery.id, reason: "approval_state_changed" };
    }
  }
  const { data: attempt, error: attemptError } = await service.from("catalog_report_delivery_attempts").insert({
    organization_id: args.orgId,
    delivery_id: delivery.id,
    attempt_number: attemptNumber,
    trigger_type: args.triggerType,
    status: "pending",
    recipients: args.recipients,
    actor_member_id: args.actorMemberId || null,
    metadata: { itemCount: args.rows.length },
  }).select("id").single();
  if (attemptError || !attempt) throw new Error(attemptError?.message || "Could not record the delivery attempt.");
  let providerMessageId = "";
  try {
    const providerIdempotencyKey = args.triggerType === "resend"
      ? `catalog-handoff-${delivery.id}-resend-${attemptNumber}`
      : `catalog-handoff-${delivery.id}`;
    providerMessageId = await sendEmail({
      recipients: args.recipients,
      subject: args.subject,
      html: args.html,
      idempotencyKey: providerIdempotencyKey,
    });
  } catch (sendError) {
    const failedAt = new Date().toISOString();
    const nextRetryAt = new Date(Date.now() + Math.min(60, 15 * attemptNumber) * 60_000).toISOString();
    const trackingResults = await Promise.all([
      service.from("catalog_report_deliveries").update({
        status: "failed", error_message: errorMessage(sendError), next_retry_at: nextRetryAt, updated_at: failedAt,
      }).eq("id", delivery.id),
      service.from("catalog_report_delivery_attempts").update({
        status: "failed", error_message: errorMessage(sendError), completed_at: failedAt,
      }).eq("id", attempt.id),
    ]);
    assertSupabaseResults(trackingResults, "Could not record the failed catalog email attempt");
    throw sendError;
  }
  const sentAt = new Date().toISOString();
  const completionResults = await Promise.all([
    service.from("catalog_report_deliveries").update({
      status: "sent", provider_message_id: providerMessageId, sent_at: sentAt, error_message: "", updated_at: sentAt,
    }).eq("id", delivery.id),
    service.from("catalog_report_delivery_attempts").update({
      status: "sent", provider_message_id: providerMessageId, completed_at: sentAt,
    }).eq("id", attempt.id),
    service.from("catalog_report_delivery_items").update({ sent_at: sentAt }).eq("delivery_id", delivery.id),
    service.from("catalog_listing_handoffs").update({ status: "sent", sent_at: sentAt, updated_at: sentAt })
      .eq("organization_id", args.orgId).in("id", args.rows.map((digestRow) => String(digestRow.handoffId))),
    service.from("catalog_work_items").update({ listing_sent_at: sentAt, listing_status: "pending" })
      .eq("organization_id", args.orgId).in("id", args.rows.map((digestRow) => String(digestRow.workItemId))),
    service.from("catalog_work_item_events").insert(args.rows.map((digestRow) => ({
      organization_id: args.orgId,
      work_item_id: digestRow.workItemId,
      event_type: "sent_to_listing_team",
      actor_member_id: args.actorMemberId || null,
      source: args.triggerType === "scheduled" ? "automation" : "user",
      stage_code: "sent_to_listing_team",
      message: `Included in Listing Team handoff ${args.reportDate}`,
      metadata: { deliveryId: delivery.id, attemptNumber },
    }))),
  ]);
  assertSupabaseResults(completionResults, "Catalog email was accepted but delivery tracking could not be finalized");
  return { sent: true, skipped: false, deliveryId: delivery.id, providerMessageId };
}

async function catalogDigestContext(orgId: string, organizationName: string, options: { handoffIds?: string[] } = {}) {
  const settings = await catalogHandoffSettings(orgId);
  const timezone = String(settings.timezone || "Asia/Kolkata");
  const today = localDateTimeParts(timezone);
  const weekdays = Array.isArray(settings.business_weekdays) ? settings.business_weekdays.map(Number) : [1, 2, 3, 4, 5];
  const holidays = Array.isArray(settings.holiday_dates) ? settings.holiday_dates.map(String) : [];
  const reportDate = previousBusinessDate(today.iso, weekdays, holidays);
  const recipientRoleSlug = String(settings.recipient_role_slug || "listing-team");
  const recipientTeamId = String(settings.recipient_team_id || "");
  const groupRecipients = recipientTeamId
    ? await catalogTeamRecipients(orgId, recipientTeamId)
    : await catalogRoleRecipients(orgId, recipientRoleSlug);
  const recipients = catalogRecipients(settings, groupRecipients);
  const rows = await catalogDigestRows(orgId, settings, options.handoffIds);
  const subject = `${organizationName} · ${rows.length} approved catalog package${rows.length === 1 ? "" : "s"} · ${reportDate}`;
  return { settings, timezone, today, weekdays, holidays, reportDate, recipientTeamId, recipientRoleSlug, groupRecipients, recipients, rows, subject };
}

async function runCatalogProductionAutomationOperation(request: Request) {
  assertInternal(request);
  const { data: organizations, error } = await service.from("organizations").select("id,name");
  if (error) throw new Error(error.message);
  const results: JsonRecord[] = [];
  for (const organization of organizations || []) {
    const orgId = String(organization.id);
    try {
      const { data: failedDelivery, error: failedDeliveryError } = await service.from("catalog_report_deliveries")
        .select("id,report_date,next_retry_at,subject")
        .eq("organization_id", orgId)
        .eq("status", "failed")
        .lte("next_retry_at", new Date().toISOString())
        .order("next_retry_at")
        .limit(1)
        .maybeSingle();
      if (failedDeliveryError) throw new Error(failedDeliveryError.message);
      if (failedDelivery) {
        const { data: failedItems, error: failedItemsError } = await service.from("catalog_report_delivery_items")
          .select("handoff_id").eq("organization_id", orgId).eq("delivery_id", failedDelivery.id);
        if (failedItemsError) throw new Error(failedItemsError.message);
        const retryHandoffIds = (failedItems || []).map((item) => String(item.handoff_id));
        if (retryHandoffIds.length) {
          const retryContext = await catalogDigestContext(orgId, String(organization.name || "Youthnic"), { handoffIds: retryHandoffIds });
          if (!retryContext.recipients.length) throw new Error("No active member in the configured recipient team or custom handoff recipient is available.");
          if (!retryContext.rows.length) {
            await service.from("catalog_report_deliveries").update({
              status: "failed",
              error_message: "Retry paused because the previously selected handoff no longer has a complete pose package.",
              next_retry_at: new Date(Date.now() + 24 * 60 * 60_000).toISOString(),
              updated_at: new Date().toISOString(),
            }).eq("id", failedDelivery.id).eq("organization_id", orgId);
            results.push({ orgId, reportDate: String(failedDelivery.report_date), sent: false, retry: true, reason: "incomplete_pose_package" });
            continue;
          }
          const retryReportDate = String(failedDelivery.report_date);
          const retrySubject = `${organization.name} · ${retryContext.rows.length} approved catalog package${retryContext.rows.length === 1 ? "" : "s"} · ${retryReportDate}`;
          const retry = await sendTrackedCatalogReport({
            orgId,
            reportDate: retryReportDate,
            recipients: retryContext.recipients,
            subject: retrySubject,
            html: catalogProductionReportHtml(String(organization.name || "Youthnic"), retryReportDate, retryContext.rows),
            payload: { itemCount: retryContext.rows.length, workItemIds: retryContext.rows.map((row) => row.workItemId), handoffIds: retryHandoffIds, timezone: retryContext.timezone, recipientTeamId: retryContext.recipientTeamId, recipientRoleSlug: retryContext.recipientRoleSlug, retry: true },
            rows: retryContext.rows,
            triggerType: "retry",
            forceResend: true,
            existingDeliveryId: String(failedDelivery.id),
          });
          results.push({ orgId, reportDate: retryReportDate, sent: retry.sent, retry: true, itemCount: retryContext.rows.length });
          continue;
        }
      }
      const context = await catalogDigestContext(orgId, String(organization.name || "Youthnic"));
      if (context.settings.enabled === false) {
        results.push({ orgId, sent: false, reason: "disabled" });
        continue;
      }
      const isBusinessDay = context.weekdays.includes(isoWeekday(context.today.iso)) && !context.holidays.includes(context.today.iso);
      const sendTime = String(context.settings.send_local_time || "10:00").slice(0, 5);
      if (!isBusinessDay || context.today.time < sendTime) {
        results.push({ orgId, sent: false, reason: !isBusinessDay ? "non_business_day" : "before_send_time", localTime: context.today.time, sendTime });
        continue;
      }
      if (!context.rows.length) {
        results.push({ orgId, reportDate: context.reportDate, sent: false, reason: "no_final_approvals" });
        continue;
      }
      if (!context.recipients.length) throw new Error("No active member in the configured recipient team or custom handoff recipient is available.");
      const delivery = await sendTrackedCatalogReport({
        orgId,
        reportDate: context.reportDate,
        recipients: context.recipients,
        subject: context.subject,
        html: catalogProductionReportHtml(String(organization.name || "Youthnic"), context.reportDate, context.rows),
        payload: {
          itemCount: context.rows.length,
          workItemIds: context.rows.map((row) => row.workItemId),
          handoffIds: context.rows.map((row) => row.handoffId),
          timezone: context.timezone,
          recipientTeamId: context.recipientTeamId,
          recipientRoleSlug: context.recipientRoleSlug,
          teamRecipients: context.groupRecipients.length,
        },
        rows: context.rows,
        triggerType: "scheduled",
      });
      results.push({ orgId, reportDate: context.reportDate, sent: delivery.sent, skipped: delivery.skipped, itemCount: context.rows.length, recipients: context.recipients.length });
    } catch (automationError) {
      results.push({ orgId, error: errorMessage(automationError) });
    }
  }
  return { processed: results.length, results };
}

async function catalogHandoffAdminOperation(request: Request) {
  const { workspace } = await workspaceFor(request, "catalog.handoff.manage");
  const context = await catalogDigestContext(workspace.organization.id, workspace.organization.name);
  const { data: deliveries, error } = await service.from("catalog_report_deliveries")
    .select("*").eq("organization_id", workspace.organization.id).order("created_at", { ascending: false }).limit(50);
  if (error) throw new Error(error.message);
  const deliveryIds = (deliveries || []).map((delivery) => String(delivery.id));
  const [attemptsResult, itemsResult, teamsResult, teamMembershipsResult] = await Promise.all([
    deliveryIds.length
      ? service.from("catalog_report_delivery_attempts").select("*").eq("organization_id", workspace.organization.id).in("delivery_id", deliveryIds).order("attempt_number", { ascending: false })
      : Promise.resolve({ data: [], error: null }),
    deliveryIds.length
      ? service.from("catalog_report_delivery_items").select("*").eq("organization_id", workspace.organization.id).in("delivery_id", deliveryIds)
      : Promise.resolve({ data: [], error: null }),
    service.from("organization_teams").select("id,slug,name,description,team_type,active")
      .eq("organization_id", workspace.organization.id).eq("active", true).order("name"),
    service.from("organization_team_memberships").select("team_id")
      .eq("organization_id", workspace.organization.id).eq("active", true),
  ]);
  if (attemptsResult.error || itemsResult.error || teamsResult.error || teamMembershipsResult.error) throw new Error(attemptsResult.error?.message || itemsResult.error?.message || teamsResult.error?.message || teamMembershipsResult.error?.message || "Could not load delivery history.");
  return {
    settings: context.settings,
    recipientTeams: (teamsResult.data || []).map((team) => ({
      ...team,
      memberCount: (teamMembershipsResult.data || []).filter((membership) => membership.team_id === team.id).length,
    })),
    preview: { reportDate: context.reportDate, recipients: context.recipients, rows: context.rows, subject: context.subject },
    deliveries: (deliveries || []).map((delivery) => ({
      ...delivery,
      attempts: (attemptsResult.data || []).filter((attempt) => attempt.delivery_id === delivery.id),
      itemCount: (itemsResult.data || []).filter((item) => item.delivery_id === delivery.id).length,
    })),
  };
}

async function updateCatalogHandoffSettingsOperation(request: Request, args: JsonRecord) {
  const { workspace } = await workspaceFor(request, "catalog.handoff.manage");
  const timezone = String(args.timezone || "Asia/Kolkata").trim();
  try { new Intl.DateTimeFormat("en", { timeZone: timezone }).format(); } catch { throw new Error("Choose a valid IANA timezone."); }
  const sendLocalTime = String(args.sendLocalTime || "10:00").trim();
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(sendLocalTime)) throw new Error("Send time must use HH:mm format.");
  const businessWeekdays = [...new Set((Array.isArray(args.businessWeekdays) ? args.businessWeekdays : []).map(Number).filter((day) => day >= 1 && day <= 7))].sort();
  if (!businessWeekdays.length) throw new Error("Select at least one business weekday.");
  const holidayDates = [...new Set((Array.isArray(args.holidayDates) ? args.holidayDates : []).map(String).filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(date)))].sort();
  const recipientMode = ["listing_team", "custom", "listing_team_and_custom"].includes(String(args.recipientMode)) ? String(args.recipientMode) : "listing_team";
  const customRecipients = cleanEmails(args.customRecipients);
  if (recipientMode === "custom" && !customRecipients.length) throw new Error("Add at least one custom recipient.");
  const recipientRoleSlug = String(args.recipientRoleSlug || "listing-team").trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{0,79}$/.test(recipientRoleSlug)) throw new Error("The legacy recipient fallback is invalid.");
  let recipientTeamId = String(args.recipientTeamId || "").trim();
  if (!recipientTeamId && recipientMode !== "custom") {
    const { data: defaultTeam, error: defaultTeamError } = await service.from("organization_teams").select("id")
      .eq("organization_id", workspace.organization.id).eq("slug", "marketplace-listing").eq("active", true).maybeSingle();
    if (defaultTeamError) throw new Error(defaultTeamError.message);
    recipientTeamId = String(defaultTeam?.id || "");
  }
  if (recipientTeamId) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(recipientTeamId)) throw new Error("Choose a valid recipient team.");
    const { data: recipientTeam, error: recipientTeamError } = await service.from("organization_teams").select("id")
      .eq("organization_id", workspace.organization.id).eq("id", recipientTeamId).eq("active", true).maybeSingle();
    if (recipientTeamError) throw new Error(recipientTeamError.message);
    if (!recipientTeam) throw new Error("The selected recipient team is not active in this workspace.");
  }
  if (recipientMode !== "custom" && !recipientTeamId) throw new Error("Choose an active recipient team.");
  const row = {
    organization_id: workspace.organization.id,
    enabled: args.enabled !== false,
    timezone,
    send_local_time: sendLocalTime,
    recipient_mode: recipientMode,
    recipient_role_slug: recipientRoleSlug,
    recipient_team_id: recipientTeamId || null,
    custom_recipients: customRecipients,
    business_weekdays: businessWeekdays,
    holiday_dates: holidayDates,
    late_approval_policy: "next_business_digest",
    updated_by_member_id: workspace.member.id,
    updated_at: new Date().toISOString(),
  };
  const { data, error } = await service.from("catalog_handoff_settings").upsert(row, { onConflict: "organization_id" }).select("*").single();
  if (error || !data) throw new Error(error?.message || "Could not update handoff settings.");
  await service.from("audit_logs").insert({
    organization_id: workspace.organization.id, actor_member_id: workspace.member.id, actor_email: workspace.user.email,
    action: "catalog.handoff_settings.updated", resource_type: "catalog_handoff_settings", resource_id: data.id,
    metadata: { timezone, sendLocalTime, recipientMode, recipientTeamId: recipientTeamId || null, recipientRoleSlug, recipientCount: customRecipients.length, businessWeekdays, holidayDates },
  });
  return data;
}

async function sendCatalogHandoffDigestOperation(request: Request, args: JsonRecord) {
  const { workspace } = await workspaceFor(request, "catalog.handoff.manage");
  const resendDeliveryId = String(args.deliveryId || "").trim();
  let handoffIds: string[] | undefined;
  let forceResend = false;
  let resendReportDate = "";
  if (resendDeliveryId) {
    const { data: delivery, error } = await service.from("catalog_report_deliveries").select("id,report_date")
      .eq("organization_id", workspace.organization.id).eq("id", resendDeliveryId).maybeSingle();
    if (error) throw new Error(error.message);
    if (!delivery) throw new Error("Delivery record not found.");
    resendReportDate = String(delivery.report_date);
    const { data: deliveryItems, error: itemsError } = await service.from("catalog_report_delivery_items").select("handoff_id")
      .eq("organization_id", workspace.organization.id).eq("delivery_id", delivery.id);
    if (itemsError) throw new Error(itemsError.message);
    handoffIds = (deliveryItems || []).map((item) => String(item.handoff_id));
    if (!handoffIds.length) {
      const { data: deliveryPayload } = await service.from("catalog_report_deliveries").select("payload")
        .eq("organization_id", workspace.organization.id).eq("id", delivery.id).maybeSingle();
      handoffIds = Array.isArray(deliveryPayload?.payload?.handoffIds)
        ? deliveryPayload.payload.handoffIds.map(String)
        : [];
    }
    if (!handoffIds?.length) throw new Error("This delivery has no SKU handoff items to resend.");
    forceResend = true;
  }
  const context = await catalogDigestContext(workspace.organization.id, workspace.organization.name, { handoffIds });
  if (!context.rows.length) throw new Error("No approved, undelivered pose packages are ready.");
  if (!context.recipients.length) throw new Error("No active member in the configured recipient team or custom handoff recipient is available.");
  const effectiveReportDate = resendReportDate || context.reportDate;
  const effectiveSubject = `${workspace.organization.name} · ${context.rows.length} approved catalog package${context.rows.length === 1 ? "" : "s"} · ${effectiveReportDate}`;
  const result = await sendTrackedCatalogReport({
    orgId: workspace.organization.id,
    reportDate: effectiveReportDate,
    recipients: context.recipients,
    subject: effectiveSubject,
    html: catalogProductionReportHtml(workspace.organization.name, effectiveReportDate, context.rows),
    payload: {
      itemCount: context.rows.length,
      workItemIds: context.rows.map((row) => row.workItemId),
      handoffIds: context.rows.map((row) => row.handoffId),
      timezone: context.timezone,
      recipientTeamId: context.recipientTeamId,
      recipientRoleSlug: context.recipientRoleSlug,
      manual: true,
    },
    rows: context.rows,
    triggerType: forceResend ? "resend" : "manual",
    actorMemberId: workspace.member.id,
    forceResend,
    existingDeliveryId: resendDeliveryId || undefined,
  });
  // A skipped send is not a send: both callers showed "handoff sent" and the audit log recorded one.
  if (!result.sent) {
    throw new Error((result as JsonRecord).reason === "approval_state_changed"
      ? "No email was sent: an approval changed while the handoff was being prepared. Refresh and send again."
      : "No email was sent: today's handoff has already gone out or is still sending. Use Resend on that delivery in Handoff administration.");
  }
  await service.from("audit_logs").insert({
    organization_id: workspace.organization.id, actor_member_id: workspace.member.id, actor_email: workspace.user.email,
    action: forceResend ? "catalog.handoff_digest.resent" : "catalog.handoff_digest.sent",
    resource_type: "catalog_report_delivery", resource_id: String(result.deliveryId || ""),
    metadata: { itemCount: context.rows.length, recipientCount: context.recipients.length, reportDate: effectiveReportDate },
  });
  return result;
}

function matchesFilterList(values: unknown, selected: string[]) {
  if (!selected.length) return true;
  const entries = (Array.isArray(values) ? values : []).map((entry) => String(entry).toLowerCase());
  return selected.some((choice) => entries.includes(choice.toLowerCase()) || (choice.toLowerCase() !== "pan-india" && entries.includes("pan-india")) || entries.includes("all"));
}

// Emails the date-wise roadmap using the Events-page theme with the planning
// workbook attached. Recipients default to the configured report list.
async function sendDigestOperation(request: Request, args: JsonRecord) {
  const { workspace } = await workspaceFor(request, "planning.manage");
  const orgId = workspace.organization.id;
  const organizationName = workspace.organization.name;
  const settings = await automationSettings(orgId);
  const requested = cleanEmails(args.recipients);
  const recipients = requested.length ? requested : cleanEmails(settings.report_recipients);
  if (!recipients.length) throw new Error("Add at least one recipient, or configure report recipients in Administration.");
  const today = localDateParts(String(settings.timezone || "Asia/Kolkata")).iso;
  const horizonDays = Math.max(7, Math.min(730, Math.round(Number(args.horizonDays || 365))));
  const through = shiftIsoDate(today, horizonDays);
  const { data, error } = await service.from("marketing_events").select("*").eq("organization_id", orgId).eq("status", "active").gte("start_date", today).lte("start_date", through).order("start_date");
  if (error) throw new Error(error.message);

  const types = (Array.isArray(args.types) ? args.types : []).map((entry) => String(entry).trim()).filter(Boolean);
  const states = (Array.isArray(args.states) ? args.states : []).map((entry) => String(entry).trim()).filter(Boolean);
  const marketplaces = (Array.isArray(args.marketplaces) ? args.marketplaces : []).map((entry) => String(entry).trim()).filter(Boolean);
  const eventIds = (Array.isArray(args.eventIds) ? args.eventIds : []).map((entry) => String(entry)).filter(Boolean);
  const events = ((data || []) as JsonRecord[]).filter((event) => {
    if (eventIds.length && !eventIds.includes(String(event.id))) return false;
    if (types.length && !types.includes(String(event.category))) return false;
    return matchesFilterList(event.applicable_states, states) && matchesFilterList(event.target_marketplaces, marketplaces);
  });

  const heading = String(args.heading || "").trim() || "Event planning report";
  const rangeLabel = `${events.length} event${events.length === 1 ? "" : "s"} · ${today} → ${through}`;
  const attachment = await buildEventWorkbook(organizationName, events, today);
  const subject = String(args.subject || "").trim() || `${organizationName} · event plan · ${today} → ${through}`;
  const delivery = await sendTrackedEventEmail({
    orgId,
    kind: "manual_digest",
    key: crypto.randomUUID(),
    recipients,
    subject,
    html: eventReportHtml(organizationName, events, heading, { todayIso: today, note: String(args.note || "").trim(), attachmentName: attachment.filename, rangeLabel }),
    attachments: [{ filename: attachment.filename, content: attachment.content }],
    payload: { eventCount: events.length, horizonDays, types, states, marketplaces, attachment: attachment.filename },
  });
  return { sent: delivery.sent, recipients, eventCount: events.length, attachment: attachment.filename, from: today, through };
}

async function updateAutomationSettingsOperation(request: Request, args: JsonRecord) {
  const { workspace } = await workspaceFor(request, "admin.settings");
  const recipients = cleanEmails(args.reportRecipients);
  const stateFilters = [...new Set((Array.isArray(args.stateFilters) ? args.stateFilters : []).map((entry) => String(entry).trim()).filter(Boolean))].slice(0, 40);
  if (!recipients.length) throw new Error("Add at least one valid monthly-report recipient.");
  const reminderDaysBefore = Math.max(1, Math.min(180, Math.round(Number(args.reminderDaysBefore || 30))));
  const monthlyReportDay = Math.max(1, Math.min(28, Math.round(Number(args.monthlyReportDay || 1))));
  const { data, error } = await service.from("event_automation_settings").upsert({
    organization_id: workspace.organization.id, monthly_report_enabled: args.monthlyReportEnabled !== false, monthly_report_day: monthlyReportDay,
    reminder_enabled: args.reminderEnabled !== false, reminder_days_before: reminderDaysBefore, research_enabled: args.researchEnabled !== false,
    state_filters: stateFilters.length ? stateFilters : ["Pan-India", "All Indian states and union territories"], report_recipients: recipients,
    timezone: String(args.timezone || "Asia/Kolkata").trim() || "Asia/Kolkata", updated_by_member_id: workspace.member.id, updated_at: new Date().toISOString(),
  }, { onConflict: "organization_id" }).select("*").single();
  if (error || !data) throw new Error(error?.message || "Could not save event automation settings.");
  await service.from("audit_logs").insert({ organization_id: workspace.organization.id, actor_member_id: workspace.member.id, actor_email: workspace.user.email, action: "admin.event_automation.updated", resource_type: "event_automation_settings", resource_id: data.id, metadata: { monthlyReportDay, reminderDaysBefore, recipients: recipients.length, stateFilters } });
  return data;
}

async function probeAiRouteOperation(request: Request, args: JsonRecord) {
  await workspaceFor(request, "admin.settings");
  const purpose = String(args.purpose || "product_truth") as AiModelPurpose;
  if (purpose === "image_generation" || !ADMIN_MANAGED_AI_PURPOSES.includes(purpose)) {
    throw new Error("Connectivity probes are only available for vision analysis and QA routes.");
  }
  const route = assertAllowedAiModelRoute({
    provider: String(args.provider || ""),
    model: String(args.model || ""),
    thinkingLevel: String(args.thinkingLevel || ""),
  }, purpose, { strictJson: true });
  assertVisionProviderConfigured(route);
  const probeRoute: NormalizedAiModelRoute = {
    ...route,
    thinkingLevel: route.provider === "openai"
      ? "none"
      : route.provider === "meta"
        ? "minimal"
        : "low",
  };
  const parts: JsonRecord[] = [{ text: "Reply with JSON only: {\"ok\":true}" }];
  const started = Date.now();
  try {
    if (route.provider === "gemini") {
      await geminiJson({
        purpose: purpose === "qa_escalation" ? "qa_escalation" : purpose === "qa" ? "qa" : "product_truth",
        model: route.model,
        thinkingLevel: "low",
      }, parts, 25_000);
    } else if (route.provider === "openai") {
      await openAiVisionJson(probeRoute, parts, 25_000);
    } else if (route.provider === "meta") {
      await metaVisionJson(probeRoute, parts, 25_000);
    } else if (route.provider === "zai") {
      await zaiVisionJson(probeRoute, parts, 25_000);
    } else if (route.provider === "qwen") {
      await qwenVisionJson(route, parts);
    } else {
      throw new Error("No connectivity probe exists for this provider.");
    }
    return { ok: true, provider: route.provider, model: route.model, latencyMs: Date.now() - started };
  } catch (error) {
    return {
      ok: false,
      provider: route.provider,
      model: route.model,
      latencyMs: Date.now() - started,
      message: `${visionRouteLabel(route)}: ${error instanceof VisionProviderError ? error.failure.message : errorMessage(error)}`,
    };
  }
}

async function updateAiModelPoliciesOperation(request: Request, args: JsonRecord) {
  const { workspace } = await workspaceFor(request, "admin.settings");
  const submitted = (Array.isArray(args.policies) ? args.policies : []) as JsonRecord[];
  if (!submitted.length || submitted.length > ADMIN_MANAGED_AI_PURPOSES.length) {
    throw new Error("Save one or more supported AI routing policies.");
  }
  const seenPurposes = new Set<string>();
  const rows: JsonRecord[] = [];
  for (const entry of submitted) {
    const purpose = String(entry.purpose || "") as AiModelPurpose;
    if (!ADMIN_MANAGED_AI_PURPOSES.includes(purpose) || seenPurposes.has(purpose)) {
      throw new Error("Only one policy may be saved for each supported AI purpose.");
    }
    seenPurposes.add(purpose);
    const primary = assertAllowedAiModelRoute({
      provider: String(entry.primaryProvider || ""),
      model: String(entry.primaryModel || ""),
      thinkingLevel: String(entry.primaryThinking || ""),
    }, purpose, { strictJson: true });
    if (purpose === "image_generation" && entry.fallbackEnabled === true) {
      throw new Error("Image generation does not support a fallback provider. Configure one approved OpenAI GPT Image model.");
    }
    const fallbackEnabled = purpose !== "image_generation" && entry.fallbackEnabled === true;
    const fallback = fallbackEnabled
      ? assertAllowedAiModelRoute({
        provider: String(entry.fallbackProvider || ""),
        model: String(entry.fallbackModel || ""),
        thinkingLevel: String(entry.fallbackThinking || ""),
      }, purpose, { strictJson: true })
      : null;
    if (fallback && fallback.provider === primary.provider && fallback.model === primary.model) {
      throw new Error("Choose a different fallback provider or model.");
    }
    rows.push({
      organization_id: workspace.organization.id,
      purpose,
      primary_provider: primary.provider,
      primary_model: primary.model,
      primary_reasoning: primary.thinkingLevel,
      fallback_enabled: Boolean(fallback),
      fallback_provider: fallback?.provider || null,
      fallback_model: fallback?.model || null,
      fallback_reasoning: fallback?.thinkingLevel || null,
      updated_by_member_id: workspace.member.id,
      updated_at: new Date().toISOString(),
    });
  }
  const { data, error } = await service.from("organization_ai_model_policies")
    .upsert(rows, { onConflict: "organization_id,purpose" })
    .select("purpose,primary_provider,primary_model,primary_reasoning,fallback_enabled,fallback_provider,fallback_model,fallback_reasoning,revision");
  if (error) throw new Error(`Could not save AI model routing: ${error.message}`);
  await service.from("audit_logs").insert({
    organization_id: workspace.organization.id,
    actor_member_id: workspace.member.id,
    actor_email: workspace.user.email,
    action: "admin.ai_model_policies.updated",
    resource_type: "organization_ai_model_policies",
    resource_id: workspace.organization.id,
    metadata: {
      policies: (data || []).map((row) => ({
        purpose: row.purpose,
        primary: `${row.primary_provider}:${row.primary_model}`,
        fallback: row.fallback_enabled ? `${row.fallback_provider}:${row.fallback_model}` : null,
        revision: row.revision,
      })),
    },
  });
  return {
    success: true,
    policies: (data || []).map((row) => adminAiPolicyRow(String(row.purpose) as AiModelPurpose, row as JsonRecord)),
  };
}

async function runEventAutomationOperation(request: Request) {
  assertInternal(request);
  const { data: settingsRows, error } = await service.from("event_automation_settings").select("*,organizations(name)");
  if (error) throw new Error(error.message);
  const results: JsonRecord[] = [];
  for (const settings of settingsRows || []) {
    const orgId = String(settings.organization_id);
    const timezone = String(settings.timezone || "Asia/Kolkata");
    const today = localDateParts(timezone);
    const recipients = cleanEmails(settings.report_recipients);
    let monthlySent = false;
    let remindersSent = 0;
    let researchError = "";
    let monthlyError = "";
    const reminderErrors: string[] = [];
    try {
      if (settings.research_enabled && today.day === 1) {
        try { await researchEventsForOrganization(orgId, "scheduled"); }
        catch (error) { researchError = errorMessage(error); }
      }
      const through = new Date(Date.parse(`${today.iso}T00:00:00Z`) + 365 * 86400_000).toISOString().slice(0, 10);
      const { data: upcoming, error: upcomingError } = await service.from("marketing_events").select("*").eq("organization_id", orgId).eq("status", "active").gte("start_date", today.iso).lte("start_date", through).order("start_date");
      if (upcomingError) console.error(upcomingError.message);
      const organizationName = String((settings.organizations as unknown as JsonRecord | null)?.name || "Youthnic");
      if (settings.monthly_report_enabled && today.day === Number(settings.monthly_report_day || 1)) {
        try {
          const monthlyEvents = (upcoming || []) as JsonRecord[];
          const attachment = await buildEventWorkbook(organizationName, monthlyEvents, today.iso);
          const delivery = await sendTrackedEventEmail({ orgId, kind: "monthly_report", key: `${today.year}-${String(today.month).padStart(2, "0")}`, recipients, subject: `${organizationName} · monthly event report · ${today.iso}`, html: eventReportHtml(organizationName, monthlyEvents, "Monthly event report", { todayIso: today.iso, attachmentName: attachment.filename, rangeLabel: `${monthlyEvents.length} event${monthlyEvents.length === 1 ? "" : "s"} · ${today.iso} → ${through}` }), attachments: [{ filename: attachment.filename, content: attachment.content }], payload: { eventCount: monthlyEvents.length, timezone, attachment: attachment.filename } });
          monthlySent = delivery.sent;
          if (delivery.sent) await service.from("event_automation_settings").update({ last_monthly_report_at: new Date().toISOString() }).eq("id", settings.id);
        } catch (error) { monthlyError = errorMessage(error); }
      }
      if (settings.reminder_enabled) {
        const reminderDate = new Date(Date.parse(`${today.iso}T00:00:00Z`) + Number(settings.reminder_days_before || 30) * 86400_000).toISOString().slice(0, 10);
        for (const event of (upcoming || []).filter((entry) => entry.start_date === reminderDate)) {
          const leadDays = Number(settings.reminder_days_before || 30);
          const subject = `${leadDays}-day planning reminder · ${event.name}`;
          const attachment = await buildEventWorkbook(organizationName, [event as JsonRecord], today.iso);
          const html = eventReportHtml(organizationName, [event as JsonRecord], `${leadDays}-day event reminder`, { todayIso: today.iso, attachmentName: attachment.filename, rangeLabel: `${event.name} · ${event.start_date}` });
          try {
            const delivery = await sendTrackedEventEmail({ orgId, eventId: event.id, kind: "event_reminder", key: `${event.id}:${today.iso}:${settings.reminder_days_before}`, recipients, subject, html, attachments: [{ filename: attachment.filename, content: attachment.content }], payload: { eventDate: event.start_date, reminderDaysBefore: leadDays, attachment: attachment.filename } });
            if (delivery.sent) remindersSent++;
          } catch (error) { reminderErrors.push(`${event.name}: ${errorMessage(error)}`); }
        }
      }
      await service.from("event_automation_settings").update({ last_automation_at: new Date().toISOString() }).eq("id", settings.id);
      results.push({ orgId, monthlySent, remindersSent, researchError, monthlyError, reminderErrors });
    } catch (automationError) {
      results.push({ orgId, error: errorMessage(automationError), monthlySent, remindersSent, researchError, monthlyError, reminderErrors });
    }
  }
  return { processed: results.length, results };
}

async function openAiAdminPages(path: string, params: URLSearchParams) {
  const adminKey = Deno.env.get("OPENAI_ADMIN_KEY")?.trim();
  if (!adminKey) throw new Error("OPENAI_ADMIN_KEY is not configured in Supabase Edge Function secrets.");
  const buckets: JsonRecord[] = [];
  let page = "";
  do {
    const query = new URLSearchParams(params);
    if (page) query.set("page", page);
    const response = await fetch(`https://api.openai.com/v1/organization/${path}?${query}`, {
      headers: { Authorization: `Bearer ${adminKey}`, "Content-Type": "application/json" },
    });
    const data = await response.json().catch(() => ({})) as JsonRecord;
    if (!response.ok) throw new Error(String((data.error as JsonRecord | undefined)?.message || `OpenAI Admin API failed (${response.status}).`));
    if (Array.isArray(data.data)) buckets.push(...data.data as JsonRecord[]);
    page = data.has_more ? String(data.next_page || "") : "";
  } while (page);
  return buckets;
}

async function openAiAdminPagesLenient(path: string, params: URLSearchParams) {
  try {
    return await openAiAdminPages(path, params);
  } catch (error) {
    console.error(`OpenAI Admin ${path} skipped: ${errorMessage(error)}`);
    return [];
  }
}

async function syncOpenAiUsageOperation(request: Request, args: JsonRecord) {
  const bearer = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  const workerSecret = Deno.env.get("CATALOG_WORKER_SECRET")?.trim();
  const internal = bearer === SERVICE_ROLE_KEY || Boolean(workerSecret && bearer === workerSecret);
  let organizationIds: string[] = [];
  if (internal) {
    const { data: organizations, error } = await service.from("organizations").select("id");
    if (error) throw new Error(error.message);
    organizationIds = (organizations || []).map((organization) => String(organization.id));
  } else {
    const { workspace } = await workspaceFor(request, "admin.settings");
    organizationIds = [workspace.organization.id];
  }
  if (!Deno.env.get("OPENAI_ADMIN_KEY")?.trim()) {
    if (internal) return { configured: false, syncedOrganizations: 0, message: "OPENAI_ADMIN_KEY is not configured." };
    throw new Error("OPENAI_ADMIN_KEY is not configured in Supabase Edge Function secrets.");
  }
  const days = Math.max(1, Math.min(31, Math.round(Number(args.days || 31))));
  const start = Math.floor((Date.now() - (days - 1) * 86400_000) / 1000);
  const end = Math.floor((Date.now() + 86400_000) / 1000);
  const projectId = Deno.env.get("OPENAI_PROJECT_ID")?.trim() || "";
  const usageParams = new URLSearchParams({ start_time: String(start), end_time: String(end), bucket_width: "1d", limit: String(days) });
  ["model", "size", "source", "project_id"].forEach((field) => usageParams.append("group_by", field));
  if (projectId) usageParams.append("project_ids", projectId);
  const costParams = new URLSearchParams({ start_time: String(start), end_time: String(end), bucket_width: "1d", limit: String(days) });
  ["line_item", "project_id"].forEach((field) => costParams.append("group_by", field));
  if (projectId) costParams.append("project_ids", projectId);
  const completionParams = new URLSearchParams({ start_time: String(start), end_time: String(end), bucket_width: "1d", limit: String(days) });
  ["model", "project_id"].forEach((field) => completionParams.append("group_by", field));
  if (projectId) completionParams.append("project_ids", projectId);
  const [usageBuckets, costBuckets, completionBuckets] = await Promise.all([
    openAiAdminPages("usage/images", usageParams),
    openAiAdminPages("costs", costParams),
    openAiAdminPagesLenient("usage/completions", completionParams),
  ]);
  const snapshots: JsonRecord[] = [];
  const completionResults: Array<{ model?: string; input_tokens?: number; output_tokens?: number; input_cached_tokens?: number }> = [];
  const imageResults: Array<{ model?: string; input_tokens?: number; output_tokens?: number; input_cached_tokens?: number; images?: number }> = [];
  const costResults: Array<{ line_item?: string; amount?: { value?: number; currency?: string } }> = [];
  for (const bucket of usageBuckets) {
    const usageDate = new Date(Number(bucket.start_time || 0) * 1000).toISOString().slice(0, 10);
    for (const result of (Array.isArray(bucket.results) ? bucket.results as JsonRecord[] : [])) {
      const model = String(result.model || "unknown");
      const imageSize = String(result.size || "unknown");
      const source = String(result.source || "unknown");
      const openaiProjectId = String(result.project_id || "");
      imageResults.push({
        model,
        input_tokens: Number(result.input_tokens || 0),
        output_tokens: Number(result.output_tokens || 0),
        input_cached_tokens: Number(result.input_cached_tokens || 0),
        images: Number(result.images || 0),
      });
      snapshots.push({ usage_date: usageDate, dimension_key: `usage:${model}:${imageSize}:${source}:${openaiProjectId}`, model, image_size: imageSize, source, openai_project_id: openaiProjectId, image_count: Number(result.images || 0), request_count: Number(result.num_model_requests || 0), actual_cost_usd: 0, currency: "usd", usage_payload: result, cost_payload: {}, synced_at: new Date().toISOString() });
    }
  }
  for (const bucket of completionBuckets) {
    const usageDate = new Date(Number(bucket.start_time || 0) * 1000).toISOString().slice(0, 10);
    for (const result of (Array.isArray(bucket.results) ? bucket.results as JsonRecord[] : [])) {
      const model = String(result.model || "unknown");
      const openaiProjectId = String(result.project_id || "");
      completionResults.push({
        model,
        input_tokens: Number(result.input_tokens || 0),
        output_tokens: Number(result.output_tokens || 0),
        input_cached_tokens: Number(result.input_cached_tokens || 0),
      });
      snapshots.push({
        usage_date: usageDate,
        dimension_key: `${COMPLETIONS_DIMENSION_PREFIX}${model}:${openaiProjectId}`,
        model,
        image_size: "n/a",
        source: "completions",
        openai_project_id: openaiProjectId,
        image_count: 0,
        request_count: Number(result.num_model_requests || 0),
        actual_cost_usd: 0,
        currency: "usd",
        usage_payload: result,
        cost_payload: {},
        synced_at: new Date().toISOString(),
      });
    }
  }
  for (const bucket of costBuckets) {
    const usageDate = new Date(Number(bucket.start_time || 0) * 1000).toISOString().slice(0, 10);
    for (const result of (Array.isArray(bucket.results) ? bucket.results as JsonRecord[] : [])) {
      const amount = result.amount && typeof result.amount === "object" ? result.amount as JsonRecord : {};
      const lineItem = String(result.line_item || "all");
      const openaiProjectId = String(result.project_id || "");
      costResults.push({ line_item: lineItem, amount: { value: Number(amount.value || 0), currency: String(amount.currency || "usd") } });
      snapshots.push({ usage_date: usageDate, dimension_key: `cost:${lineItem}:${openaiProjectId}`, model: "billing", image_size: "n/a", source: lineItem, openai_project_id: openaiProjectId, image_count: 0, request_count: 0, actual_cost_usd: Number(amount.value || 0), currency: String(amount.currency || "usd"), usage_payload: {}, cost_payload: result, synced_at: new Date().toISOString() });
    }
  }
  const derivedRates = deriveAdminRateTable({ costResults, completionResults, imageResults });
  snapshots.push(...adminRateSnapshots(new Date().toISOString().slice(0, 10), derivedRates, projectId));
  adminRatesCache = null;
  for (const orgId of organizationIds) {
    if (snapshots.length) {
      const { error } = await service.from("openai_usage_daily").upsert(snapshots.map((snapshot) => ({ ...snapshot, organization_id: orgId })), { onConflict: "organization_id,usage_date,dimension_key" });
      if (error) throw new Error(error.message);
    }
    await service.from("event_automation_settings").update({ last_usage_sync_at: new Date().toISOString() }).eq("organization_id", orgId);
  }
  return {
    configured: true, syncedOrganizations: organizationIds.length, rows: snapshots.length,
    images: snapshots.reduce((total, row) => total + Number(row.image_count || 0), 0),
    requests: snapshots.reduce((total, row) => total + Number(row.request_count || 0), 0),
    costUsd: snapshots.filter((row) => String(row.dimension_key || "").startsWith("cost:")).reduce((total, row) => total + Number(row.actual_cost_usd || 0), 0),
    completionRequests: completionResults.length,
    derivedRateModels: Object.keys(derivedRates),
  };
}

async function importMigrationArchiveOperation(request: Request, args: JsonRecord) {
  const { workspace } = await workspaceFor(request);
  if (!workspace.isAdmin) throw new Error("Only an administrator can import the migration archive.");
  const documents = Array.isArray(args.documents) ? args.documents as JsonRecord[] : [];
  if (!documents.length || documents.length > 25) throw new Error("Import batches must contain between 1 and 25 documents.");
  const rows = documents.map((document) => ({
    source_system: "convex",
    source_table: String(document.table || ""),
    source_id: String(document.id || ""),
    payload: document.payload || {},
  }));
  if (rows.some((row) => !row.source_table || !row.source_id || row.source_table.startsWith("auth"))) {
    throw new Error("The archive batch contains a forbidden or invalid source table.");
  }
  const { error } = await service.from("app_migration_archive").upsert(rows, { onConflict: "source_system,source_table,source_id" });
  if (error) throw new Error(error.message);
  return { imported: rows.length };
}

function fastApiBaseUrl() {
  const raw = (Deno.env.get("RAILWAY_SERVICE_FASTAPI_URL") || "fastapi-production-609c2b82.up.railway.app").trim().replace(/\/+$/, "");
  return raw.startsWith("http://") || raw.startsWith("https://") ? raw : `https://${raw}`;
}

function fastApiHeaders(includeJson = true): Record<string, string> {
  const secret = Deno.env.get("CATALOG_WORKER_SECRET")?.trim();
  if (!secret) {
    throw new Error("CATALOG_WORKER_SECRET is not configured for internal FastAPI requests.");
  }
  const headers: Record<string, string> = {
    "x-internal-secret": secret,
  };
  if (includeJson) headers["Content-Type"] = "application/json";
  return headers;
}

/** Best-effort FastAPI calls (wake, pose planner) are skipped while the internal secret is not configured. */
function optionalFastApiTarget(): FastApiTarget | null {
  const secret = Deno.env.get("CATALOG_WORKER_SECRET")?.trim();
  return secret ? { baseUrl: fastApiBaseUrl(), secret } : null;
}

/**
 * Latest person-approved Product DNA V2 version of a SKU (approved_by holds the
 * approver's email; workflow approvals do not). Advisory: a read outage never
 * blocks a paid job, it only generates without the DNA lock.
 */
async function approvedProductDnaRow(orgId: string, skuId: string): Promise<ApprovedProductDnaRow | null> {
  if (!orgId || !skuId) return null;
  try {
    const { data, error } = await service.from("product_dna_versions")
      .select("version,approved_by,dna_payload")
      .eq("organization_id", orgId)
      .eq("sku_id", skuId)
      .eq("approved", true)
      .like("approved_by", "%@%")
      .order("version", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return data as ApprovedProductDnaRow | null;
  } catch (error) {
    console.error(`Could not load approved Product DNA for SKU ${skuId}: ${errorMessage(error)}`);
    return null;
  }
}

async function warmFastApiProductDna(input: {
  organizationId: string;
  skuId: string;
  skuName: string;
  category?: string;
  garmentFamily?: string;
  mainColor?: string;
  references: ReferenceInput[];
}): Promise<void> {
  const secret = Deno.env.get("CATALOG_WORKER_SECRET")?.trim();
  if (!secret || !input.organizationId || !input.skuId) return;
  try {
    const response = await fetchFastApiWithRetry({
      baseUrl: fastApiBaseUrl(),
      path: "/api/v1/dna/extract",
      maxRetries: 1,
      timeoutMs: 25_000,
      init: {
        method: "POST",
        headers: fastApiHeaders(true),
        body: JSON.stringify({
          organization_id: input.organizationId,
          sku_id: input.skuId,
          sku_name: input.skuName,
          category: input.category,
          garment_family: input.garmentFamily,
          main_color: input.mainColor,
          references: input.references.map((ref) => ({
            role: ref.role,
            downloadUrl: ref.downloadUrl,
            storagePath: ref.storagePath,
            hash: ref.hash,
            mimeType: ref.mimeType,
          })),
          force_refresh: false,
          auto_approve: false,
          timeout_seconds: 18,
        }),
      },
    });
    await response.body?.cancel().catch(() => {});
  } catch (err) {
    console.warn("Best-effort FastAPI Product DNA warm skipped:", errorMessage(err));
  }
}

async function dnaExtractOperation(request: Request, args: JsonRecord) {
  const { workspace } = await workspaceFor(request);
  // Creative-team members keep studio.generate and lost planning.manage.
  // Studio still has to extract Product DNA for those operators.
  if (!hasAnyPermission(workspace, ["studio.generate", "planning.analyze", "planning.manage"])) {
    throw new Error("Permission required: studio.generate");
  }
  const canApprove = workspace.isAdmin || workspace.permissions.includes("planning.approve");
  const rawReferences = Array.isArray(args.references) ? args.references : [];
  const references = rawReferences.map((item) => {
    const ref = (item && typeof item === "object" ? item : {}) as JsonRecord;
    const rawStoragePath = typeof ref.storagePath === "string" ? ref.storagePath.trim() : "";
    const storagePath = rawStoragePath
      ? firebaseCatalogPath(workspace.organization.id, rawStoragePath)
      : "";
    return {
      role: String(ref.role || "front"),
      downloadUrl: typeof ref.downloadUrl === "string" ? ref.downloadUrl : undefined,
      storagePath: storagePath || undefined,
      hash: typeof ref.hash === "string" ? ref.hash : undefined,
      mimeType: typeof ref.mimeType === "string" ? ref.mimeType : undefined,
      notes: typeof ref.notes === "string" ? ref.notes : undefined,
    };
  });
  const dnaStarted = Date.now();
  // Studio waits 360s for this follow-up. Wake plus extraction stay inside that wait.
  const DNA_GATEWAY_BUDGET_MS = 320_000;
  const payload: JsonRecord = {
    sku_id: String(args.sku_id || args.skuId || ""),
    sku_name: String(args.sku_name || args.skuName || args.sku_id || args.skuId || "Garment"),
    organization_id: workspace.organization.id,
    references,
    force_refresh: Boolean(args.force_refresh),
    auto_approve: Boolean(args.auto_approve && canApprove),
  };
  if (typeof args.category === "string" && args.category.trim()) payload.category = args.category.trim();
  if (typeof args.garment_family === "string" && args.garment_family.trim()) payload.garment_family = args.garment_family.trim();
  if (typeof args.main_color === "string" && args.main_color.trim()) payload.main_color = args.main_color.trim();
  if (args.seed_analysis && typeof args.seed_analysis === "object" && !Array.isArray(args.seed_analysis)) {
    payload.seed_analysis = args.seed_analysis;
  }

  const healthBudgetMs = Math.min(15_000, Math.max(1_000, DNA_GATEWAY_BUDGET_MS - (Date.now() - dnaStarted)));
  try {
    await fetchFastApiWithRetry({
      baseUrl: fastApiBaseUrl(),
      path: "/health",
      init: { method: "GET" },
      timeoutMs: healthBudgetMs,
      maxRetries: 1,
      retryOnTimeout: true,
    });
  } catch (error) {
    console.warn("FastAPI wake before DNA extract failed:", errorMessage(error));
  }
  const postTimeoutMs = Math.max(8_000, Math.min(260_000, DNA_GATEWAY_BUDGET_MS - (Date.now() - dnaStarted) - 5_000));
  payload.timeout_seconds = Math.max(8, Math.floor((postTimeoutMs - 8_000) / 1000));
  let response: Response;
  try {
    response = await fetchFastApiWithRetry({
      baseUrl: fastApiBaseUrl(),
      path: "/api/v1/dna/extract",
      timeoutMs: postTimeoutMs,
      // One POST only. A timeout retry would start a second vision call while
      // the first is still writing an immutable DNA version.
      maxRetries: 0,
      init: {
        method: "POST",
        headers: fastApiHeaders(true),
        body: JSON.stringify(payload),
      },
    });
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError" || /timed?\s*out/i.test(error.message));
    if (timedOut && !request.signal.aborted) {
      throw new Error("Product DNA extraction may still finish and save a version after this timeout. Refresh the product before extracting again.");
    }
    throw error;
  }
  if (!response.ok) {
    const err = await response.text();
    throw new Error(`DNA extraction failed (${response.status}): ${err}`);
  }
  return response.json();
}

async function dnaGetOperation(request: Request, args: JsonRecord) {
  const { workspace } = await workspaceFor(request, "planning.view");
  const skuId = String(args.skuId || args.sku_id || "").trim();
  if (!skuId) {
    throw new Error("skuId is required for DNA retrieval.");
  }
  const response = await fetchFastApiWithRetry({
    baseUrl: fastApiBaseUrl(),
    path: `/api/v1/dna/${encodeURIComponent(skuId)}?org_id=${encodeURIComponent(workspace.organization.id)}`,
    init: { headers: fastApiHeaders(false) },
  });
  if (!response.ok) {
    const err = await response.text();
    throw new Error(`DNA retrieval failed (${response.status}): ${err}`);
  }
  return response.json();
}

async function dnaApproveOperation(request: Request, args: JsonRecord) {
  const { workspace } = await workspaceFor(request, "planning.approve");
  const response = await fetchFastApiWithRetry({
    baseUrl: fastApiBaseUrl(),
    path: "/api/v1/dna/approve",
    init: {
      method: "POST",
      headers: fastApiHeaders(true),
      body: JSON.stringify({
        ...args,
        sku_id: String(args.sku_id || args.skuId || ""),
        organization_id: workspace.organization.id,
        approved_by: workspace.user.email,
      }),
    },
  });
  if (!response.ok) {
    const err = await response.text();
    throw new Error(`DNA approval failed (${response.status}): ${err}`);
  }
  return response.json();
}

async function workflowsOverviewOperation(request: Request) {
  await workspaceFor(request, "planning.view");
  const response = await fetchFastApiWithRetry({
    baseUrl: fastApiBaseUrl(),
    path: "/api/v1/workflows/overview",
    init: { headers: fastApiHeaders(false) },
  });
  if (!response.ok) {
    const err = await response.text();
    throw new Error(`Workflow overview failed (${response.status}): ${err}`);
  }
  return response.json();
}

async function workflowCheckpointsOperation(request: Request, args: JsonRecord) {
  const { workspace } = await workspaceFor(request, "planning.view");
  const skuId = String(args.skuId || args.sku_id || "");
  const threadId = String(args.threadId || args.thread_id || (skuId ? `thread_dna_${workspace.organization.id}_${skuId}` : ""));
  // Product DNA and pose-planning graph threads are both tenant-scoped by prefix.
  const tenantPrefixes = [`thread_dna_${workspace.organization.id}_`, `thread_plan_${workspace.organization.id}_`];
  if (threadId && !tenantPrefixes.some((prefix) => threadId.startsWith(prefix))) {
    throw new Error("Forbidden: cross-tenant workflow checkpoint access.");
  }
  const orgQuery = `organization_id=${encodeURIComponent(workspace.organization.id)}`;
  const path = threadId
    ? `/api/v1/workflows/checkpoints/${encodeURIComponent(threadId)}?${orgQuery}`
    : `/api/v1/workflows/threads?${orgQuery}`;
  const response = await fetchFastApiWithRetry({
    baseUrl: fastApiBaseUrl(),
    path,
    init: { headers: fastApiHeaders(false) },
  });
  if (!response.ok) {
    const err = await response.text();
    throw new Error(`Workflow checkpoints failed (${response.status}): ${err}`);
  }
  return response.json();
}

const serverPort = Number(Deno.env.get("PORT") || 9000);
const serverHost = Deno.env.get("BIND_HOST") || "::";
const appRequestHandler = async (request: Request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method === "GET") return new Response("ok", { status: 200, headers: corsHeaders });
  if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
  let operation = "request";
  let sentrySkuId = "";
  try {
    const body = await request.json().catch(() => ({})) as JsonRecord;
    const rawOperation = String(body.operation || "");
    operation = rawOperation || "request";
    const args = (body.args && typeof body.args === "object" ? body.args : {}) as JsonRecord;
    sentrySkuId = String(args.skuId || args.sku_id || "").trim();
    const handlers: Record<string, () => Promise<unknown>> = {
      "dna.extract": () => dnaExtractOperation(request, args),
      "dna.get": () => dnaGetOperation(request, args),
      "dna.approve": () => dnaApproveOperation(request, args),
      "workflows.overview": () => workflowsOverviewOperation(request),
      "workflows.checkpoints": () => workflowCheckpointsOperation(request, args),
      "studio.analyze": () => analyze(request, args),
      "studio.loadSession": () => loadStudioSession(request, args),
      "studio.queue": () => queueGeneration(request, args),
      "jobs.clone": () => cloneJob(request, args),
      "jobs.approve": () => approvePose(request, args),
      "jobs.exportZip": () => exportZip(request, args),
      "batch.upload": () => batchUpload(request, args),
      "jobs.cancel": () => cancelJob(request, args),
      "jobs.regenerate": () => regeneratePose(request, args),
      "jobs.rerunQa": () => rerunPoseQa(request, args),
      "jobs.regenerateSession": () => regenerateSession(request, args),
      "jobs.remove": () => removeJob(request, args),
      "jobs.downloadAsset": () => downloadGeneratedAsset(request, args),
      "jobs.downloadAssets": () => downloadGeneratedAssets(request, args),
      "worker": async () => {
        assertInternal(request);
        scheduleBackground(processWorker(request, args).catch((e) => {
          console.error(e);
          reportSentryException(e, { operation: "app-api.worker" });
        }));
        return { ack: true };
      },
      "nodeWorker": async () => {
        assertInternal(request);
        scheduleBackground(processNode(request, args).catch((e) => {
          console.error(e);
          reportSentryException(e, { operation: "app-api.nodeWorker" });
        }));
        return { ack: true };
      },
      "admin.overview": () => adminOverview(request),
      "admin.apiAccess": () => adminApiAccessList(request),
      "admin.apiAccess.createKey": () => adminApiAccessCreateKey(request, args),
      "admin.apiAccess.revokeKey": () => adminApiAccessRevokeKey(request, args),
      "admin.apiAccess.createSession": () => adminApiAccessCreateSession(request, args),
      "admin.apiAccess.revokeSession": () => adminApiAccessRevokeSession(request, args),
      "admin.generationFlow.list": () => adminGenerationFlowList(request),
      "admin.generationFlow.get": () => adminGenerationFlowGet(request, args),
      "history.generationFlow.get": () => historyGenerationFlowGet(request, args),
      "admin.createUser": () => createUserOperation(request, args),
      "admin.updateMember": () => updateMemberOperation(request, args),
      "admin.deleteMember": () => deleteMemberOperation(request, args),
      "admin.upsertTeam": () => upsertOrganizationTeamOperation(request, args),
      "admin.updateRolePermissions": () => updateRolePermissionsOperation(request, args),
      "admin.updateAutomationSettings": () => updateAutomationSettingsOperation(request, args),
      "admin.updateAiModelPolicies": () => updateAiModelPoliciesOperation(request, args),
      "admin.probeAiRoute": () => probeAiRouteOperation(request, args),
      "admin.recharges.list": () => adminRechargesListOperation(request),
      "admin.recharges.approve": () => adminRechargesApproveOperation(request, args),
      "billing.overview": () => billingOverviewOperation(request),
      "billing.requestRecharge": () => requestRechargeOperation(request, args),
      "billing.cancelRecharge": () => cancelRechargeOperation(request, args),
      "ai.routing.effective": async () => {
        const { workspace } = await workspaceFor(request);
        const imagePolicy = await resolveImageGenerationPolicy(workspace.organization.id);
        return {
          imageGeneration: {
            provider: imagePolicy.provider,
            model: imagePolicy.model,
            thinkingLevel: imagePolicy.thinkingLevel,
            displayLabel: aiModelDisplayLabel(imagePolicy.model),
            source: imagePolicy.source,
            // Served rather than hard-coded in the client so the Studio picker
            // cannot offer a model this organization's provider would reject.
            allowedModels: allowedModelsForPurpose(imagePolicy.provider, "image_generation").map((model) => ({
              id: model,
              label: aiModelDisplayLabel(model),
            })),
          },
        };
      },
      "profile.update": () => updateOwnProfileOperation(request, args),
      "usage.sync": () => syncOpenAiUsageOperation(request, args),
      "files.saveReference": () => saveReferenceOperation(request, args),
      "catalog.create": () => createCatalogOperation(request, args),
      "catalog.bulkAddVariants": () => bulkAddVariantsOperation(request, args),
      "catalog.setVariantReferences": () => setVariantReferencesOperation(request, args),
      "catalog.removeVariant": () => removeVariantOperation(request, args),
      "catalog.delete": () => deleteCatalogOperation(request, args),
      "catalog.stopGeneration": () => stopCatalogGenerationOperation(request, args),
      "catalog.addStyleReference": () => addCatalogStyleReferenceOperation(request, args),
      "catalog.removeStyleReference": () => removeCatalogStyleReferenceOperation(request, args),
      "catalog.schedule": () => scheduleCatalogOperation(request, args),
      "catalog.cancelSchedule": () => cancelScheduledCatalogOperation(request, args),
      "catalog.retryVariant": () => retryVariantOperation(request, args),
      "catalog.saveStylingPlan": () => saveCatalogStylingPlanOperation(request, args),
      "studio.updateStylingPlan": () => updateSessionStylingPlanOperation(request, args),
      "catalog.preflight": () => processCatalogPreflight(request, args),
      "catalog.process": () => processCatalog(request, args),
      "events.create": () => createEventOperation(request, args),
      "events.seed": () => seedEventsOperation(request),
      "events.research": () => runEventResearchOperation(request),
      "events.digest": () => sendDigestOperation(request, args),
      "events.automation": () => runEventAutomationOperation(request),
      "events.sendEmail": () => sendDigestOperation(request, args),
      "migration.archive": () => importMigrationArchiveOperation(request, args),
      "catalogProduction.importGoogleSheetDryRun": async () => {
        const { workspace } = await workspaceFor(request, "planning.manage");
        return importGoogleSheetDryRun(service, workspace, args);
      },
      "catalogProduction.importGoogleSheet": async () => {
        const { workspace } = await workspaceFor(request, "planning.manage");
        return importGoogleSheet(service, workspace, args);
      },
      "catalogProduction.createFromPlanning": async () => {
        const { workspace } = await workspaceFor(request, "planning.manage");
        return createFromPlanningRequests(service, workspace, args);
      },
      "catalogProduction.workflow.get": async () => {
        const { workspace } = await workspaceFor(request, "planning.view");
        const workflow = await getCatalogWorkflowDetail(service, workspace, args);
        if (!workflow) throw new Error("Catalog workflow item not found.");
        return workflow;
      },
      "catalogProduction.update": async () => {
        const { workspace } = await workspaceFor(request, "planning.manage");
        return updateCatalogWorkItem(service, workspace, args);
      },
      "catalogProduction.comment": async () => {
        const { workspace } = await workspaceFor(request, "planning.view");
        return addCatalogWorkItemComment(service, workspace, args);
      },
      "catalogProduction.assign": async () => {
        const { workspace } = await workspaceFor(request, "catalog.assign");
        return assignCatalogWorkItem(service, workspace, args);
      },
      "catalogProduction.reviewQc": async () => {
        const { workspace } = await workspaceFor(request, "planning.approve");
        return reviewCatalogQc(service, workspace, args);
      },
      "catalogProduction.reviewPose": async () => {
        const { workspace } = await workspaceFor(request, "planning.approve");
        return reviewCatalogPose(service, workspace, args);
      },
      "catalogProduction.regeneratePose": async () => {
        const { workspace } = await workspaceFor(request);
        if (!workspace.isAdmin && !workspace.permissions.includes("planning.approve") && !workspace.permissions.includes("planning.generate_images")) {
          throw new Error("Permission required: planning.approve or planning.generate_images");
        }
        const workItemId = String(args.workItemId || "");
        const poseId = String(args.poseId || args.generationId || "");
        if (!workItemId || !poseId) throw new Error("A catalog item and pose are required.");
        const { data: item, error: itemError } = await service.from("catalog_work_items")
          .select("id,catalog_session_id,qc_status,listing_status,listing_sent_at")
          .eq("organization_id", workspace.organization.id).eq("id", workItemId).maybeSingle();
        if (itemError) throw new Error(itemError.message);
        if (!item) throw new Error("Catalog work item not found.");
        if (item.listing_sent_at || ["in_progress", "completed"].includes(String(item.listing_status || ""))) {
          throw new Error("This asset package has already been handed to the Listing Team and cannot be regenerated in place. Create a new catalog revision instead.");
        }
        if (item.qc_status === "passed") {
          throw new Error("Request changes on the approved pose before starting re-generation.");
        }
        const { data: pose, error: poseError } = await service.from("session_generations").select("generation_id,pose_index")
          .eq("session_id", item.catalog_session_id).eq("generation_id", poseId).maybeSingle();
        if (poseError) throw new Error(poseError.message);
        if (!pose) throw new Error("This pose does not belong to the selected catalog item.");
        const result = await regeneratePose(request, { poseId, extraInstructions: args.extraInstructions }, { allowManagedCatalog: true });
        const now = new Date().toISOString();
        const regenerationResults = await Promise.all([
          service.from("catalog_work_items").update({
            status: "in_progress", generation_status: "generating", qc_status: "not_started", listing_status: "not_required",
            listing_started_at: null, listing_completed_at: null, completed_at: null,
            blocked_reason: "", failure_code: "", final_approved_at: null, final_approved_by_member_id: null,
            generation_started_at: now, generation_completed_at: null,
          }).eq("organization_id", workspace.organization.id).eq("id", workItemId),
          service.from("catalog_work_item_events").insert({
            organization_id: workspace.organization.id, work_item_id: workItemId,
            event_type: "pose_regeneration_started", actor_member_id: workspace.member.id,
            source: "user", stage_code: "generation_in_progress",
            message: String(args.extraInstructions || "Pose re-generation requested"),
            metadata: { poseId, poseIndex: pose.pose_index },
          }),
          service.from("audit_logs").insert({
            organization_id: workspace.organization.id, actor_member_id: workspace.member.id,
            actor_email: workspace.user.email, action: "catalog.pose.regeneration_started",
            resource_type: "catalog_work_item", resource_id: workItemId,
            metadata: { poseId, poseIndex: pose.pose_index, instructions: String(args.extraInstructions || "") },
          }),
        ]);
        assertSupabaseResults(regenerationResults, "Could not record the pose re-generation workflow state");
        return result;
      },
      "catalogProduction.startListing": async () => {
        const { workspace } = await workspaceFor(request, "planning.view");
        const canCompleteListing = workspace.isAdmin
          || workspace.permissions.includes("catalog.listing.complete")
          || workspace.roles.some((role) => role.slug === "listing-team");
        if (!canCompleteListing) throw new Error("Only the Listing Team or a planning manager can start listing work.");
        return markListingStarted(service, workspace, args);
      },
      "catalogProduction.markListingDone": async () => {
        const { workspace } = await workspaceFor(request, "planning.view");
        const canCompleteListing = workspace.isAdmin
          || workspace.permissions.includes("catalog.listing.complete")
          || workspace.roles.some((role) => role.slug === "listing-team");
        if (!canCompleteListing) throw new Error("Only the Listing Team or a planning manager can complete listing work.");
        return markListingDone(service, workspace, args);
      },
      "catalogProduction.downloadAssets": () => downloadCatalogProductionAssets(request, args),
      "catalogProduction.reconcile": async () => {
        const { workspace } = await workspaceFor(request, "planning.manage");
        return reconcileExistingGenerations(service, workspace, args);
      },
      "catalogProduction.handoffs.admin": () => catalogHandoffAdminOperation(request),
      "catalogProduction.handoffs.updateSettings": () => updateCatalogHandoffSettingsOperation(request, args),
      "catalogProduction.handoffs.send": () => sendCatalogHandoffDigestOperation(request, args),
      "catalogProduction.bulkGenerate": async () => {
        const { workspace } = await workspaceFor(request, "planning.generate_images");
        const result = await bulkGenerateCatalogWorkItems(service, workspace, args);
        const scheduleOutcomes: Array<{ batchId: string; success: boolean; error?: string }> = [];
        for (const batchId of result.batchIdsToSchedule) {
          try {
            await scheduleCatalogOperation(request, { catalogId: batchId });
            scheduleOutcomes.push({ batchId, success: true });
          } catch (err: any) {
            scheduleOutcomes.push({ batchId, success: false, error: err.message });
          }
        }
        // The work items are queued by now; say so instead of reporting a start that did not happen.
        const notStarted = scheduleOutcomes.filter((outcome) => !outcome.success);
        if (notStarted.length) {
          throw new Error(`The items were queued, but generation did not start for ${notStarted.length} of ${scheduleOutcomes.length} catalog(s): ${notStarted[0].error || "unknown error"}`);
        }
        return { ...result, scheduleOutcomes };
      },
      "catalogProduction.automation": () => runCatalogProductionAutomationOperation(request),
    };
    const handler = handlers[rawOperation];
    if (!handler) return json({ error: `Unknown operation: ${rawOperation}` }, 404);
    return json({ data: await handler() });
  } catch (error) {
    console.error("app-api request failed", errorMessage(error));
    reportSentryException(error, {
      operation: `app-api.${operation}`,
      ...(sentrySkuId ? { skuId: sentrySkuId } : {}),
    });
    return json({ error: errorMessage(error) }, 200);
  }
};

try {
  Deno.serve({ port: serverPort, hostname: serverHost }, appRequestHandler);
} catch {
  Deno.serve({ port: serverPort, hostname: "0.0.0.0" }, appRequestHandler);
}

