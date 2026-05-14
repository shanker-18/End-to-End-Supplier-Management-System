from __future__ import annotations

import json

from app.core.exceptions import AIServiceError
from app.db.supabase_client import SupabaseRepository
from app.models.schemas import SupplierRecommendationItem, SupplierRecommendationRequest
from app.utils.gemini_client import GeminiClient


class RecommendationService:
    def __init__(self, repository: SupabaseRepository, gemini_client: GeminiClient) -> None:
        self.repository = repository
        self.gemini_client = gemini_client

    def recommend(self, payload: SupplierRecommendationRequest) -> list[SupplierRecommendationItem]:
        suppliers = self.repository.get_suppliers(limit=50)
        if not suppliers:
            return []

        review_context = self.repository.get_supplier_review_context(limit=200)
        reviews_by_supplier = self._group_reviews(review_context)

        candidates: list[dict] = []
        supplier_map: dict[str, dict] = {}

        for index, supplier in enumerate(suppliers, start=1):
            candidate_id = str(supplier.get("id") or f"supplier-{index}")
            review_summary = reviews_by_supplier.get(candidate_id, {})
            supplier_map[candidate_id] = supplier
            candidates.append(
                {
                    "candidate_id": candidate_id,
                    "supplier_name": (
                        supplier.get("company_name")
                        or supplier.get("supplier_name")
                        or supplier.get("name")
                        or supplier.get("full_name")
                        or supplier.get("email")
                        or f"Supplier {index}"
                    ),
                    "category": (
                        supplier.get("category")
                        or supplier.get("specialization")
                        or supplier.get("industry")
                        or supplier.get("service_type")
                        or "General"
                    ),
                    "status": (
                        supplier.get("status")
                        or supplier.get("approval_status")
                        or supplier.get("verification_status")
                        or "active"
                    ),
                    "contact": supplier.get("email") or supplier.get("phone") or "Not available",
                    "review_count": review_summary.get("review_count", 0),
                    "average_rating": review_summary.get("average_rating", 0),
                    "review_summary": review_summary.get("review_summary", "No admin reviews yet."),
                    "details": supplier,
                }
            )

        try:
            ranked = self.gemini_client.recommend_suppliers(
                product_name=payload.product_name,
                quantity=payload.quantity,
                category=payload.category,
                requirements=payload.requirements,
                suppliers=candidates,
                top_k=payload.top_k,
            )
        except AIServiceError:
            ranked = self._fallback_recommendations(
                product_name=payload.product_name,
                category=payload.category,
                requirements=payload.requirements,
                suppliers=candidates,
                top_k=payload.top_k,
            )

        recommendations: list[SupplierRecommendationItem] = []
        seen_ids: set[str] = set()

        for item in ranked:
            candidate_id = str(item.get("candidate_id") or "")
            if not candidate_id or candidate_id in seen_ids or candidate_id not in supplier_map:
                continue

            supplier = supplier_map[candidate_id]
            recommendations.append(
                SupplierRecommendationItem(
                    supplier_id=candidate_id,
                    supplier_name=(
                        supplier.get("company_name")
                        or supplier.get("supplier_name")
                        or supplier.get("name")
                        or supplier.get("full_name")
                        or supplier.get("email")
                        or "Unknown Supplier"
                    ),
                    category=(
                        supplier.get("category")
                        or supplier.get("specialization")
                        or supplier.get("industry")
                        or supplier.get("service_type")
                        or "General"
                    ),
                    contact=supplier.get("email") or supplier.get("phone") or "Not available",
                    status=(
                        supplier.get("status")
                        or supplier.get("approval_status")
                        or supplier.get("verification_status")
                        or "active"
                    ),
                    score=max(0, min(100, int(item.get("score", 0)))),
                    reason=self._build_reason(
                        base_reason=str(item.get("reason") or "Recommended based on the requested product and requirements."),
                        review_summary=reviews_by_supplier.get(candidate_id, {}),
                    ),
                )
            )
            seen_ids.add(candidate_id)

        return recommendations[: payload.top_k]

    @staticmethod
    def _group_reviews(review_rows: list[dict]) -> dict[str, dict]:
        grouped: dict[str, dict] = {}

        for row in review_rows:
            context = row.get("context")
            if isinstance(context, str):
                try:
                    context = json.loads(context)
                except json.JSONDecodeError:
                    context = {}
            elif not isinstance(context, dict):
                context = {}

            supplier_id = str(
                row.get("supplier_id")
                or context.get("supplier_id")
                or row.get("user_id")
                or ""
            ).strip()
            if not supplier_id:
                continue

            rating = context.get("rating", row.get("rating"))
            try:
                numeric_rating = float(rating)
            except (TypeError, ValueError):
                numeric_rating = 0.0

            review_text = str(
                context.get("review_text")
                or row.get("review_text")
                or context.get("review")
                or row.get("review")
                or ""
            ).strip()

            bucket = grouped.setdefault(
                supplier_id,
                {"review_count": 0, "rating_total": 0.0, "highlights": []},
            )
            if numeric_rating > 0:
                bucket["review_count"] += 1
                bucket["rating_total"] += numeric_rating
            if review_text:
                bucket["highlights"].append(review_text)

        summary: dict[str, dict] = {}
        for supplier_id, bucket in grouped.items():
            review_count = bucket["review_count"]
            average_rating = round(bucket["rating_total"] / review_count, 1) if review_count else 0
            highlights = bucket["highlights"][:2]
            review_summary = " ".join(highlights) if highlights else "No written admin feedback yet."
            summary[supplier_id] = {
                "review_count": review_count,
                "average_rating": average_rating,
                "review_summary": review_summary,
            }

        return summary

    @staticmethod
    def _build_reason(base_reason: str, review_summary: dict) -> str:
        review_count = review_summary.get("review_count", 0)
        average_rating = review_summary.get("average_rating", 0)
        summary = review_summary.get("review_summary", "")

        if review_count and average_rating:
            return f"{base_reason} Admin rating: {average_rating}/5 from {review_count} review(s). {summary}".strip()

        return base_reason

    @staticmethod
    def _fallback_recommendations(
        product_name: str,
        category: str,
        requirements: str,
        suppliers: list[dict],
        top_k: int,
    ) -> list[dict]:
        search_terms = RecommendationService._tokenize(" ".join([product_name, category, requirements]))
        ranked: list[dict] = []

        for supplier in suppliers:
            searchable_fields = [
                supplier.get("supplier_name", ""),
                supplier.get("category", ""),
                supplier.get("status", ""),
                supplier.get("contact", ""),
                supplier.get("review_summary", ""),
                json.dumps(supplier.get("details", {})),
            ]
            searchable_text = " ".join(str(value) for value in searchable_fields)
            searchable_lower = searchable_text.lower()

            keyword_hits = sum(1 for term in search_terms if term in searchable_lower)
            average_rating = float(supplier.get("average_rating", 0) or 0)
            review_count = int(supplier.get("review_count", 0) or 0)
            is_active = str(supplier.get("status", "")).strip().lower() == "active"

            score = 40
            score += min(keyword_hits * 12, 36)
            score += min(int(round(average_rating * 6)), 30)
            score += min(review_count * 2, 10)
            if is_active:
                score += 8

            reason_parts = []
            if keyword_hits:
                reason_parts.append("Matches the requested product or category keywords.")
            if is_active:
                reason_parts.append("Supplier is currently marked active.")
            if review_count and average_rating:
                reason_parts.append(f"Admin reviews average {average_rating}/5.")
            if not reason_parts:
                reason_parts.append("Recommended using local matching because the AI ranking service is unavailable.")

            ranked.append(
                {
                    "candidate_id": supplier.get("candidate_id"),
                    "score": max(0, min(100, score)),
                    "reason": " ".join(reason_parts),
                }
            )

        ranked.sort(key=lambda item: item.get("score", 0), reverse=True)
        return ranked[:top_k]

    @staticmethod
    def _tokenize(raw_text: str) -> list[str]:
        return [token for token in "".join(ch.lower() if ch.isalnum() else " " for ch in raw_text).split() if len(token) > 2]
