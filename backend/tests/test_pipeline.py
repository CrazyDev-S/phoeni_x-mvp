"""Pipeline behaviour, exercised against a stub provider.

The point of these tests is the machinery BETWEEN the model calls: the parse
gate, the validation gate, and the bounded repair loop. They must not need an
API key, and they must not spend money.
"""

from __future__ import annotations

from datetime import date
from typing import ClassVar

import pytest

from app.llm.prompts import (
    COMPANY_RESEARCH_SYSTEM,
    CRITERIA_SYSTEM,
    EDUCATION_RESEARCH_SYSTEM,
)
from app.llm.provider import LLMError, LLMRequest, LLMResponse, SystemBlock, Usage
from app.remote.orchestration.resume_pipeline import (
    MAX_REPAIRS,
    STALL_DRAFTS,
    PipelineInput,
    ResumePipeline,
)
from app.remote.resume.parser import ResumeMarkdownError


class StubProvider:
    """Returns a scripted reply per call, and records what it was sent."""

    name = "stub"

    def __init__(self, replies: list[str]) -> None:
        self.replies = list(replies)
        self.requests: list[LLMRequest] = []

    async def complete(self, req: LLMRequest) -> LLMResponse:
        self.requests.append(req)
        text = self.replies.pop(0) if self.replies else "{}"
        return LLMResponse(
            text=text,
            parsed=_maybe_json(text),
            usage=Usage(input_tokens=10, output_tokens=20, cache_read_tokens=5),
            model="stub-model",
        )

    def stream(self, req):  # pragma: no cover - unused here
        raise NotImplementedError

    async def count_tokens(self, req) -> int:  # pragma: no cover
        return 0

    async def healthcheck(self):  # pragma: no cover
        return True, "ok"


def _maybe_json(text: str):
    import json

    try:
        return json.loads(text)
    except ValueError:
        return None


LEDGER_JSON = """{"mode":"grounded","total_years":9,"job_required_years":7,
"keyword_plan":[{"keyword":"FastAPI","priority":"MUST","planned_sections":["Skills"]},
{"keyword":"React","priority":"MUST","planned_sections":["Skills"]},
{"keyword":"Rust","priority":"NICE","planned_sections":["Skills"]}],
"gate":[{"id":1,"name":"Arithmetic","result":"PASS","evidence":"sums"}],
"dossiers":[]}"""

CRITERIA_JSON = """{"title":"Senior AI Engineer","standard_title":"Senior Software Engineer",
"required_years":7,"core_stack":["FastAPI","React"],"keyword_plan":[
{"keyword":"FastAPI","priority":"MUST","planned_sections":["Skills"]},
{"keyword":"React","priority":"MUST","planned_sections":["Skills"]},
{"keyword":"Kafka","priority":"NICE","planned_sections":["Skills"]}],
"essential_experience":["shipped LLM features to production"]}"""

FLAGS_JSON = """{"estimated_figures":[],"uncovered_requirements":[],
"must_verify":["Confirm the Veeva backlog figure"],"interview_probes":[],"notes":""}"""


async def drain(gen):
    events = []
    async for e in gen:
        events.append(e)
    return events


@pytest.mark.asyncio
async def test_happy_path_produces_a_result(aran_markdown: str) -> None:
    provider = StubProvider([LEDGER_JSON, aran_markdown])
    pipeline = ResumePipeline(provider)
    events = await drain(
        pipeline.generate(
            PipelineInput(target_title="Senior Software Engineer – AI Fullstack",
                          today=date(2026, 9, 11))
        )
    )
    result = events[-1].data["result"]

    assert events[-1].type == "done"
    assert result.resume.header.name == "Aran Thammasiri"
    assert result.ledger["total_years"] == 9
    assert result.flags is None
    assert result.report["must_have_total"] == 2
    assert result.report["must_have_covered"] == 2
    assert result.report["nice_to_have_covered"] == 0  # Rust genuinely absent
    assert result.needs_review is False
    # Two model calls: scenario and draft. Interview prep is on-demand.
    assert [c["purpose"] for c in result.calls] == ["scenario", "draft"]


@pytest.mark.asyncio
async def test_system_prefix_is_byte_identical_across_turns(aran_markdown: str) -> None:
    """The cached prefix must not drift between turns, or caching pays nothing."""
    provider = StubProvider([LEDGER_JSON, aran_markdown])
    await drain(ResumePipeline(provider).generate(PipelineInput(target_title="X")))

    prefixes = {r.system[0].text for r in provider.requests}
    assert len(prefixes) == 1, "system prompt changed between turns"
    # 1h, not the 5m default: a measured job ran nine minutes, so a 5-minute
    # entry expired mid-job and was re-written instead of read.
    assert all(r.system[0].cache == "1h" for r in provider.requests)


@pytest.mark.asyncio
async def test_volatile_values_stay_out_of_the_system_prompt(aran_markdown: str) -> None:
    """Today's date and the mode belong in the user turn, never the prefix."""
    provider = StubProvider([LEDGER_JSON, aran_markdown])
    await drain(
        ResumePipeline(provider).generate(
            PipelineInput(target_title="X", today=date(2026, 9, 11), base_country="Thailand")
        )
    )
    system = provider.requests[0].system[0].text
    assert "2026-09-11" not in system
    assert "Thailand" not in system
    assert "2026-09-11" in provider.requests[0].messages[0]["content"]


