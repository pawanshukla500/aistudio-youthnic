import json

import pytest
from fastapi.testclient import TestClient

from catalog_access import (
    TOKEN_SHA256_FIXTURE,
    allow_request,
    generation_bundle,
    poses_for_job,
    public_sku,
    reset_rate_limits,
    resolve_image_url,
    token_digest,
    token_kind,
)
from public_api import create_catalog_app


def _job():
    return {
        "job_id": "job_1",
        "session_id": "sess",
        "sku_name": "Red kurti",
        "sku_id": "YN-KURTI-1",
        "status": "completed",
        "model": "gpt-image-2.6-sunburst",
        "provider": "openai",
        "quality": "medium",
        "aspect_ratio": "3:4",
        "image_size": "1536x2048",
        "total_poses": 6,
        "completed_poses": 6,
        "failed_poses": 0,
        "error_code": "",
        "error_message": "",
        "created_at": "2026-12-17T00:00:00Z",
        "started_at": None,
        "completed_at": "2026-12-17T00:10:00Z",
        "updated_at": "2026-12-17T00:10:00Z",
        "product_details": "Red kurti with gold butti",
        "category": "ethnic/fusion",
        "garment_family": "kurta_or_kurti_set",
        "full_prompt": "secret prompt",
    }


def _pose(job_id="job_1", index=1, qa_status="automatically_verified"):
    return {
        "generation_id": f"{job_id}:pose:{index}",
        "pose_index": index,
        "pose_type": "front",
        "title": "Full front",
        "status": "completed",
        "qa_status": qa_status,
        "approval_status": "pending",
        "approval_notes": "",
        "attempt_count": 1,
        "output_url": f"https://stored.example/{index}.jpg",
        "storage_path": f"org/{index}.jpg",
        "storage_backend": "firebase",
        "updated_at": "2026-12-17T00:10:00Z",
        "generation_data": {"jobId": job_id, "prompt": "secret prompt"},
        "qa_payload": {
            "score": 96,
            "outcome": qa_status,
            "reason": "ok",
            "failed": [],
            "correction": "secret correction",
            "dna": {"pass": True, "score": 96, "scores": {"color": 97, "shape": 95}},
        },
        "full_prompt": "secret prompt",
    }


def _bundle():
    work = {
        "id": "w1",
        "request_code": "R1",
        "color_label": "Red",
        "qc_status": "passed",
        "workflow_stage": "listing",
        "generation_status": "completed",
        "listing_status": "not_required",
        "final_approved_at": None,
        "generation_job_id": "job_1",
    }
    bundle = generation_bundle(_job(), [_pose(), _pose("job_2", 1, "rejected_by_qa")], [work], lambda path: f"https://signed.example/{path}", include_unowned=True)
    bundle["jobs"] = [bundle["job"]]
    return bundle


class FakeStore:
    def __init__(self):
        self.touched = []

    def authenticate(self, token):
        from catalog_access import AuthContext

        if token == "ysk_" + ("a" * 20):
            return AuthContext("api_key", "k1", "org-1", "k1", "erp", ("catalog.read",))
        if token == "yss_" + ("b" * 20):
            return AuthContext("session", "s1", "org-1", "k1", "erp", ("catalog.read",))
        if token == "ysk_" + ("c" * 20):
            return AuthContext("api_key", "k2", "org-1", "k2", "narrow", ())
        return None

    def touch(self, auth):
        self.touched.append(auth.credential_id)

    def create_session(self, auth, label, ttl_hours):
        if auth.kind != "api_key":
            raise PermissionError("Create a session with the API key, not with another session.")
        return {
            "session_token": "yss_" + ("d" * 20),
            "token_type": "bearer",
            "session_id": "s2",
            "token_prefix": "yss_dddddddd",
            "expires_at": "2026-12-18T00:00:00Z",
            "label": label,
        }

    def list_skus(self, organization_id, query, limit, offset):
        assert organization_id == "org-1"
        return {
            "skus": [{
                "sku": "YN-KURTI-1",
                "job_count": 1,
                "latest_status": "completed",
                "latest_job_id": "job_1",
                "updated_at": "2026-12-17T00:10:00Z",
            }],
            "limit": limit,
            "offset": offset,
        }

    def get_sku(self, organization_id, sku):
        assert organization_id == "org-1"
        if sku.lower() == "missing":
            return None
        return _bundle()

    def get_job(self, organization_id, job_id):
        assert organization_id == "org-1"
        if job_id == "job_missing":
            return None
        bundle = _bundle()
        bundle.pop("jobs", None)
        return bundle


