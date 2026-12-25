"""HTML allowlist sanitizer for stored rich-text contract templates.

Strips executable tags, event handlers, dangerous CSS expressions/URLs,
and active URI schemes while preserving standard document formatting markup
and ``{{placeholder}}`` tokens.
"""

from __future__ import annotations

import html
from html.parser import HTMLParser
import re
from urllib.parse import unquote

_DROP_SUBTREE_TAGS = frozenset(
    {
        "script",
        "style",
        "iframe",
        "frame",
        "frameset",
        "object",
        "embed",
        "applet",
        "svg",
        "math",
        "form",
        "input",
        "button",
        "textarea",
        "select",
        "option",
        "meta",
        "link",
        "base",
        "noscript",
        "template",
        "title",
    }
)

_VOID_TAGS = frozenset({"br", "hr", "img", "col"})

_ALLOWED_TAGS = frozenset(
    {
        "p",
        "br",
        "hr",
        "b",
        "strong",
        "i",
        "em",
        "u",
        "s",
        "del",
        "ins",
        "sub",
        "sup",
        "small",
        "mark",
        "blockquote",
        "pre",
        "code",
        "h1",
        "h2",
        "h3",
        "h4",
        "h5",
        "h6",
        "ul",
        "ol",
        "li",
        "dl",
        "dt",
        "dd",
        "table",
        "caption",
        "colgroup",
        "col",
        "thead",
        "tbody",
        "tfoot",
        "tr",
        "th",
        "td",
        "div",
        "span",
        "a",
        "img",
        "section",
        "header",
        "footer",
        "article",
    }
)

_GLOBAL_ATTRS = frozenset({"class", "dir", "lang", "title", "style"})
_TAG_ATTRS: dict[str, frozenset[str]] = {
    "a": frozenset({"href", "target", "rel"}),
    "img": frozenset({"src", "alt", "width", "height"}),
    "table": frozenset({"border", "cellpadding", "cellspacing", "width"}),
    "td": frozenset({"colspan", "rowspan", "align", "valign", "width"}),
    "th": frozenset({"colspan", "rowspan", "align", "valign", "width", "scope"}),
    "col": frozenset({"span", "width"}),
    "ol": frozenset({"start", "type"}),
}

_ALLOWED_CSS_PROPS = frozenset(
    {
        "text-align",
        "font-weight",
        "font-style",
        "font-size",
        "font-family",
        "text-decoration",
        "color",
        "background-color",
        "margin",
        "margin-top",
        "margin-right",
        "margin-bottom",
        "margin-left",
        "padding",
        "padding-top",
        "padding-right",
        "padding-bottom",
        "padding-left",
        "border",
        "border-top",
        "border-right",
        "border-bottom",
        "border-left",
        "border-collapse",
        "width",
        "max-width",
        "height",
        "line-height",
        "vertical-align",
        "list-style-type",
        "white-space",
    }
)

_UNSAFE_CSS_RE = re.compile(
    r"(url\s*\(|expression\s*\(|javascript:|vbscript:|@import|-moz-binding|behavior\s*:|/\*|\*/)",
    re.IGNORECASE,
)
_CTRL_WS_RE = re.compile(r"[\x00-\x1f\x7f\s]+")
_SAFE_IMG_DATA_RE = re.compile(
    r"^data:image/(?:png|jpeg|jpg|gif|webp);base64,[A-Za-z0-9+/=]+$",
    re.IGNORECASE,
)


def _sanitize_href(value: str) -> str | None:
    raw = (value or "").strip()
    if not raw:
        return None
    normalized = _CTRL_WS_RE.sub("", unquote(html.unescape(raw))).lower()
    if normalized.startswith(("javascript:", "vbscript:", "data:")):
        return None
    if normalized.startswith(("http://", "https://", "mailto:", "#", "/")):
        return raw
    return None


def _sanitize_img_src(value: str) -> str | None:
    raw = (value or "").strip()
    if not raw:
        return None
    if _SAFE_IMG_DATA_RE.match(raw):
        return raw
    normalized = _CTRL_WS_RE.sub("", unquote(html.unescape(raw))).lower()
    if normalized.startswith(("javascript:", "vbscript:", "data:")):
        return None
    if normalized.startswith(("http://", "https://", "/")):
        return raw
    return None


