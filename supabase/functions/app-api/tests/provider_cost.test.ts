import { assertAlmostEquals, assertEquals } from "jsr:@std/assert@1";
import {
  ADMIN_DERIVED_COST_SOURCE,
  ANALYSIS_RUN_KINDS,
  attributeJobCostRuns,
  deriveAdminRateTable,
  extractVisionUsageAndCost,
  parseAdminRateRows,
  parseCostLineItem,
  providerUsage,
  rollupSessionCost,
  usageCostUsd,
  estimateJobCostUsd,
} from "../lib/providerCost.ts";

Deno.test("image cost uses provider-reported GPT Image 2.5 Flare token rates", () => {
  const usage = providerUsage({
    input_tokens: 14065,
    output_tokens: 556,
    total_tokens: 14621,
    input_tokens_details: { text_tokens: 800, image_tokens: 13265 },
  });
  assertAlmostEquals(usageCostUsd("gpt-image-2.5-flare", usage), (800 * 5 + 13265 * 8 + 556 * 30) / 1_000_000, 1e-8);
});

Deno.test("vision cost subtracts cached tokens and uses Luna public rates", () => {
  const calculated = extractVisionUsageAndCost({
    usage: {
      prompt_tokens: 12000,
      completion_tokens: 800,
      prompt_tokens_details: { cached_tokens: 2000 },
    },
  }, "openai", "gpt-5.6-luna");
  assertEquals(calculated.cachedTok, 2000);
  assertAlmostEquals(calculated.costUsd, (10000 * 0.20 + 2000 * 0.02 + 800 * 1.20) / 1_000_000, 1e-8);
  assertEquals(calculated.costSource, "estimated_public_rates_2026-07");
});

Deno.test("vision cost calculates GPT 6.1 Terra rates and cached tokens", () => {
  const calculated = extractVisionUsageAndCost({
    usage: {
      prompt_tokens: 12000,
      completion_tokens: 800,
      prompt_tokens_details: { cached_tokens: 2000 },
    },
  }, "openai", "gpt-6.1-terra");
  assertEquals(calculated.cachedTok, 2000);
  assertAlmostEquals(calculated.costUsd, (10000 * 1.00 + 2000 * 0.05 + 800 * 5.00) / 1_000_000, 1e-8);
  assertEquals(calculated.costSource, "estimated_public_rates_2026-11");
});

Deno.test("vision cost calculates Meta Muse Spark Contributor low rates and cached tokens", () => {
  const calculated12 = extractVisionUsageAndCost({
    usage: {
      prompt_tokens: 15000,
      completion_tokens: 1200,
      prompt_tokens_details: { cached_tokens: 5000 },
    },
  }, "meta", "muse-spark-1.2-contributor");
  assertEquals(calculated12.cachedTok, 5000);
  assertAlmostEquals(calculated12.costUsd, (10000 * 0.10 + 5000 * 0.002 + 1200 * 0.20) / 1_000_000, 1e-8);
  assertEquals(calculated12.costSource, "estimated_public_rates_2026-09");

  const calculated13 = extractVisionUsageAndCost({
    usage: {
      prompt_tokens: 15000,
      completion_tokens: 1200,
      prompt_tokens_details: { cached_tokens: 5000 },
    },
  }, "meta", "muse-spark-1.3-contributor");
  assertEquals(calculated13.cachedTok, 5000);
  // 10000 uncached * $0.10 + 5000 cached * $0.002 + 1200 output * $0.20 = $0.001 + $0.00001 + $0.00024 = $0.00125
  assertAlmostEquals(calculated13.costUsd, (10000 * 0.10 + 5000 * 0.002 + 1200 * 0.20) / 1_000_000, 1e-8);
  assertEquals(calculated13.costSource, "estimated_public_rates_2026-09");
});

Deno.test("vision cost calculates Z.ai GLM 5.3 Flash and FlashX rates and cached tokens", () => {
  const flash = extractVisionUsageAndCost({
    usage: {
      prompt_tokens: 12000,
      completion_tokens: 1000,
      prompt_tokens_details: { cached_tokens: 2000 },
    },
  }, "zai", "glm-5.3-flash");
  assertEquals(flash.cachedTok, 2000);
  assertAlmostEquals(flash.costUsd, (10000 * 0.10 + 2000 * 0.02 + 1000 * 0.40) / 1_000_000, 1e-8);
  assertEquals(flash.costSource, "estimated_public_rates_2026-11");

  const flashx = extractVisionUsageAndCost({
    usage: {
      prompt_tokens: 10000,
      completion_tokens: 500,
    },
  }, "zai", "glm-5.3-flashx");
  assertAlmostEquals(flashx.costUsd, (10000 * 0.20 + 500 * 0.80) / 1_000_000, 1e-8);
});