@pytest.mark.asyncio
async def test_validation_failure_triggers_one_repair_turn(aran_markdown: str) -> None:
    broken = aran_markdown.replace("Mentored 4 engineers", "Mentored several engineers")
    provider = StubProvider([LEDGER_JSON, broken, aran_markdown])
    result = (
        await drain(
            ResumePipeline(provider).generate(
                PipelineInput(target_title="X", today=date(2026, 9, 11))
            )
        )
    )[-1].data["result"]

    assert [c["purpose"] for c in result.calls] == ["scenario", "draft", "draft"]
    repair = provider.requests[2].messages[-1]["content"]
    assert "PLACEHOLDER_TOKEN" in repair
    assert "several" in repair
    assert result.needs_review is False  # the retry was clean


@pytest.mark.asyncio
async def test_parse_failure_reports_the_line_in_the_repair_turn(aran_markdown: str) -> None:
    garbage = "---\nname: A\ntitle: B\nlocation: C\n---\n\n## TECHNICAL SKILLS\n\n- nope\n"
    provider = StubProvider([LEDGER_JSON, garbage, aran_markdown])
    await drain(
        ResumePipeline(provider).generate(
            PipelineInput(target_title="X", today=date(2026, 9, 11))
        )
    )
    repair = provider.requests[2].messages[-1]["content"]
    assert "PARSE ERROR" in repair
    assert "line 9" in repair


def vague(markdown: str, word: str) -> str:
    return markdown.replace("Mentored 4 engineers", f"Mentored {word} engineers")


async def generate(provider: StubProvider):
    events = await drain(
        ResumePipeline(provider).generate(
            PipelineInput(target_title="X", today=date(2026, 9, 11))
        )
    )
    return events[-1].data["result"]


@pytest.mark.asyncio
async def test_repairs_continue_until_the_draft_is_clean(aran_markdown: str) -> None:
    """Regression: repairs stopped after two rounds and shipped the errors."""
    drafts = [vague(aran_markdown, w) for w in ("several", "various", "numerous")]
    provider = StubProvider([LEDGER_JSON, *drafts, aran_markdown])
    result = await generate(provider)

    assert [c["purpose"] for c in result.calls] == [
        "scenario", "draft", "draft", "draft", "draft",
    ]
    assert result.needs_review is False


@pytest.mark.asyncio
async def test_an_error_that_survives_a_repair_is_called_out(aran_markdown: str) -> None:
    broken = vague(aran_markdown, "several")
    provider = StubProvider([LEDGER_JSON, broken, broken, aran_markdown])
    await generate(provider)

    first, second = (provider.requests[i].messages[-1]["content"] for i in (2, 3))
    assert "STILL FAILING" not in first
    assert "STILL FAILING" in second


@pytest.mark.asyncio
async def test_a_stuck_model_stops_early_and_the_result_is_flagged(aran_markdown: str) -> None:
    """The same errors back draft after draft will not change with more spend."""
    broken = vague(aran_markdown, "several")
    provider = StubProvider([LEDGER_JSON, *[broken] * STALL_DRAFTS])
    result = await generate(provider)

    drafts = [c for c in result.calls if c["purpose"] == "draft"]
    assert len(drafts) == STALL_DRAFTS
    # Surfaced honestly rather than silently shipped.
    assert result.needs_review is True
    assert any(f.rule_id == "PLACEHOLDER_TOKEN" for f in result.findings)


@pytest.mark.asyncio
async def test_repairs_are_capped_even_when_every_round_differs(aran_markdown: str) -> None:
    """A model that never fixes the problem must not loop forever."""
    words = ["several", "various", "numerous", "significant", "substantial", "multiple", "many"]
    assert len(words) > MAX_REPAIRS
    drafts = [vague(aran_markdown, w) for w in words[: MAX_REPAIRS + 1]]
    provider = StubProvider([LEDGER_JSON, *drafts])
    result = await generate(provider)

    assert len([c for c in result.calls if c["purpose"] == "draft"]) == MAX_REPAIRS + 1
    assert result.needs_review is True


@pytest.mark.asyncio
async def test_the_draft_with_the_fewest_errors_is_kept(aran_markdown: str) -> None:
    one = vague(aran_markdown, "several")
    two = one.replace("214 customer vaults", "[N] customer vaults")
    provider = StubProvider([LEDGER_JSON, one, *[two] * STALL_DRAFTS])
    result = await generate(provider)

    assert len([f for f in result.findings if f.severity == "error"]) == 1
    assert "[N]" not in result.content_markdown


@pytest.mark.asyncio
async def test_upgrade_repairs_a_saved_resume(aran_markdown: str) -> None:
    provider = StubProvider([aran_markdown])
    result = (
        await drain(
            ResumePipeline(provider).upgrade(
                base_resume_md=vague(aran_markdown, "several"),
                ledger=None,
                spec=PipelineInput(target_title="X", today=date(2026, 9, 11)),
            )
        )
    )[-1].data["result"]

    assert [c["purpose"] for c in result.calls] == ["draft"]
    assert "several" in provider.requests[0].messages[0]["content"]
    assert result.needs_review is False
    assert "several" not in result.content_markdown


