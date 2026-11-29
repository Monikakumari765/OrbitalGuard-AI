import asyncio
from datetime import datetime, timedelta, timezone

import httpx
import jwt

from app import main


def test_expired_watchlist_token_is_rejected() -> None:
    token = jwt.encode(
        {"sub": "1", "exp": datetime.now(timezone.utc) - timedelta(minutes=1)},
        main.JWT_SECRET,
        algorithm=main.JWT_ALGORITHM,
    )

    async def request() -> httpx.Response:
        transport = httpx.ASGITransport(app=main.app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            return await client.get(
                "/api/watchlist/1", headers={"Authorization": f"Bearer {token}"}
            )

    response = asyncio.run(request())

    assert response.status_code == 401
    assert response.json()["detail"] == "Invalid or expired token"
