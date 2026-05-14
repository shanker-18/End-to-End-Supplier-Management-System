from __future__ import annotations

import json
import logging
import re
from datetime import datetime
from typing import Any

from app.core.exceptions import AIServiceError
from app.db.supabase_client import ChatAccessContext, SupabaseRepository
from app.utils.gemini_client import GeminiClient

logger = logging.getLogger(__name__)

RESTRICTED_RESPONSE = "Data is restricted for you."


class ChatbotService:
    def __init__(self, repository: SupabaseRepository, gemini_client: GeminiClient | None) -> None:
        self.repository = repository
        self.gemini_client = gemini_client

    def chat(self, message: str, access: ChatAccessContext) -> str:
        if access.role == "restricted":
            return RESTRICTED_RESPONSE

        conversational_reply = self._handle_conversational_prompt(message)
        if conversational_reply:
            return conversational_reply

        context = self.repository.get_authorized_chat_context(access)
        context = self._augment_invoices_from_support_tickets(context, access)

        if access.role == "supplier":
            context = self._filter_context_for_supplier(context, access)

        mentioned_invoice = self._extract_invoice_number(message)
        if mentioned_invoice:
            context = self._filter_context_for_invoice(context, mentioned_invoice)

        if not access.is_admin or not self.gemini_client:
            return self._generate_local_response(message=message, context=context)

        try:
            return self.gemini_client.generate_chat_response(message=message, context=context)
        except AIServiceError as exc:
            logger.warning("Gemini chat unavailable, falling back to local response: %s", exc.detail)
            return self._generate_local_response(message=message, context=context)

    def _generate_local_response(self, message: str, context: dict[str, Any]) -> str:
        lowered = message.lower()

        if "invoice" in lowered or self._extract_invoice_number(message):
            return self._summarize_invoices(message, context)
        if "dispute" in lowered or "shortfall" in lowered or "excess" in lowered:
            return self._summarize_disputes(context)
        if any(keyword in lowered for keyword in ("delivery", "delivered", "po", "item", "status")):
            return self._summarize_deliveries(message, context)
        if "supplier" in lowered:
            return self._summarize_suppliers(context)
        if "rfp" in lowered or "request" in lowered:
            return self._summarize_rfps(context)

        return self._general_summary(context)

    @staticmethod
    def _handle_conversational_prompt(message: str) -> str | None:
        lowered = " ".join(str(message or "").lower().split())

        if lowered in {"hi", "hello", "hey", "hii", "helo", "good morning", "good afternoon", "good evening"}:
            return (
                "Hello! I am your chatbot assistant for the end-to-end supplier platform. "
                "I can help you with invoice details, delivery status, disputes, supplier workflow, and support questions."
            )

        if "how are you" in lowered:
            return (
                "I am doing well and ready to help you. "
                "I can assist you with invoices, deliveries, disputes, supplier actions, and platform support."
            )

        identity_patterns = (
            r"\bwho are you\b",
            r"\bwhat are you\b",
            r"\bwhat is your use\b",
            r"\bwhat is the use of you\b",
            r"\bwhat do you do\b",
            r"\bhow can you help\b",
            r"\bwhat can you do\b",
            r"\bwhy are you here\b",
            r"\bwhat is your purpose\b",
            r"\bwhat is the purpose of you\b",
            r"\bwhat is your job\b",
            r"\bwhat do you help with\b",
            r"\bhow do you help\b",
            r"\bwhat is the use of this chatbot\b",
        )
        if any(re.search(pattern, lowered) for pattern in identity_patterns):
            return (
                "I am a chatbot assistant for the end-to-end supplier platform. "
                "I help with invoice details, delivery tracking, disputes, supplier updates, payment flow, and general platform support."
            )

        return None

    def _filter_context_for_supplier(self, context: dict[str, Any], access: ChatAccessContext) -> dict[str, Any]:
        filtered_context: dict[str, Any] = {}
        supplier_id = str(access.supplier_id or "")
        user_id = str(access.user_id or "")
        allowed_supplier_names = self._collect_allowed_supplier_names(context, access)

        if "_access" in context:
            filtered_context["_access"] = context["_access"]
        if "_table_errors" in context:
            filtered_context["_table_errors"] = context["_table_errors"]

        invoices = self._as_list(context.get("invoices"))
        filtered_invoices = [
            row
            for row in invoices
            if str(row.get("supplier_id") or "") == supplier_id
            or str(row.get("supplier_user_id") or "") == user_id
            or str(row.get("user_id") or "") == user_id
            or self._normalize_name(row.get("supplier_name")) in allowed_supplier_names
        ]
        filtered_context["invoices"] = filtered_invoices

        supplier_po_item_set = set()
        for invoice in filtered_invoices:
            po = str(invoice.get("po_number") or "").strip()
            item = str(invoice.get("item_code") or "").strip()
            if po and item:
                supplier_po_item_set.add((po.lower(), item.lower()))

        for table_name in (
            "delivery_records",
            "disputes",
            "onboarding_docs",
            "rfps",
            "supplier_admin_reviews",
            "suppliers",
            "support_tickets",
        ):
            rows = self._as_list(context.get(table_name))
            filtered_rows = []
            for row in rows:
                if (
                    str(row.get("supplier_id") or "") == supplier_id
                    or str(row.get("supplier_user_id") or "") == user_id
                    or str(row.get("user_id") or "") == user_id
                    or self._normalize_name(row.get("supplier_name")) in allowed_supplier_names
                ):
                    filtered_rows.append(row)
                elif table_name == "delivery_records":
                    po = str(row.get("po_number") or "").strip().lower()
                    item = str(row.get("item_code") or "").strip().lower()
                    if po and item and (po, item) in supplier_po_item_set:
                        filtered_rows.append(row)

            filtered_context[table_name] = filtered_rows

        return filtered_context

    def _collect_allowed_supplier_names(self, context: dict[str, Any], access: ChatAccessContext) -> set[str]:
        names: set[str] = set()

        for candidate in (
            access.supplier.get("company_name") if access.supplier else None,
            access.supplier.get("full_name") if access.supplier else None,
            access.supplier.get("supplier_name") if access.supplier else None,
        ):
            normalized = self._normalize_name(candidate)
            if normalized:
                names.add(normalized)

        for ticket in self._as_list(context.get("support_tickets")):
            payload = self._parse_json_object(ticket.get("context"))
            if not payload:
                continue
            normalized = self._normalize_name(payload.get("supplier_name"))
            if normalized:
                names.add(normalized)

        return names

    def _augment_invoices_from_support_tickets(
        self,
        context: dict[str, Any],
        access: ChatAccessContext,
    ) -> dict[str, Any]:
        invoices = self._as_list(context.get("invoices"))
        support_tickets = self._as_list(context.get("support_tickets"))
        if not support_tickets:
            return context

        merged_by_key: dict[str, dict[str, Any]] = {}
        for invoice in invoices:
            key = str(invoice.get("invoice_number") or invoice.get("id") or "").strip().upper()
            if key:
                merged_by_key[key] = invoice

        for ticket in support_tickets:
            if str(ticket.get("intent") or "").strip().lower() != "supplier_invoice_submission":
                continue

            ticket_user_id = str(ticket.get("user_id") or "").strip()
            payload = self._parse_json_object(ticket.get("context"))
            if not payload:
                continue

            if access.role == "supplier":
                payload_supplier_id = str(payload.get("supplier_id") or "").strip()
                payload_supplier_user_id = str(payload.get("supplier_user_id") or "").strip()
                if access.user_id not in {ticket_user_id, payload_supplier_user_id} and access.supplier_id != payload_supplier_id:
                    continue

            invoice_number = str(payload.get("invoice_number") or payload.get("po_number") or "").strip()
            if not invoice_number:
                continue

            key = invoice_number.upper()
            existing = merged_by_key.get(key, {})
            merged_by_key[key] = {
                **existing,
                "id": existing.get("id") or f"ticket-{ticket.get('id')}",
                "invoice_number": invoice_number,
                "po_number": payload.get("po_number") or existing.get("po_number"),
                "item_code": payload.get("item_code") or existing.get("item_code"),
                "quantity": payload.get("quantity") or existing.get("quantity") or 0,
                "amount": payload.get("total_amount") or existing.get("amount") or existing.get("total_amount") or 0,
                "total_amount": payload.get("total_amount") or existing.get("total_amount") or existing.get("amount") or 0,
                "status": payload.get("status") or existing.get("status") or "submitted",
                "supplier_id": payload.get("supplier_id") or existing.get("supplier_id"),
                "supplier_name": payload.get("supplier_name") or existing.get("supplier_name"),
                "supplier_user_id": payload.get("supplier_user_id") or existing.get("supplier_user_id") or ticket_user_id,
                "created_at": existing.get("created_at") or ticket.get("created_at"),
                "ticket_id": existing.get("ticket_id") or ticket.get("id"),
            }

        return {**context, "invoices": list(merged_by_key.values())}

    @staticmethod
    def _extract_invoice_number(message: str) -> str | None:
        patterns = [
            r"^([A-Z]{3,}-[A-Z0-9]+-[0-9]+)",
            r"\b([A-Z]{3,}-[A-Z0-9]+-[0-9]+)\b",
            r"invoice\s+([A-Z0-9-]+)",
        ]
        for pattern in patterns:
            match = re.search(pattern, message, flags=re.IGNORECASE)
            if match:
                return match.group(1).upper()
        return None

    def _filter_context_for_invoice(self, context: dict[str, Any], invoice_number: str) -> dict[str, Any]:
        filtered_context: dict[str, Any] = {}
        if "_access" in context:
            filtered_context["_access"] = context["_access"]
        if "_table_errors" in context:
            filtered_context["_table_errors"] = context["_table_errors"]

        invoices = self._as_list(context.get("invoices"))
        target_invoice = None
        target_po = None
        target_item = None

        for invoice in invoices:
            if (
                self._normalize_lookup_value(invoice.get("invoice_number")) == self._normalize_lookup_value(invoice_number)
                or self._normalize_lookup_value(invoice.get("id")) == self._normalize_lookup_value(invoice_number)
            ):
                target_invoice = invoice
                target_po = str(invoice.get("po_number") or "").strip().lower()
                target_item = str(invoice.get("item_code") or "").strip().lower()
                break

        if target_invoice:
            filtered_context["invoices"] = [target_invoice]
            delivery_rows = self._as_list(context.get("delivery_records"))
            if target_po and target_item:
                matched_deliveries = [
                    row
                    for row in delivery_rows
                    if str(row.get("po_number") or "").strip().lower() == target_po
                    or str(row.get("item_code") or "").strip().lower() == target_item
                ]
                filtered_context["delivery_records"] = matched_deliveries if matched_deliveries else delivery_rows
            else:
                filtered_context["delivery_records"] = delivery_rows

            for table_name in ("disputes", "onboarding_docs", "rfps", "supplier_admin_reviews", "suppliers", "support_tickets"):
                filtered_context[table_name] = context.get(table_name, [])
        else:
            for table_name in (
                "delivery_records",
                "disputes",
                "invoices",
                "onboarding_docs",
                "rfps",
                "supplier_admin_reviews",
                "suppliers",
                "support_tickets",
            ):
                filtered_context[table_name] = context.get(table_name, [])

        return filtered_context

    def _summarize_deliveries(self, message: str, context: dict[str, Any]) -> str:
        deliveries = self._as_list(context.get("delivery_records"))
        if not deliveries:
            return "No delivery records found."

        po_match = self._extract_pattern(message, r"\bPO[-\w]+\b")
        item_match = self._extract_pattern(message, r"\bITEM[-\w]+\b")

        filtered = deliveries
        if po_match:
            filtered = [row for row in filtered if str(row.get("po_number", "")).lower() == po_match.lower()]
        if item_match:
            filtered = [row for row in filtered if str(row.get("item_code", "")).lower() == item_match.lower()]

        if not filtered:
            return "No delivery records found."

        lines = ["Delivery Status Summary:"]
        for row in filtered[:5]:
            lines.append(
                "\n".join(
                    [
                        f"PO Number: {row.get('po_number') or 'N/A'}",
                        f"Item: {row.get('item_code') or 'N/A'}",
                        f"Quantity Delivered: {row.get('delivered_qty') or 0} units",
                        f"Delivery Date: {self._format_date(row.get('created_at'))}",
                        f"Status: {row.get('status') or 'recorded'}",
                    ]
                )
            )
        return "\n\n".join(lines)

    def _summarize_disputes(self, context: dict[str, Any]) -> str:
        disputes = self._as_list(context.get("disputes"))
        if not disputes:
            return "No dispute records found."

        lines = []
        for row in disputes[:5]:
            invoice_qty = row.get("invoice_qty")
            delivered_qty = row.get("delivered_qty")
            difference = None
            if isinstance(invoice_qty, int) and isinstance(delivered_qty, int):
                difference = delivered_qty - invoice_qty

            summary = [
                f"Issue Type: {row.get('issue_type') or 'N/A'}",
                f"Expected Quantity: {invoice_qty if invoice_qty is not None else 'N/A'} units",
                f"Delivered Quantity: {delivered_qty if delivered_qty is not None else 'N/A'} units",
                f"Status: {row.get('status') or 'open'}",
            ]
            if difference is not None:
                if difference < 0:
                    summary.append(f"Shortfall: {abs(difference)} units")
                elif difference > 0:
                    summary.append(f"Excess: {difference} units")
                else:
                    summary.append("Difference: 0 units")
            lines.append("\n".join(summary))

        return "\n\n".join(lines)

    def _summarize_invoices(self, message: str, context: dict[str, Any]) -> str:
        invoices = self._as_list(context.get("invoices"))
        if not invoices:
            return RESTRICTED_RESPONSE

        requested_invoice = self._extract_invoice_number(message)
        if requested_invoice:
            requested_key = self._normalize_lookup_value(requested_invoice)
            matches = [
                row
                for row in invoices
                if self._normalize_lookup_value(row.get("invoice_number")) == requested_key
                or self._normalize_lookup_value(row.get("id")) == requested_key
            ]
            if len(matches) == 1:
                return self._format_invoice_details(matches[0])
            if not matches:
                return RESTRICTED_RESPONSE
            invoices = matches

        if len(invoices) == 1:
            return self._format_invoice_details(invoices[0])

        lines = ["Recent Invoices:"]
        for row in invoices[:5]:
            lines.append(
                f"Invoice {row.get('invoice_number') or row.get('id') or 'N/A'}: "
                f"PO {row.get('po_number') or 'N/A'}, "
                f"Item {row.get('item_code') or 'N/A'}, "
                f"Quantity {row.get('quantity') or row.get('invoice_qty') or 0}, "
                f"Status {row.get('status') or 'available'}"
            )
        return "\n".join(lines)

    def _summarize_suppliers(self, context: dict[str, Any]) -> str:
        suppliers = self._as_list(context.get("suppliers"))
        if not suppliers:
            return RESTRICTED_RESPONSE

        lines = ["Recent Suppliers:"]
        for row in suppliers[:5]:
            lines.append(
                f"{row.get('company_name') or row.get('full_name') or 'Unknown Supplier'}: "
                f"Category {row.get('category') or 'General'}, "
                f"Status {row.get('status') or 'available'}"
            )
        return "\n".join(lines)

    def _summarize_rfps(self, context: dict[str, Any]) -> str:
        rfps = self._as_list(context.get("rfps"))
        if not rfps:
            return RESTRICTED_RESPONSE

        lines = ["Recent RFPs:"]
        for row in rfps[:5]:
            lines.append(
                f"{row.get('product_name') or row.get('title') or 'Untitled Request'}: "
                f"Quantity {row.get('quantity') or 0}, "
                f"Category {row.get('category') or 'General'}, "
                f"Status {row.get('status') or 'open'}"
            )
        return "\n".join(lines)

    def _general_summary(self, context: dict[str, Any]) -> str:
        access = context.get("_access")
        if isinstance(access, dict) and access.get("role") == "restricted":
            return RESTRICTED_RESPONSE

        parts = []
        for table_name in ("delivery_records", "disputes", "invoices", "suppliers", "rfps", "support_tickets"):
            parts.append(f"{table_name}: {len(self._as_list(context.get(table_name)))} records")
        return "Available data summary:\n" + "\n".join(parts)

    @staticmethod
    def _as_list(value: Any) -> list[dict[str, Any]]:
        if isinstance(value, list):
            return [row for row in value if isinstance(row, dict)]
        return []

    @staticmethod
    def _parse_json_object(value: Any) -> dict[str, Any] | None:
        if isinstance(value, dict):
            return value
        if isinstance(value, str):
            try:
                parsed = json.loads(value)
            except json.JSONDecodeError:
                return None
            return parsed if isinstance(parsed, dict) else None
        return None

    @staticmethod
    def _extract_pattern(message: str, pattern: str) -> str | None:
        match = re.search(pattern, message, flags=re.IGNORECASE)
        return match.group(0) if match else None

    @staticmethod
    def _normalize_lookup_value(value: Any) -> str:
        return re.sub(r"[^A-Z0-9]", "", str(value or "").upper())

    @staticmethod
    def _normalize_name(value: Any) -> str:
        return re.sub(r"[^A-Z0-9]", "", str(value or "").upper())

    @staticmethod
    def _format_date(raw_value: Any) -> str:
        if not raw_value:
            return "N/A"
        value = str(raw_value).replace("Z", "+00:00")
        try:
            parsed = datetime.fromisoformat(value)
            return parsed.strftime("%d %B %Y")
        except ValueError:
            return str(raw_value)

    @staticmethod
    def _format_invoice_details(invoice: dict[str, Any]) -> str:
        invoice_id = invoice.get("invoice_number") or invoice.get("id") or "N/A"
        lines = [f"Invoice: {invoice_id}"]

        fields_mapping = {
            "PO Number": lambda inv: inv.get("po_number") or "N/A",
            "Item Code": lambda inv: inv.get("item_code") or "N/A",
            "Quantity": lambda inv: f"{inv.get('quantity') or 0} units",
            "Unit Price": lambda inv: f"${float(inv.get('unit_price') or 0):.2f}" if inv.get("unit_price") else "N/A",
            "Subtotal": lambda inv: f"${float(inv.get('subtotal') or 0):.2f}" if inv.get("subtotal") else "N/A",
            "CGST": lambda inv: f"${float(inv.get('cgst') or 0):.2f}" if inv.get("cgst") else "N/A",
            "SGST": lambda inv: f"${float(inv.get('sgst') or 0):.2f}" if inv.get("sgst") else "N/A",
            "Total Amount": lambda inv: f"${float(inv.get('total_amount') or inv.get('amount') or 0):.2f}"
            if (inv.get("total_amount") or inv.get("amount"))
            else "N/A",
            "Status": lambda inv: inv.get("status") or "Available",
            "Invoice Date": lambda inv: ChatbotService._format_date(inv.get("created_at")) or "N/A",
        }

        for field_name, extractor in fields_mapping.items():
            value = extractor(invoice)
            if value != "N/A" or field_name in {"Status", "Invoice Date"}:
                lines.append(f"{field_name}: {value}")

        return "\n".join(lines)
