"""Validate the shipped operator fixtures against the existing local contracts."""

import asyncio
import json
from hashlib import sha256
from pathlib import Path

from backend.agent import local_workflow
from backend.multimodal.local_images import prepare_image
from backend.rag.local_documents import import_document
from test_l2_local_turns import api_client, login, new_turn
from test_l3_durable_history import durable_environment
from test_l9_local_knowledge import fixture_selection, upload
from test_l46_1_workflow_templates import reference
from test_l46_2_template_execution import ANALYZE, COMPARE
from test_l47_1_workflow_integrity import assert_citation, execute, prepare_turn, register, saved_result

PACK = Path(__file__).resolve().parents[1] / "fixtures" / "l49_acceptance"
MANIFEST = json.loads((PACK / "expected_results.json").read_text(encoding="utf-8"))
SOURCES = MANIFEST["sources"]
EXPECTED = MANIFEST["deterministic"]


def fixture(source):
    return (PACK / source["filename"]).read_bytes()


def test_pack_hashes_and_parser_positions():
    for source in SOURCES.values():
        data = fixture(source)
        kind = source["format"]
        assert (len(data), sha256(data).hexdigest()) == (source["bytes"], source["sha256"])
        if kind in {"pdf", "docx", "xlsx"}:
            document = import_document(kind, data)
            lines = document.text.splitlines()
            for fact in source["facts"]:
                assert any(loc.public(kind) == {"format": kind, **fact["locator"]}
                           and lines[loc.line - 1] == fact["text"] for loc in document.locators), fact
        elif kind == "txt":
            lines = data.decode("utf-8").splitlines()
            for fact in source["facts"]:
                assert lines[fact["locator"]["line"] - 1] == fact["text"]
        else:
            image, _ = prepare_image(source["filename"], kind, data)
            assert (image.width, image.height) == (source["width"], source["height"])


def test_pack_scoped_document_analysis_and_real_temperature_comparison(
    durable_environment, capsys, monkeypatch,
):
    _, make_app = durable_environment
    conversions = []
    compare = local_workflow._compare

    async def capture_conversion(*args):
        findings, receipts = await compare(*args)
        conversions.extend(receipts)
        return findings, receipts

    monkeypatch.setattr(local_workflow, "_compare", capture_conversion)

    async def exercise():
        app = make_app("durable")
        async with app.router.lifespan_context(app), api_client(app) as client:
            await login(client, capsys)
            model_calls = fixture_selection(app, monkeypatch)
            selected = {}
            for key, source in SOURCES.items():
                if source["format"] in {"pdf", "docx", "xlsx"}:
                    selected[key] = await register(client, source["filename"], fixture(source))
            log = SOURCES["shift_log"]
            registered_log = await upload(client, log["filename"], fixture(log))
            assert registered_log.status_code == 201, registered_log.text
            selected["shift_log"] = registered_log.json()

            for key, query, fact_index in (
                ("specification", "allowable", 2),
                ("procedure", "lubrication", 2),
                ("register", "steady-load sample", 1),
                ("shift_log", "light residue", 0),
            ):
                source = SOURCES[key]
                fact = source["facts"][fact_index]
                ref = reference(selected[key])
                response = await client.post("/api/chat/local-knowledge/investigation/search",
                                             json={"query": query, "source": ref})
                assert response.status_code == 200, response.text
                items = response.json()["items"]
                expected_text = fact["text"].strip("| ")
                matches = [item for item in items if expected_text in item["citation"]["excerpt"]]
                assert len(matches) == 1, (key, [item["citation"]["excerpt"] for item in items])
                hit, = matches
                citation = hit["citation"]
                assert reference(hit["reference"]) == reference(citation) == ref
                if source["format"] == "txt":
                    assert citation["line"] == citation["line_end"] == fact["locator"]["line"]
                    assert not citation.get("document_locator")
                else:
                    assert_citation(citation, selected[key], {"format": source["format"], **fact["locator"]}, expected_text)

            async def run(template, keys, **inputs):
                turn = await new_turn(client)
                await execute(client, await prepare_turn(
                    client, turn, template, [selected[key] for key in keys], **inputs,
                ))
                _, reply, _ = await saved_result(client, turn, template)
                return reply

            analysis = EXPECTED["document_analysis_evidence"]
            key = analysis["source"]
            evidence = SOURCES[key]["facts"][analysis["fact_index"]]
            reply = await run(ANALYZE, [key], question=analysis["question"])
            citation, = reply["local_knowledge"]["citations"]
            assert_citation(citation, selected[key], {"format": "pdf", **evidence["locator"]}, evidence["text"])
            assert evidence["text"] in reply["content"]
            request, = model_calls
            assert any(item["passage"] == citation["excerpt"] for item in request["evidence"])

            expected = EXPECTED["temperature_comparison"]
            left, right = expected["left"], expected["right"]
            reply = await run(COMPARE, [left["source"], right["source"]], attribute=expected["attribute"])
            receipt = reply["local_knowledge"]
            assert receipt["state"] == "grounded"
            fields = {field["citation"]: field for field in receipt["coverage"][0]["fields"]}
            citations = {cite["source_id"]: cite for cite in receipt["citations"]}
            assert set(citations) == {selected[key]["source_id"] for key in (left["source"], right["source"])}
            for side in (left, right):
                key = side["source"]
                source = SOURCES[key]
                citation = citations[selected[key]["source_id"]]
                locator = {"format": source["format"], **side["locator"]}
                field = fields[citation["number"]]
                assert field["document_locator"] == locator
                assert field["value"] in {str(side["value"]), f'{side["value"]} {side["unit"]}'}
                assert field["unit"] == side["unit"]
                assert_citation(citation, selected[key], {k: v for k, v in locator.items() if k != "cell"},
                                source["facts"][side["fact_index"]]["text"])
            conversion, = conversions
            result = conversion.conversion
            expected_conversion = expected["conversion"]
            assert (result.value, result.from_unit, result.to_unit, result.result) == (
                expected_conversion["input"], expected_conversion["from_unit"],
                expected_conversion["to_unit"], expected_conversion["result"],
            )
            assert f'({left["value"]}) is greater than P-501 ({right["value"]} °F)' in reply["content"]

            expected = EXPECTED["partial_comparison"]
            reply = await run(COMPARE, expected["sources"], attribute=expected["attribute"])
            assert reply["local_knowledge"]["state"] == expected["state"]
            assert "Only one source supplies cited evidence" in reply["content"]
            assert "is greater than" not in reply["content"] and "is less than" not in reply["content"]
            assert len(conversions) == len(model_calls) == 1

    asyncio.run(exercise())
