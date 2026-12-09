from datetime import datetime, timezone


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def iso(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_iso(s: str) -> datetime:
    dt = datetime.fromisoformat(s)  # raises ValueError on garbage
    if dt.tzinfo is None:
        raise ValueError("Timestamp without time zone")
    return dt.astimezone(timezone.utc)
