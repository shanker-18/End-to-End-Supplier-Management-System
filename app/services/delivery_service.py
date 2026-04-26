from __future__ import annotations

import json
import logging
from fastapi import UploadFile

from app.db.supabase_client import SupabaseRepository
from app.models.schemas import DeliveryUploadResponse
from app.utils.gemini_client import GeminiClient
from app.core.exceptions import AIServiceError, AppError

logger = logging.getLogger(__name__)


class DeliveryService:
    def __init__(self, repository: SupabaseRepository, gemini_client: GeminiClient) -> None:
        self.repository = repository
        self.gemini_client = gemini_client

    async def process_delivery_note(
        self,
        upload: UploadFile,
        selected_invoice_id: int | None = None,
        selected_invoice_context: str | None = None,
    ) -> DeliveryUploadResponse:
        try:
            file_bytes = await upload.read()
            
            if not file_bytes:
                raise AppError("Uploaded file is empty", status_code=400)
            
            logger.info(f"Processing delivery note: {upload.filename}")
            
            extracted = self.gemini_client.extract_delivery_data(
                file_bytes=file_bytes,
                filename=upload.filename or "upload.bin",
                content_type=upload.content_type,
            )
            logger.info(f"Extracted delivery data: PO={extracted.po_number}, Item={extracted.item_code}, Qty={extracted.delivered_qty}")

            issues: list[str] = []
            comparison: list[dict[str, str | bool]] = []
            supplier_id: str | None = None
            supplier_name: str | None = None
            invoice_id: int | None = None
            invoice_qty: int | None = None
            invoice_number: str | None = None

            try:
                invoice = None
                selected_invoice_payload = None

                if selected_invoice_context:
                    try:
                        selected_invoice_payload = json.loads(selected_invoice_context)
                    except json.JSONDecodeError as exc:
                        raise AppError("Selected invoice details could not be read.", status_code=400) from exc

                if selected_invoice_payload:
                    supplier_id = (
                        str(selected_invoice_payload.get("supplier_id"))
                        if selected_invoice_payload.get("supplier_id") is not None
                        else None
                    )
                    supplier_name = str(
                        selected_invoice_payload.get("supplier_name")
                        or selected_invoice_payload.get("supplier_id")
                        or "Supplier"
                    )
                    numeric_invoice_id = selected_invoice_payload.get("id")
                    invoice_id = int(numeric_invoice_id) if isinstance(numeric_invoice_id, int) else None
                    invoice_number = str(
                        selected_invoice_payload.get("invoice_number")
                        or selected_invoice_payload.get("po_number")
                        or selected_invoice_payload.get("ticket_id")
                        or "Selected Invoice"
                    )
                    invoice_qty = int(selected_invoice_payload.get("quantity") or 0)
                    invoice_po_number = str(selected_invoice_payload.get("po_number") or "")
                    invoice_item_code = str(selected_invoice_payload.get("item_code") or "")
                elif selected_invoice_id is not None:
                    invoice = self.repository.get_invoice_by_id(selected_invoice_id)
                    if not invoice:
                        raise AppError("Selected invoice was not found.", status_code=404)
                else:
                    matching_invoices = self.repository.get_invoices_by_po_number(extracted.po_number, extracted.item_code)
                    if not matching_invoices:
                        issues.append("Invoice not found")
                        invoice = None
                    elif len(matching_invoices) > 1:
                        issues.append("Multiple invoices found for PO number and item code")
                        invoice = None
                    else:
                        invoice = matching_invoices[0]

                if invoice:
                    supplier_id = str(invoice["supplier_id"]) if invoice.get("supplier_id") is not None else None
                    supplier_name = str(
                        invoice.get("supplier_name")
                        or invoice.get("supplier_id")
                        or "Supplier"
                    )
                    invoice_id = int(invoice["id"])
                    invoice_number = str(invoice.get("invoice_number") or invoice.get("po_number") or invoice["id"])
                    invoice_qty = int(invoice.get("quantity") or 0)
                    invoice_po_number = str(invoice.get("po_number") or "")
                    invoice_item_code = str(invoice.get("item_code") or "")

                if invoice or selected_invoice_payload:
                    invoice_po_number = invoice_po_number or ""
                    invoice_item_code = invoice_item_code or ""
                    invoice_qty = invoice_qty or 0

                    comparison = [
                        {
                            "field": "PO Number",
                            "invoice_value": invoice_po_number or "-",
                            "delivery_value": extracted.po_number,
                            "matches": invoice_po_number == extracted.po_number,
                        },
                        {
                            "field": "Item Code",
                            "invoice_value": invoice_item_code or "-",
                            "delivery_value": extracted.item_code,
                            "matches": invoice_item_code == extracted.item_code,
                        },
                        {
                            "field": "Quantity",
                            "invoice_value": str(invoice_qty),
                            "delivery_value": str(extracted.delivered_qty),
                            "matches": invoice_qty == extracted.delivered_qty,
                        },
                    ]

                    if invoice_po_number != extracted.po_number:
                        issues.append("PO number mismatch")

                    if invoice_item_code != extracted.item_code:
                        issues.append("Item code mismatch")

                    if extracted.delivered_qty < invoice_qty:
                        issues.append("Shortfall")
                    elif extracted.delivered_qty > invoice_qty:
                        issues.append("Excess delivery")
            except Exception as exc:
                logger.error(f"Error querying invoices: {exc}")
                if isinstance(exc, AppError):
                    raise
                raise AppError("Database query failed. Please try again later.", status_code=503) from exc

            status = "matched" if not issues else "disputed"
            success_message = (
                "Delivery note is 100% correct. The order is delivered successfully."
                if status == "matched"
                else None
            )
            
            delivery_record = None
            try:
                delivery_record = self.repository.create_delivery_record(
                    supplier_id=supplier_id,
                    invoice_id=invoice_id,
                    po_number=extracted.po_number,
                    item_code=extracted.item_code,
                    delivered_qty=extracted.delivered_qty,
                )
            except Exception as exc:
                logger.error(f"Error creating delivery record: {exc}")
                logger.warning("Delivery comparison completed, but delivery record could not be saved")

            if status == "disputed" and delivery_record:
                try:
                    for issue in issues:
                        self.repository.create_dispute(
                            delivery_id=delivery_record["id"],
                            supplier_id=supplier_id,
                            invoice_id=invoice_id,
                            issue_type=issue,
                            invoice_qty=invoice_qty,
                            delivered_qty=extracted.delivered_qty,
                        )
                except Exception as exc:
                    logger.error(f"Error creating dispute records: {exc}")
                    # Don't fail the entire request if dispute creation fails
                    logger.warning("Dispute records could not be created, but delivery record was saved")

            logger.info("Delivery note processed successfully")
            return DeliveryUploadResponse(
                status=status,
                issues=issues,
                delivery_id=delivery_record["id"] if delivery_record else None,
                invoice_id=invoice_id,
                invoice_number=invoice_number,
                supplier_id=supplier_id,
                supplier_name=supplier_name,
                success_message=success_message,
                comparison=comparison,
            )
        except AIServiceError:
            raise
        except AppError:
            raise
        except Exception as exc:
            logger.error(f"Unexpected error processing delivery note: {exc}")
            raise AppError("An unexpected error occurred while processing the delivery note.", status_code=500) from exc
