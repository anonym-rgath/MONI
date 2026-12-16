import json
import logging
import os
from datetime import datetime, timezone
from logging.handlers import RotatingFileHandler

from .timeutil import iso


class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        out = {
            "ts": iso(datetime.fromtimestamp(record.created, timezone.utc)),
            "level": record.levelname,
            "logger": record.name,
            "msg": record.getMessage(),
        }
        if record.exc_info:
            out["exc"] = self.formatException(record.exc_info)
        return json.dumps(out, ensure_ascii=False)


def setup_logging(level: str = "INFO") -> None:
    """To stderr (container); with MONI_LOG_FILE to that file, rotated at 10 MB, three old files are kept (Windows
    service, which has no console)."""
    path = os.environ.get("MONI_LOG_FILE", "")
    if path:
        os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
        handler: logging.Handler = RotatingFileHandler(path, maxBytes=10 * 1024 * 1024, backupCount=3, encoding="utf-8")
    else:
        handler = logging.StreamHandler()
    handler.setFormatter(JsonFormatter())
    logging.basicConfig(level=level, handlers=[handler], force=True)