@pytest.mark.asyncio
async def test_upgrading_a_clean_resume_spends_nothing(aran_markdown: str) -> None:
    provider = StubProvider([])
    result = (
        await drain(
            ResumePipeline(provider).upgrade(
                base_resume_md=aran_markdown,
                ledger=None,
                spec=PipelineInput(target_title="X", today=date(2026, 9, 11)),
            )
        )
    )[-1].data["result"]

    assert provider.requests == []
    assert result.content_markdown == aran_markdown


@pytest.mark.asyncio
async def test_an_upgrade_never_leaves_a_resume_worse(aran_markdown: str) -> None:
    broken = vague(aran_markdown, "several")
    worse = broken.replace("214 customer vaults", "[N] customer vaults")
    provider = StubProvider([worse] * STALL_DRAFTS)
    result = (
        await drain(
            ResumePipeline(provider).upgrade(
                base_resume_md=broken,
                ledger=None,
                spec=PipelineInput(target_title="X", today=date(2026, 9, 11)),
            )
        )
    )[-1].data["result"]

    assert result.content_markdown == broken


@pytest.mark.asyncio
async def test_unparseable_after_all_repairs_raises(aran_markdown: str) -> None:
    garbage = "---\nname: A\ntitle: B\nlocation: C\n---\n\n## TECHNICAL SKILLS\n\n- nope\n"
    provider = StubProvider([LEDGER_JSON, garbage, garbage, garbage])
    with pytest.raises(ResumeMarkdownError):
        await drain(
            ResumePipeline(provider).generate(PipelineInput(target_title="X"))
        )


@pytest.mark.asyncio
async def test_code_fences_are_stripped(aran_markdown: str) -> None:
    fenced = f"```markdown\n{aran_markdown}```"
    provider = StubProvider([LEDGER_JSON, fenced])
    result = (
        await drain(
            ResumePipeline(provider).generate(
                PipelineInput(target_title="X", today=date(2026, 9, 11))
            )
        )
    )[-1].data["result"]
    assert result.content_markdown.startswith("---")
    assert result.resume.header.name == "Aran Thammasiri"


@pytest.mark.asyncio
async def test_a_preamble_around_the_resume_is_dropped(aran_markdown: str) -> None:
    wrapped = f"Here is the resume.\n\n```markdown\n{aran_markdown}```\n\nLet me know of changes."
    provider = StubProvider([LEDGER_JSON, wrapped])
    result = await generate(provider)

    assert [c["purpose"] for c in result.calls] == ["scenario", "draft"]
    assert result.content_markdown.startswith("---")
    assert "Let me know" not in result.content_markdown


REFUSAL = (
    "I'm not going to write this resume. It would put employment at Disney and "
    "Red Hat that never happened on a real person's record."
)


@pytest.mark.asyncio
async def test_a_refusal_ends_the_run_with_its_reason() -> None:
    """Regression: a refusal was repaired as a parse error six passes running,
    and the run failed on "missing '---' opener" instead of on its reason."""
    provider = StubProvider([LEDGER_JSON, REFUSAL, REFUSAL, REFUSAL])
    with pytest.raises(LLMError) as raised:
        await generate(provider)

    assert raised.value.code == "MODEL_DECLINED"
    assert "Disney and Red Hat" in raised.value.message
    assert len(provider.requests) == 2  # scenario and one draft; no repairs


@pytest.mark.asyncio
async def test_a_refusal_during_repair_keeps_the_best_draft(aran_markdown: str) -> None:
    broken = vague(aran_markdown, "several")
    provider = StubProvider([LEDGER_JSON, broken, REFUSAL])
    result = await generate(provider)

    assert [c["purpose"] for c in result.calls] == ["scenario", "draft", "draft"]
    assert "several" in result.content_markdown
    assert result.needs_review is True


@pytest.mark.asyncio
async def test_unusable_inputs_stop_after_the_scenario_turn() -> None:
    ledger = '{"mode":"constructed","input_problem":"The job description is a reCAPTCHA page."}'
    provider = StubProvider([ledger])
    with pytest.raises(LLMError) as raised:
        await generate(provider)

    assert raised.value.code == "MODEL_DECLINED"
    assert "reCAPTCHA page" in raised.value.message
    assert len(provider.requests) == 1
    assert "input_problem" in provider.requests[0].messages[0]["content"]


async def tailor(provider: StubProvider, markdown: str):
    events = await drain(
        ResumePipeline(provider).tailor(
            base_resume_md=markdown,
            job_description="Senior AI engineer. Must have FastAPI, React. Kafka a plus.",
            company="Acme",
            spec=PipelineInput(target_title="Senior AI Engineer", today=date(2026, 9, 11)),
        )
    )
    return events[-1].data["result"]


@pytest.mark.asyncio
async def test_tailoring_scores_against_the_posting(aran_markdown: str) -> None:
    """Regression: tailoring had no keyword plan, so every result scored 0/0."""
    provider = StubProvider([CRITERIA_JSON, aran_markdown])
    result = await tailor(provider, aran_markdown)

    assert [c["purpose"] for c in result.calls] == ["criteria", "draft"]
    assert result.report["must_have_total"] == 2
    assert result.report["must_have_covered"] == 2
    assert result.report["years_required"] == 7
    assert result.report["companies"] == 3
    # Stored with the tailored resume, so an upgrade can score it again.
    assert [k["keyword"] for k in result.ledger["keyword_plan"]] == ["FastAPI", "React", "Kafka"]
    assert result.ledger_record()["criteria"]["core_stack"] == ["FastAPI", "React"]