def _sanitize_style(value: str) -> str:
    kept: list[str] = []
    for decl in (value or "").split(";"):
        if ":" not in decl:
            continue
        prop, prop_val = decl.split(":", 1)
        prop_name = prop.strip().lower()
        clean_val = prop_val.strip()
        if prop_name not in _ALLOWED_CSS_PROPS or not clean_val:
            continue
        decoded_val = unquote(html.unescape(clean_val))
        if _UNSAFE_CSS_RE.search(decoded_val) or re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", decoded_val):
            continue
        kept.append(f"{prop_name}: {clean_val}")
    return "; ".join(kept)


class _AllowlistHTMLSanitizer(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self._out: list[str] = []
        self._drop_stack: list[str] = []
        self._open_tags: list[str] = []

    def handle_startendtag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        t = (tag or "").lower()
        if self._drop_stack or t in _DROP_SUBTREE_TAGS or t not in _ALLOWED_TAGS:
            return
        rendered = self._render_start_tag(t, attrs)
        if t in _VOID_TAGS:
            self._out.append(rendered)
        else:
            self._out.append(f"{rendered}</{t}>")

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        t = (tag or "").lower()
        if self._drop_stack:
            if t in _DROP_SUBTREE_TAGS:
                self._drop_stack.append(t)
            return
        if t in _DROP_SUBTREE_TAGS:
            self._drop_stack.append(t)
            return
        if t not in _ALLOWED_TAGS:
            return
        self._out.append(self._render_start_tag(t, attrs))
        if t not in _VOID_TAGS:
            self._open_tags.append(t)

    def handle_endtag(self, tag: str) -> None:
        t = (tag or "").lower()
        if self._drop_stack:
            if t in self._drop_stack:
                while self._drop_stack:
                    popped = self._drop_stack.pop()
                    if popped == t:
                        break
            return
        if t in _VOID_TAGS or t not in _ALLOWED_TAGS:
            return
        if t in self._open_tags:
            while self._open_tags:
                popped = self._open_tags.pop()
                self._out.append(f"</{popped}>")
                if popped == t:
                    break

    def handle_data(self, data: str) -> None:
        if self._drop_stack or not data:
            return
        self._out.append(html.escape(data, quote=False))

    def handle_comment(self, data: str) -> None:
        # Strip HTML comments to avoid legacy conditional-comment bypasses.
        return

    def _render_start_tag(self, tag: str, attrs: list[tuple[str, str | None]]) -> str:
        allowed = _GLOBAL_ATTRS | _TAG_ATTRS.get(tag, frozenset())
        safe_attrs: list[tuple[str, str]] = []
        has_target_blank = False

        for attr_name, raw_val in attrs:
            name = (attr_name or "").strip().lower()
            if not name or name.startswith("on") or name not in allowed:
                continue
            val = "" if raw_val is None else str(raw_val)
            if name == "style":
                clean_style = _sanitize_style(val)
                if clean_style:
                    safe_attrs.append((name, clean_style))
            elif name == "href":
                clean_href = _sanitize_href(val)
                if clean_href:
                    safe_attrs.append((name, clean_href))
            elif name == "src":
                clean_src = _sanitize_img_src(val)
                if clean_src:
                    safe_attrs.append((name, clean_src))
            elif name == "target":
                if val.strip().lower() in ("_blank", "_self"):
                    safe_attrs.append((name, val.strip().lower()))
                    if val.strip().lower() == "_blank":
                        has_target_blank = True
            elif name == "rel":
                continue
            else:
                safe_attrs.append((name, val))

        if tag == "a" and has_target_blank:
            safe_attrs.append(("rel", "noopener noreferrer"))

        if not safe_attrs:
            return f"<{tag}>"
        rendered_attrs = " ".join(
            f'{k}="{html.escape(v, quote=True)}"' for k, v in safe_attrs
        )
        return f"<{tag} {rendered_attrs}>"

    def finish(self) -> str:
        while self._open_tags:
            self._out.append(f"</{self._open_tags.pop()}>")
        return "".join(self._out)


def sanitize_contract_template_html(raw: str | None) -> str:
    """Sanitize rich HTML stored or rendered for staff contract templates."""
    if not raw:
        return ""
    parser = _AllowlistHTMLSanitizer()
    parser.feed(str(raw))
    parser.close()
    return parser.finish()
