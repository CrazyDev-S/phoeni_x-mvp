"""Model capabilities and pricing.

Seeded into the ``model_catalog`` table so adding a model or correcting a
price is data, not a deploy. Figures are from the providers' pricing pages
(checked 2026-12-18); token prices are integer micro-dollars per million
tokens, never floats.

What a call costs is more than its tokens:

* Every web search is billed on its own, $10 per 1,000 at both providers.
  Search-heavy calls spend more on searches than on tokens.
* Haiku 5.5 has two rate cards: a request whose prompt (input plus cache
  reads and writes) is over 100K tokens pays 5x every token price. Each
  request is priced on its own, so a turn resumed after a pause is priced
  leg by leg, never on its sum.

The capability flags exist because the providers genuinely disagree, and the
disagreements are 400-level errors rather than soft failures:

* Current Anthropic models REJECT ``temperature``/``top_p``.
* ``output_config.effort`` errors on Haiku 4.5 - it is not a no-op.
* Haiku 4.5 still uses ``thinking={"type": "enabled", "budget_tokens": N}``;
  Opus 5 and Sonnet 5 use adaptive thinking and reject ``budget_tokens``.
* Sonnet 5.5 400s on ``thinking={"type": "disabled"}``; its thinking-off
  setting is ``{"type": "between_tools"}``, at effort ``high`` or below.
* Minimum cacheable prefixes are NOT monotonic across generations: 512 tokens
  on Opus 5 but 4096 on Haiku 4.5. Below the minimum, caching silently does
  nothing - no error, just ``cache_creation_input_tokens: 0``.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass, field

from app.models.enums import LLMProvider

M = 1_000_000  # micro-dollars in a dollar
WEB_SEARCH = 10_000  # micro-dollars per search: $10 per 1,000


@dataclass(frozen=True)
class ModelSpec:
    provider: LLMProvider
    model_id: str
    display_name: str
    tier: str  # heavy | mid | fast
    context_window: int
    max_output_tokens: int
    min_cacheable_prefix_tokens: int
    price_in_usd_micros: int
    price_out_usd_micros: int
    price_cache_read_usd_micros: int = 0
    price_cache_write_5m_usd_micros: int = 0
    price_cache_write_1h_usd_micros: int = 0
    # Each web search the provider runs for the call, on top of its tokens.
    price_web_search_usd_micros: int = 0
    # A request whose prompt is longer than this pays every token price times
    # long_prompt_factor. 0: one price at any length.
    long_prompt_tokens: int = 0
    long_prompt_factor: int = 1
    caps: dict = field(default_factory=dict)

    def as_row(self) -> dict:
        return asdict(self) | {"caps": self.caps}


def _anthropic_caps(
    *,
    effort: bool,
    adaptive_thinking: bool,
    mid_conversation_system: bool = False,
    server_fallbacks: bool = False,
    between_tools: bool = False,
) -> dict:
    return {
        "explicit_cache_breakpoints": True,
        "native_json_schema": True,
        "strict_tools": True,
        # Current Anthropic models 400 on temperature/top_p/top_k.
        "temperature": False,
        "effort": effort,
        "adaptive_thinking": adaptive_thinking,
        # Haiku 4.5 and older still take a fixed thinking budget.
        "thinking_budget_tokens": not adaptive_thinking,
        "server_web_search": effort,
        "web_search_tool_type": "web_search_20260209",
        "mid_conversation_system": mid_conversation_system,
        "server_fallbacks": server_fallbacks,
        "between_tools": between_tools,
        "streaming": True,
    }


ANTHROPIC_MODELS = [
    ModelSpec(
        provider=LLMProvider.ANTHROPIC,
        model_id="claude-sonnet-5-5",
        display_name="Claude Sonnet 5.5",
        tier="heavy",
        context_window=1_000_000,
        max_output_tokens=128_000,
        min_cacheable_prefix_tokens=512,
        price_in_usd_micros=2 * M,
        price_out_usd_micros=10 * M,
        # Cache hits are 0.05x input on Sonnet 5.5, half Sonnet 5's.
        price_cache_read_usd_micros=int(0.1 * M),
        price_cache_write_5m_usd_micros=int(2.5 * M),
        price_cache_write_1h_usd_micros=4 * M,
        price_web_search_usd_micros=WEB_SEARCH,
        caps=_anthropic_caps(
            effort=True,
            adaptive_thinking=True,
            mid_conversation_system=True,
            between_tools=True,
        ),
    ),
    ModelSpec(
        provider=LLMProvider.ANTHROPIC,
        model_id="claude-opus-5",
        display_name="Claude Opus 5",
        tier="heavy",
        context_window=1_000_000,
        max_output_tokens=128_000,
        min_cacheable_prefix_tokens=512,
        price_in_usd_micros=5 * M,
        price_out_usd_micros=25 * M,
        price_cache_read_usd_micros=int(0.5 * M),      # 0.1x input
        price_cache_write_5m_usd_micros=int(6.25 * M),  # 1.25x input
        price_cache_write_1h_usd_micros=10 * M,         # 2x input
        price_web_search_usd_micros=WEB_SEARCH,
        caps=_anthropic_caps(
            effort=True,
            adaptive_thinking=True,
            mid_conversation_system=True,
            server_fallbacks=True,
        ),
    ),
    ModelSpec(
        provider=LLMProvider.ANTHROPIC,
        model_id="claude-sonnet-5",
        display_name="Claude Sonnet 5",
        tier="mid",
        context_window=1_000_000,
        max_output_tokens=128_000,
        min_cacheable_prefix_tokens=1024,
        price_in_usd_micros=2 * M,
        price_out_usd_micros=10 * M,
        price_cache_read_usd_micros=int(0.2 * M),
        price_cache_write_5m_usd_micros=int(2.5 * M),
        price_cache_write_1h_usd_micros=4 * M,
        price_web_search_usd_micros=WEB_SEARCH,
        # Sonnet 5 does not take mid-conversation system messages.
        caps=_anthropic_caps(effort=True, adaptive_thinking=True),
    ),
    ModelSpec(
        provider=LLMProvider.ANTHROPIC,
        model_id="claude-sonnet-4-6",
        display_name="Claude Sonnet 4.6",
        tier="mid",
        context_window=1_000_000,
        max_output_tokens=128_000,
        min_cacheable_prefix_tokens=1024,
        price_in_usd_micros=3 * M,
        price_out_usd_micros=15 * M,
        price_cache_read_usd_micros=int(0.3 * M),
        price_cache_write_5m_usd_micros=int(3.75 * M),
        price_cache_write_1h_usd_micros=6 * M,
        price_web_search_usd_micros=WEB_SEARCH,
        # Effort stops at max with no xhigh; no mid-conversation system messages.
        caps=_anthropic_caps(effort=True, adaptive_thinking=True),
    ),
    ModelSpec(
        provider=LLMProvider.ANTHROPIC,
        model_id="claude-haiku-5-5",
        display_name="Claude Haiku 5.5",
        tier="fast",
        context_window=1_000_000,
        max_output_tokens=128_000,
        min_cacheable_prefix_tokens=1024,
        # For prompts up to 100K tokens; longer ones pay 5x (below).
        price_in_usd_micros=int(0.1 * M),
        price_out_usd_micros=int(0.5 * M),
        price_cache_read_usd_micros=int(0.01 * M),
        price_cache_write_5m_usd_micros=int(0.125 * M),
        price_cache_write_1h_usd_micros=int(0.2 * M),
        price_web_search_usd_micros=WEB_SEARCH,
        long_prompt_tokens=100_000,
        long_prompt_factor=5,
        caps=_anthropic_caps(effort=True, adaptive_thinking=True),
    ),
    ModelSpec(
        provider=LLMProvider.ANTHROPIC,
        model_id="claude-haiku-4-5",
        display_name="Claude Haiku 4.5",
        tier="fast",
        context_window=200_000,
        max_output_tokens=64_000,
        min_cacheable_prefix_tokens=4096,
        price_in_usd_micros=1 * M,
        price_out_usd_micros=5 * M,
        price_cache_read_usd_micros=int(0.1 * M),
        price_cache_write_5m_usd_micros=int(1.25 * M),
        price_cache_write_1h_usd_micros=2 * M,
        price_web_search_usd_micros=WEB_SEARCH,
        # effort errors here, and thinking still takes budget_tokens.
        caps=_anthropic_caps(effort=False, adaptive_thinking=False),
    ),
]

OPENAI_MODELS = [
    ModelSpec(
        provider=LLMProvider.OPENAI,
        model_id="gpt-6.1-sol",
        display_name="GPT-6.1 Sol",
        tier="heavy",
        # 1.05M total, of which at most 922K may be input.
        context_window=1_050_000,
        max_output_tokens=128_000,
        min_cacheable_prefix_tokens=1024,
        # From OpenAI's model page. Cached input has no separate write price.
        price_in_usd_micros=2 * M,
        price_out_usd_micros=10 * M,
        price_cache_read_usd_micros=int(0.1 * M),
        caps={
            "explicit_cache_breakpoints": False,
            "native_json_schema": True,
            "strict_tools": True,
            # Reasoning is always on; temperature support is undocumented, so
            # it is never sent rather than risked as a 400.
            "temperature": False,
            "effort": True,
            "adaptive_thinking": False,
            "thinking_budget_tokens": False,
            "server_web_search": False,
            "mid_conversation_system": False,
            "server_fallbacks": False,
            "streaming": True,
        },
    ),
    ModelSpec(
        provider=LLMProvider.OPENAI,
        model_id="gpt-6-luna",
        display_name="GPT-6 Luna",
        tier="fast",
        context_window=1_050_000,
        max_output_tokens=128_000,
        min_cacheable_prefix_tokens=1024,
        # From OpenAI's model page. Prompts over 272K input tokens bill at 2x
        # input and 1.5x output; no search call comes near that.
        price_in_usd_micros=int(0.1 * M),
        price_out_usd_micros=int(0.5 * M),
        price_cache_read_usd_micros=int(0.01 * M),
        price_web_search_usd_micros=WEB_SEARCH,
        caps={
            "explicit_cache_breakpoints": False,
            "native_json_schema": True,
            "strict_tools": True,
            "temperature": False,
            "effort": True,
            "adaptive_thinking": False,
            "thinking_budget_tokens": False,
            "server_web_search": True,
            "web_search_tool_type": "web_search",
            "mid_conversation_system": False,
            "server_fallbacks": False,
            "streaming": True,
        },
    ),
    ModelSpec(
        provider=LLMProvider.OPENAI,
        model_id="gpt-5.2",
        display_name="GPT-5.2",
        tier="heavy",
        context_window=400_000,
        max_output_tokens=128_000,
        # OpenAI caching is implicit above roughly 1024 tokens; there are no
        # markers to place and no TTL to choose.
        min_cacheable_prefix_tokens=1024,
        price_in_usd_micros=0,
        price_out_usd_micros=0,
        caps={
            "explicit_cache_breakpoints": False,
            "native_json_schema": True,
            "strict_tools": True,
            "temperature": True,
            "effort": True,
            "adaptive_thinking": False,
            "thinking_budget_tokens": False,
            "server_web_search": False,
            "mid_conversation_system": False,
            "server_fallbacks": False,
            "streaming": True,
            # Pricing is left at zero deliberately: it is not in this skill's
            # authoritative reference, so cost reporting is marked unknown for
            # OpenAI rather than guessed. Fill it from OpenAI's own docs.
            "pricing_unknown": True,
        },
    ),
    ModelSpec(
        provider=LLMProvider.OPENAI,
        model_id="gpt-4.1",
        display_name="GPT-4.1",
        tier="mid",
        context_window=1_047_576,
        max_output_tokens=32_768,
        min_cacheable_prefix_tokens=1024,
        price_in_usd_micros=2 * M,
        price_out_usd_micros=8 * M,
        price_cache_read_usd_micros=int(0.5 * M),
        caps={
            "explicit_cache_breakpoints": False,
            "native_json_schema": True,
            "strict_tools": True,
            "temperature": True,
            # Not a reasoning model: a `reasoning` parameter is a 400.
            "effort": False,
            "adaptive_thinking": False,
            "thinking_budget_tokens": False,
            "server_web_search": False,
            "mid_conversation_system": False,
            "server_fallbacks": False,
            "streaming": True,
        },
    ),
]

ALL_MODELS = ANTHROPIC_MODELS + OPENAI_MODELS
BY_ID = {(m.provider, m.model_id): m for m in ALL_MODELS}

# ``search`` runs every call whose job is web search, on the provider's
# low-cost model. It has no Settings field: it is always this model.
DEFAULT_TIERS = {
    LLMProvider.ANTHROPIC: {
        "heavy": "claude-sonnet-5-5",
        "mid": "claude-sonnet-5-5",
        "fast": "claude-sonnet-5-5",
        "search": "claude-haiku-5-5",
    },
    LLMProvider.OPENAI: {
        "heavy": "gpt-6.1-sol",
        "mid": "gpt-6.1-sol",
        "fast": "gpt-6.1-sol",
        "search": "gpt-6-luna",
    },
}


def spec_for(provider: LLMProvider, model_id: str) -> ModelSpec | None:
    return BY_ID.get((provider, model_id))


def belongs_to_other_provider(provider: LLMProvider, model_id: str) -> bool:
    """A catalog model of a different provider. Unknown ids are left alone."""
    return any(
        spec_for(other, model_id) for other in LLMProvider if other is not provider
    )


def cost_micros(spec: ModelSpec | None, usage: dict) -> int:
    """ONE request's cost in micro-dollars: tokens and searches. Integer arithmetic end to end.

    Never pass it a sum of requests: a prompt's length picks its token prices.
    """
    if spec is None or spec.caps.get("pricing_unknown"):
        return 0
    read = usage.get("cache_read_tokens", 0)
    written_5m = usage.get("cache_write_5m_tokens", 0)
    written_1h = usage.get("cache_write_1h_tokens", 0)
    prompt = usage.get("input_tokens", 0) + read + written_5m + written_1h
    long = spec.long_prompt_tokens and prompt > spec.long_prompt_tokens
    tokens = (
        usage.get("input_tokens", 0) * spec.price_in_usd_micros
        + usage.get("output_tokens", 0) * spec.price_out_usd_micros
        + read * spec.price_cache_read_usd_micros
        + written_5m * spec.price_cache_write_5m_usd_micros
        + written_1h * spec.price_cache_write_1h_usd_micros
    ) * (spec.long_prompt_factor if long else 1) // M
    return tokens + usage.get("web_search_requests", 0) * spec.price_web_search_usd_micros
