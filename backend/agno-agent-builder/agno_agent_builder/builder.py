"""Agent construction — maps `AgentConfig` records into Agno `Agent` instances."""

from __future__ import annotations

from agno.agent import Agent
from agno.db.postgres import PostgresDb
from agno.models.base import Model
from agno.models.openai import OpenAIChat
from agno.tools.mcp import MCPTools
from agno.tools.mcp.params import StreamableHTTPClientParams

from agno_agent_builder.exceptions import (
    InvalidModelError,
    MissingLiteLlmVirtualKeyError,
)
from agno_agent_builder.instructions import compose_instructions
from agno_agent_builder.retrieval_headers import build_retrieval_profile_headers
from agno_agent_builder.sources.types import AgentConfig


def build_agent(
    cfg: AgentConfig,
    *,
    db: PostgresDb,
    mcp_url: str,
    tool_protocol: str | None = None,
    output_format: str | None = None,
    litellm_proxy_url: str,
    litellm_master_key: str | None = None,
) -> Agent:
    """Construct an Agno Agent from a normalized AgentConfig."""
    llm_model = cfg.llm_model.strip()
    if not llm_model or llm_model.startswith("/") or llm_model.endswith("/"):
        raise InvalidModelError(slug=cfg.slug, llm_model=cfg.llm_model)

    proxy_key = resolve_litellm_proxy_key(cfg, master_key=litellm_master_key)

    return Agent(
        name=cfg.name,
        id=cfg.slug,
        model=build_model(
            llm_model,
            cfg.api_key.get_secret_value(),
            proxy_url=litellm_proxy_url,
            proxy_key=proxy_key,
        ),
        instructions=compose_instructions(
            cfg, tool_protocol=tool_protocol, output_format=output_format
        ),
        db=db,
        tools=[build_mcp_tools(mcp_url, cfg)],
        add_history_to_context=True,
        num_history_runs=5,
        # Reasoning scaffolding stays OFF through the gateway: no reasoning_model
        # is set, so Agno never runs it. The preset hides the real model from
        # Agno's heuristic and native reasoners reason server-side anyway;
        # scaffolding doubles turns with a strict:true call OpenAI rejects for
        # map-shaped tool params and inflates the prompt.
        tool_call_limit=cfg.tool_call_limit,
        telemetry=False,
    )


def resolve_litellm_proxy_key(cfg: AgentConfig, *, master_key: str | None = None) -> str:
    """The key that authenticates an agent with the LiteLLM gateway.

    The agent's own virtual key when it has one. Otherwise the gateway's master
    key, if the runtime was given one: a gateway without a database has no
    virtual keys. Fail-closed: with neither, the agent cannot reach the gateway.
    """
    if cfg.litellm_virtual_key:
        return cfg.litellm_virtual_key.get_secret_value()
    if master_key:
        return master_key
    raise MissingLiteLlmVirtualKeyError(slug=cfg.slug)


def build_model(
    llm_model: str,
    api_key: str,
    *,
    proxy_url: str,
    proxy_key: str,
) -> Model:
    """Route an agent's model through the LiteLLM proxy as an OpenAI-compatible
    endpoint.

    ``llm_model`` is a catalog preset name (or ``provider/model-id``) that
    travels verbatim; the gateway resolves it against its catalog. BYOK is
    preserved: the agent's own ``api_key`` goes per-request via ``extra_body``
    (the proxy uses it to call the real provider), while ``proxy_key`` (the
    per-agent virtual key) authenticates with the gateway. The proxy computes
    the real cost and reports it to Langfuse.
    """
    return OpenAIChat(
        id=llm_model,
        base_url=proxy_url,
        api_key=proxy_key,
        extra_body={"api_key": api_key},
    )


def build_mcp_tools(mcp_url: str, cfg: AgentConfig) -> MCPTools:
    """Build an MCPTools instance, forwarding the agent's SearchProfile config as headers."""
    headers: dict[str, str] = {}
    if cfg.tenant_slug:
        headers["x-tenant-slug"] = cfg.tenant_slug
    if cfg.taxonomy_slugs:
        headers["x-taxonomy-slugs"] = ",".join(cfg.taxonomy_slugs)
    if cfg.folder_slugs:
        headers["x-folder-slugs"] = ",".join(cfg.folder_slugs)
    if cfg.reranker_kind and cfg.reranker_kind != "none":
        headers["x-reranker-kind"] = cfg.reranker_kind
    if cfg.reranker_model:
        headers["x-reranker-model"] = cfg.reranker_model
    if cfg.hybrid_alpha is not None:
        headers["x-hybrid-alpha"] = str(cfg.hybrid_alpha)
    if cfg.input_k is not None:
        headers["x-input-k"] = str(cfg.input_k)
    if cfg.top_k is not None:
        headers["x-top-k"] = str(cfg.top_k)
    if cfg.rewrite_template:
        headers["x-query-rewrite-template"] = cfg.rewrite_template
    # Multi-profile (lente) catalog: the default's lente plus, when the agent has
    # more than one profile, the full catalog + per-profile config so the LLM can
    # pick one per query. The fields above already reflect the default profile.
    headers.update(build_retrieval_profile_headers(cfg.retrieval_profiles))
    if headers:
        params = StreamableHTTPClientParams(url=mcp_url, headers=headers)
        return MCPTools(server_params=params, transport="streamable-http")
    return MCPTools(url=mcp_url, transport="streamable-http")
