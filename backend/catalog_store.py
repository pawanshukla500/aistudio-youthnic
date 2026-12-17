"""Postgres reads and credential checks for the public catalog API."""

from __future__ import annotations

import logging

from catalog_access import (
    AuthContext,
    clamp_ttl_hours,
    generation_bundle,
    like_contains,
    mint_token,
    public_job,
    token_digest,
    token_kind,
)
from config import settings
from database import get_db

logger = logging.getLogger(__name__)

# Same rule as catalog_access.public_sku: a non-UUID skuId is the code, otherwise the title.
PUBLIC_SKU = """
CASE
  WHEN btrim(COALESCE(job_data->>'skuId', '')) <> ''
   AND job_data->>'skuId' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  THEN btrim(job_data->>'skuId')
  ELSE btrim(sku_name)
END
"""

JOB_COLUMNS = f"""
  job_id, session_id, sku_name, status, model, provider, quality, aspect_ratio, image_size,
  total_poses, completed_poses, failed_poses, error_code, error_message,
  created_at, started_at, completed_at, updated_at,
  COALESCE(job_data->>'skuId', '') AS sku_id,
  COALESCE(job_data->>'productDetails', '') AS product_details,
  COALESCE(job_data->>'category', '') AS category,
  COALESCE(
    NULLIF(job_data->>'garmentFamily', ''),
    NULLIF(job_data->>'garment_family', ''),
    NULLIF(job_data#>>'{{productIdentity,garmentFamily}}', ''),
    NULLIF(job_data#>>'{{productIdentity,garment_family}}', ''),
    ''
  ) AS garment_family,
  {PUBLIC_SKU} AS sku_code
"""

POSE_COLUMNS = """
  generation_id, session_id, pose_index, pose_type, title, status, qa_status, qa_payload,
  approval_status, approval_notes, output_url, storage_path, storage_backend,
  attempt_count, generation_data, updated_at
"""


def _signer(path: str) -> str:
    if not (settings.FIREBASE_SERVICE_ACCOUNT or "").strip():
        return ""
    from firebase_service import generate_signed_url
    return generate_signed_url(path, expiration_seconds=3600)