@pytest.mark.asyncio
async def test_tailoring_works_from_the_criteria_not_the_posting(aran_markdown: str) -> None:
    provider = StubProvider([CRITERIA_JSON, aran_markdown])
    await tailor(provider, aran_markdown)

    criteria_call, draft_call = provider.requests
    # The criteria stage has its own small prompt and no tools.
    assert criteria_call.system[0].text == CRITERIA_SYSTEM
    assert not criteria_call.tools
    assert "Kafka a plus" in criteria_call.messages[0]["content"]

    tailoring = draft_call.messages[0]["content"]
    assert "Kafka a plus" not in tailoring, "the posting went past the criteria stage"
    assert "shipped LLM features to production" in tailoring
    assert "Aran Thammasiri" in tailoring
    assert draft_call.system[0].text != CRITERIA_SYSTEM


@pytest.mark.asyncio
async def test_unreadable_criteria_fall_back_to_the_posting(aran_markdown: str) -> None:
    provider = StubProvider(["not json", aran_markdown])
    result = await tailor(provider, aran_markdown)

    assert "Kafka a plus" in provider.requests[1].messages[0]["content"]
    assert result.criteria is None


@pytest.mark.asyncio
async def test_tailoring_to_a_page_that_is_no_posting_stops_at_the_criteria(
    aran_markdown: str,
) -> None:
    provider = StubProvider(['{"input_problem":"This is a login page, not a job posting."}'])
    with pytest.raises(LLMError) as raised:
        await tailor(provider, aran_markdown)

    assert raised.value.code == "MODEL_DECLINED"
    assert len(provider.requests) == 1


@pytest.mark.asyncio
async def test_a_missing_must_have_keyword_is_repaired(aran_markdown: str) -> None:
    rust_required = CRITERIA_JSON.replace('"Kafka","priority":"NICE"', '"Rust","priority":"MUST"')
    with_rust = aran_markdown.replace("FastAPI", "FastAPI, Rust", 1)
    provider = StubProvider([rust_required, aran_markdown, with_rust])
    result = await tailor(provider, aran_markdown)

    assert [c["purpose"] for c in result.calls] == ["criteria", "draft", "draft"]
    repair = provider.requests[2].messages[-1]["content"]
    assert "MUST_HAVE_COVERAGE" in repair
    assert "Rust" in repair
    assert result.report["must_have_covered"] == result.report["must_have_total"] == 3


@pytest.mark.asyncio
async def test_a_keyword_the_resume_cannot_support_stops_without_blocking(
    aran_markdown: str,
) -> None:
    """Coverage is chased, but an honest gap is not a rule error."""
    rust_required = CRITERIA_JSON.replace('"Kafka","priority":"NICE"', '"Rust","priority":"MUST"')
    provider = StubProvider([rust_required, *[aran_markdown] * STALL_DRAFTS])
    result = await tailor(provider, aran_markdown)

    assert len([c for c in result.calls if c["purpose"] == "draft"]) == STALL_DRAFTS
    assert result.report["must_have_covered"] == 2
    assert result.needs_review is False


@pytest.mark.asyncio
async def test_a_truncated_turn_is_retried_with_more_headroom(aran_markdown: str) -> None:
    """Regression: a real run truncated the scenario turn at its 24k cap and
    the pipeline accepted the cut-off JSON without noticing."""

    class TruncatingProvider(StubProvider):
        async def complete(self, req: LLMRequest) -> LLMResponse:
            response = await super().complete(req)
            # Truncate only the first scenario attempt.
            attempts = [r for r in self.requests if r.purpose == "scenario"]
            if req.purpose == "scenario" and len(attempts) == 1:
                response.stop_reason = "max_tokens"
            return response

    provider = TruncatingProvider([LEDGER_JSON, LEDGER_JSON, aran_markdown])
    result = (
        await drain(
            ResumePipeline(provider).generate(
                PipelineInput(target_title="X", today=date(2026, 9, 11))
            )
        )
    )[-1].data["result"]

    scenario_calls = [r for r in provider.requests if r.purpose == "scenario"]
    assert len(scenario_calls) == 2, "a truncated turn was accepted instead of retried"
    assert scenario_calls[1].max_output_tokens > scenario_calls[0].max_output_tokens
    assert result.ledger is not None


@pytest.mark.asyncio
async def test_truncating_twice_fails_loudly(aran_markdown: str) -> None:
    class AlwaysTruncates(StubProvider):
        async def complete(self, req: LLMRequest) -> LLMResponse:
            response = await super().complete(req)
            response.stop_reason = "max_tokens"
            return response

    provider = AlwaysTruncates([LEDGER_JSON] * 4)
    with pytest.raises(LLMError, match="truncated twice"):
        await drain(
            ResumePipeline(provider).generate(PipelineInput(target_title="X"))
        )


ANALYZE_JSON = """{"company_name":"Acme","company_focus":"SaaS","company_industry":"tech",
"company_tech_reputation":"","role_title":"Senior Engineer","standard_title":"Senior Software Engineer",
"seniority":"senior","required_years":5,"core_stack":["Python"],"keyword_plan":[],
"essential_experience":[],"domain":"","role_focus":"","hidden_priority":"",
"spelling_locale":"en-US","work_arrangement":"remote","ideal_employer_profile":"",
"input_problem":""}"""

