"""Web search: the one tool definition every searching call sends.

Calls whose job is searching the web (resume research and discovery, the
related-portfolio finder) run on the provider's low-cost ``search`` tier,
resolved with ``get_provider(session, user_id, "search")``: Claude Haiku 5.5 on
Anthropic, GPT-6 Luna on OpenAI. Writing turns that merely carry the tool keep
their own model.
"""

from __future__ import annotations

from app.llm.provider import LLMProviderPort


def web_search_tools(provider: LLMProviderPort, max_uses: int) -> list[dict]:
    """The web search tool for ``provider``, or none when its model has no search.

    Written in Anthropic's shape; the OpenAI adapter maps it onto its own.
    Called directly, never from a code sandbox: left to its default,
    web_search_20260209 also runs from one (dynamic filtering), and on research
    turns the model's search script crashed on the result's shape, every retry
    re-ran the search, and the budget ran out before it read a single result.
    Called directly, each result lands in the turn with its URL, and those URLs
    are what a dossier's sources are.
    """
    caps = getattr(provider, "caps", {})
    if not caps.get("server_web_search"):
        return []
    return [
        {
            "type": caps.get("web_search_tool_type", "web_search_20260209"),
            "name": "web_search",
            "max_uses": max_uses,
            "allowed_callers": ["direct"],
        }
    ]
