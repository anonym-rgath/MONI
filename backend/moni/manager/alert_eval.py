"""Pure state machine for alert rules (no DB, no network access).

evaluate returns exactly one transition per key from values and current, including unchanged ones.
Transition.instance None means: delete the instance. A key in state ok without memory is returned as None
(nothing to store); only with require_prior_ok does the ok instance with seen_ok remain.
evaluate never sets last_notified itself, it is passed through unchanged (new incident: None).
resolved transitions with instance None carry no notification state: callers read current[key].
With notify_missing, ok instances are kept too (value None, so they are not rewritten every cycle), so that a key
that disappears can be reported once as missing after the rule's duration; the instance is then deleted.
"""
import json
import operator
from dataclasses import dataclass, replace

from ..metrics_model import Sample
from .alert_rules import Rule

_CMP = {">": operator.gt, ">=": operator.ge, "<": operator.lt, "<=": operator.le}


@dataclass
class Instance:
    key: str
    state: str  # ok | pending | firing
    severity: str | None
    value: float | None
    pending_since: int | None
    fired_at: int | None
    last_notified: int | None
    seen_ok: bool


@dataclass(frozen=True)
class Transition:
    key: str
    event: str | None  # firing | resolved | changed | reminder | missing | None
    instance: Instance | None
    severity: str | None
    value: float | None
    threshold: float | None
    reason: str | None = None


def instance_key(labels: dict[str, str], key_labels: tuple[str, ...]) -> str:
    # a missing label counts as "" in the key.
    return json.dumps({k: labels.get(k, "") for k in key_labels}, sort_keys=True, separators=(",", ":"))


def breach(rule: Rule, value: float) -> tuple[str | None, float | None]:
    cmp = _CMP[rule.op]
    for sev, thr in (("critical", rule.critical), ("warning", rule.warning)):
        if thr is not None and cmp(value, thr):
            return sev, thr
    return None, None


def increase(points: list[tuple[int, float]]) -> float:
    """Like Prometheus: on a counter reset (point smaller than the previous one) the new value counts as an increase from 0."""
    return sum(b[1] - a[1] if b[1] >= a[1] else b[1] for a, b in zip(points, points[1:]))


def values_for(rule: Rule, samples: list[Sample]) -> dict[str, float]:
    pick = max if rule.op in (">", ">=") else min
    out: dict[str, float] = {}
    for s in samples:
        labels = dict(s.labels)
        if s.name != rule.metric or any(labels.get(k) != v for k, v in rule.label_filter.items()):
            continue
        k = instance_key(labels, rule.key_labels)
        out[k] = pick(out[k], s.value) if k in out else s.value
    return out


def _thr(rule: Rule, sev: str | None) -> float | None:
    return {"critical": rule.critical, "warning": rule.warning}.get(sev)


def _reminder(rule: Rule, cur: Instance, now: int, remind_seconds: int) -> Transition:
    due = (cur.state == "firing" and remind_seconds > 0 and cur.last_notified is not None
           and now - cur.last_notified >= remind_seconds)
    return Transition(cur.key, "reminder" if due else None, cur, cur.severity, cur.value, _thr(rule, cur.severity))


def _one(rule: Rule, key: str, v: float, cur: Instance | None, now: int, remind_seconds: int) -> Transition:
    sev, thr = breach(rule, v)
    base = cur or Instance(key, "ok", None, None, None, None, None, False)
    if sev is None:
        keep = rule.require_prior_ok or rule.notify_missing
        ok_value = v if rule.require_prior_ok else None
        if base.state == "firing":
            ok = replace(base, state="ok", severity=None, value=ok_value, pending_since=None, fired_at=None,
                         last_notified=None, seen_ok=True)
            return Transition(key, "resolved", ok if keep else None, base.severity, v, None)
        if keep:
            return Transition(key, None, replace(base, state="ok", severity=None, value=ok_value, pending_since=None,
                                                 seen_ok=True), None, v, None)
        return Transition(key, None, None, None, v, None)
    if base.state == "firing":
        new = replace(base, severity=sev, value=v)
        if sev != base.severity:
            return Transition(key, "changed", new, sev, v, thr)
        return replace(_reminder(rule, new, now, remind_seconds), value=v)
    if base.state == "ok":
        if rule.require_prior_ok and not base.seen_ok:
            return Transition(key, None, replace(base, value=v), None, v, None)
        base = replace(base, state="pending", pending_since=now, last_notified=None)
    new = replace(base, severity=sev, value=v)
    if now - new.pending_since >= rule.for_seconds:
        new = replace(new, state="firing", fired_at=now)
        return Transition(key, "firing", new, sev, v, thr)
    return Transition(key, None, new, sev, v, thr)


def evaluate(rule: Rule, values: dict[str, float] | None, current: dict[str, Instance], now: int,
             remind_seconds: int, present: bool = True) -> list[Transition]:
    """present: the metric is reported at all in this cycle. Without it (Docker API down, block missing) a vanished
    key is not reported as missing, since nothing can be said about it."""
    if values is None:  # frozen (D2): reminders only
        return [_reminder(rule, c, now, remind_seconds) for c in current.values()]
    out = [_one(rule, k, v, current.get(k), now, remind_seconds) for k, v in values.items()]
    for k, c in current.items():
        if k in values:
            continue
        if rule.notify_missing and present and c.state != "firing" and c.seen_ok:
            # gone for the rule's duration, like a breach: a container recreated by a deploy is gone only briefly.
            # A pending instance becomes ok again (its breach is no longer observed); pending_since of an ok
            # instance is otherwise unused and here means "missing since".
            since = c.pending_since if c.state == "ok" and c.pending_since is not None else now
            if now - since >= rule.for_seconds:
                out.append(Transition(k, "missing", None, "warning", c.value, None))
            else:
                out.append(Transition(k, None, replace(c, state="ok", severity=None, pending_since=since), None,
                                      None, None))
        elif rule.notify_missing and present and c.state == "firing":
            out.append(Transition(k, "missing", None, c.severity, c.value, None))
        elif c.state == "firing":  # D10
            out.append(Transition(k, "resolved", None, c.severity, c.value, None, "entfallen"))
        else:
            out.append(Transition(k, None, None, None, None, None))
    return out