DISCOVER_EMPLOYERS_JSON = """{"employers":[
{"employer":"Acme Corp","location":"SF","founded":2010,"still_active":true,
"industry":"SaaS","headcount":"200","notable_projects":["Widget"],"tech_stack":["Python"],
"engineering_culture":"agile","why_match":"relevant","sources":["https://acme.example.com"]}]}"""

DISCOVER_EDUCATION_JSON = """{"university":"Springfield U","location":"Springfield",
"global_ranking":500,"founded":1900,"strong_programs":["CS"],"degree":"B.S. Computer Science",
"graduation_year":2017,"sources":["https://springfield.example.edu"]}"""


@pytest.mark.asyncio
async def test_research_off_means_no_search_tool_and_no_unsatisfiable_gate(
    aran_markdown: str,
) -> None:
    """Without a research tool the model cannot source a dossier, so enforcing
    DOSSIER_PROVENANCE would fail every Mode B run."""
    provider = RoutedStub({
        "analyze": [ANALYZE_JSON],
        "discover_employers": [DISCOVER_EMPLOYERS_JSON],
        "discover_education": [DISCOVER_EDUCATION_JSON],
        "draft": [aran_markdown],
    })
    pipeline = ResumePipeline(provider, research_dossiers=False)
    result = (
        await drain(
            pipeline.generate(
                PipelineInput(
                    target_title="X", mode="constructed",
                    strict_dossier=True, today=date(2026, 9, 11),
                )
            )
        )
    )[-1].data["result"]

    assert all(not r.tools for r in provider.requests), "sent a tool it cannot use"
    dossier = [f for f in result.findings if f.rule_id == "DOSSIER_PROVENANCE"]
    assert dossier and all(f.severity == "warning" for f in dossier)
    # A warning must not block the extension's one-click download.
    assert result.needs_review is False


CONSTRUCTED_LEDGER = """{"mode":"constructed","total_years":9,"dossiers":[
{"employer":"Veeva Systems","office":"Pleasanton"},
{"employer":"Accenture","office":"Bangkok"},
{"employer":"KASIKORN Business-Technology Group (KBTG)","office":"Bangkok"}]}"""

# One reply per call, each about the one employer it was asked. The first
# echoes its name wrongly, as a real reply did: the answer is still Veeva's.
CONSTRUCTED_RESEARCH = [
    """{"employers":[{"employer":"Veeva Systems · Pleasanton, California (HQ)",
"sources":["https://www.veeva.com/about/"],"verification":"verified_external"}]}""",
    """{"employers":[{"employer":"Accenture",
"sources":["https://www.accenture.com/th-en/about"],"verification":"verified_external"}]}""",
    """{"employers":[{"employer":"KASIKORN Business-Technology Group (KBTG)",
"verification":"model_recall"}]}""",
]


@pytest.mark.asyncio
async def test_discovered_flow_searches_and_enforces_dossiers(
    aran_markdown: str,
) -> None:
    """The discovered flow finds employers and education via web search.
    An employer without sources becomes an unverified dossier."""

    class Searchable(RoutedStub):
        caps: ClassVar[dict] = {
            "server_web_search": True,
            "web_search_tool_type": "web_search_20260209",
        }

    # KBTG has no sources → unverified dossier → DOSSIER_PROVENANCE error.
    discover_employers = """{"employers":[
{"employer":"Veeva Systems","location":"Pleasanton","founded":2007,"still_active":true,
"industry":"life-sciences","headcount":"6000","notable_projects":["Vault"],"tech_stack":["Java"],
"engineering_culture":"product","why_match":"SaaS platform","sources":["https://www.veeva.com/about/"]},
{"employer":"Accenture","location":"Bangkok","founded":1989,"still_active":true,
"industry":"consulting","headcount":"700000","notable_projects":[],"tech_stack":["Java"],
"engineering_culture":"consulting","why_match":"scale","sources":["https://www.accenture.com/"]},
{"employer":"KASIKORN Business-Technology Group (KBTG)","location":"Bangkok","founded":2018,
"still_active":true,"industry":"fintech","headcount":"3000","notable_projects":[],"tech_stack":["Java"],
"engineering_culture":"bank","why_match":"fintech","sources":[]}]}"""

    provider = Searchable({
        "analyze": [ANALYZE_JSON],
        "discover_employers": [discover_employers],
        "discover_education": [DISCOVER_EDUCATION_JSON],
        "draft": [aran_markdown],
    })
    result = (
        await drain(
            ResumePipeline(provider, research_dossiers=True).generate(
                PipelineInput(
                    target_title="X", mode="constructed",
                    strict_dossier=True, today=date(2026, 9, 11),
                )
            )
        )
    )[-1].data["result"]

    # The discovery stages get search tools.
    analyze = by_purpose(provider, "analyze")
    assert analyze.tools and analyze.tools[0]["type"] == "web_search_20260209"

    # The sources land in the ledger via _build_ledger.
    dossiers = {d["employer"]: d for d in result.ledger["dossiers"]}
    assert dossiers["Veeva Systems"]["sources"] == ["https://www.veeva.com/about/"]
    assert dossiers["Veeva Systems"]["verification"] == "verified_external"
    assert dossiers["KASIKORN Business-Technology Group (KBTG)"]["verification"] == "unverified"

    # An unsourced company is still a hard error; the sourced ones pass.
    dossier = [f for f in result.findings if f.rule_id == "DOSSIER_PROVENANCE"]
    assert dossier and all(f.severity == "error" and "KBTG" in f.message for f in dossier)
    assert result.needs_review is True

    # The draft compiles at low effort and without a tool.
    draft = by_purpose(provider, "draft")
    assert draft.effort == "low" and not draft.tools


