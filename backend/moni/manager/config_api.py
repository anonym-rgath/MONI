"""Configuration as a file (admin): export and import of rules, checks, maintenance windows, channels and grouping."""
import json
import time
from typing import Annotated

from fastapi import APIRouter, Body, Depends, Request, Response

from moni.auth import audit
from moni.auth.deps import Principal, client_ip, require_scope
from moni.errors import ApiProblem
from moni.manager import config_io, db
from moni.timeutil import utcnow

router = APIRouter(prefix="/api/v1")
admin = Depends(require_scope("admin"))


@router.get("/config/export", response_class=Response, responses={200: {"content": {"application/json": {}}}})
def export_config(request: Request, p: Principal = admin):
    """The configuration as a JSON file, without channel secrets. The export is recorded in the audit log."""
    with db.request_conn(request) as conn:
        doc = config_io.export(conn, request.app.state.box)
        audit.record(conn, p.actor, "config.exported", ip=client_ip(request),
                     details={k: len(doc[k]) for k in config_io.SECTIONS})
    stamp = utcnow().strftime("%Y%m%d-%H%M%S")
    return Response(json.dumps(doc, indent=2, ensure_ascii=False) + "\n", media_type="application/json",
                    headers={"Content-Disposition": f'attachment; filename="moni-config-{stamp}.json"',
                             "Cache-Control": "no-store"})


@router.post("/config/import")
def import_config(request: Request, doc: Annotated[dict, Body()], dry_run: bool = True, p: Principal = admin):
    """Plans the import (dry_run, the default) or applies it. Never deletes; all or nothing: with an error in any
    entry nothing is applied (applied false)."""
    with db.request_conn(request) as conn:
        try:
            out = config_io.import_config(conn, request.app.state.box, doc, int(time.time()), apply=not dry_run)
        except config_io.ConfigFileError as e:
            raise ApiProblem(422, "config_invalid", str(e)) from None
        if out["applied"]:
            audit.record(conn, p.actor, "config.imported", ip=client_ip(request),
                         details={k: v for k, v in out["summary"].items() if v})
    return out