Deno.test("vision cost prefers OpenAI admin-derived rates when present", () => {
  const calculated = extractVisionUsageAndCost({
    usage: { prompt_tokens: 10000, completion_tokens: 500 },
  }, "openai", "gpt-5.6-luna", {
    "gpt-5.6-luna": { input: 0.18, output: 1.05, cached: 0.018 },
  });
  assertAlmostEquals(calculated.costUsd, (10000 * 0.18 + 500 * 1.05) / 1_000_000, 1e-8);
  assertEquals(calculated.costSource, ADMIN_DERIVED_COST_SOURCE);
});

Deno.test("parseCostLineItem classifies billed OpenAI line items", () => {
  assertEquals(parseCostLineItem("gpt-5.6-luna, input").component, "input");
  assertEquals(parseCostLineItem("GPT-5.6 Luna cached input").component, "cached");
  assertEquals(parseCostLineItem("gpt-5.6-luna, output").model.includes("luna"), true);
  assertEquals(parseCostLineItem("Image models, gpt-image-2.5-flare, 1536x2048").component, "image");
});

Deno.test("deriveAdminRateTable builds $/1M from billed dollars and completion tokens", () => {
  const rates = deriveAdminRateTable({
    costResults: [
      { line_item: "gpt-5.6-luna, input", amount: { value: 2 } },
      { line_item: "gpt-5.6-luna, output", amount: { value: 1.5 } },
      { line_item: "gpt-5.6-luna, cached input", amount: { value: 0.2 } },
    ],
    completionResults: [
      { model: "gpt-5.6-luna", input_tokens: 10_200_000, output_tokens: 1_000_000, input_cached_tokens: 200_000 },
    ],
  });
  assertAlmostEquals(rates["gpt-5.6-luna"]?.input || 0, 0.2, 1e-8);
  assertAlmostEquals(rates["gpt-5.6-luna"]?.output || 0, 1.5, 1e-8);
  assertAlmostEquals(rates["gpt-5.6-luna"]?.cached || 0, 1.0, 1e-8);
});

Deno.test("parseAdminRateRows keeps the newest snapshot per model", () => {
  const rates = parseAdminRateRows([
    { dimension_key: "rate:gpt-5.6-luna:input", model: "gpt-5.6-luna", usage_date: "2026-09-01", usage_payload: { component: "input", usdPerMillion: 0.5 } },
    { dimension_key: "rate:gpt-5.6-luna:input", model: "gpt-5.6-luna", usage_date: "2026-09-13", usage_payload: { component: "input", usdPerMillion: 0.18 } },
    { dimension_key: "rate:gpt-5.6-luna:output", model: "gpt-5.6-luna", usage_date: "2026-09-13", usage_payload: { component: "output", usdPerMillion: 1.05 } },
  ]);
  assertEquals(rates["gpt-5.6-luna"]?.input, 0.18);
  assertEquals(rates["gpt-5.6-luna"]?.output, 1.05);
});

Deno.test("parseAdminRateRows keeps older components when a newer day only updates one rate", () => {
  const rates = parseAdminRateRows([
    { dimension_key: "rate:gpt-5.6-luna:input", model: "gpt-5.6-luna", usage_date: "2026-09-01", usage_payload: { component: "input", usdPerMillion: 0.2 } },
    { dimension_key: "rate:gpt-5.6-luna:output", model: "gpt-5.6-luna", usage_date: "2026-09-01", usage_payload: { component: "output", usdPerMillion: 1.2 } },
    { dimension_key: "rate:gpt-5.6-luna:input", model: "gpt-5.6-luna", usage_date: "2026-09-13", usage_payload: { component: "input", usdPerMillion: 0.18 } },
  ]);
  assertEquals(rates["gpt-5.6-luna"]?.input, 0.18);
  assertEquals(rates["gpt-5.6-luna"]?.output, 1.2);
});