@pytest.fixture()
def client():
    reset_rate_limits()
    return TestClient(create_catalog_app(FakeStore()))


def test_token_digest_matches_the_admin_hasher():
    token, digest = TOKEN_SHA256_FIXTURE
    assert token_digest(token) == digest
    assert token_kind("ysk_short") is None
    assert token_kind("ysk_" + "a" * 16) == "api_key"
    assert token_kind("yss_" + "b" * 16) == "session"


def test_public_sku_prefers_a_real_code_over_the_title():
    assert public_sku("YN-KURTI-1", "Red kurti") == "YN-KURTI-1"
    assert public_sku("7d56360f-2c96-4eb2-923e-f22b7fe36605", "Red kurti") == "Red kurti"
    assert public_sku("", "Red kurti") == "Red kurti"


def test_a_rerun_keeps_each_jobs_poses_and_hides_prompts():
    poses = [_pose("job_1", 1), _pose("job_1", 2), _pose("job_2", 1)]
    assert [pose["pose_index"] for pose in poses_for_job(poses, "job_1", include_unowned=False)] == [1, 2]
    bundle = _bundle()
    blob = json.dumps(bundle)
    assert "secret" not in blob
    assert bundle["sku"] == "YN-KURTI-1"
    assert bundle["details"]["name"] == "Red kurti"
    assert bundle["images"][0]["image_url"] == "https://signed.example/org/1.jpg"
    assert bundle["images"][0]["url_expires_in_seconds"] == 3600
    assert bundle["qc"]["passed_count"] == 1
    assert bundle["qc"]["catalog_reviews"][0]["qc_status"] == "passed"
    assert resolve_image_url({**_pose(), "storage_backend": "supabase"}, lambda path: "https://signed") == "https://stored.example/1.jpg"


def test_catalog_routes_require_a_key_and_return_sku_qc(client):
    key = {"X-Api-Key": "ysk_" + ("a" * 20)}
    assert client.get("/v1/skus").status_code == 401
    assert client.get("/health").json()["service"] == "catalog-api"
    assert client.get("/v1/me", headers=key).json()["organization_id"] == "org-1"
    listed = client.get("/v1/skus?q=YN", headers=key)
    assert listed.status_code == 200
    assert listed.json()["skus"][0]["sku"] == "YN-KURTI-1"
    detail = client.get("/v1/skus/YN-KURTI-1", headers=key)
    assert detail.status_code == 200
    body = detail.json()
    assert body["images"][0]["image_url"].startswith("https://signed.example/")
    assert body["qc"]["source"] == "stored"
    assert client.get("/v1/skus/YN-KURTI-1/qc", headers=key).json()["qc"]["passed_count"] == 1
    assert client.get("/v1/skus/missing", headers=key).status_code == 404
    assert client.get("/v1/jobs/job_missing", headers=key).status_code == 404
    assert client.get("/v1/skus", headers={"X-Api-Key": "ysk_" + ("c" * 20)}).status_code == 403
    session = client.post("/v1/sessions", headers=key, json={"label": "erp", "ttl_hours": 12})
    assert session.status_code == 200
    assert session.json()["session_token"].startswith("yss_")
    assert session.headers["cache-control"] == "no-store"
    denied = client.post("/v1/sessions", headers={"Authorization": "Bearer " + "yss_" + ("b" * 20)})
    assert denied.status_code == 403
    schema = client.get("/openapi.json").json()
    assert schema["info"]["title"] == "Youthnic AI Studio Catalog API"
    assert "/v1/skus/{sku}" in schema["paths"]
    assert "/v1/skus/{sku}/qc" in schema["paths"]


def test_rate_limit_is_per_credential(client):
    reset_rate_limits()
    for _ in range(120):
        assert allow_request("k1")
    response = client.get("/v1/me", headers={"X-Api-Key": "ysk_" + ("a" * 20)})
    assert response.status_code == 429


def test_public_host_serves_the_catalog_api_and_the_orchestrator_stays_internal():
    from main import app as orchestrator
    from server import app as dispatched

    internal = TestClient(orchestrator)
    assert internal.get("/v1/skus").status_code == 404
    assert internal.get("/").json()["service"] == "Youthnic AI Fashion Studio Orchestration API"

    public = TestClient(dispatched, base_url="http://aistudio-api.youthnic.shop")
    body = public.get("/").json()
    assert body["service"] == "Youthnic AI Studio Catalog API"
    assert body["docs"] == "/docs"
    private = TestClient(dispatched, base_url="http://fastapi.railway.internal")
    assert private.get("/").json()["service"] == "Youthnic AI Fashion Studio Orchestration API"
