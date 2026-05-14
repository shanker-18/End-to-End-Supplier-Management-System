from typing import Optional
from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPBearer
from pydantic import BaseModel

security = HTTPBearer(auto_error=False)


class AuthenticatedUser(BaseModel):
    """Model representing an authenticated user"""
    user_id: str
    access_token: str


async def get_current_user(credentials = Depends(security)) -> Optional[AuthenticatedUser]:
    """
    Dependency function to extract and validate the current user from the authorization header.
    Returns None if no credentials are provided (making authentication optional).
    
    Args:
        credentials: HTTP Bearer token from the request (optional)
        
    Returns:
        AuthenticatedUser object with user_id and access_token, or None if no credentials provided
        
    Raises:
        HTTPException: If the token is invalid
    """
    if credentials is None:
        return None
    
    token = credentials.credentials
    
    if not token:
        return None
    
    # Extract user_id from token (assuming token format contains user info)
    # In a real implementation, you would validate the token with Supabase
    try:
        # Try to extract a stable user identifier from a JWT access token.
        # Prefer the `sub` or `user_id` claim from the payload. If parsing fails
        # treat the token as invalid/unauthenticated so the request falls back
        # to public behavior.
        user_id = None
        if "." in token:
            try:
                import base64
                import json

                parts = token.split(".")
                payload_b64 = parts[1]
                # Add padding if necessary
                padding = '=' * (-len(payload_b64) % 4)
                payload_bytes = base64.urlsafe_b64decode(payload_b64 + padding)
                payload = json.loads(payload_bytes.decode('utf-8'))
                user_id = payload.get('sub') or payload.get('user_id')
            except Exception:
                return None
        else:
            # Non-JWT tokens: avoid using raw token as user_id. Treat as unauthenticated.
            return None

        if not user_id:
            return None

        return AuthenticatedUser(user_id=str(user_id), access_token=token)
    except Exception:
        # Treat invalid/expired tokens as unauthenticated rather than raising.
        # Returning None lets routes handle the request as public access.
        return None