Deno.test("session rollup includes analysis and QA, and omits QA when it never ran", () => {
  const attributed = attributeJobCostRuns({
    jobId: "job_1",
    sessionId: "session_1",
    planningRequestId: "plan_1",
    analysisFingerprint: "fp-a",
    sessionCreatedAt: "2026-09-14T15:25:00.000Z",
    runs: [
      { id: "a1", run_kind: ANALYSIS_RUN_KINDS[0], cost_usd: 0.0117, session_id: "", planning_request_id: "", input_fingerprint: "fp-a", created_at: "2026-09-14T15:24:30.000Z", status: "completed" },
      { id: "g1", run_kind: "image_generation", cost_usd: 0.0974, job_id: "job_1", session_id: "session_1" },
      { id: "g2", run_kind: "image_generation", cost_usd: 0.1097, job_id: "job_1", session_id: "session_1" },
      { id: "other", run_kind: "image_generation", cost_usd: 9.99, job_id: "job_other", session_id: "session_other" },
    ],
  });
  const rolled = rollupSessionCost(attributed, 0.5);
  assertEquals(rolled.analysisRunCount, 1);
  assertEquals(rolled.qaRunCount, 0);
  assertEquals(rolled.generationRunCount, 2);
  assertAlmostEquals(rolled.analysisUsd, 0.0117, 1e-8);
  assertAlmostEquals(rolled.generationUsd, 0.2071, 1e-8);
  assertEquals(rolled.qaUsd, 0);
  assertAlmostEquals(rolled.totalUsd, 0.2188, 1e-8);
});

Deno.test("QA cost is included only when quality_assurance runs exist", () => {
  const rolled = rollupSessionCost([
    { run_kind: "image_generation", cost_usd: 0.10, job_id: "job_1" },
    { run_kind: "quality_assurance", cost_usd: 0.0042, job_id: "job_1", cost_source: ADMIN_DERIVED_COST_SOURCE },
  ]);
  assertAlmostEquals(rolled.qaUsd, 0.0042, 1e-8);
  assertAlmostEquals(rolled.totalUsd, 0.1042, 1e-8);
  assertEquals(rolled.usedAdminRates, true);
});

Deno.test("generation and QA from another job on the same planning request are excluded", () => {
  const attributed = attributeJobCostRuns({
    jobId: "job_new",
    sessionId: "session_new",
    planningRequestId: "plan_1",
    runs: [
      { id: "old-gen", run_kind: "image_generation", cost_usd: 0.40, job_id: "job_old", session_id: "session_old", planning_request_id: "plan_1" },
      { id: "old-qa", run_kind: "quality_assurance", cost_usd: 0.02, job_id: "job_old", session_id: "session_old", planning_request_id: "plan_1" },
      { id: "analysis", run_kind: "catalog_product_preflight", cost_usd: 0.01, planning_request_id: "plan_1" },
      { id: "new-gen", run_kind: "image_generation", cost_usd: 0.08, job_id: "job_new", session_id: "session_new", planning_request_id: "plan_1" },
    ],
  });
  const rolled = rollupSessionCost(attributed);
  assertEquals(rolled.generationRunCount, 1);
  assertEquals(rolled.qaRunCount, 0);
  assertAlmostEquals(rolled.analysisUsd, 0.01, 1e-8);
  assertAlmostEquals(rolled.generationUsd, 0.08, 1e-8);
});

Deno.test("failed unavailable QA is not treated as a billed QA run", () => {
  const attributed = attributeJobCostRuns({
    jobId: "job_1",
    sessionId: "session_1",
    runs: [
      { id: "g1", run_kind: "image_generation", cost_usd: 0.10, job_id: "job_1", session_id: "session_1", status: "completed" },
      { id: "qa-fail", run_kind: "quality_assurance", cost_usd: 0, job_id: "job_1", session_id: "session_1", status: "failed" },
    ],
  });
  const rolled = rollupSessionCost(attributed);
  assertEquals(rolled.qaRunCount, 0);
  assertEquals(rolled.qaUsd, 0);
  assertEquals(rolled.generationRunCount, 1);
});

Deno.test("job actual fallback does not double-count seeded analysis cost", () => {
  const rolled = rollupSessionCost([
    { run_kind: "product_reference_analysis", cost_usd: 0.0117, status: "completed" },
  ], 0.0117);
  assertAlmostEquals(rolled.analysisUsd, 0.0117, 1e-8);
  assertEquals(rolled.generationUsd, 0);
  assertAlmostEquals(rolled.totalUsd, 0.0117, 1e-8);
});