class PostgresCatalogStore:
    # shortcut: every call looks the digest up in Postgres; cache hot digests if one key exceeds the rate limit.

    def authenticate(self, token: str) -> AuthContext | None:
        kind = token_kind(token or "")
        if not kind:
            return None
        digest = token_digest(token)
        with get_db() as conn:
            with conn.cursor() as cur:
                if kind == "api_key":
                    cur.execute(
                        """
                        SELECT id, organization_id, name, scopes
                        FROM public.organization_api_keys
                        WHERE key_hash = %s AND revoked_at IS NULL
                          AND (expires_at IS NULL OR expires_at > now())
                        """,
                        (digest,),
                    )
                    row = cur.fetchone()
                    if not row:
                        return None
                    return AuthContext(
                        kind="api_key",
                        credential_id=str(row["id"]),
                        organization_id=str(row["organization_id"]),
                        api_key_id=str(row["id"]),
                        name=str(row["name"] or ""),
                        scopes=tuple(row["scopes"] or []),
                    )
                cur.execute(
                    """
                    SELECT s.id, s.organization_id, s.api_key_id, k.name, k.scopes
                    FROM public.organization_api_sessions s
                    JOIN public.organization_api_keys k ON k.id = s.api_key_id
                    WHERE s.token_hash = %s
                      AND s.revoked_at IS NULL
                      AND (s.expires_at IS NULL OR s.expires_at > now())
                      AND k.revoked_at IS NULL
                      AND (k.expires_at IS NULL OR k.expires_at > now())
                    """,
                    (digest,),
                )
                row = cur.fetchone()
                if not row:
                    return None
                return AuthContext(
                    kind="session",
                    credential_id=str(row["id"]),
                    organization_id=str(row["organization_id"]),
                    api_key_id=str(row["api_key_id"]),
                    name=str(row["name"] or ""),
                    scopes=tuple(row["scopes"] or []),
                )

    def touch(self, auth: AuthContext) -> None:
        table = "organization_api_keys" if auth.kind == "api_key" else "organization_api_sessions"
        try:
            with get_db() as conn:
                with conn.cursor() as cur:
                    cur.execute(
                        f"UPDATE public.{table} SET last_used_at = now() WHERE id = %s",
                        (auth.credential_id,),
                    )
        except Exception:
            logger.warning("Could not record catalog API use for %s", auth.credential_id, exc_info=True)

    def create_session(self, auth: AuthContext, label: str, ttl_hours: int | None) -> dict:
        if auth.kind != "api_key":
            raise PermissionError("Create a session with the API key, not with another session.")
        hours = clamp_ttl_hours(ttl_hours)
        label = (label or "").strip()[:80]
        token = mint_token("yss_")
        with get_db() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    SELECT COUNT(*) AS n
                    FROM public.organization_api_sessions
                    WHERE organization_id = %s AND revoked_at IS NULL
                      AND (expires_at IS NULL OR expires_at > now())
                    """,
                    (auth.organization_id,),
                )
                if int(cur.fetchone()["n"]) >= 50:
                    raise ValueError("This organization already has 50 live sessions. Revoke one in Administration.")
                if hours is None:
                    cur.execute(
                        """
                        INSERT INTO public.organization_api_sessions
                          (organization_id, api_key_id, token_hash, token_prefix, label, expires_at)
                        VALUES (%s, %s, %s, %s, %s, NULL)
                        RETURNING id, expires_at, token_prefix
                        """,
                        (auth.organization_id, auth.api_key_id, token_digest(token), token[:12], label),
                    )
                else:
                    cur.execute(
                        """
                        INSERT INTO public.organization_api_sessions
                          (organization_id, api_key_id, token_hash, token_prefix, label, expires_at)
                        VALUES (%s, %s, %s, %s, %s, now() + make_interval(hours => %s))
                        RETURNING id, expires_at, token_prefix
                        """,
                        (auth.organization_id, auth.api_key_id, token_digest(token), token[:12], label, hours),
                    )
                row = cur.fetchone()
        expires = row["expires_at"]
        return {
            "session_token": token,
            "token_type": "bearer",
            "session_id": str(row["id"]),
            "token_prefix": str(row["token_prefix"]),
            "expires_at": None if expires is None else expires.isoformat().replace("+00:00", "Z") if hasattr(expires, "isoformat") else str(expires),
            "label": label,
        }

    def list_skus(self, organization_id: str, query: str, limit: int, offset: int) -> dict:
        text = (query or "").strip()
        pattern = like_contains(text) if text else "%"
        with get_db() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    f"""
                    WITH labeled AS (
                      SELECT job_id, status, updated_at, sku_name, {PUBLIC_SKU} AS sku
                      FROM public.generation_jobs
                      WHERE org_id = %s AND btrim(sku_name) <> ''
                    )
                    SELECT sku,
                           COUNT(*)::int AS job_count,
                           MAX(updated_at) AS updated_at,
                           (ARRAY_AGG(status ORDER BY updated_at DESC))[1] AS latest_status,
                           (ARRAY_AGG(job_id ORDER BY updated_at DESC))[1] AS latest_job_id
                    FROM labeled
                    WHERE %s = '' OR sku ILIKE %s ESCAPE '\\' OR sku_name ILIKE %s ESCAPE '\\'
                    GROUP BY sku
                    ORDER BY MAX(updated_at) DESC, sku
                    LIMIT %s OFFSET %s
                    """,
                    (organization_id, text, pattern, pattern, limit, offset),
                )
                rows = cur.fetchall()
        skus = []
        for row in rows:
            updated = row["updated_at"]
            skus.append({
                "sku": str(row["sku"] or ""),
                "job_count": int(row["job_count"] or 0),
                "latest_status": str(row["latest_status"] or ""),
                "latest_job_id": str(row["latest_job_id"] or ""),
                "updated_at": updated.isoformat().replace("+00:00", "Z") if hasattr(updated, "isoformat") else (str(updated) if updated else None),
            })
        return {"skus": skus, "limit": limit, "offset": offset}

    def get_sku(self, organization_id: str, sku: str) -> dict | None:
        jobs = self._jobs(organization_id, sku=sku, job_id=None)
        if not jobs:
            return None
        return self._bundle(organization_id, jobs[0], jobs, include_unowned=True, with_history=True)

    def get_job(self, organization_id: str, job_id: str) -> dict | None:
        jobs = self._jobs(organization_id, sku=None, job_id=job_id)
        if not jobs:
            return None
        job = jobs[0]
        include_unowned = self._is_newest_session_job(organization_id, str(job["session_id"]), str(job["job_id"]))
        return self._bundle(organization_id, job, [job], include_unowned=include_unowned, with_history=False)

    def _jobs(self, organization_id: str, *, sku: str | None, job_id: str | None) -> list[dict]:
        with get_db() as conn:
            with conn.cursor() as cur:
                if job_id:
                    cur.execute(
                        f"SELECT {JOB_COLUMNS} FROM public.generation_jobs WHERE org_id = %s AND job_id = %s",
                        (organization_id, job_id),
                    )
                    row = cur.fetchone()
                    return [dict(row)] if row else []
                cur.execute(
                    f"""
                    SELECT {JOB_COLUMNS}
                    FROM public.generation_jobs
                    WHERE org_id = %s
                      AND (
                        lower({PUBLIC_SKU}) = lower(%s)
                        OR lower(btrim(sku_name)) = lower(%s)
                        OR lower(btrim(COALESCE(job_data->>'skuId', ''))) = lower(%s)
                        OR job_id IN (
                          SELECT generation_job_id FROM public.catalog_work_items
                          WHERE organization_id = %s
                            AND archived_at IS NULL
                            AND generation_job_id IS NOT NULL
                            AND lower(btrim(sku_name)) = lower(%s)
                        )
                      )
                    ORDER BY created_at DESC
                    LIMIT 20
                    """,
                    (organization_id, sku, sku, sku, organization_id, sku),
                )
                return [dict(row) for row in cur.fetchall()]

    def _is_newest_session_job(self, organization_id: str, session_id: str, job_id: str) -> bool:
        with get_db() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    SELECT job_id FROM public.generation_jobs
                    WHERE org_id = %s AND session_id = %s
                    ORDER BY created_at DESC
                    LIMIT 1
                    """,
                    (organization_id, session_id),
                )
                row = cur.fetchone()
        return bool(row) and str(row["job_id"]) == job_id

    def _bundle(self, organization_id: str, job: dict, history: list[dict], *, include_unowned: bool, with_history: bool) -> dict:
        session_ids = list({str(item["session_id"]) for item in history if item.get("session_id")})
        poses: list[dict] = []
        reviews: list[dict] = []
        with get_db() as conn:
            with conn.cursor() as cur:
                if session_ids:
                    cur.execute(
                        f"SELECT {POSE_COLUMNS} FROM public.session_generations WHERE session_id = ANY(%s)",
                        (session_ids,),
                    )
                    poses = [dict(row) for row in cur.fetchall() if str(row["session_id"]) == str(job["session_id"])]
                cur.execute(
                    """
                    SELECT id, request_code, color_label, qc_status, workflow_stage, generation_status,
                           listing_status, final_approved_at, generation_job_id
                    FROM public.catalog_work_items
                    WHERE organization_id = %s
                      AND archived_at IS NULL
                      AND (
                        generation_job_id = %s
                        OR lower(btrim(sku_name)) = lower(%s)
                      )
                    ORDER BY updated_at DESC
                    LIMIT 20
                    """,
                    (organization_id, str(job["job_id"]), str(job.get("sku_code") or job.get("sku_name") or "")),
                )
                reviews = [dict(row) for row in cur.fetchall()]
        if not with_history:
            reviews = [item for item in reviews if str(item.get("generation_job_id") or "") in ("", str(job["job_id"]))]
        bundle = generation_bundle(job, poses, reviews, _signer, include_unowned=include_unowned)
        if with_history:
            bundle["jobs"] = [
                bundle["job"] if str(item.get("job_id") or "") == str(job.get("job_id") or "") else public_job(item)
                for item in history
            ]
        return bundle
