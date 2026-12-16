"""Push services as alert channels: ntfy, Telegram, Discord, Slack, Microsoft Teams, Pushover, Gotify.

Each kind names its settings (stored in the clear) and its secrets (stored encrypted), checks them and turns an event
into one HTTP POST with JSON. Delivery, deadline and error texts are shared with the webhook (alert_channels).
"""
import re
from urllib.parse import quote, urlsplit

KINDS = ("ntfy", "telegram", "discord", "slack", "teams", "pushover", "gotify")
# Secrets per kind: required ones first; API field name = secret key.
SECRETS = {"ntfy": ("topic", "token"), "telegram": ("token",), "discord": ("url",), "slack": ("url",),
           "teams": ("url",), "pushover": ("token", "user_key"), "gotify": ("token",)}
REQUIRED = {"ntfy": ("topic",), "telegram": ("token",), "discord": ("url",), "slack": ("url",), "teams": ("url",),
            "pushover": ("token", "user_key"), "gotify": ("token",)}
SETTINGS = {"ntfy": ("server_url",), "telegram": ("chat_id",), "gotify": ("server_url",)}
_TOPIC = re.compile(r"[A-Za-z0-9_-]{1,64}")
_TELEGRAM_TOKEN = re.compile(r"[0-9]{1,20}:[A-Za-z0-9_-]{20,100}")
_CHAT_ID = re.compile(r"-?[0-9]{1,20}|@[A-Za-z0-9_]{5,32}")
_KEY = re.compile(r"[A-Za-z0-9._-]{1,128}")
_COLOR = {"critical": 0xD93025, "warning": 0xE37400, "resolved": 0x188038}


def _server_url(v, required: bool) -> str | None:
    if v is None and not required:
        return None
    if not isinstance(v, str) or not 1 <= len(v) <= 512 or any(not 0x21 <= ord(c) <= 0x7E for c in v):
        raise ValueError("Server URL is invalid")
    try:
        u = urlsplit(v)
        host, _ = u.hostname, u.port
    except ValueError:
        raise ValueError("Server URL is invalid") from None
    if u.scheme not in ("http", "https") or not host or "@" in u.netloc or u.query or u.fragment:
        raise ValueError("Server URL must start with http:// or https:// and contain only a host and a path")
    return v.rstrip("/")


def settings(kind: str, v: dict) -> dict:
    """The plain settings of a kind, checked."""
    if kind == "ntfy":
        return {"server_url": _server_url(v.get("server_url") or "https://ntfy.sh", True)}
    if kind == "gotify":
        return {"server_url": _server_url(v.get("server_url"), True)}
    if kind == "telegram":
        chat = v.get("chat_id")
        if not isinstance(chat, str) or not _CHAT_ID.fullmatch(chat):
            raise ValueError("Chat ID must be a number or @channelname")
        return {"chat_id": chat}
    return {}


def check_secrets(kind: str, sec: dict, check_url) -> None:
    for k in REQUIRED[kind]:
        if not sec.get(k):
            raise ValueError({"url": "Webhook URL missing", "token": "Token missing", "topic": "Topic missing",
                              "user_key": "User key missing"}[k])
    if kind == "ntfy":
        if not _TOPIC.fullmatch(sec["topic"]):
            raise ValueError("Topic: 1 to 64 letters, digits, - or _")
        if "token" in sec and not _KEY.fullmatch(sec["token"]):
            raise ValueError("Access token is invalid")
    elif kind == "telegram" and not _TELEGRAM_TOKEN.fullmatch(sec["token"]):
        raise ValueError("Bot token must look like 123456:ABC…")
    elif kind in ("pushover", "gotify") and not all(_KEY.fullmatch(sec[k]) for k in SECRETS[kind] if k in sec):
        raise ValueError("Token or user key is invalid")
    elif kind in ("discord", "slack", "teams"):
        check_url(sec["url"])


def hint(kind: str, config: dict, sec: dict) -> str | None:
    """Where messages go, without secrets: host of a webhook URL, server, chat."""
    if kind in ("discord", "slack", "teams") and sec.get("url"):
        u = urlsplit(sec["url"])
        return f"{u.scheme}://{u.netloc}/…"
    if kind in ("ntfy", "gotify"):
        return config.get("server_url")
    if kind == "telegram":
        return f"chat {config.get('chat_id')}"
    if kind == "pushover":
        return "api.pushover.net"
    return None


def _state(body: dict) -> str:
    return "resolved" if body["event"] in ("resolved", "test") else body["severity"] or "warning"


def _short(title: str, limit: int) -> str:
    return title if len(title) <= limit else title[:limit - 1] + "…"


def _full(title: str, message: str, limit: int) -> str:
    """The services cut titles: a long one goes into the message in full, so no detail is lost."""
    return message if len(title) <= limit else f"{title}\n{message}"


def request(kind: str, config: dict, sec: dict, body: dict) -> tuple[str, dict, dict]:
    """URL, JSON body and extra headers for one message. body is alert_channels.payload()."""
    title, _, word = body["text"].rpartition(" – ")
    message = f"{word.capitalize()}. Manager {body['manager']}, {body['at']}."
    state = _state(body)
    critical = state == "critical"
    if kind == "ntfy":
        priority = {"critical": 5, "warning": 4, "resolved": 2}[state]
        tags = {"critical": ["rotating_light"], "warning": ["warning"], "resolved": ["white_check_mark"]}[state]
        headers = {"Authorization": f"Bearer {sec['token']}"} if sec.get("token") else {}
        return config["server_url"] + "/", {"topic": sec["topic"], "title": title, "message": message,
                                            "priority": priority, "tags": tags}, headers
    if kind == "telegram":
        return (f"https://api.telegram.org/bot{quote(sec['token'], safe=':')}/sendMessage",
                {"chat_id": config["chat_id"], "text": f"{title}\n{message}", "disable_web_page_preview": True}, {})
    if kind == "discord":
        return sec["url"], {"username": "Moni", "embeds": [{"title": _short(title, 256), "description": _full(title, message, 256),
                                                           "color": _COLOR[state]}]}, {}
    if kind == "slack":
        return sec["url"], {"text": title, "attachments": [{"color": f"#{_COLOR[state]:06x}", "text": message}]}, {}
    if kind == "teams":  # Workflows ("When a Teams webhook request is received"): an Adaptive Card
        card = {"$schema": "http://adaptivecards.io/schemas/adaptive-card.json", "type": "AdaptiveCard",
                "version": "1.4", "body": [
                    {"type": "TextBlock", "text": title, "weight": "Bolder", "wrap": True,
                     "color": {"critical": "Attention", "warning": "Warning", "resolved": "Good"}[state]},
                    {"type": "TextBlock", "text": message, "wrap": True}]}
        return sec["url"], {"type": "message", "attachments": [
            {"contentType": "application/vnd.microsoft.card.adaptive", "content": card}]}, {}
    if kind == "pushover":
        return "https://api.pushover.net/1/messages.json", {
            "token": sec["token"], "user": sec["user_key"], "title": _short(title, 250), "message": _full(title, message, 250),
            "priority": 1 if critical else 0}, {}
    # gotify
    return config["server_url"] + "/message", {"title": title, "message": message,
                                               "priority": {"critical": 8, "warning": 5, "resolved": 2}[state]}, \
        {"X-Gotify-Key": sec["token"]}
