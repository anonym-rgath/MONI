"""Pairing, certificate renewal and token management on the agent (D2, D3, D9); only with MONI_TLS=on.

Changes only its own TLS state and its own tokens, never the host. Never tokens, keys or PEM contents in the log.
"""
import logging
import time
from datetime import timedelta
from typing import Annotated

from fastapi import APIRouter, Depends, Path, Request, Response
from pydantic import BaseModel, ConfigDict, StrictStr, StringConstraints

from moni.auth.deps import manager_cert, require_manager
from moni.auth.throttle import throttle_key
from moni.auth.tokens import NewToken  # without scope (§6.3: always read on the agent); manager/api.py uses it with scope
from moni.errors import ApiProblem
from moni.timeutil import utcnow

log = logging.getLogger("moni.agent")
router = APIRouter(prefix="/api/v1")
manager = Depends(require_manager())
_HDR = "x-moni-pairing-token"
_MISMATCH = "Certificate does not match"
Pem = Annotated[StrictStr, StringConstraints(max_length=16384)]


class _Body(BaseModel):
    model_config = ConfigDict(extra="forbid")


class CertBody(_Body):
    certificate: Pem
    ca: Pem


# async: everything on TlsState runs in the event loop thread, the running SSLContext is not thread-safe (P4-R2)
async def _pairing(request: Request) -> bool:
    """True = pairing via pairing token (unpaired), False = renewal by the manager (paired)."""
    tls = request.app.state.tls
    if tls.paired:
        if _HDR in request.headers and not manager_cert(request):
            raise ApiProblem(409, "agent_already_paired", "Agent is already paired")
        require_manager()(request)
        return False
    now, key = int(time.time()), throttle_key(request)
    throttle = request.app.state.pairing_throttle
    wait = throttle.retry_after(key, now)
    if wait is not None:
        raise ApiProblem(429, "rate_limited", "Too many failed attempts, please try again later", headers={"Retry-After": str(wait)})
    if not tls.check_token(request.headers.get(_HDR)):
        throttle.fail(key, now)
        raise ApiProblem(401, "pairing_token_invalid", "Invalid pairing token")
    return True


def _norm(pem: str) -> str:
    return "".join(pem.split())


@router.post("/tls/csr")
async def tls_csr(request: Request, _: bool = Depends(_pairing)):
    return {"csr": request.app.state.tls.new_csr().decode()}


@router.post("/tls/cert", status_code=204)
async def tls_cert(request: Request, body: CertBody, pairing: bool = Depends(_pairing)):
    tls = request.app.state.tls
    if not pairing and _norm(body.ca) != _norm((tls.dir / "ca.pem").read_text()):  # no CA rotation (D1)
        raise ApiProblem(422, "certificate_mismatch", _MISMATCH)
    try:
        tls.install(body.certificate.encode(), body.ca.encode(), utcnow())  # UnicodeEncodeError is a ValueError
    except ValueError:
        raise ApiProblem(422, "certificate_mismatch", _MISMATCH) from None
    log.info("Agent paired" if pairing else "Agent certificate renewed")
    return Response(status_code=204)


def _token_out(t) -> dict:  # deliberately without hash
    return {"id": t.id, "name": t.name, "scope": t.scope, "created_at": t.created_at, "expires_at": t.expires_at}


@router.get("/tokens", dependencies=[manager])
def list_tokens(request: Request):
    return [_token_out(t) for t in request.app.state.tokens.list()]


@router.post("/tokens", status_code=201, dependencies=[manager])
def create_token(request: Request, body: NewToken):
    exp = utcnow() + timedelta(days=body.expires_days) if body.expires_days else None
    tok, plain = request.app.state.tokens.create(body.name, "read", expires_at=exp)
    return {**_token_out(tok), "token": plain}


@router.delete("/tokens/{token_id}", status_code=204, dependencies=[manager])
def revoke_token(request: Request, token_id: Annotated[str, Path(max_length=64)]):
    if not request.app.state.tokens.revoke(token_id):
        raise ApiProblem(404, "token_not_found", "Token not found")
    return Response(status_code=204)
