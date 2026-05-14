from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field


class DeliveryExtraction(BaseModel):
    po_number: str = Field(min_length=1)
    item_code: str = Field(min_length=1)
    delivered_qty: int = Field(ge=0)


class DeliveryComparisonDetail(BaseModel):
    field: str
    invoice_value: str
    delivery_value: str
    matches: bool


class DeliveryUploadResponse(BaseModel):
    status: Literal["matched", "disputed"]
    issues: list[str]
    delivery_id: int | None = None
    invoice_id: int | None = None
    invoice_number: str | None = None
    supplier_id: str | None = None
    supplier_name: str | None = None
    success_message: str | None = None
    comparison: list[DeliveryComparisonDetail] = Field(default_factory=list)


class SupplierProofUploadResponse(BaseModel):
    public_url: str = Field(min_length=1)


class PaymentProofVerificationResponse(BaseModel):
    verified: bool
    issues: list[str] = Field(default_factory=list)


class ChatRequest(BaseModel):
    message: str = Field(min_length=1)
    role_hint: str | None = None


class ChatResponse(BaseModel):
    response: str


class SupplierRecommendationRequest(BaseModel):
    product_name: str = Field(min_length=1)
    quantity: int = Field(ge=1)
    category: str = Field(default="General")
    requirements: str = Field(default="")
    top_k: int = Field(default=3, ge=1, le=3)


class SupplierRecommendationItem(BaseModel):
    supplier_id: str
    supplier_name: str
    category: str
    contact: str
    status: str
    score: int = Field(ge=0, le=100)
    reason: str


class SupplierRecommendationResponse(BaseModel):
    recommendations: list[SupplierRecommendationItem]


class SupplierInvoiceGenerationRequest(BaseModel):
    supplier_name: str = Field(min_length=1)
    company_name: str = Field(min_length=1)
    supplier_email: str = Field(min_length=1)
    supplier_phone: str = Field(min_length=1)
    supplier_address: str = Field(min_length=1)
    supplier_gst: str = Field(default="")
    supplier_pan: str = Field(default="")
    bank_name: str = Field(default="")
    account_number: str = Field(default="")
    ifsc_code: str = Field(default="")
    payment_terms: str = Field(default="")
    request_title: str = Field(min_length=1)
    request_description: str = Field(default="")
    request_category: str = Field(default="General")
    requested_quantity: int = Field(ge=1)
    po_number: str = Field(default="")
    item_code: str = Field(default="")
    unit_price: float = Field(gt=0)
    cgst: float = Field(default=0, ge=0)
    sgst: float = Field(default=0, ge=0)
    notes: str = Field(default="")


class SupplierInvoiceDraft(BaseModel):
    invoice_number: str
    po_number: str
    item_code: str
    quantity: int
    unit_price: float
    subtotal: float
    cgst: float
    sgst: float
    total_amount: float
    notes: str
    summary: str


class SupplierInvoiceGenerationResponse(BaseModel):
    invoice: SupplierInvoiceDraft
