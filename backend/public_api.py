"""Public catalog API. Served on https://aistudio-api.youthnic.shop.

Reads SKU generation images, shoot details, and the QC reports the studio
already stored. It does not generate images and it does not re-run vision QA.
"""

from typing import Annotated

from fastapi import Depends, FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.security import APIKeyHeader, HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, Field

from catalog_access import AuthContext, allow_request
from catalog_store import PostgresCatalogStore
from main import begin_api_activity, end_api_activity

PUBLIC_API_BASE = "https://aistudio-api.youthnic.shop"
DESCRIPTION = """
Read SKU generation images, shoot details, and QC reports from Youthnic AI Studio.

**Base URL:** `https://aistudio-api.youthnic.shop`

## Authentication

Create an API key in the studio under **Administration → API access**. Send it on every call:

`Authorization: Bearer ysk_...`

or

`X-Api-Key: ysk_...`

A key lasts until the expiry chosen in Administration. **Never** means it lasts until you revoke it. Exchange a key for a session (`POST /v1/sessions`, 1–72 hours, default 12, or `ttl_hours: null` for never).
Later calls can use `Authorization: Bearer yss_...`. A session cannot mint another session.
The key and the session token are shown once, at creation.

## What you get

`GET /v1/skus` lists SKUs that have a generation. `GET /v1/skus/{sku}` returns the product
details, the latest shoot, its pose images, and the QC report. `GET /v1/jobs/{job_id}` is
one generation run. Image URLs are signed for one hour when the file is in Firebase Storage.

QC is the verdict already stored by the studio (DNA consistency, pose QA, human approval,
and catalog review). This API does not generate images and does not re-run vision QA.

Interactive schema: `/docs` and `/redoc`.
"""

bearer_scheme = HTTPBearer(auto_error=False, description="API key (ysk_) or session (yss_).")
api_key_header = APIKeyHeader(name="X-Api-Key", auto_error=False, description="API key (ysk_).")


class SkuSummary(BaseModel):
    sku: str
    job_count: int
    latest_status: str
    latest_job_id: str
    updated_at: str | None = None


class SkuList(BaseModel):
    skus: list[SkuSummary]
    limit: int
    offset: int


class ProductDetails(BaseModel):
    sku: str
    name: str
    product_details: str
    category: str
    garment_family: str
    color_label: str


class JobOut(BaseModel):
    job_id: str
    session_id: str
    sku: str
    name: str
    status: str
    model: str
    provider: str
    quality: str
    aspect_ratio: str
    image_size: str
    total_poses: int
    completed_poses: int
    failed_poses: int
    error_code: str
    error_message: str
    created_at: str | None = None
    started_at: str | None = None
    completed_at: str | None = None
    updated_at: str | None = None


class ImageOut(BaseModel):
    pose_index: int
    pose_type: str
    title: str
    status: str
    qa_status: str
    image_url: str | None = None
    url_expires_in_seconds: int | None = None


class DnaOut(BaseModel):
    passed: bool | None = None
    score: float | int | None = None
    unavailable: bool = False
    scores: dict = Field(default_factory=dict)


class QcFrame(BaseModel):
    pose_index: int
    pose_type: str
    title: str
    image_status: str
    qa_status: str
    approval_status: str
    approval_notes: str
    attempt_count: int
    score: float | int | None = None
    outcome: str
    failed_checks: list[str]
    reason: str
    anatomical_defect: bool
    dna: DnaOut


class CatalogReview(BaseModel):
    work_item_id: str
    request_code: str
    color_label: str
    qc_status: str
    workflow_stage: str
    generation_status: str
    listing_status: str
    final_approved_at: str | None = None
    generation_job_id: str | None = None


class QcReport(BaseModel):
    source: str
    note: str
    frame_count: int
    passed_count: int
    needs_review_count: int
    rejected_count: int
    frames: list[QcFrame]
    catalog_reviews: list[CatalogReview]