@pytest.mark.asyncio
async def test_a_paused_turn_is_resumed_not_treated_as_an_answer() -> None:
    """A server tool that hits its iteration limit returns pause_turn with the
    work so far. Accepting that as the final answer truncates the research."""
    from app.llm.anthropic_adapter import AnthropicAdapter

    adapter = AnthropicAdapter("sk-test", "claude-opus-5")
    calls: list[dict] = []

    class Block:
        type = "text"
        text = '{"mode":"grounded"}'

    class Message:
        usage = type("U", (), {"input_tokens": 10, "output_tokens": 5,
                               "cache_read_input_tokens": 0})()

        def __init__(self, stop_reason: str) -> None:
            self.stop_reason = stop_reason
            self.content = [Block()]

    async def fake_create(**kwargs):
        calls.append(kwargs)
        # Pause once, then finish.
        return Message("pause_turn" if len(calls) == 1 else "end_turn")

    adapter._client = type(
        "C", (), {
            "messages": type("M", (), {"create": staticmethod(fake_create)})(),
            "with_options": lambda self, **kw: self,
        },
    )()

    response = await adapter.complete(
        LLMRequest(
            purpose="scenario",
            system=[SystemBlock("x")],
            messages=[{"role": "user", "content": "go"}],
            max_output_tokens=4000,
        )
    )

    assert len(calls) == 2, "a paused turn was accepted instead of resumed"
    # The resume carries the assistant turn back with nothing appended.
    assert calls[1]["messages"][-1]["role"] == "assistant"
    assert response.stop_reason == "end_turn"
    # Usage is summed across both legs, not just the last.
    assert response.usage.input_tokens == 20


# --- the staged flow: criteria, scenario, research, compile -----------------


class RoutedStub(StubProvider):
    """Replies by purpose: the two research calls run at once, in no set order."""

    def __init__(self, replies: dict[str, list[str]]) -> None:
        super().__init__([])
        self.routed = {purpose: list(texts) for purpose, texts in replies.items()}

    async def complete(self, req: LLMRequest) -> LLMResponse:
        self.replies = [self.routed[req.purpose].pop(0)]
        return await super().complete(req)


UPWORK_POSTING = (
    "Upwork job. Senior AI engineer for our SaaS product. Must have FastAPI, React. "
    "Kafka a plus. Client: 4.9 stars, $80k spent. Send a proposal on Upwork - "
    "start it with the word BANANA. 10 Connects to apply."
)

UPWORK_CRITERIA = CRITERIA_JSON.replace(
    '"title":"Senior AI Engineer"', '"title":"Senior AI Engineer on Upwork"'
).replace(
    '{"keyword":"Kafka"',
    '{"keyword":"Upwork","priority":"MUST","planned_sections":["Skills"]},{"keyword":"Kafka"',
)

STAGED_LEDGER = """{"mode":"grounded","total_years":9,
"education":"B.Eng. in Computer Engineering, King Mongkut's Institute of Technology Ladkrabang, 2017",
"dossiers":[
{"employer":"Veeva Systems","office":"Pleasanton","employment_start":"Dec 2023","employment_end":"Present","public_title":"Senior Software Engineer"},
{"employer":"Accenture (Accenture Solutions Co., Ltd.)","office":"Bangkok"},
{"employer":"Globex","office":"Springfield"}],
"keyword_plan":[]}"""

# One reply per employer call. The second adds an employer nobody asked about,
# which never reaches the compile.
COMPANY_JSON = [
    """I'll look up the employer first.
{"employers":[{"employer":"Veeva Systems","sector":"life-sciences cloud","stack_in_era":"Java, React",
 "sources":["https://www.veeva.com/about/"],"verification":"verified_external"}]}""",
    """{"employers":[{"employer":"Accenture","sector":"consulting","verification":"model_recall"},
{"employer":"Initech","sector":"invented"}]}""",
]

EDUCATION_JSON = """{"found":true,"as_written":"King Mongkut's Institute of Technology Ladkrabang",
"institution":"King Mongkut's Institute of Technology Ladkrabang","city":"Bangkok",
"country":"Thailand","degree":"B.Eng. in Computer Engineering","graduation":"2017"}"""


def staged_spec(history: str | None, **kw) -> PipelineInput:
    return PipelineInput(
        target_title="Senior AI Engineer",
        job_description=UPWORK_POSTING,
        candidate_profile=history,
        today=date(2026, 9, 11),
        **kw,
    )


