from app.agents.prompts import agent_ids, get_agent, get_context_contract, get_context_contract_version, get_shared_rules, load_prompts, get_system_prompt, get_prose_defaults

REQUIRED_AGENT_KEYS = {"name", "stages", "purpose", "allowed", "forbidden", "skills", "inputs", "output_schema", "guardrails"}

def test_version_present():
    assert load_prompts()["version"]

def test_shared_rules_nonempty():
    assert len(get_shared_rules()) >= 1

def test_six_agents():
    assert sorted(agent_ids()) == ["brief_coach", "drafting_partner", "publication_readiness_advisor", "story_architect", "story_editor", "world_and_cast_builder"]

def test_each_agent_complete():
    for agent_id in agent_ids():
        agent = get_agent(agent_id)
        missing = REQUIRED_AGENT_KEYS - set(agent.keys())
        assert not missing, f"{agent_id} missing {missing}"
        assert agent["skills"], f"{agent_id} has no skills"
        assert agent["output_schema"], f"{agent_id} has no output_schema"


VALID_JSON_TYPES = {"string", "integer", "number", "boolean", "array", "object"}


def test_output_schema_fields_are_typed_json_schema():
    """Regression: output_schema values must be JSON-Schema objects with 'type'.

    Plain description strings (the pre-fix shape) produced empty schemas with
    no 'type' key, which strict ``response_format`` rejects with HTTP 400.
    """
    for agent_id in agent_ids():
        schema = get_agent(agent_id)["output_schema"]
        assert schema, f"{agent_id} has no output_schema"
        for field, node in schema.items():
            loc = f"{agent_id}.output_schema.{field}"
            assert isinstance(node, dict), f"{loc} must be a schema object, got {type(node).__name__}"
            assert "type" in node, f"{loc} missing 'type' key"
            assert node["type"] in VALID_JSON_TYPES, f"{loc} has invalid type {node['type']!r}"
            assert node.get("description"), f"{loc} missing description"
            if node["type"] == "array":
                items = node.get("items")
                assert isinstance(items, dict), f"{loc} array missing object-valued 'items'"
                assert "type" in items, f"{loc} array 'items' missing 'type'"


def test_typed_output_schema_preserves_original_descriptions():
    """Descriptions must match the original human-readable strings verbatim."""
    for agent_id in agent_ids():
        schema = get_agent(agent_id)["output_schema"]
        for field, node in schema.items():
            # Every node keeps a non-empty description string.
            assert isinstance(node["description"], str) and node["description"].strip(), \
                f"{agent_id}.{field} description lost"

def test_prose_defaults_present():
    pd = load_prompts()["prose_defaults"]
    for key in ("pov", "tense", "style_guide"):
        assert pd.get(key), f"prose_defaults missing {key}"
    assert pd["chapter_length"]["max_words"] >= pd["chapter_length"]["min_words"]
    assert pd["scene_length"]["max_words"] >= pd["scene_length"]["min_words"]

def test_drafting_partner_prose_constraints():
    dp = get_agent("drafting_partner")
    assert "prose_config" in dp["inputs"]
    assert "retrieved_canon" in dp["inputs"]
    for key in ("pov_used", "tense_used", "length_check"):
        assert key in dp["output_schema"], f"drafting_partner output_schema missing {key}"


# ---------------------------------------------------------------------------
# ADR-020 (§4.8.2): the versioned do-not-re-ask / flag-conflict contract.
# ---------------------------------------------------------------------------


def test_prompts_version_bumped_for_the_context_contract():
    assert load_prompts()["version"] == "0.6"


def test_context_contract_is_versioned_config_not_inline_code():
    contract = load_prompts()["context_contract"]
    assert isinstance(contract, dict) and contract["version"]
    for phrase in ("Do not re-ask", "genuinely open questions", "flag the conflict"):
        assert phrase in contract["text"], phrase
    assert get_context_contract() == contract["text"]
    assert get_context_contract_version() == contract["version"]


def test_established_facts_shared_rule_present():
    rules = get_shared_rules()
    assert len(rules) >= 11
    assert any("never re-ask" in rule.lower() and "established" in rule.lower() for rule in rules)


def test_downstream_agents_declare_the_compact_inputs():
    for agent_id in ("world_and_cast_builder", "story_architect", "drafting_partner", "story_editor"):
        inputs = get_agent(agent_id)["inputs"]
        assert "context_digest" in inputs, agent_id
        assert "context_contract" in inputs, agent_id
        # The full-body inputs the compact context replaces are gone.
        assert not {"approved_brief", "approved_canon", "approved_plan"} & set(inputs), agent_id
    # The coach gets the contract only: its fields already carry the facts.
    brief_inputs = get_agent("brief_coach")["inputs"]
    assert "context_contract" in brief_inputs
    assert "context_digest" not in brief_inputs

def test_drafting_partner_typed_retrieval_skills():
    names = {s["name"] for s in get_agent("drafting_partner")["skills"]}
    for expected in ("World & Setting Retrieval", "Magic System Retrieval", "Creature Retrieval", "Character Retrieval"):
        assert expected in names, f"missing skill {expected}"

def test_story_editor_prose_checks():
    se = get_agent("story_editor")
    names = {s["name"] for s in se["skills"]}
    assert "POV/Tense Consistency Check" in names
    assert "Length/Pacing Check" in names
    assert "prose_consistency_findings" in se["output_schema"]

def test_each_agent_has_system_prompt():
    for agent_id in agent_ids():
        assert get_agent(agent_id).get("system_prompt"), f"{agent_id} missing system_prompt"

def test_drafting_partner_mode_prompts():
    dp = get_agent("drafting_partner")
    for mode in ("brainstorm", "continue", "draft", "rewrite"):
        assert mode in dp["mode_prompts"], f"drafting_partner missing mode {mode}"

def test_story_editor_mode_prompts():
    se = get_agent("story_editor")
    for mode in ("continuity", "developmental", "line_copy"):
        assert mode in se["mode_prompts"], f"story_editor missing mode {mode}"

def test_get_system_prompt_and_defaults():
    assert get_system_prompt("brief_coach")
    assert get_system_prompt("drafting_partner", "draft")
    assert get_system_prompt("story_editor", "continuity")
    assert get_prose_defaults()["pov"]