class SkuDetail(BaseModel):
    sku: str
    details: ProductDetails
    job: JobOut
    jobs: list[JobOut] = Field(default_factory=list)
    images: list[ImageOut]
    qc: QcReport


class JobDetail(BaseModel):
    sku: str
    details: ProductDetails
    job: JobOut
    images: list[ImageOut]
    qc: QcReport


class ImagesOut(BaseModel):
    sku: str
    job_id: str
    images: list[ImageOut]


class QcOut(BaseModel):
    sku: str
    job_id: str
    qc: QcReport


class SessionIn(BaseModel):
    label: str = Field(default="", max_length=80)
    ttl_hours: int | None = 12

    def model_post_init(self, _context: object) -> None:
        if self.ttl_hours is not None and not 1 <= self.ttl_hours <= 72:
            raise ValueError("Session lifetime must be between 1 and 72 hours, or never.")


class SessionOut(BaseModel):
    session_token: str
    token_type: str
    session_id: str
    token_prefix: str
    expires_at: str | None = None
    label: str


class MeOut(BaseModel):
    organization_id: str
    credential_id: str
    auth_type: str
    api_key_id: str
    name: str
    scopes: list[str]


def create_catalog_app(store=None) -> FastAPI:
    app = FastAPI(
        title="Youthnic AI Studio Catalog API",
        version="1.0.0",
        description=DESCRIPTION,
        servers=[{"url": PUBLIC_API_BASE, "description": "Production"}],
        docs_url="/docs",
        redoc_url="/redoc",
        openapi_url="/openapi.json",
        swagger_ui_parameters={"persistAuthorization": True},
    )
    app.state.store = store or PostgresCatalogStore()
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_credentials=False,
        allow_methods=["GET", "POST", "OPTIONS"],
        allow_headers=["Authorization", "X-Api-Key", "Content-Type"],
    )

    @app.middleware("http")
    async def hold_database_pool(request: Request, call_next):
        tracked = (request.url.path or "").startswith("/v1")
        if tracked:
            begin_api_activity()
        try:
            return await call_next(request)
        finally:
            if tracked:
                end_api_activity()

    def require_auth(
        request: Request,
        bearer: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer_scheme)],
        api_key: Annotated[str | None, Depends(api_key_header)],
    ) -> AuthContext:
        token = (api_key or "").strip()
        if not token and bearer is not None:
            token = bearer.credentials.strip()
        auth = request.app.state.store.authenticate(token)
        if auth is None:
            raise HTTPException(status_code=401, detail="Invalid or missing API key or session.")
        if "catalog.read" not in auth.scopes:
            raise HTTPException(status_code=403, detail="This credential cannot read the catalog.")
        if not allow_request(auth.credential_id):
            raise HTTPException(status_code=429, detail="Rate limit exceeded. Retry in a minute.")
        request.app.state.store.touch(auth)
        return auth

    @app.get("/", include_in_schema=False)
    def root():
        return {
            "service": "Youthnic AI Studio Catalog API",
            "version": "1.0.0",
            "base_url": PUBLIC_API_BASE,
            "docs": "/docs",
            "redoc": "/redoc",
            "openapi": "/openapi.json",
        }

    @app.get("/health", include_in_schema=False)
    def health():
        return {"status": "ok", "service": "catalog-api"}

    @app.get("/v1/me", response_model=MeOut, summary="Who this key or session belongs to")
    def me(auth: Annotated[AuthContext, Depends(require_auth)]):
        return {
            "organization_id": auth.organization_id,
            "credential_id": auth.credential_id,
            "auth_type": auth.kind,
            "api_key_id": auth.api_key_id,
            "name": auth.name,
            "scopes": list(auth.scopes),
        }

    @app.post("/v1/sessions", response_model=SessionOut, summary="Exchange an API key for a session")
    def create_session(
        request: Request,
        auth: Annotated[AuthContext, Depends(require_auth)],
        body: SessionIn | None = None,
    ):
        body = body or SessionIn()
        try:
            payload = request.app.state.store.create_session(auth, body.label, body.ttl_hours)
        except PermissionError as exc:
            raise HTTPException(status_code=403, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        return JSONResponse(payload, headers={"Cache-Control": "no-store"})

    @app.get("/v1/skus", response_model=SkuList, summary="List SKUs that have generations")
    def list_skus(
        request: Request,
        auth: Annotated[AuthContext, Depends(require_auth)],
        q: str = Query(default="", max_length=200, description="Match a SKU code or product title."),
        limit: int = Query(default=20, ge=1, le=100),
        offset: int = Query(default=0, ge=0, le=10000),
    ):
        return request.app.state.store.list_skus(auth.organization_id, q, limit, offset)

    @app.get("/v1/skus/{sku}/images", response_model=ImagesOut, summary="Pose images for a SKU")
    def sku_images(sku: str, request: Request, auth: Annotated[AuthContext, Depends(require_auth)]):
        bundle = _sku(request, auth, sku)
        return {"sku": bundle["sku"], "job_id": bundle["job"]["job_id"], "images": bundle["images"]}

    @app.get("/v1/skus/{sku}/qc", response_model=QcOut, summary="QC report for a SKU's latest shoot")
    def sku_qc(sku: str, request: Request, auth: Annotated[AuthContext, Depends(require_auth)]):
        bundle = _sku(request, auth, sku)
        return {"sku": bundle["sku"], "job_id": bundle["job"]["job_id"], "qc": bundle["qc"]}

    @app.get("/v1/skus/{sku}", response_model=SkuDetail, summary="SKU details, images, and QC")
    def sku_detail(sku: str, request: Request, auth: Annotated[AuthContext, Depends(require_auth)]):
        return _sku(request, auth, sku)

    @app.get("/v1/jobs/{job_id}/images", response_model=ImagesOut, summary="Pose images for one generation")
    def job_images(job_id: str, request: Request, auth: Annotated[AuthContext, Depends(require_auth)]):
        bundle = _job(request, auth, job_id)
        return {"sku": bundle["sku"], "job_id": bundle["job"]["job_id"], "images": bundle["images"]}

    @app.get("/v1/jobs/{job_id}/qc", response_model=QcOut, summary="QC report for one generation")
    def job_qc(job_id: str, request: Request, auth: Annotated[AuthContext, Depends(require_auth)]):
        bundle = _job(request, auth, job_id)
        return {"sku": bundle["sku"], "job_id": bundle["job"]["job_id"], "qc": bundle["qc"]}

    @app.get("/v1/jobs/{job_id}", response_model=JobDetail, summary="One generation's details, images, and QC")
    def job_detail(job_id: str, request: Request, auth: Annotated[AuthContext, Depends(require_auth)]):
        return _job(request, auth, job_id)

    return app


def _clean_sku(sku: str) -> str:
    sku = sku.strip()
    if not sku or len(sku) > 200 or "/" in sku:
        raise HTTPException(status_code=404, detail="No generation was found for this SKU.")
    return sku


def _sku(request: Request, auth: AuthContext, sku: str) -> dict:
    bundle = request.app.state.store.get_sku(auth.organization_id, _clean_sku(sku))
    if not bundle:
        raise HTTPException(status_code=404, detail="No generation was found for this SKU.")
    return bundle


def _job(request: Request, auth: AuthContext, job_id: str) -> dict:
    job_id = job_id.strip()
    if not job_id or len(job_id) > 80:
        raise HTTPException(status_code=404, detail="Generation not found.")
    bundle = request.app.state.store.get_job(auth.organization_id, job_id)
    if not bundle:
        raise HTTPException(status_code=404, detail="Generation not found.")
    return bundle


app = create_catalog_app()