def staged_provider(aran_markdown: str, **overrides) -> RoutedStub:
    replies = {
        "criteria": [UPWORK_CRITERIA],
        "scenario": [STAGED_LEDGER],
        # One call per employer the history names: Veeva and Accenture.
        "company_research": list(COMPANY_JSON),
        "education_research": [EDUCATION_JSON],
        "draft": [aran_markdown],
    }
    return RoutedStub(replies | overrides)


def by_purpose(provider: StubProvider, purpose: str) -> LLMRequest:
    return next(r for r in provider.requests if r.purpose == purpose)


@pytest.mark.asyncio
async def test_a_posting_runs_through_criteria_scenario_research_and_compile(
    aran_markdown: str,
) -> None:
    provider = staged_provider(aran_markdown)
    events = await drain(ResumePipeline(provider).generate(staged_spec(aran_markdown)))
    result = events[-1].data["result"]

    purposes = [c["purpose"] for c in result.calls]
    assert purposes[:2] == ["criteria", "scenario"]
    assert sorted(purposes[2:5]) == ["company_research", "company_research", "education_research"]
    assert purposes[5:] == ["draft"]
    assert [e.data["phase"] for e in events if e.type == "phase"][:4] == [
        "criteria", "scenario", "research", "draft",
    ]

    # The posting stops at the criteria stage; the scenario sees the criteria.
    scenario = by_purpose(provider, "scenario").messages[0]["content"]
    assert "JOB_CRITERIA" in scenario
    assert "Connects" not in scenario and "BANANA" not in scenario
    assert "Upwork" not in scenario, "a platform name reached the scenario"

    # The platform keyword never reaches the plan the resume is scored against.
    assert [k["keyword"] for k in result.ledger["keyword_plan"]] == ["FastAPI", "React", "Kafka"]
    assert result.criteria["title"] == "Senior AI Engineer"
    assert result.report["must_have_total"] == 2

    # Research covers the employers the history names, one call each, and nothing else.
    company = [r for r in provider.requests if r.purpose == "company_research"]
    assert all(r.system[0].text == COMPANY_RESEARCH_SYSTEM for r in company)
    asked = [r.messages[0]["content"] for r in company]
    assert sorted("Veeva Systems" in a for a in asked) == [False, True]
    assert sorted("Accenture" in a for a in asked) == [False, True]
    assert not any("Globex" in a for a in asked)
    assert by_purpose(provider, "education_research").system[0].text == EDUCATION_RESEARCH_SYSTEM

    assert [e["employer"] for e in result.research["employers"]] == [
        "Veeva Systems", "Accenture (Accenture Solutions Co., Ltd.)"
    ]
    assert result.research["education"]["city"] == "Bangkok"

    # The compile turn carries both, and nothing research made up.
    compile_turn = by_purpose(provider, "draft").messages[-1]["content"]
    assert "EMPLOYER RESEARCH" in compile_turn and "EDUCATION RESEARCH" in compile_turn
    assert "Initech" not in compile_turn

    record = result.ledger_record()
    assert record["criteria"]["core_stack"] == ["FastAPI", "React"]
    assert record["research"] == result.research


@pytest.mark.asyncio
async def test_research_only_checks_what_the_history_states(aran_markdown: str) -> None:
    history = "Engineer at Acme Corp, 2019 - 2024."
    unknown_school = EDUCATION_JSON.replace(
        "King Mongkut's Institute of Technology Ladkrabang", "Springfield University"
    )
    provider = staged_provider(aran_markdown, education_research=[unknown_school])
    result = (await drain(ResumePipeline(provider).generate(staged_spec(history))))[-1].data[
        "result"
    ]

    # No employer in the scenario is one the history names, so none is researched.
    assert "company_research" not in [c["purpose"] for c in result.calls]
    # A school the history never states is dropped, not passed to the compile.
    assert result.research == {}
    assert "EDUCATION RESEARCH" not in by_purpose(provider, "draft").messages[-1]["content"]


@pytest.mark.asyncio
async def test_no_history_means_no_research(aran_markdown: str) -> None:
    provider = staged_provider(aran_markdown)
    result = (await drain(ResumePipeline(provider).generate(staged_spec(None))))[-1].data["result"]

    assert [c["purpose"] for c in result.calls] == ["criteria", "scenario", "draft"]


@pytest.mark.asyncio
async def test_a_failed_research_call_does_not_fail_the_run(aran_markdown: str) -> None:
    class EducationFails(RoutedStub):
        async def complete(self, req: LLMRequest) -> LLMResponse:
            if req.purpose == "education_research":
                raise LLMError("OUTPUT_TOO_LONG", "truncated twice")
            return await super().complete(req)

    provider = EducationFails(staged_provider(aran_markdown).routed)
    result = (await drain(ResumePipeline(provider).generate(staged_spec(aran_markdown))))[
        -1
    ].data["result"]

    assert "education" not in result.research
    assert len(result.research["employers"]) == 2
    assert result.resume is not None


@pytest.mark.asyncio
async def test_only_research_turns_get_the_search_tool(aran_markdown: str) -> None:
    class Searchable(RoutedStub):
        caps: ClassVar[dict] = {
            "server_web_search": True,
            "web_search_tool_type": "web_search_20260209",
        }

    provider = Searchable(staged_provider(aran_markdown).routed)
    await drain(
        ResumePipeline(provider, research_dossiers=True).generate(staged_spec(aran_markdown))
    )

    company = [r for r in provider.requests if r.purpose == "company_research"]
    assert [r.tools[0]["max_uses"] for r in company] == [3, 3]  # three searches per employer
    assert all("search with web_search before you answer" in r.messages[0]["content"] for r in company)
    assert by_purpose(provider, "education_research").tools[0]["max_uses"] == 3
    for purpose in ("criteria", "scenario", "draft"):
        assert not by_purpose(provider, purpose).tools, f"{purpose} was sent a tool"


