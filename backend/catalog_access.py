"""Pure catalog-API rules: token digests, SKU labels, QC shaping, and rate limits.

The SQL in catalog_store.PUBLIC_SKU must stay the same rule as public_sku().
"""

from __future__ import annotations

import hashlib
import re
import secrets
import time
from collections import deque
from dataclasses import dataclass
from typing import Callable

PASSING_QA = {"automatically_verified", "human_approved"}
REJECTED_QA = {"rejected_by_qa", "human_rejected", "failed"}
DNA_SCORE_KEYS = ("shape", "color", "material", "logo", "details")
_UUID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.I)
_BUCKETS: dict[str, deque[float]] = {}

TOKEN_SHA256_FIXTURE = ("ysk_test", "8e7990a6a077111ef9339e8ff98151a20fa0254647146b3c1acb7696a81b9f64")


@dataclass(frozen=True)
class AuthContext:
    kind: str
    credential_id: str
    organization_id: str
    api_key_id: str
    name: str
    scopes: tuple[str, ...]


def token_digest(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def mint_token(prefix: str) -> str:
    return prefix + secrets.token_urlsafe(32)


def token_kind(token: str) -> str | None:
    if token.startswith("ysk_") and len(token) >= 20:
        return "api_key"
    if token.startswith("yss_") and len(token) >= 20:
        return "session"
    return None


def clamp_ttl_hours(value: int | None) -> int | None:
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, int) or value < 1 or value > 72:
        raise ValueError("Session lifetime must be between 1 and 72 hours, or never.")
    return value


def allow_request(credential_id: str, *, limit: int = 120, window_seconds: float = 60) -> bool:
    now = time.monotonic()
    bucket = _BUCKETS.setdefault(credential_id, deque())
    while bucket and now - bucket[0] >= window_seconds:
        bucket.popleft()
    if len(bucket) >= limit:
        return False
    bucket.append(now)
    return True


def reset_rate_limits() -> None:
    _BUCKETS.clear()


def public_sku(sku_id: str, sku_name: str) -> str:
    code = (sku_id or "").strip()
    if code and not _UUID.match(code):
        return code
    return (sku_name or "").strip()


def like_contains(value: str) -> str:
    escaped = value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return f"%{escaped}%"


def pose_owner_job_id(pose: dict) -> str:
    data = pose.get("generation_data")
    if isinstance(data, dict):
        job_id = str(data.get("jobId") or "").strip()
        if job_id:
            return job_id
    generation_id = str(pose.get("generation_id") or "")
    if ":pose:" in generation_id:
        return generation_id.split(":pose:", 1)[0]
    return ""


def poses_for_job(poses: list[dict], job_id: str, *, include_unowned: bool) -> list[dict]:
    owned = [pose for pose in poses if pose_owner_job_id(pose) == job_id]
    chosen = owned if owned else ([pose for pose in poses if not pose_owner_job_id(pose)] if include_unowned else [])
    best: dict[int, dict] = {}
    for pose in chosen:
        index = int(pose.get("pose_index") or 0)
        current = best.get(index)
        if current is None or str(pose.get("updated_at") or "") >= str(current.get("updated_at") or ""):
            best[index] = pose
    return [best[index] for index in sorted(best)]


def _iso(value) -> str | None:
    if value is None or value == "":
        return None
    if hasattr(value, "isoformat"):
        text = value.isoformat()
        return text.replace("+00:00", "Z") if text.endswith("+00:00") else text
    return str(value)


def resolve_image_url(pose: dict, sign: Callable[[str], str] | None) -> str | None:
    stored = str(pose.get("output_url") or "").strip() or None
    path = str(pose.get("storage_path") or "").strip()
    backend = str(pose.get("storage_backend") or "firebase").strip().lower() or "firebase"
    if sign and path and not path.startswith(("http://", "https://")) and backend == "firebase":
        try:
            signed = str(sign(path) or "").strip()
        except Exception:
            signed = ""
        if signed.startswith(("http://", "https://")):
            return signed
    return stored


def image_record(pose: dict, image_url: str | None) -> dict:
    stored = str(pose.get("output_url") or "").strip()
    return {
        "pose_index": int(pose.get("pose_index") or 0),
        "pose_type": str(pose.get("pose_type") or ""),
        "title": str(pose.get("title") or ""),
        "status": str(pose.get("status") or ""),
        "qa_status": str(pose.get("qa_status") or ""),
        "image_url": image_url,
        "url_expires_in_seconds": 3600 if image_url and image_url != stored else None,
    }


