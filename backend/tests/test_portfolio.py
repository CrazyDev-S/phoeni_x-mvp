from __future__ import annotations

import asyncio

from app.freelancing import portfolio
from app.llm.provider import LLMResponse


async def test_live_stops_after_first_fifteen_ranked_links_load(monkeypatch) -> None:
    cancelled: set[int] = set()

    async def loads(client, url: str) -> bool:
        index = int(url.rsplit("/", 1)[-1])
        if index == 0:
            await asyncio.sleep(0.01)
            return False
        if index <= portfolio.WANTED:
            return True
        try:
            await asyncio.Event().wait()
        except asyncio.CancelledError:
            cancelled.add(index)
            raise

    monkeypatch.setattr(portfolio, "_loads", loads)
    candidates = [
        {"url": f"https://example.com/product/{index}", "name": f"Product {index}"}
        for index in range(portfolio.WANTED + portfolio.SPARES)
    ]
    response = LLMResponse(
        text="", parsed={"match": "matching products", "kind": "web", "links": candidates}
    )

    result = await portfolio.live(response)

    assert [link["name"] for link in result["links"]] == [
        f"Product {index}" for index in range(1, portfolio.WANTED + 1)
    ]
    assert cancelled == set(range(portfolio.WANTED + 1, portfolio.WANTED + portfolio.SPARES))
