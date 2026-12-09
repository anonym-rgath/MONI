"""RFC 9457 problem details for all error responses."""
import logging
from http import HTTPStatus

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

log = logging.getLogger("moni.errors")
PROBLEM = "application/problem+json"


class ApiProblem(HTTPException):
    """Moni's own error: `code` is stable for clients, `detail` is the English text."""

    def __init__(self, status: int, code: str, detail: str, headers: dict | None = None):
        super().__init__(status, detail, headers)
        self.code = code


def problem(status: int, detail: str, title: str | None = None, headers: dict | None = None,
            code: str | None = None) -> JSONResponse:
    if title is None:
        try:
            title = HTTPStatus(status).phrase
        except ValueError:
            title = "Error"
    body = {"type": "about:blank", "title": title, "status": status, "detail": detail}
    if code:
        body["code"] = code
    return JSONResponse(body, status_code=status, media_type=PROBLEM, headers=headers)


def install(app: FastAPI) -> None:
    @app.exception_handler(StarletteHTTPException)
    async def _http(request: Request, exc: StarletteHTTPException):
        return problem(exc.status_code, str(exc.detail), headers=exc.headers, code=getattr(exc, "code", None))

    @app.exception_handler(RequestValidationError)
    async def _validation(request: Request, exc: RequestValidationError):
        fields = sorted({str(e["loc"][-1]) for e in exc.errors() if e.get("loc")})
        return problem(422, "Invalid or missing parameters: " + ", ".join(fields), code="invalid_parameters")

    @app.exception_handler(Exception)
    async def _unhandled(request: Request, exc: Exception):
        log.error("Unhandled error (%s) at %s", type(exc).__name__, request.url.path)
        return problem(500, "Internal error", code="internal_error")
