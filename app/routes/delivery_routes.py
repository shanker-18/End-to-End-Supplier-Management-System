from fastapi import APIRouter, Depends, File, Form, UploadFile, HTTPException, Request
import logging

from app.db.supabase_client import SupabaseRepository, get_supabase_repository
from app.core.exceptions import AppError
from app.models.schemas import DeliveryUploadResponse, PaymentProofVerificationResponse, SupplierProofUploadResponse
from app.services.delivery_service import DeliveryService
from app.services.payment_proof_service import PaymentProofService
from app.utils.gemini_client import GeminiClient

router = APIRouter(tags=["delivery"])
logger = logging.getLogger(__name__)


def get_delivery_service(
    repository: SupabaseRepository = Depends(get_supabase_repository),
) -> DeliveryService:
    return DeliveryService(repository=repository, gemini_client=GeminiClient())


@router.post("/upload-delivery-note", response_model=DeliveryUploadResponse)
async def upload_delivery_note(
    invoice_id: int | None = Form(default=None),
    selected_invoice: str | None = Form(default=None),
    file: UploadFile = File(...),
    service: DeliveryService = Depends(get_delivery_service),
) -> DeliveryUploadResponse:
    try:
        if not file.filename:
            raise HTTPException(status_code=400, detail="File must have a name")
        
        logger.info(f"Receiving delivery note upload: {file.filename} ({file.content_type})")
        return await service.process_delivery_note(
            file,
            selected_invoice_id=invoice_id,
            selected_invoice_context=selected_invoice,
        )
    except AppError:
        raise
    except HTTPException:
        raise
    except Exception as exc:
        logger.error(f"Unexpected error in upload_delivery_note: {exc}", exc_info=True)
        raise HTTPException(status_code=500, detail="Failed to process delivery note")


@router.post("/upload-supplier-proof", response_model=SupplierProofUploadResponse)
async def upload_supplier_proof(
    request: Request,
    user_id: str = Form(...),
    proof_type: str = Form(...),
    file: UploadFile = File(...),
    repository: SupabaseRepository = Depends(get_supabase_repository),
) -> SupplierProofUploadResponse:
    try:
        if not file.filename:
            raise HTTPException(status_code=400, detail="File must have a name")

        file_bytes = await file.read()
        if not file_bytes:
            raise HTTPException(status_code=400, detail="Uploaded file is empty")

        auth_header = request.headers.get("Authorization", "")
        access_token = auth_header.removeprefix("Bearer ").strip() if auth_header.lower().startswith("bearer ") else None

        public_url = repository.upload_supplier_verification_proof(
            user_id=user_id,
            proof_type=proof_type,
            filename=file.filename,
            content_type=file.content_type,
            file_bytes=file_bytes,
            access_token=access_token,
        )
        return SupplierProofUploadResponse(public_url=public_url)
    except HTTPException:
        raise
    except AppError as exc:
        logger.error(f"Supplier proof upload failed: {exc.detail}", exc_info=True)
        raise HTTPException(status_code=exc.status_code, detail=exc.detail)
    except Exception as exc:
        logger.error(f"Unexpected error in upload_supplier_proof: {exc}", exc_info=True)
        message = str(exc) or "Failed to upload supplier proof"
        if "row-level security" in message.lower() or "rls" in message.lower():
            raise HTTPException(status_code=500, detail=message)
        raise HTTPException(status_code=500, detail="Failed to upload supplier proof")


@router.post("/verify-payment-proof", response_model=PaymentProofVerificationResponse)
async def verify_payment_proof(
    paid_amount: float = Form(...),
    account_number: str = Form(...),
    ifsc_code: str = Form(...),
    payment_reference: str = Form(...),
    file: UploadFile = File(...),
) -> PaymentProofVerificationResponse:
    try:
        if not file.filename:
            raise HTTPException(status_code=400, detail="File must have a name")

        file_bytes = await file.read()
        if not file_bytes:
            raise HTTPException(status_code=400, detail="Uploaded file is empty")

        service = PaymentProofService(gemini_client=GeminiClient())
        issues = service.verify_payment_proof(
            file_bytes=file_bytes,
            filename=file.filename,
            content_type=file.content_type,
            expected_amount=paid_amount,
            expected_account_number=account_number,
            expected_ifsc_code=ifsc_code,
            expected_payment_reference=payment_reference,
        )
        return PaymentProofVerificationResponse(verified=not issues, issues=issues)
    except HTTPException:
        raise
    except AppError as exc:
        logger.error(f"Payment proof verification failed: {exc.detail}", exc_info=True)
        raise HTTPException(status_code=exc.status_code, detail=exc.detail)
    except Exception as exc:
        logger.error(f"Unexpected error in verify_payment_proof: {exc}", exc_info=True)
        raise HTTPException(status_code=500, detail="Failed to verify payment proof")