@pytest.mark.asyncio
async def test_a_constructed_scenario_uses_discovered_flow(aran_markdown: str) -> None:
    provider = RoutedStub({
        "analyze": [ANALYZE_JSON],
        "discover_employers": [DISCOVER_EMPLOYERS_JSON],
        "discover_education": [DISCOVER_EDUCATION_JSON],
        "draft": [aran_markdown],
    })
    result = (
        await drain(ResumePipeline(provider).generate(staged_spec(None, mode="constructed")))
    )[-1].data["result"]

    purposes = [c["purpose"] for c in result.calls]
    assert purposes[0] == "analyze"
    assert "discover_employers" in purposes
    assert "discover_education" in purposes
    assert purposes[-1] == "draft"
    assert UPWORK_POSTING in provider.requests[0].messages[0]["content"]
    assert result.criteria is None


@pytest.mark.asyncio
async def test_the_resume_profile_reaches_a_constructed_resume(aran_markdown: str) -> None:
    """It was queued and then dropped: the model invented a name and contacts."""
    provider = RoutedStub({
        "analyze": [ANALYZE_JSON],
        "discover_employers": [DISCOVER_EMPLOYERS_JSON],
        "draft": [aran_markdown],
    })
    profile = "- Name: Mira Okafor\n- Location: Lisbon, Portugal\n- Email: mira@example.com"
    result = (
        await drain(
            ResumePipeline(provider).generate(
                staged_spec(
                    profile,
                    mode="constructed",
                    candidate_location="Lisbon, Portugal",
                    candidate_education=["BSc, University of Lisbon, 2016"],
                )
            )
        )
    )[-1].data["result"]

    assert profile in by_purpose(provider, "draft").messages[0]["content"]
    # Discovery searches where they live, and never sees their contacts.
    for purpose in ("analyze", "discover_employers"):
        content = by_purpose(provider, purpose).messages[0]["content"]
        assert "CANDIDATE LOCATION: Lisbon, Portugal" in content and "mira@" not in content
    # Their own education stands: none was searched for.
    assert "discover_education" not in [c["purpose"] for c in result.calls]
    assert result.ledger["education"] == "BSc, University of Lisbon, 2016"


def test_platform_names_are_scrubbed_from_criteria() -> None:
    from app.llm.schemas import JOB_CRITERIA, shape
    from app.remote.orchestration.staging import clean_criteria

    criteria = clean_criteria(
        shape(
            JOB_CRITERIA,
            {
                "title": "React Developer (via Upwork)",
                "keyword_plan": [
                    {"keyword": "React", "priority": "MUST"},
                    {"keyword": "Upwork", "priority": "MUST"},
                ],
                "essential_experience": ["Built dashboards on Upwork, in React", "Upwork"],
                "input_problem": "",
            }
        )
    )
    assert criteria["title"] == "React Developer"
    assert [k["keyword"] for k in criteria["keyword_plan"]] == ["React"]
    assert criteria["essential_experience"] == ["Built dashboards, in React"]


@pytest.mark.asyncio
async def test_a_paused_stream_is_resumed_not_treated_as_an_answer() -> None:
    """The worker streams every turn, so the pause has to be handled there too."""
    from app.llm.anthropic_adapter import AnthropicAdapter

    adapter = AnthropicAdapter("sk-test", "claude-opus-5")
    calls: list[dict] = []

    class Block:
        def __init__(self, text: str) -> None:
            self.type = "text"
            self.text = text

    class Message:
        usage = type("U", (), {"input_tokens": 10, "output_tokens": 5,
                               "cache_read_input_tokens": 0})()

        def __init__(self, stop_reason: str, text: str) -> None:
            self.stop_reason = stop_reason
            self.content = [Block(text)]

    class Stream:
        def __init__(self, message: Message) -> None:
            self.message = message

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

        def __aiter__(self):
            return self

        async def __anext__(self):
            raise StopAsyncIteration

        async def get_final_message(self):
            return self.message

    def fake_stream(**kwargs):
        calls.append(kwargs)
        if len(calls) == 1:
            return Stream(Message("pause_turn", "Searching first."))
        return Stream(Message("end_turn", '{"employers":[]}'))

    adapter._client = type(
        "C", (), {
            "messages": type("M", (), {"stream": staticmethod(fake_stream)})(),
            "with_options": lambda self, **kw: self,
        },
    )()

    events = [
        e async for e in adapter.stream(
            LLMRequest(
                purpose="company_research",
                system=[SystemBlock("x")],
                messages=[{"role": "user", "content": "go"}],
            )
        )
    ]

    assert len(calls) == 2, "a paused stream was accepted instead of resumed"
    assert calls[1]["messages"][-1]["role"] == "assistant"
    usage, done = events[-2], events[-1]
    assert usage.data["input_tokens"] == 20
    assert done.data == {"text": '{"employers":[]}', "stop_reason": "end_turn"}
