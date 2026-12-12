"""Local planner composition and fail-closed capability regressions."""

import asyncio
from unittest.mock import Mock

import pytest

from backend import main
from backend.health import routes as health
from test_l1_local_dev import local_settings


@pytest.mark.parametrize("failed_component", [None, "AgentPlanner", "PlanValidator"])
def test_local_planner_lifecycle(monkeypatch, tmp_path, failed_component):
    dist = tmp_path / "dist"
    dist.mkdir()
    (dist / "index.html").write_text("Workbench", encoding="utf-8")
    app = main.create_app(local_settings(), local_frontend=dist)
    factories = {}
    for name in ("AgentPlanner", "PlanValidator"):
        factory = Mock(wraps=getattr(main, name))
        if name == failed_component:
            factory.side_effect = RuntimeError("synthetic initialization failure")
        factories[name] = factory
        monkeypatch.setattr(main, name, factory)

    async def inventory(state):
        model = state.model_router.default_model_id.removeprefix("ollama/")
        from time import monotonic
        from backend.health.capabilities import loopback_tags_url
        state.model_observation = (
            loopback_tags_url(state.settings.ollama_base_url), monotonic(),
            health.ModelObservation("available", "inventory_observed", (model,), ((model, "a" * 64),)),
        )

    monkeypatch.setattr(health, "refresh_local_inventory", inventory)
    monkeypatch.setattr("backend.local_dev.announce_viewer", lambda *args: None)

    async def exercise():
        if failed_component:
            with pytest.raises(RuntimeError, match="synthetic initialization failure"):
                async with app.router.lifespan_context(app):
                    pytest.fail("Startup must not yield after planner initialization failure")
            assert not app.state.startup_complete
            assert getattr(app.state, "planner", None) is None
            assert getattr(app.state, "plan_validator", None) is None
            assert health._report(app.state)["capabilities"]["planning"] == {
                "state": "unavailable", "reason": "component_not_initialized",
            }
        else:
            async with app.router.lifespan_context(app):
                assert app.state.planner is app.state.engine._planner
                assert app.state.plan_validator is app.state.engine._plan_validator
                factories["AgentPlanner"].assert_called_once_with(max_plan_steps=main.LOCAL_PLAN_LIMIT)
                factories["PlanValidator"].assert_called_once_with(
                    app.state.engine._tool_registry, max_plan_steps=main.LOCAL_PLAN_LIMIT,
                )
                assert health._report(app.state)["capabilities"]["planning"] == {
                    "state": "available", "reason": "model_listed",
                }

    asyncio.run(exercise())
