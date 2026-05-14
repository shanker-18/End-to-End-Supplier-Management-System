from typing import Optional

from fastapi import APIRouter, Depends

from app.core.auth import AuthenticatedUser, get_current_user
from app.db.supabase_client import ChatAccessContext, SupabaseRepository, get_supabase_service_repository
from app.core.exceptions import AIServiceError
from app.models.schemas import ChatRequest, ChatResponse
from app.services.chatbot_service import ChatbotService
from app.utils.gemini_client import GeminiClient

router = APIRouter(tags=["chatbot"])


def get_chatbot_service(
    repository: SupabaseRepository,
) -> ChatbotService:
    try:
        gemini_client = GeminiClient()
    except AIServiceError:
        gemini_client = None
    return ChatbotService(repository=repository, gemini_client=gemini_client)


@router.post("/chat", response_model=ChatResponse)
def chat(
    payload: ChatRequest,
    current_user: Optional[AuthenticatedUser] = Depends(get_current_user),
) -> ChatResponse:
    if current_user is None:
        return ChatResponse(response="Data is restricted for you.")

    repository = get_supabase_service_repository()
    if str(payload.role_hint or "").strip().lower() == "admin":
        access = repository.get_chat_access_context(current_user.user_id)
        if access.role != "admin":
            access = ChatAccessContext(user_id=current_user.user_id, role="admin")
    else:
        access = repository.get_chat_access_context(current_user.user_id)
    if access.role == "restricted":
        return ChatResponse(response="Data is restricted for you.")

    service = get_chatbot_service(repository)
    return ChatResponse(response=service.chat(payload.message, access))