Deno.test("deriveAdminRateTable prices image models from billed dollars and image usage tokens", () => {
  const split = deriveAdminRateTable({
    costResults: [
      { line_item: "gpt-image-2.5-flare, input", amount: { value: 5 } },
      { line_item: "gpt-image-2.5-flare, output", amount: { value: 15 } },
    ],
    completionResults: [],
    imageResults: [{ model: "gpt-image-2.5-flare", input_tokens: 10_000_000, output_tokens: 500_000 }],
  });
  assertAlmostEquals(split["gpt-image-2.5-flare"]?.textInput || 0, 0.5, 1e-8);
  assertAlmostEquals(split["gpt-image-2.5-flare"]?.imageOutput || 0, 30, 1e-8);

  const scaled = deriveAdminRateTable({
    costResults: [{ line_item: "Image models, gpt-image-2.5-flare", amount: { value: 2.2 } }],
    completionResults: [],
    imageResults: [{ model: "gpt-image-2.5-flare", input_tokens: 100_000, output_tokens: 10_000 }],
  });
  assertAlmostEquals(scaled["gpt-image-2.5-flare"]?.imageInput || 0, 16, 1e-8);
  assertAlmostEquals(scaled["gpt-image-2.5-flare"]?.imageOutput || 0, 60, 1e-8);
});

Deno.test("estimateJobCostUsd scales by pose count, model, quality, QA or DNA check, and analysis", () => {
  // 6 poses with gpt-image-2, high quality (1.0), QA off so the DNA check runs (6 * 0.004), default analysis ($0.03)
  // 0.03 + 6 * 0.28 + 0.024 = 1.734
  const sixPosesGptImage2 = estimateJobCostUsd({
    posesCount: 6,
    imageModel: "gpt-image-2",
    quality: "high",
    poseQa: false,
  });
  assertEquals(sixPosesGptImage2, 1.734);

  // 1 pose with gpt-image-2, high quality, QA off (DNA check 0.004), 0 analysis cost (e.g. single regeneration)
  // 0 + 1 * 0.28 + 0.004 = 0.284
  const singlePoseGptImage2 = estimateJobCostUsd({
    posesCount: 1,
    imageModel: "gpt-image-2",
    quality: "high",
    poseQa: false,
    analysisCostUsd: 0,
  });
  assertEquals(singlePoseGptImage2, 0.284);

  // 6 poses with gpt-image-2.5-flare (cheaper: 0.16/img), medium quality (0.9x), QA on (6 * 0.005, covers DNA), actual analysis $0.025
  // 0.025 + 6 * (0.16 * 0.9) + 6 * 0.005 = 0.025 + 0.864 + 0.03 = 0.919
  const flareWithQa = estimateJobCostUsd({
    posesCount: 6,
    imageModel: "gpt-image-2.5-flare",
    quality: "medium",
    poseQa: true,
    analysisCostUsd: 0.025,
  });
  assertEquals(flareWithQa, 0.919);

  // 0 poses returns only analysis cost (no per-pose QA or DNA check)
  const zeroPoses = estimateJobCostUsd({
    posesCount: 0,
    imageModel: "gpt-image-2",
    analysisCostUsd: 0.04,
  });
  assertEquals(zeroPoses, 0.04);

  // adminRates scaling: gpt-image-2 public rate imageOutput is 50 ($0.28/img).
  // With admin rate snapshot of imageOutput: 25, price scales down to $0.14/img.
  // 6 poses at high quality with default analysis $0.03 and the DNA check = 0.03 + 6 * 0.14 + 0.024 = 0.894 (vs 1.734).
  const adminDerivedEstimate = estimateJobCostUsd({
    posesCount: 6,
    imageModel: "gpt-image-2",
    quality: "high",
    poseQa: false,
    adminRates: {
      "gpt-image-2": { imageOutput: 25 },
    },
  });
  assertEquals(adminDerivedEstimate, 0.894);

  // analysisCostUsd: null (e.g. query failed) falls back to default $0.03 analysis allowance (+ 0.004 DNA check)
  const failedAnalysisLoad = estimateJobCostUsd({
    posesCount: 1,
    imageModel: "gpt-image-2",
    quality: "high",
    poseQa: false,
    analysisCostUsd: null,
  });
  assertEquals(failedAnalysisLoad, 0.314);
});

Deno.test("vision cost calculates Meta Muse Ember 1.0 Standard rates and cached tokens", () => {
  const calculated = extractVisionUsageAndCost({
    usage: { input_tokens: 30000, output_tokens: 9000, input_tokens_details: { cached_tokens: 10000 } },
  }, "meta", "muse-ember-1.0");
  assertEquals(calculated.cachedTok, 10000);
  // 20000 uncached * $0.10 + 10000 cached * $0.004 + 9000 output * $0.50 per 1M (Meta pricing, up to 200K input).
  assertAlmostEquals(calculated.costUsd, (20000 * 0.10 + 10000 * 0.004 + 9000 * 0.50) / 1_000_000, 1e-8);
  assertEquals(calculated.costSource, "estimated_public_rates_2026-11");
});
