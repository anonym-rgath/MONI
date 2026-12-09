"""Upper limit for request bodies on the agent, before FastAPI reads them (FastAPI parses the body before authentication).

The manager does not need this: nginx in front limits with client_max_body_size.
"""
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from moni.errors import ApiProblem, problem

MAX_BODY = 65536
_DETAIL = "Request too large"


class BodyLimitMiddleware:
    def __init__(self, app: ASGIApp, max_bytes: int = MAX_BODY):
        self.app, self.max = app, max_bytes

    async def __call__(self, scope: Scope, receive: Receive, send: Send):
        if scope["type"] != "http" or scope["method"] in ("GET", "HEAD"):
            return await self.app(scope, receive, send)
        length = dict(scope["headers"]).get(b"content-length")
        if length is not None and (not length.isdigit() or int(length) > self.max):
            return await problem(413, _DETAIL, code="body_too_large")(scope, receive, send)  # body is never read
        seen, started = 0, False

        async def limited() -> Message:
            nonlocal seen
            msg = await receive()
            if msg["type"] == "http.request":
                seen += len(msg.get("body", b""))
                if seen > self.max:  # streamed/chunked: abort, never buffer more than the limit
                    raise ApiProblem(413, "body_too_large", _DETAIL)  # fastapi variant, so FastAPI does not turn it into 400
            return msg

        async def tracked(msg: Message) -> None:
            nonlocal started
            started = started or msg["type"] == "http.response.start"
            await send(msg)

        try:
            await self.app(scope, limited, tracked)
        except StarletteHTTPException as e:  # fallback in case the body was read outside FastAPI
            if e.status_code != 413 or started:
                raise
            await problem(413, _DETAIL, code="body_too_large")(scope, receive, send)
