from datetime import datetime
import logging

from fastapi import APIRouter, Depends

from app.core.exceptions import AIServiceError
from app.db.supabase_client import SupabaseRepository, get_supabase_repository
from app.models.schemas import (
    SupplierInvoiceDraft,
    SupplierInvoiceGenerationRequest,
    SupplierInvoiceGenerationResponse,
    SupplierRecommendationRequest,
    SupplierRecommendationResponse,
)
from app.services.recommendation_service import RecommendationService
from app.utils.gemini_client import GeminiClient

router = APIRouter(tags=["recommendations"])
logger = logging.getLogger(__name__)


def build_local_invoice_draft(payload: SupplierInvoiceGenerationRequest) -> dict:
    quantity = int(payload.requested_quantity)
    unit_price = float(payload.unit_price)
    cgst = float(payload.cgst)
    sgst = float(payload.sgst)
    subtotal = quantity * unit_price
    total_amount = subtotal + cgst + sgst

    request_token = "".join(ch for ch in payload.request_title if ch.isalnum()).upper()[:6] or "GEN"
    invoice_number = f"INV-{request_token}-{datetime.utcnow().strftime('%H%M%S')}"
    po_number = payload.po_number or f"PO-{datetime.utcnow().strftime('%m%d%H')}"
    item_code = payload.item_code or request_token

    return {
        "invoice": {
            "invoice_number": invoice_number,
            "po_number": po_number,
            "item_code": item_code,
            "quantity": quantity,
            "unit_price": unit_price,
            "subtotal": subtotal,
            "cgst": cgst,
            "sgst": sgst,
            "total_amount": total_amount,
            "notes": payload.notes,
            "summary": (
                f"Draft invoice prepared for {payload.request_title} from "
                f"{payload.company_name}. Generated using local fallback while AI service is unavailable."
            ),
        }
    }


def get_recommendation_service(
    repository: SupabaseRepository = Depends(get_supabase_repository),
) -> RecommendationService:
    return RecommendationService(repository=repository, gemini_client=GeminiClient())


@router.post("/recommend-suppliers", response_model=SupplierRecommendationResponse)
def recommend_suppliers(
    payload: SupplierRecommendationRequest,
    service: RecommendationService = Depends(get_recommendation_service),
) -> SupplierRecommendationResponse:
    return SupplierRecommendationResponse(recommendations=service.recommend(payload))


@router.post("/generate-supplier-invoice", response_model=SupplierInvoiceGenerationResponse)
def generate_supplier_invoice(
    payload: SupplierInvoiceGenerationRequest,
) -> SupplierInvoiceGenerationResponse:
    try:
        client = GeminiClient()
        result = client.generate_supplier_invoice(payload.model_dump())
    except AIServiceError as exc:
        logger.warning("Gemini unavailable for invoice generation, using local fallback: %s", exc.detail)
        result = build_local_invoice_draft(payload)

    return SupplierInvoiceGenerationResponse(invoice=SupplierInvoiceDraft(**result["invoice"]))
