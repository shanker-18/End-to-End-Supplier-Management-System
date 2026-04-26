from __future__ import annotations

import re
from datetime import datetime
from typing import Any

from app.core.exceptions import AIServiceError
from app.db.supabase_client import SupabaseRepository
from app.utils.gemini_client import GeminiClient


class ChatbotService:
    def __init__(self, repository: SupabaseRepository, gemini_client: GeminiClient | None) -> None:
        self.repository = repository
        self.gemini_client = gemini_client

    def chat(self, message: str) -> str:
        context = self.repository.get_chat_context()
        if not self.gemini_client:
            return self._generate_local_response(message=message, context=context)

        try:
            return self.gemini_client.generate_chat_response(message=message, context=context)
        except AIServiceError as exc:
            fallback = self._generate_local_response(message=message, context=context)
            return f"{exc.detail}\n\nFallback answer from your data:\n{fallback}"

    def _generate_local_response(self, message: str, context: dict[str, Any]) -> str:
        lowered = message.lower()

        if "dispute" in lowered or "shortfall" in lowered or "excess" in lowered:
            return self._summarize_disputes(context)
        if any(keyword in lowered for keyword in ("delivery", "delivered", "po", "item", "status")):
            return self._summarize_deliveries(message, context)
        if "invoice" in lowered:
            return self._summarize_invoices(context)
        if "supplier" in lowered:
            return self._summarize_suppliers(context)
        if "rfp" in lowered or "request" in lowered:
            return self._summarize_rfps(context)

        return self._general_summary(context)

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

    def _summarize_invoices(self, context: dict[str, Any]) -> str:
        invoices = self._as_list(context.get("invoices"))
        if not invoices:
            return "No invoice records found."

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
            return "No supplier records found."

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
            return "No RFP records found."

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
    def _extract_pattern(message: str, pattern: str) -> str | None:
        match = re.search(pattern, message, flags=re.IGNORECASE)
        return match.group(0) if match else None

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
