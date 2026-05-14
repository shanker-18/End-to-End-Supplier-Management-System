from __future__ import annotations

from io import BytesIO
import re

from pypdf import PdfReader

from app.core.exceptions import AppError
from app.utils.gemini_client import GeminiClient


def _normalize_payment_text(value: str) -> str:
    return re.sub(r"\s+", " ", str(value or "")).strip()


def _compact_alnum(value: str) -> str:
    return re.sub(r"[^A-Z0-9]", "", str(value or "").upper())


def _has_payment_markers(value: str) -> bool:
    lowered = str(value or "").lower()
    markers = [
        "payment",
        "receipt",
        "amount",
        "account",
        "beneficiary",
        "ifsc",
        "utr",
        "reference",
        "transaction",
        "bank",
    ]
    return any(marker in lowered for marker in markers)


def _amount_variants(value: float) -> set[str]:
    rounded = round(float(value), 2)
    whole = abs(rounded - round(rounded)) < 0.01
    variants = {
        f"{rounded:.2f}",
        f"{rounded:,.2f}",
    }
    if whole:
        integer_value = int(round(rounded))
        variants.update(
            {
                str(integer_value),
                f"{integer_value:,}",
            }
        )
    return {item for item in variants if item}


class PaymentProofService:
    def __init__(self, gemini_client: GeminiClient | None = None) -> None:
        self.gemini_client = gemini_client

    def _extract_payment_text(self, *, file_bytes: bytes, filename: str, content_type: str | None) -> str:
        lowered = filename.lower()
        if lowered.endswith(".pdf"):
            try:
                reader = PdfReader(BytesIO(file_bytes))
                extracted_text = "\n".join(page.extract_text() or "" for page in reader.pages)
            except Exception as exc:
                raise AppError("The uploaded PDF payment proof could not be read.", status_code=400) from exc

            normalized_text = _normalize_payment_text(extracted_text)
            if not normalized_text:
                raise AppError("The uploaded PDF did not contain readable payment text.", status_code=400)
            return normalized_text

        if lowered.endswith(".png") or lowered.endswith(".jpg") or lowered.endswith(".jpeg"):
            if not self.gemini_client:
                raise AppError(
                    "Image payment-proof verification is not available because the AI service is not configured.",
                    status_code=503,
                )
            extracted_text = self.gemini_client.extract_document_text(file_bytes, filename, content_type)
            normalized_text = _normalize_payment_text(extracted_text)
            if not normalized_text:
                raise AppError("The uploaded image did not contain readable payment text.", status_code=400)
            return normalized_text

        raise AppError("Upload a PDF, PNG, JPG, or JPEG payment proof.", status_code=400)

    def verify_payment_proof(
        self,
        *,
        file_bytes: bytes,
        filename: str,
        content_type: str | None,
        expected_amount: float,
        expected_account_number: str,
        expected_ifsc_code: str,
        expected_payment_reference: str,
    ) -> list[str]:
        normalized_text = self._extract_payment_text(file_bytes=file_bytes, filename=filename, content_type=content_type)
        compact_text = _compact_alnum(normalized_text)

        matched_signals = 0
        compact_account = _compact_alnum(expected_account_number)
        compact_ifsc = _compact_alnum(expected_ifsc_code)
        compact_reference = _compact_alnum(expected_payment_reference)

        if any(variant in normalized_text for variant in _amount_variants(expected_amount)):
            matched_signals += 1
        if compact_account and compact_account in compact_text:
            matched_signals += 1
        if compact_ifsc and compact_ifsc in compact_text:
            matched_signals += 1
        if compact_reference and compact_reference in compact_text:
            matched_signals += 1

        if matched_signals == 0 and (len(compact_text) < 20 or not _has_payment_markers(normalized_text)):
            raise AppError(
                "The uploaded payment proof image is not readable enough to verify. Upload a clearer screenshot or PDF.",
                status_code=400,
            )

        issues: list[str] = []

        if not any(variant in normalized_text for variant in _amount_variants(expected_amount)):
            issues.append(f"Payment proof amount does not match the invoice amount of {expected_amount:,.2f}.")

        if compact_account and compact_account not in compact_text:
            issues.append("Payment proof account number does not match the supplier bank details.")

        if compact_ifsc and compact_ifsc not in compact_text:
            issues.append("Payment proof IFSC code does not match the supplier bank details.")

        if compact_reference and compact_reference not in compact_text:
            issues.append("Payment proof reference does not match the entered payment reference.")

        return issues
