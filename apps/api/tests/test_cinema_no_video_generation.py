"""Guard: AI Cinema is Create & Watch only and must never expose AI video generation.

Product rule (project instructions, 2026-12): AI Cinema video generation is
permanently out of scope. The only AI assistance allowed in Cinema is the
text screenplay draft, which runs through the canonical text Generation Job
and text Model Router. Creators publish Cinema from uploaded media.
"""
import typing

from fastapi.routing import APIRoute

from allpha_api import cinema_api, cinema_lifecycle_api

VIDEO_GENERATION_MARKERS = ("video-generation", "video_generation", "generate-video", "text-to-video", "image-to-video", "render-video")


def _cinema_routes() -> list[APIRoute]:
    return [route for route in (*cinema_api.router.routes, *cinema_lifecycle_api.router.routes) if isinstance(route, APIRoute)]


def test_cinema_routes_are_mounted():
    paths = {route.path for route in _cinema_routes()}
    # Create and Watch remain available.
    assert "/v1/cinema/catalog" in paths
    assert "/v1/cinema/titles/{title_id}/playback" in paths
    assert "/v1/cinema/creator/titles" in paths
    assert "/v1/cinema/creator/titles/{title_id}/assets" in paths
    assert "/v1/cinema/creator/titles/{title_id}/episodes" in paths


def test_no_cinema_route_exposes_video_generation():
    for route in _cinema_routes():
        path = route.path.lower()
        name = (route.name or "").lower()
        for marker in VIDEO_GENERATION_MARKERS:
            assert marker not in path, route.path
            assert marker.replace("-", "_") not in name, route.name


def test_cinema_ai_assist_is_limited_to_text_screenplay_drafts():
    target = cinema_api.CinemaGenerationCreate.model_fields["target_section"].annotation
    assert typing.get_args(target) == ("screenplay_draft",)
    assert cinema_api.CINEMA_VIDEO_GENERATION_ENABLED is False


def test_cinema_lifecycle_module_has_no_generation_routes():
    for route in cinema_lifecycle_api.router.routes:
        assert "generation" not in getattr(route, "path", "").lower()
