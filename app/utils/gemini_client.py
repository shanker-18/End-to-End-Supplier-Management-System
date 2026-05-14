from __future__ import annotations

import json
import logging
from io import BytesIO
from typing import Any
from xml.etree import ElementTree
from zipfile import BadZipFile, ZipFile

import google.generativeai as genai
from google.api_core import exceptions as google_exceptions
from pydantic import ValidationError

from app.core.config import get_settings
from app.core.exceptions import AIServiceError
from app.models.schemas import DeliveryExtraction

logger = logging.getLogger(__name__)


class GeminiClient:
    def __init__(self) -> None:
        settings = get_settings()
        if not settings.gemini_api_key:
            logger.error("Gemini API key is not configured")
            raise AIServiceError("Gemini API key is not configured")

        try:
            genai.configure(api_key=settings.gemini_api_key)
            self.model_names = self._build_model_list(
                primary_model=settings.gemini_model,
                fallback_models=settings.gemini_fallback_models,
            )
            logger.info("Gemini client initialized with models: %s", ", ".join(self.model_names))
        except Exception as exc:
            logger.error(f"Failed to initialize Gemini client: {exc}")
            raise AIServiceError("Failed to initialize AI service") from exc

    def extract_delivery_data(self, file_bytes: bytes, filename: str, content_type: str | None) -> DeliveryExtraction:
        mime_type = content_type or self._guess_mime_type(filename)
        prompt = (
            "Extract delivery note fields and return ONLY valid JSON with keys: "
            "po_number (string), item_code (string), delivered_qty (integer). "
            "Do not include any text before or after the JSON. "
            "Example format: {\"po_number\": \"PO123\", \"item_code\": \"ITEM456\", \"delivered_qty\": 100}"
        )
        try:
            logger.info(f"Extracting delivery data from {filename} (mime_type: {mime_type}, size: {len(file_bytes)} bytes)")
            
            # Build the request
            request_content = self._build_delivery_request(file_bytes, filename, mime_type, prompt)
            logger.debug(f"Request content type: {type(request_content)}")
            
            # Call Gemini with safety settings to allow more content types
            response = self._generate_content(
                request_content,
                generation_config=genai.types.GenerationConfig(
                    response_mime_type="application/json"
                )
            )
            
            logger.debug(f"Gemini response received")
            
            # Check if response has content
            if not response:
                logger.error("Gemini returned null response")
                raise AIServiceError("Gemini service returned no response. Please try again.")
            
            # Check for safety ratings or blocked content
            if response.prompt_feedback and response.prompt_feedback.block_reason:
                logger.warning(f"Response blocked: {response.prompt_feedback.block_reason}")
                raise AIServiceError("Request was blocked by safety filters. Please try a different file.")
            
            # Check if we have text content
            if not response.text or not response.text.strip():
                logger.error(f"Gemini returned empty text response. Full response: {response}")
                logger.debug(f"Response candidates: {response.candidates if hasattr(response, 'candidates') else 'N/A'}")
                raise AIServiceError("Gemini service returned an empty response. The file may not be a valid delivery note.")
            
            logger.debug(f"Response text: {response.text[:100]}...")
            payload = self._extract_json(response.text)
            extracted = DeliveryExtraction.model_validate(payload)
            logger.info(f"Successfully extracted delivery data: PO={extracted.po_number}, Item={extracted.item_code}, Qty={extracted.delivered_qty}")
            return extracted
        except google_exceptions.PermissionDenied as exc:
            logger.error("Gemini API permission denied - check API key and project access")
            raise AIServiceError(
                "Gemini access was denied for the configured project. Check the API key and project access."
            ) from exc
        except google_exceptions.InvalidArgument as exc:
            logger.error(f"Invalid argument to Gemini API: {exc}")
            raise AIServiceError("The uploaded file format is not supported by the AI service.") from exc
        except google_exceptions.ResourceExhausted as exc:
            logger.error("Gemini API rate limit or quota exceeded")
            raise AIServiceError("AI service is temporarily unavailable due to high demand. Please try again later.") from exc
        except google_exceptions.GoogleAPICallError as exc:
            logger.error(f"Gemini API error: {exc}")
            raise AIServiceError("Gemini service temporarily unavailable. Please try again.") from exc
        except (ValueError, ValidationError, json.JSONDecodeError) as exc:
            logger.error(f"Failed to parse extraction response: {exc}")
            raise AIServiceError("Could not parse delivery data from the uploaded file. Ensure it contains valid delivery information.") from exc
        except AIServiceError:
            raise
        except Exception as exc:
            logger.error(f"Unexpected error in extract_delivery_data: {exc}", exc_info=True)
            raise AIServiceError("An unexpected error occurred while processing your delivery note.") from exc

    def generate_chat_response(self, message: str, context: dict[str, Any]) -> str:
        prompt = (
            "You are a support chatbot for a supply chain management system. "
            "Answer the user using all relevant information from the supplied database context across every table. "
            "Write concise, professional, user-friendly responses in natural language.\n\n"
            "For delivery status questions, format the response as a clean summary instead of exposing raw database fields. "
            "Do not mention technical field names such as ID, Supplier ID, invoice_id, delivery_id, created_at, updated_at, or table names. "
            "Highlight only the most important details: PO Number, Item Code, Delivered Quantity, Delivery Date, and Status. "
            "Convert timestamps into a readable date format such as 15 April 2026. "
            "If there are multiple matching delivery records, summarize them in a short list. "
            "If no delivery data is found, reply exactly: No delivery records found. "
            "Avoid unnecessary technical explanations such as saying you can provide more information or referring to database context.\n\n"
            "For dispute-related responses, clearly show the expected quantity versus the delivered quantity. "
            "State whether the issue is a shortfall or an excess delivery, and include the difference in units in plain language. "
            "Example phrasing: Expected: 50 units, Delivered: 40 units, Shortfall: 10 units. "
            "If the delivery exceeds the expected amount, use wording such as: Expected: 50 units, Delivered: 60 units, Excess: 10 units. "
            "Keep dispute summaries concise and professional.\n\n"
            "Use this format for delivery status responses:\n"
            "Delivery Status Summary:\n\n"
            "PO Number: <value>\n"
            "Item: <value>\n"
            "Quantity Delivered: <value> units\n"
            "Delivery Date: <readable date>\n"
            "Status: <value>\n\n"
            "For dispute summaries, include these lines when the data is available:\n"
            "Expected Quantity: <value> units\n"
            "Delivered Quantity: <value> units\n"
            "Shortfall: <value> units\n"
            "or\n"
            "Excess: <value> units\n\n"
            "If the context is insufficient for non-delivery questions, say what information is missing in simple language.\n\n"
            f"User message: {message}\n\n"
            f"Database context:\n{json.dumps(context, indent=2)}"
        )
        try:
            logger.info(f"Generating chat response for message: {message[:50]}...")
            response = self._generate_content(prompt)
            text = self._get_response_text(response)
            if not text:
                raise AIServiceError("Gemini returned an empty chat response. Try again with a shorter question.")
            logger.info("Chat response generated successfully")
            return text
        except google_exceptions.PermissionDenied as exc:
            logger.error("Gemini API permission denied for chat response")
            raise AIServiceError(
                "Gemini access was denied for the configured project. Check the API key and project access."
            ) from exc
        except google_exceptions.ResourceExhausted as exc:
            logger.error("Gemini API rate limit exceeded for chat response")
            raise AIServiceError("AI service is temporarily unavailable. Please try again later.") from exc
        except google_exceptions.GoogleAPICallError as exc:
            logger.error(f"Gemini API error generating chat response: {exc}")
            raise AIServiceError("Gemini service temporarily unavailable. Please try again.") from exc
        except AIServiceError:
            raise
        except Exception as exc:
            logger.error(f"Unexpected error generating chat response: {exc}", exc_info=True)
            raise AIServiceError("An unexpected error occurred while generating the response.") from exc

    def recommend_suppliers(
        self,
        product_name: str,
        quantity: int,
        category: str,
        requirements: str,
        suppliers: list[dict[str, Any]],
        top_k: int = 3,
    ) -> list[dict[str, Any]]:
        prompt = (
            "You are an expert procurement assistant. "
            "Rank the best suppliers for the admin's request using only the supplier candidates provided. "
            "Prefer suppliers whose category, specialization, inventory, approval status, pricing, service area, or notes best match the request. "
            "Return ONLY valid JSON in this exact shape: "
            "{\"recommendations\": [{\"candidate_id\": \"...\", \"score\": 92, \"reason\": \"short reason\"}]}. "
            f"Return at most {top_k} recommendations. "
            "Do not invent suppliers and do not include markdown.\n\n"
            f"Requested product: {product_name}\n"
            f"Requested quantity: {quantity}\n"
            f"Requested category: {category}\n"
            f"Admin requirements: {requirements or 'No extra requirements provided.'}\n\n"
            f"Supplier candidates:\n{json.dumps(suppliers, indent=2)}"
        )
        try:
            logger.info("Generating supplier recommendations")
            response = self._generate_content(
                prompt,
                generation_config=genai.types.GenerationConfig(
                    response_mime_type="application/json"
                )
            )

            if not response or not response.text or not response.text.strip():
                raise AIServiceError("Gemini service returned an empty recommendation response.")

            payload = self._extract_json(response.text)
            recommendations = payload.get("recommendations", [])
            if not isinstance(recommendations, list):
                raise AIServiceError("AI service returned an invalid recommendations payload.")

            return recommendations[:top_k]
        except google_exceptions.PermissionDenied as exc:
            logger.error("Gemini API permission denied for recommendations")
            raise AIServiceError(
                "Gemini access was denied for the configured project. Check the API key and project access."
            ) from exc
        except google_exceptions.ResourceExhausted as exc:
            logger.error("Gemini API rate limit exceeded for recommendations")
            raise AIServiceError("AI service is temporarily unavailable. Please try again later.") from exc
        except google_exceptions.GoogleAPICallError as exc:
            logger.error(f"Gemini API error generating recommendations: {exc}")
            raise AIServiceError("Gemini service temporarily unavailable. Please try again.") from exc
        except (ValueError, json.JSONDecodeError) as exc:
            logger.error(f"Failed to parse recommendation response: {exc}")
            raise AIServiceError("Could not parse supplier recommendations from the AI service.") from exc
        except AIServiceError:
            raise
        except Exception as exc:
            logger.error(f"Unexpected error generating supplier recommendations: {exc}", exc_info=True)
            raise AIServiceError("An unexpected error occurred while generating supplier recommendations.") from exc

    def generate_supplier_invoice(self, payload: dict[str, Any]) -> dict[str, Any]:
        prompt = (
            "You are an expert invoice drafting assistant for suppliers. "
            "Generate a clean supplier invoice draft using only the data provided. "
            "Return ONLY valid JSON in this exact shape: "
            "{\"invoice\": {"
            "\"invoice_number\": \"...\", "
            "\"po_number\": \"...\", "
            "\"item_code\": \"...\", "
            "\"quantity\": 1, "
            "\"unit_price\": 100.0, "
            "\"subtotal\": 100.0, "
            "\"cgst\": 0.0, "
            "\"sgst\": 0.0, "
            "\"total_amount\": 100.0, "
            "\"notes\": \"...\", "
            "\"summary\": \"short professional summary\""
            "}}. "
            "The subtotal must equal quantity multiplied by unit_price. "
            "The total_amount must equal subtotal plus cgst plus sgst. "
            "If po_number or item_code are missing, generate sensible business placeholders. "
            "Do not include markdown.\n\n"
            f"Supplier and request data:\n{json.dumps(payload, indent=2)}"
        )

        try:
            logger.info("Generating supplier invoice draft")
            response = self._generate_content(
                prompt,
                generation_config=genai.types.GenerationConfig(
                    response_mime_type="application/json"
                )
            )

            if not response or not response.text or not response.text.strip():
                raise AIServiceError("Gemini service returned an empty invoice draft response.")

            payload = self._extract_json(response.text)
            invoice = payload.get("invoice")
            if not isinstance(invoice, dict):
                raise AIServiceError("AI service returned an invalid invoice draft payload.")

            return payload
        except google_exceptions.PermissionDenied as exc:
            logger.error("Gemini API permission denied for invoice drafting")
            raise AIServiceError(
                "Gemini access was denied for the configured project. Check the API key and project access."
            ) from exc
        except google_exceptions.ResourceExhausted as exc:
            logger.error("Gemini API rate limit exceeded for invoice drafting")
            raise AIServiceError("AI service is temporarily unavailable. Please try again later.") from exc
        except google_exceptions.GoogleAPICallError as exc:
            logger.error(f"Gemini API error generating invoice draft: {exc}")
            raise AIServiceError("Gemini service temporarily unavailable. Please try again.") from exc
        except (ValueError, json.JSONDecodeError) as exc:
            logger.error(f"Failed to parse invoice draft response: {exc}")
            raise AIServiceError("Could not parse supplier invoice draft from the AI service.") from exc
        except AIServiceError:
            raise
        except Exception as exc:
            logger.error(f"Unexpected error generating supplier invoice draft: {exc}", exc_info=True)
            raise AIServiceError("An unexpected error occurred while generating the invoice draft.") from exc

    def extract_document_text(self, file_bytes: bytes, filename: str, content_type: str | None) -> str:
        mime_type = content_type or self._guess_mime_type(filename)
        prompt = (
            "Extract all readable text from this payment receipt image or document. "
            "Return only the plain text you can read from the file. "
            "Do not summarize. Do not add explanations."
        )
        try:
            logger.info("Extracting document text from %s (mime_type: %s, size: %s bytes)", filename, mime_type, len(file_bytes))
            request_content = self._build_delivery_request(file_bytes, filename, mime_type, prompt)
            response = self._generate_content(request_content)
            extracted_text = self._get_response_text(response)
            if not extracted_text:
                raise AIServiceError("The uploaded file did not contain readable payment text.")
            return extracted_text
        except google_exceptions.PermissionDenied as exc:
            logger.error("Gemini API permission denied while extracting document text")
            raise AIServiceError(
                "Gemini access was denied for the configured project. Check the API key and project access."
            ) from exc
        except google_exceptions.InvalidArgument as exc:
            logger.error("Invalid argument to Gemini API while extracting document text: %s", exc)
            raise AIServiceError("The uploaded file format is not supported by the AI service.") from exc
        except google_exceptions.ResourceExhausted as exc:
            logger.error("Gemini quota exceeded while extracting document text")
            raise AIServiceError("AI service is temporarily unavailable due to high demand. Please try again later.") from exc
        except google_exceptions.GoogleAPICallError as exc:
            logger.error("Gemini API error while extracting document text: %s", exc)
            raise AIServiceError("Gemini service temporarily unavailable. Please try again.") from exc
        except AIServiceError:
            raise
        except Exception as exc:
            logger.error("Unexpected error extracting document text: %s", exc, exc_info=True)
            raise AIServiceError("An unexpected error occurred while reading the uploaded payment proof.") from exc

    @staticmethod
    def _extract_json(raw_text: str) -> dict[str, Any]:
        cleaned = raw_text.strip()
        if cleaned.startswith("```"):
            cleaned = cleaned.strip("`")
            cleaned = cleaned.replace("json", "", 1).strip()
        return json.loads(cleaned)

    @staticmethod
    def _build_model_list(primary_model: str, fallback_models: list[str]) -> list[str]:
        candidates = [primary_model, *fallback_models]
        model_names: list[str] = []
        for candidate in candidates:
            cleaned = candidate.strip()
            if cleaned and cleaned not in model_names:
                model_names.append(cleaned)
        return model_names

    def _generate_content(self, prompt: Any, generation_config: Any | None = None) -> Any:
        last_resource_exhausted: Exception | None = None
        last_not_found: Exception | None = None

        for model_name in self.model_names:
            try:
                logger.info("Calling Gemini model: %s", model_name)
                model = genai.GenerativeModel(model_name)
                return model.generate_content(prompt, generation_config=generation_config)
            except google_exceptions.PermissionDenied as exc:
                logger.error("Gemini API permission denied for model %s", model_name)
                raise AIServiceError(
                    "Gemini access was denied for the configured API key or project. "
                    "Check the API key and the enabled model."
                ) from exc
            except google_exceptions.ResourceExhausted as exc:
                logger.warning("Gemini quota or rate limit exceeded for model %s", model_name)
                last_resource_exhausted = exc
                continue
            except google_exceptions.NotFound as exc:
                logger.warning("Gemini model %s was not found or is unavailable to this key", model_name)
                last_not_found = exc
                continue

        if last_resource_exhausted:
            raise AIServiceError(
                "Gemini API quota or rate limit has been exceeded for the configured model(s). "
                "Wait a minute or switch to a model your key can access."
            ) from last_resource_exhausted
        if last_not_found:
            raise AIServiceError(
                "The configured Gemini model is unavailable for this API key. "
                "Update GEMINI_MODEL or add a compatible GEMINI_FALLBACK_MODELS entry."
            ) from last_not_found

        raise AIServiceError("Gemini service temporarily unavailable. Please try again.")

    @staticmethod
    def _get_response_text(response: Any) -> str:
        if not response:
            return ""

        prompt_feedback = getattr(response, "prompt_feedback", None)
        block_reason = getattr(prompt_feedback, "block_reason", None)
        if block_reason:
            raise AIServiceError("Gemini blocked the response due to safety filters. Try rephrasing the question.")

        text = getattr(response, "text", None)
        if isinstance(text, str) and text.strip():
            return text.strip()

        candidates = getattr(response, "candidates", None) or []
        for candidate in candidates:
            content = getattr(candidate, "content", None)
            parts = getattr(content, "parts", None) or []
            collected_parts: list[str] = []
            for part in parts:
                part_text = getattr(part, "text", None)
                if isinstance(part_text, str) and part_text.strip():
                    collected_parts.append(part_text.strip())
            if collected_parts:
                return "\n".join(collected_parts).strip()

        return ""

    def _build_delivery_request(
        self,
        file_bytes: bytes,
        filename: str,
        mime_type: str,
        prompt: str,
    ) -> list[Any]:
        if filename.lower().endswith(".docx"):
            docx_text = self._extract_docx_text(file_bytes)
            return [f"{prompt}\n\nDelivery note text:\n{docx_text}"]
        return [{"mime_type": mime_type, "data": file_bytes}, prompt]

    @staticmethod
    def _extract_docx_text(file_bytes: bytes) -> str:
        try:
            logger.info("Extracting text from DOCX file")
            with ZipFile(BytesIO(file_bytes)) as archive:
                document_xml = archive.read("word/document.xml")
        except (BadZipFile, KeyError) as exc:
            logger.error(f"Failed to read DOCX file: {exc}")
            raise AIServiceError("The uploaded DOCX file could not be read.") from exc

        try:
            root = ElementTree.fromstring(document_xml)
            namespace = {"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"}
            lines: list[str] = []

            for paragraph in root.findall(".//w:p", namespace):
                text_runs = [node.text for node in paragraph.findall(".//w:t", namespace) if node.text]
                if text_runs:
                    lines.append("".join(text_runs))

            extracted = "\n".join(lines).strip()
            if not extracted:
                logger.warning("Extracted DOCX file did not contain readable text")
                raise AIServiceError("The uploaded DOCX file did not contain readable text.")
            
            logger.info(f"Successfully extracted {len(lines)} paragraphs from DOCX")
            return extracted
        except ElementTree.ParseError as exc:
            logger.error(f"Failed to parse DOCX XML: {exc}")
            raise AIServiceError("The DOCX file could not be parsed.") from exc

    @staticmethod
    def _guess_mime_type(filename: str) -> str:
        lowered = filename.lower()
        if lowered.endswith(".pdf"):
            return "application/pdf"
        if lowered.endswith(".docx"):
            return "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        if lowered.endswith(".png"):
            return "image/png"
        if lowered.endswith(".jpg") or lowered.endswith(".jpeg"):
            return "image/jpeg"
        return "application/octet-stream"