def qc_frame(pose: dict) -> dict:
    payload = pose.get("qa_payload") if isinstance(pose.get("qa_payload"), dict) else {}
    dna = payload.get("dna") if isinstance(payload.get("dna"), dict) else {}
    raw_scores = dna.get("scores") if isinstance(dna.get("scores"), dict) else {}
    if not raw_scores and isinstance(payload.get("scores"), dict):
        raw_scores = payload["scores"]
    scores = {key: raw_scores[key] for key in DNA_SCORE_KEYS if key in raw_scores and raw_scores[key] is not None}
    failed = payload.get("failed") if isinstance(payload.get("failed"), list) else []
    return {
        "pose_index": int(pose.get("pose_index") or 0),
        "pose_type": str(pose.get("pose_type") or ""),
        "title": str(pose.get("title") or ""),
        "image_status": str(pose.get("status") or ""),
        "qa_status": str(pose.get("qa_status") or ""),
        "approval_status": str(pose.get("approval_status") or ""),
        "approval_notes": str(pose.get("approval_notes") or ""),
        "attempt_count": int(pose.get("attempt_count") or 0),
        "score": payload.get("score"),
        "outcome": str(payload.get("outcome") or ""),
        "failed_checks": [str(item) for item in failed[:12]],
        "reason": str(payload.get("reason") or "")[:500],
        "anatomical_defect": bool(payload.get("anatomicalDefectDetected")),
        "dna": {
            "passed": dna.get("pass") if "pass" in dna else dna.get("passed"),
            "score": dna.get("score"),
            "unavailable": bool(dna.get("unavailable")),
            "scores": scores,
        },
    }


def qc_report(frames: list[dict], work_items: list[dict]) -> dict:
    return {
        "source": "stored",
        "note": "QC results are the verdicts already recorded by the studio. This API does not re-run image QA.",
        "frame_count": len(frames),
        "passed_count": sum(1 for frame in frames if frame["qa_status"] in PASSING_QA),
        "needs_review_count": sum(1 for frame in frames if frame["qa_status"] == "requires_human_review"),
        "rejected_count": sum(1 for frame in frames if frame["qa_status"] in REJECTED_QA),
        "frames": frames,
        "catalog_reviews": [
            {
                "work_item_id": str(item.get("id") or ""),
                "request_code": str(item.get("request_code") or ""),
                "color_label": str(item.get("color_label") or ""),
                "qc_status": str(item.get("qc_status") or ""),
                "workflow_stage": str(item.get("workflow_stage") or ""),
                "generation_status": str(item.get("generation_status") or ""),
                "listing_status": str(item.get("listing_status") or ""),
                "final_approved_at": _iso(item.get("final_approved_at")),
                "generation_job_id": str(item.get("generation_job_id") or "") or None,
            }
            for item in work_items
        ],
    }


def public_job(row: dict) -> dict:
    sku_name = str(row.get("sku_name") or "")
    sku_id = str(row.get("sku_id") or "")
    return {
        "job_id": str(row.get("job_id") or ""),
        "session_id": str(row.get("session_id") or ""),
        "sku": public_sku(sku_id, sku_name),
        "name": sku_name,
        "status": str(row.get("status") or ""),
        "model": str(row.get("model") or ""),
        "provider": str(row.get("provider") or ""),
        "quality": str(row.get("quality") or ""),
        "aspect_ratio": str(row.get("aspect_ratio") or ""),
        "image_size": str(row.get("image_size") or ""),
        "total_poses": int(row.get("total_poses") or 0),
        "completed_poses": int(row.get("completed_poses") or 0),
        "failed_poses": int(row.get("failed_poses") or 0),
        "error_code": str(row.get("error_code") or ""),
        "error_message": str(row.get("error_message") or "")[:300],
        "created_at": _iso(row.get("created_at")),
        "started_at": _iso(row.get("started_at")),
        "completed_at": _iso(row.get("completed_at")),
        "updated_at": _iso(row.get("updated_at")),
    }


def generation_bundle(job: dict, poses: list[dict], work_items: list[dict], sign: Callable[[str], str] | None, *, include_unowned: bool) -> dict:
    selected = poses_for_job(poses, str(job.get("job_id") or ""), include_unowned=include_unowned)
    images = []
    frames = []
    for pose in selected:
        url = resolve_image_url(pose, sign)
        images.append(image_record(pose, url))
        frames.append(qc_frame(pose))
    view = public_job(job)
    color = next((str(item.get("color_label") or "") for item in work_items if item.get("color_label")), "")
    return {
        "sku": view["sku"],
        "details": {
            "sku": view["sku"],
            "name": view["name"],
            "product_details": str(job.get("product_details") or "")[:2000],
            "category": str(job.get("category") or ""),
            "garment_family": str(job.get("garment_family") or ""),
            "color_label": color,
        },
        "job": view,
        "images": images,
        "qc": qc_report(frames, work_items),
    }
