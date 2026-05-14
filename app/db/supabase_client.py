from __future__ import annotations

import json
import re
import time
from dataclasses import dataclass
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

import httpx
from postgrest.exceptions import APIError
from supabase import Client, create_client

from app.core.exceptions import AppError
from app.core.config import get_settings

CHAT_SUPPLIER_TABLES = (
    "invoices",
    "delivery_records",
    "disputes",
    "onboarding_docs",
    "support_tickets",
)


@dataclass(frozen=True)
class ChatAccessContext:
    user_id: str
    role: str
    supplier_id: str | None = None
    supplier: dict[str, Any] | None = None

    @property
    def is_admin(self) -> bool:
        return self.role == "admin"


class SupabaseRepository:
    def __init__(self, client: Client) -> None:
        self.client = client
        self.invoice_table = "invoices"
        settings = get_settings()
        self.supabase_url = settings.supabase_url.rstrip("/")
        self.supabase_key = settings.supabase_key
        self.supabase_service_role_key = (settings.supabase_service_role_key or "").strip()
        self.chat_tables = settings.supabase_chat_tables

    def get_invoice(self, supplier_id: str, po_number: str, item_code: str) -> dict | None:
        try:
            response = (
                self.client.table(self.invoice_table)
                .select("*")
                .eq("supplier_id", supplier_id)
                .eq("po_number", po_number)
                .eq("item_code", item_code)
                .limit(1)
                .execute()
            )
        except APIError as exc:
            self._raise_query_error(exc, po_number)
        return response.data[0] if response.data else None

    def get_invoice_by_id(self, invoice_id: int) -> dict | None:
        try:
            response = (
                self.client.table(self.invoice_table)
                .select("*")
                .eq("id", invoice_id)
                .limit(1)
                .execute()
            )
        except APIError as exc:
            raise exc
        return response.data[0] if response.data else None

    def get_invoices_by_po_number(self, po_number: str, item_code: str) -> list[dict]:
        try:
            response = (
                self.client.table(self.invoice_table)
                .select("*")
                .eq("po_number", po_number)
                .eq("item_code", item_code)
                .execute()
            )
        except APIError as exc:
            self._raise_query_error(exc, po_number)
        return response.data or []

    def create_delivery_record(
        self,
        supplier_id: str | None,
        invoice_id: int | None,
        po_number: str,
        item_code: str,
        delivered_qty: int,
    ) -> dict:
        payload = {
            "supplier_id": supplier_id,
            "invoice_id": invoice_id,
            "po_number": po_number,
            "item_code": item_code,
            "delivered_qty": delivered_qty,
        }
        response = self.client.table("delivery_records").insert(payload).execute()
        return response.data[0]

    def create_dispute(
        self,
        delivery_id: int,
        supplier_id: str | None,
        invoice_id: int | None,
        issue_type: str,
        invoice_qty: int | None,
        delivered_qty: int,
    ) -> dict:
        payload = {
            "invoice_id": invoice_id,
            "delivery_id": delivery_id,
            "supplier_id": supplier_id,
            "issue_type": issue_type,
            "invoice_qty": invoice_qty,
            "delivered_qty": delivered_qty,
            "status": "open",
        }
        response = self.client.table("disputes").insert(payload).execute()
        return response.data[0]

    def create_support_ticket(self, payload: dict) -> dict:
        response = self.client.table("support_tickets").insert(payload).execute()
        return response.data[0]

    def create_supplier_review_record(self, payload: dict) -> dict | None:
        response = self.client.table("supplier_admin_reviews").insert(payload).execute()
        return response.data[0] if response.data else None

    def upload_supplier_verification_proof(
        self,
        user_id: str,
        proof_type: str,
        filename: str,
        content_type: str | None,
        file_bytes: bytes,
        access_token: str | None = None,
    ) -> str:
        safe_name = re.sub(r"[^a-zA-Z0-9._-]", "-", filename or "proof.bin")
        safe_type = (proof_type or "proof").strip().lower() or "proof"
        storage_path = f"supplier-verification/{user_id or 'unknown'}/{safe_type}-{int(time.time() * 1000)}-{safe_name}"

        self._upload_storage_object(
            bucket="invoices",
            object_path=storage_path,
            file_bytes=file_bytes,
            content_type=content_type,
            access_token=access_token,
        )
        public_url = f"{self.supabase_url}/storage/v1/object/public/invoices/{storage_path}"
        return self._normalize_resource_url(public_url)

    def _upload_storage_object(
        self,
        bucket: str,
        object_path: str,
        file_bytes: bytes,
        content_type: str | None,
        access_token: str | None,
    ) -> dict[str, Any]:
        token = self._resolve_storage_token(access_token)
        endpoint = f"{self.supabase_url}/storage/v1/object/{bucket}/{object_path}"
        headers = {
            "apikey": token,
            "Authorization": f"Bearer {token}",
            "x-upsert": "false",
            "cache-control": "3600",
            "content-type": content_type or "application/octet-stream",
        }

        try:
            with httpx.Client(timeout=30.0) as client:
                response = client.post(endpoint, content=file_bytes, headers=headers)
                response.raise_for_status()
                return response.json() if response.content else {}
        except httpx.HTTPStatusError as exc:
            detail = exc.response.text or str(exc)
            raise AppError(detail=detail, status_code=exc.response.status_code) from exc

    def _resolve_storage_token(self, access_token: str | None) -> str:
        if self.supabase_service_role_key:
            return self.supabase_service_role_key

        user_token = (access_token or "").strip()
        if user_token:
            return user_token

        if self.supabase_key.startswith("sb_publishable_"):
            raise AppError(
                detail=(
                    "Supplier proof upload requires SUPABASE_SERVICE_ROLE_KEY on the backend "
                    "or a matching Supabase Storage insert policy for authenticated users."
                ),
                status_code=500,
            )

        return self.supabase_key

    def get_supplier_review_context(self, limit: int = 200) -> list[dict]:
        reviews: list[dict] = []

        try:
            ticket_response = (
                self.client.table("support_tickets")
                .select("*")
                .eq("intent", "supplier_admin_review")
                .limit(limit)
                .execute()
            )
            reviews.extend(ticket_response.data or [])
        except APIError:
            pass

        try:
            review_response = self.client.table("supplier_admin_reviews").select("*").limit(limit).execute()
            reviews.extend(review_response.data or [])
        except APIError:
            pass

        return reviews

    def get_chat_context(self, limit: int = 10) -> dict:
        context: dict[str, list[dict] | dict[str, str]] = {}
        table_errors: dict[str, str] = {}

        for table_name in self.list_accessible_tables():
            try:
                response = self.client.table(table_name).select("*").limit(limit).execute()
                context[table_name] = response.data or []
            except APIError as exc:
                table_errors[table_name] = str(exc)

        if table_errors:
            context["_table_errors"] = table_errors

        return context

    def get_chat_access_context(self, user_id: str) -> ChatAccessContext:
        try:
            role = self.get_user_role(user_id)
        except AppError:
            if self.has_supplier_invoice_submission(user_id):
                return ChatAccessContext(user_id=user_id, role="supplier")
            return ChatAccessContext(user_id=user_id, role="restricted")

        if role == "admin":
            return ChatAccessContext(user_id=user_id, role=role)

        if role != "supplier":
            return ChatAccessContext(user_id=user_id, role="restricted")

        supplier = self.get_supplier_by_user_id(user_id)
        if not supplier:
            if self.has_supplier_invoice_submission(user_id):
                return ChatAccessContext(user_id=user_id, role="supplier")
            return ChatAccessContext(user_id=user_id, role="restricted")

        supplier_id = supplier.get("id")
        if not supplier_id:
            if self.has_supplier_invoice_submission(user_id):
                return ChatAccessContext(user_id=user_id, role="supplier", supplier=supplier)
            return ChatAccessContext(user_id=user_id, role="restricted")

        return ChatAccessContext(
            user_id=user_id,
            role=role,
            supplier_id=str(supplier_id),
            supplier=supplier,
        )

    def get_user_role(self, user_id: str) -> str:
        try:
            response = (
                self.client.table("user_roles")
                .select("role")
                .eq("user_id", user_id)
                .limit(1)
                .execute()
            )
        except APIError as exc:
            raise AppError(detail="Could not verify user role.", status_code=403) from exc

        role = str((response.data or [{}])[0].get("role") or "").strip().lower()
        if role in {"admin", "supplier"}:
            return role

        try:
            supplier_resp = self.client.table("suppliers").select("id").eq("user_id", user_id).limit(1).execute()
            if supplier_resp.data:
                return "supplier"
        except APIError:
            pass

        raise AppError(detail="Your account does not have a valid chatbot role.", status_code=403)

    def get_supplier_by_user_id(self, user_id: str) -> dict | None:
        try:
            response = (
                self.client.table("suppliers")
                .select("*")
                .eq("user_id", user_id)
                .limit(1)
                .execute()
            )
        except APIError as exc:
            raise AppError(detail="Could not load supplier profile.", status_code=403) from exc
        return response.data[0] if response.data else None

    def has_supplier_invoice_submission(self, user_id: str) -> bool:
        try:
            response = (
                self.client.table("support_tickets")
                .select("id")
                .eq("user_id", user_id)
                .eq("intent", "supplier_invoice_submission")
                .limit(1)
                .execute()
            )
        except APIError:
            return False
        return bool(response.data)

    def get_authorized_chat_context(self, access: ChatAccessContext, limit: int = 50) -> dict[str, Any]:
        if access.is_admin:
            return self._get_admin_chat_context(limit=limit)
        if access.role == "supplier":
            return self._get_supplier_chat_context(access=access, limit=limit)
        return {
            "_access": {
                "role": "restricted",
                "scope": "no access",
            }
        }

    def _get_admin_chat_context(self, limit: int) -> dict[str, Any]:
        context: dict[str, Any] = {
            "_access": {
                "role": "admin",
                "scope": "all supplier records",
            }
        }
        table_errors: dict[str, str] = {}

        for table_name in CHAT_SUPPLIER_TABLES:
            try:
                response = self.client.table(table_name).select("*").limit(limit).execute()
                context[table_name] = response.data or []
            except APIError as exc:
                table_errors[table_name] = str(exc)

        if table_errors:
            context["_table_errors"] = table_errors
        return context

    def _get_supplier_chat_context(self, access: ChatAccessContext, limit: int) -> dict[str, Any]:
        context: dict[str, Any] = {
            "_access": {
                "role": "supplier",
                "scope": "current supplier records only",
                "supplier_id": access.supplier_id,
                "user_id": access.user_id,
            },
            "suppliers": [access.supplier] if access.supplier else [],
        }
        table_errors: dict[str, str] = {}

        for table_name in CHAT_SUPPLIER_TABLES:
            try:
                query = self.client.table(table_name).select("*")
                if table_name == "support_tickets":
                    query = query.eq("user_id", access.user_id)
                elif access.supplier_id:
                    query = query.eq("supplier_id", access.supplier_id)
                else:
                    context[table_name] = []
                    continue
                response = query.limit(limit).execute()
                context[table_name] = response.data or []
            except APIError as exc:
                table_errors[table_name] = str(exc)

        if table_errors:
            context["_table_errors"] = table_errors
        return context

    def get_suppliers(self, limit: int = 50) -> list[dict]:
        response = self.client.table("suppliers").select("*").limit(limit).execute()
        return response.data or []

    def list_accessible_tables(self) -> list[str]:
        if self.chat_tables:
            return sorted(set(self.chat_tables))

        discovered_tables = self._discover_table_names()
        if discovered_tables:
            return discovered_tables

        return sorted(
            {
                "delivery_records",
                "disputes",
                self.invoice_table,
                "onboarding_docs",
                "rfps",
                "supplier_admin_reviews",
                "suppliers",
                "support_tickets",
            }
        )

    def _discover_table_names(self) -> list[str]:
        request = Request(
            f"{self.supabase_url}/rest/v1/",
            headers={
                "apikey": self.supabase_key,
                "Authorization": f"Bearer {self.supabase_key}",
                "Accept": "application/openapi+json",
            },
            method="GET",
        )

        try:
            with urlopen(request, timeout=10) as response:
                payload = json.loads(response.read().decode("utf-8"))
        except (HTTPError, URLError, TimeoutError, json.JSONDecodeError) as exc:
            return []

        paths = payload.get("paths", {})
        table_names = {
            path.strip("/").split("/")[0]
            for path in paths
            if path.startswith("/")
            and not path.startswith("/rpc/")
            and path.strip("/")
        }
        return sorted(table_names)

    @staticmethod
    def _raise_query_error(exc: APIError, po_number: str) -> None:
        if exc.code == "22P02":
            raise AppError(
                detail=(
                    f"Extracted PO number '{po_number}' could not be used with the current Supabase schema."
                ),
                status_code=400,
            ) from exc
        raise exc

    @staticmethod
    def _normalize_resource_url(value: str) -> str:
        raw = str(value or "").strip()
        if not raw:
            return raw
        if raw.startswith("http://") or raw.startswith("https://"):
            return raw
        if raw.startswith("//"):
            return f"https:{raw}"
        if ".supabase.co/" in raw:
            return f"https://{raw.lstrip('/')}"
        return raw


def get_supabase_client() -> Client:
    settings = get_settings()
    return create_client(settings.supabase_url, settings.supabase_key)


def get_supabase_service_client() -> Client:
    settings = get_settings()
    key = (settings.supabase_service_role_key or "").strip() or settings.supabase_key
    return create_client(settings.supabase_url, key)


def get_supabase_user_client(access_token: str) -> Client:
    settings = get_settings()
    client = create_client(settings.supabase_url, settings.supabase_key)
    client.postgrest.auth(access_token)
    return client


def get_supabase_repository() -> SupabaseRepository:
    return SupabaseRepository(get_supabase_client())


def get_supabase_service_repository() -> SupabaseRepository:
    return SupabaseRepository(get_supabase_service_client())


def get_supabase_chat_repository(access_token: str) -> SupabaseRepository:
    return SupabaseRepository(get_supabase_user_client(access_token))
