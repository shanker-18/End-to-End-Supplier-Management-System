from __future__ import annotations

import logging
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.middleware.cors import CORSMiddleware

from app.core.config import get_settings
from app.core.exceptions import AppError
from app.routes.chatbot_routes import router as chatbot_router
from app.routes.delivery_routes import router as delivery_router
from app.routes.recommendation_routes import router as recommendation_router

# Configure logging
logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s - %(name)s - %(levelname)s - %(message)s'
)
logger = logging.getLogger(__name__)

settings = get_settings()

app = FastAPI(title=settings.app_name)

cors_kwargs = {
    "allow_origins": settings.cors_origins,
    "allow_credentials": True,
    "allow_methods": ["*"],
    "allow_headers": ["*"],
}

if settings.app_env.lower() == "development":
    cors_kwargs["allow_origin_regex"] = r"https?://(localhost|127\.0\.0\.1)(:\\d+)?$"

app.add_middleware(
    CORSMiddleware,
    **cors_kwargs,
)

app.include_router(delivery_router)
app.include_router(chatbot_router)
app.include_router(recommendation_router)


@app.exception_handler(AppError)
async def handle_app_error(_: Request, exc: AppError) -> JSONResponse:
    logger.error(f"AppError: {exc.detail} (status_code: {exc.status_code})")
    return JSONResponse(status_code=exc.status_code, content={"detail": exc.detail})


@app.get("/health")
def health_check() -> dict[str, str]:
    logger.info("Health check request")
    return {"status": "ok"}
