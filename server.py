#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
네이버 블로그 AI 스튜디오  (로컬 전용 · 설치 없음)
=================================================
Python 3 표준 라이브러리만 씁니다. (pip install 필요 없음)

- 실행하면 http://127.0.0.1:8788 에서 열리고 기본 브라우저가 자동으로 뜹니다.
- 네이버 로그인은 절대 하지 않습니다. 누구나 볼 수 있는 '공개' 페이지만 읽습니다.
- 글 발행도 자동으로 하지 않습니다. 6단계 미리보기에서 복사해서 직접 붙여넣습니다.
"""

import base64
import json
import os
import re
import subprocess
import sys
import time
import threading
import urllib.parse
import urllib.request
import urllib.error
import webbrowser
from html.parser import HTMLParser
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT = int(os.environ.get("PORT", "8788"))
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
CONFIG_PATH = os.path.join(BASE_DIR, "config.json")
KST = timezone(timedelta(hours=9))
APP_VERSION = "1.3"
REPO_RAW_BASE = "https://raw.githubusercontent.com/yhmnwkkrjg-lang/naver-blog-studio/main"

# 윈도우 콘솔(cp949)에서도 한글 출력이 깨지거나 멈추지 않게
try:
    sys.stdout.reconfigure(errors="replace")
    sys.stderr.reconfigure(errors="replace")
except Exception:  # noqa: BLE001
    pass

UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36")

AC_API = "https://ac.search.naver.com/nx/ac"
SEARCH_LIST = "https://section.blog.naver.com/ajax/SearchList.naver"
MOBILE_POST = "https://m.blog.naver.com/{blog_id}/{log_no}"

MAX_BODY = 2 * 1024 * 1024
MAX_BODY_IMAGES = 64 * 1024 * 1024
SAVED_DIR_NAME = "saved_images"
MAX_IMAGE_BYTES = 16 * 1024 * 1024


# ============================================================ 공용 HTTP

class ApiError(Exception):
    def __init__(self, code, body=""):
        super().__init__("HTTP %s" % code)
        self.code = code
        self.body = body


def http_get(url, referer="https://m.blog.naver.com/", timeout=20, retries=2):
    last = None
    for attempt in range(retries + 1):
        req = urllib.request.Request(url, headers={
            "User-Agent": UA,
            "Accept": "application/json, text/html;q=0.9, */*;q=0.8",
            "Accept-Language": "ko-KR,ko;q=0.9,en;q=0.8",
            "Referer": referer,
        })
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.read().decode("utf-8", "replace")
        except urllib.error.HTTPError as e:
            raise ApiError(e.code, e.read().decode("utf-8", "replace")[:800])
        except Exception as e:  # noqa: BLE001
            last = e
            if attempt < retries:
                time.sleep(0.5 + attempt * 0.7)
    raise last


def http_post_json(url, payload, headers=None, timeout=120, retries=0):
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    hdrs = {"Content-Type": "application/json; charset=utf-8",
            "Accept": "application/json",
            "User-Agent": "naver-blog-ai-studio/1.0"}
    hdrs.update(headers or {})
    last = None
    for attempt in range(retries + 1):
        req = urllib.request.Request(url, data=data, headers=hdrs, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return json.loads(r.read().decode("utf-8", "replace"))
        except urllib.error.HTTPError as e:
            raise ApiError(e.code, e.read().decode("utf-8", "replace"))
        except Exception as e:  # noqa: BLE001
            last = e
            if attempt < retries:
                time.sleep(0.8)
    raise last


def strip_tags(s):
    s = re.sub(r"<[^>]+>", "", s or "")
    s = s.replace("&quot;", '"').replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">")
    return re.sub(r"\s+", " ", s).strip()


# ============================================================ 키워드 조사

_count_cache = {}
_count_lock = threading.Lock()


def autocomplete(q, limit=12):
    """네이버 검색창 자동완성(공개 JSON)."""
    q = (q or "").strip()
    if not q:
        return []
    params = {
        "q": q, "con": "1", "frm": "nv", "ans": "2", "r_format": "json",
        "r_enc": "UTF-8", "r_unicode": "0", "t_koreng": "1", "st": "100", "r_lt": "100",
    }
    url = AC_API + "?" + urllib.parse.urlencode(params)
    try:
        raw = http_get(url, referer="https://www.naver.com/", timeout=10)
        data = json.loads(raw)
    except Exception:
        return []
    out = []
    for group in (data.get("items") or []):
        for item in group:
            kw = item[0] if isinstance(item, list) and item else None
            if not kw:
                continue
            kw = strip_tags(kw)
            if kw and kw not in out:
                out.append(kw)
            if len(out) >= limit:
                return out
    return out


def blog_count(keyword, use_cache=True):
    """공개 블로그 검색 결과 수 (네이버는 1,000건에서 끊어 보여줍니다)."""
    keyword = (keyword or "").strip()
    if not keyword:
        return None
    now = time.time()
    with _count_lock:
        hit = _count_cache.get(keyword)
        if use_cache and hit and now - hit[0] < 600:
            return hit[1]
    params = {
        "countPerPage": "1", "currentPage": "1", "endDate": "", "keyword": keyword,
        "orderBy": "sim", "startDate": "", "type": "post",
    }
    url = SEARCH_LIST + "?" + urllib.parse.urlencode(params)
    try:
        raw = http_get(url, referer="https://section.blog.naver.com/Search/Post.naver",
                       timeout=12, retries=1)
        raw = raw.split("\n", 1)[-1] if raw.lstrip().startswith(")]}") else raw
        idx = raw.find("{")
        data = json.loads(raw[idx:] if idx > 0 else raw)
        total = (data.get("result") or {}).get("totalCount")
    except Exception:
        return None
    with _count_lock:
        _count_cache[keyword] = (now, total)
        if len(_count_cache) > 500:
            for k in list(_count_cache)[:100]:
                _count_cache.pop(k, None)
    return total


def blog_search(keyword, count=5, order="sim"):
    """공개 블로그 검색 → 상위 글 목록."""
    keyword = (keyword or "").strip()
    if not keyword:
        return {"totalCount": None, "posts": []}
    params = {
        "countPerPage": str(max(1, min(20, count))), "currentPage": "1",
        "endDate": "", "keyword": keyword, "orderBy": order, "startDate": "", "type": "post",
    }
    url = SEARCH_LIST + "?" + urllib.parse.urlencode(params)
    raw = http_get(url, referer="https://section.blog.naver.com/Search/Post.naver", timeout=15)
    raw = raw.split("\n", 1)[-1] if raw.lstrip().startswith(")]}") else raw
    idx = raw.find("{")
    data = json.loads(raw[idx:] if idx > 0 else raw)
    r = data.get("result") or {}
    posts = []
    for it in r.get("searchList") or []:
        posts.append({
            "blogId": it.get("domainIdOrBlogId") or it.get("blogId") or "",
            "logNo": str(it.get("logNo") or ""),
            "title": strip_tags(it.get("noTagTitle") or it.get("title") or ""),
            "blogName": strip_tags(it.get("blogName") or ""),
            "nickName": strip_tags(it.get("nickName") or ""),
            "brief": strip_tags(it.get("contents") or "")[:160],
            "url": it.get("postUrl") or "",
            "date": it.get("addDate") or "",
        })
    return {"totalCount": r.get("totalCount"), "posts": posts}


def keywords_payload(q):
    t0 = time.time()
    q = (q or "").strip()
    if not q:
        raise ValueError("키워드를 입력해 주세요.")

    base = autocomplete(q, 12)
    variants = [q, q + " ", q + " 신청", q + " 조건", q + " 2026"]
    seen = []
    for v in variants:
        for kw in autocomplete(v, 10):
            if kw and kw not in seen:
                seen.append(kw)
    related = [kw for kw in seen if kw != q][:20]

    info = blog_search(q, count=5)
    total = info.get("totalCount")

    counts = {}
    probe = related[:4]
    if probe:
        with ThreadPoolExecutor(max_workers=4) as ex:
            for kw, c in zip(probe, ex.map(lambda k: blog_count(k), probe)):
                if c is not None:
                    counts[kw] = c

    return {
        "ok": True,
        "query": q,
        "suggestions": base,
        "related": related,
        "counts": counts,
        "competition": {
            "totalCount": total,
            "capped": (total is not None and total >= 1000),
            "posts": info.get("posts", []),
        },
        "elapsedMs": int((time.time() - t0) * 1000),
    }


# ============================================================ HTML 파서

VOID_TAGS = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link",
             "meta", "param", "source", "track", "wbr"}


class _Node:
    __slots__ = ("tag", "attrs", "children", "parent")

    def __init__(self, tag, attrs=None, parent=None):
        self.tag = tag
        self.attrs = dict(attrs or [])
        self.children = []
        self.parent = parent

    @property
    def cls(self):
        return self.attrs.get("class", "") or ""

    def text(self):
        out = []
        for c in self.children:
            out.append(c if isinstance(c, str) else c.text())
        return "".join(out)


class _Parser(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.root = _Node("#root")
        self.stack = [self.root]

    def handle_starttag(self, tag, attrs):
        node = _Node(tag, attrs, self.stack[-1])
        self.stack[-1].children.append(node)
        if tag not in VOID_TAGS:
            self.stack.append(node)

    def handle_startendtag(self, tag, attrs):
        self.stack[-1].children.append(_Node(tag, attrs, self.stack[-1]))

    def handle_endtag(self, tag):
        for i in range(len(self.stack) - 1, 0, -1):
            if self.stack[i].tag == tag:
                del self.stack[i:]
                break

    def handle_data(self, data):
        self.stack[-1].children.append(data)


def _walk(node):
    yield node
    for c in node.children:
        if not isinstance(c, str):
            yield from _walk(c)


def _find(node, pred):
    for n in _walk(node):
        if pred(n):
            return n
    return None


def _inside(node, ancestor):
    cur = node
    while cur is not None:
        if cur is ancestor:
            return True
        cur = cur.parent
    return False


def _clean_text(s):
    s = s.replace("\u200b", "").replace("\xa0", " ")
    return re.sub(r"\s+", " ", s).strip()


FS_BIG_RE = re.compile(r"se-fs-fs(2[0-9]|[3-9][0-9])")


def _extract_state(html):
    for m in re.finditer(r"JSON\.parse\('", html):
        end = html.find("')", m.end())
        if end == -1:
            continue
        raw = html[m.end():end]
        if "tagNames" not in raw and "logNo" not in raw:
            continue
        for cand in (raw, raw.replace('\\\\"', '"').replace('\\"', '"')):
            try:
                obj = json.loads(cand)
            except Exception:
                continue
            if isinstance(obj, dict):
                return obj
    return {}


def analyze_post_html(html):
    root = _Parser()
    try:
        root.feed(html)
    except Exception:
        pass
    root = root.root

    container = _find(root, lambda n: "se-main-container" in n.cls)
    old = False
    if container is None:
        container = _find(root, lambda n: n.attrs.get("id") == "postViewArea")
        old = True
    if container is None:
        container = _find(root, lambda n: "post-view" in n.cls)
        old = True

    state = _extract_state(html)
    if container is None:
        return {"charsExcl": None, "images": None, "subheads": None, "quotes": None,
                "paragraphs": 0, "tags": [], "title": state.get("title")}

    title_node = _find(container, lambda n: "se-documentTitle" in n.cls or "se-title-text" in n.cls)
    if old:
        paras = [n for n in _walk(container) if n.tag == "p"]
    else:
        paras = [n for n in _walk(container) if n.tag == "p" and "se-text-paragraph" in n.cls]

    texts = []
    for p in paras:
        if title_node is not None and _inside(p, title_node):
            continue
        t = _clean_text(p.text())
        if t:
            texts.append(t)

    quote_nodes = [n for n in _walk(container)
                   if "se-quotation" in n.cls and "se-component" in n.cls]
    section_titles = [n for n in _walk(container)
                      if "se-sectionTitle" in n.cls and "se-component" in n.cls]
    heading_tags = [n for n in _walk(container) if n.tag in ("h1", "h2", "h3", "h4")]

    big_lines = 0
    for p in paras:
        t = _clean_text(p.text())
        if not t or len(t) > 80:
            continue
        if any(_inside(p, q) for q in quote_nodes):
            continue
        if any(FS_BIG_RE.search(s.cls) for s in _walk(p) if s.tag == "span"):
            big_lines += 1

    image_modules = [n for n in _walk(container) if "se-module-image" in n.cls]
    images = None
    if image_modules:
        images = len([n for n in image_modules if "se-module-image-link" not in n.cls]) or len(image_modules)

    body = " ".join(texts)
    tags = []
    tn = state.get("tagNames")
    if isinstance(tn, str) and tn.strip():
        tags = [t.strip() for t in tn.split(",") if t.strip()]

    return {
        "charsExcl": len(re.sub(r"\s", "", body)),
        "charsIncl": len(body),
        "images": images,
        "subheads": len(section_titles) + len(heading_tags) + big_lines,
        "quotes": len(quote_nodes),
        "paragraphs": len(texts),
        "tags": tags,
        "title": state.get("title"),
    }


def _split_post_url(url):
    m = re.search(r"blog\.naver\.com/([^/?#]+)/(\d+)", url or "")
    if m:
        return m.group(1), m.group(2)
    m = re.search(r"(?:blogId|blogIdOrBlogId)=([^&]+).*?logNo=(\d+)", url or "")
    if m:
        return m.group(1), m.group(2)
    return None, None


def analyze_post(blog_id, log_no):
    html = http_get(MOBILE_POST.format(blog_id=blog_id, log_no=log_no),
                    referer="https://m.blog.naver.com/" + blog_id, timeout=15, retries=1)
    return analyze_post_html(html)


def _title_stats(titles):
    titles = [t for t in titles if t]
    n = len(titles) or 1
    return {
        "avgLength": round(sum(len(t) for t in titles) / n, 1) if titles else 0,
        "numberRatio": round(sum(1 for t in titles if re.search(r"\d", t)) / n * 100, 1),
        "questionRatio": round(sum(1 for t in titles
                                   if "?" in t or "까" in t or "이유" in t) / n * 100, 1),
        "quoteRatio": round(sum(1 for t in titles
                                if any(ch in t for ch in ['"', "'", "…", "...", "·"])) / n * 100, 1),
        "bannedRatio": round(sum(1 for t in titles
                                 if any(w in t for w in ("총정리", "완벽", "모든 것"))) / n * 100, 1),
    }


def benchmark_payload(payload):
    keyword = (payload.get("keyword") or "").strip()
    urls = payload.get("urls") or []
    count = max(2, min(6, int(payload.get("count") or 4)))
    t0 = time.time()

    targets = []
    if urls:
        for u in urls[:count]:
            bid, log = _split_post_url(u)
            if bid and log:
                targets.append({"blogId": bid, "logNo": log, "title": "", "url": u})
    else:
        if not keyword:
            raise ValueError("키워드나 글 주소를 넣어 주세요.")
        found = blog_search(keyword, count=count)
        for p in found["posts"][:count]:
            if p["blogId"] and p["logNo"]:
                targets.append(p)

    if not targets:
        raise ValueError("분석할 공개 글을 찾지 못했어요. 키워드를 바꿔 보세요.")

    results, errors = [], []
    lock = threading.Lock()

    def work(t):
        try:
            d = analyze_post(t["blogId"], t["logNo"])
            row = dict(t)
            row.update(d)
            row["title"] = row.get("title") or t.get("title") or ""
            return row
        except Exception as e:  # noqa: BLE001
            with lock:
                errors.append("%s: %s" % (t.get("blogId"), type(e).__name__))
            return None

    with ThreadPoolExecutor(max_workers=4) as ex:
        for row in ex.map(work, targets):
            if row:
                results.append(row)

    if not results:
        raise ValueError("글 본문을 읽지 못했어요. 잠시 뒤 다시 시도해 주세요.")

    def avg(key):
        vals = [r.get(key) for r in results if isinstance(r.get(key), (int, float))]
        return round(sum(vals) / len(vals), 1) if vals else None

    tag_counter = {}
    for r in results:
        for t in r.get("tags") or []:
            tag_counter[t] = tag_counter.get(t, 0) + 1
    top_tags = sorted(tag_counter.items(), key=lambda kv: (-kv[1], kv[0]))[:12]

    summary = {
        "avgChars": avg("charsExcl"),
        "avgImages": avg("images"),
        "avgSubheads": avg("subheads"),
        "avgQuotes": avg("quotes"),
        "titleStats": _title_stats([r.get("title") for r in results]),
        "topTags": [{"tag": t, "count": c} for t, c in top_tags],
    }

    notes = []
    ac = summary["avgChars"]
    if ac:
        if ac < 1500:
            notes.append("상위 글 평균이 %d자 안팎이라 짧습니다. 한 문장씩 끊어 쓰는 홈판형이면 1,800~2,500자를 노려도 됩니다." % ac)
        elif ac > 3000:
            notes.append("상위 글 평균이 %d자로 깁니다. 이 키워드는 정보 밀도로 승부하는 구간입니다." % ac)
        else:
            notes.append("상위 글 평균 %d자. 2,000~2,500자면 경쟁 글보다 조금 더 자세합니다." % ac)
    if summary["avgImages"] is not None:
        notes.append("이미지는 평균 %.0f장입니다. 소제목마다 1장씩 넣으면 %d장이 됩니다."
                     % (summary["avgImages"], max(3, (summary["avgSubheads"] or 3))))
    ts = summary["titleStats"]
    notes.append("상위 글 제목 평균 %s자, 숫자 포함 %s%%, 질문형 %s%%." % (ts["avgLength"], ts["numberRatio"], ts["questionRatio"]))

    structure = []
    for r in results[:3]:
        structure.append({
            "title": r.get("title") or "",
            "url": r.get("url") or "",
            "chars": r.get("charsExcl"),
            "subheads": r.get("subheads"),
            "images": r.get("images"),
            "tags": (r.get("tags") or [])[:8],
        })

    return {
        "ok": True,
        "keyword": keyword,
        "posts": results,
        "summary": summary,
        "notes": notes,
        "structure": structure,
        "errors": errors,
        "elapsedMs": int((time.time() - t0) * 1000),
    }


# ============================================================ 프롬프트

SYSTEM_PROMPT = """당신은 네이버 블로그 '오늘의 지원금 연구소'의 전문 작가입니다.

[독자] 40~60대. 지원금·세금·생활금융에 관심이 많지만 정책 용어가 어렵게 느껴지는 사람.
[톤] 담백하고 신뢰감 있게. 과장, 낚시성 표현, 감정적 호소 금지.
[사실] 확인된 공고·보도 기준으로만 씁니다. 모르는 수치는 "공고문 확인 필요"처럼 쓰고 절대 지어내지 않습니다.
       실제로 겪지 않은 일을 겪은 것처럼 쓰지 않습니다. ("제가 직접 해보니" 금지)
[형식] 한 문장은 한 줄. 문단 사이는 빈 줄.
       소제목은 '## '로 시작하는 한 줄. 인용·강조는 '> '로 시작하는 한 줄.
       이모지, 해시태그, 마크다운 강조(**, __) 없이.
[금지어] 총정리, 완벽 가이드, 모든 것, 놓치면 후회
[출력] 설명·인사말 없이 요청한 JSON 하나만 출력합니다."""


def _kw_text(keywords):
    if isinstance(keywords, str):
        keywords = [k.strip() for k in keywords.split(",") if k.strip()]
    return ", ".join(keywords or []) or "(없음)"


def _bench_text(bench):
    if not bench:
        return "(없음)"
    s = bench.get("summary") or {}
    return ("경쟁 상위 글 평균: 본문 %s자(공백 제외), 이미지 %s장, 소제목 %s개, 태그 예시 %s"
            % (s.get("avgChars"), s.get("avgImages"), s.get("avgSubheads"),
               _kw_text([t.get("tag") for t in (s.get("topTags") or [])][:8])))


def build_prompt(action, p):
    topic = (p.get("topic") or "").strip()
    category = (p.get("category") or "").strip() or "정부지원금·복지"
    keywords = p.get("keywords") or []
    direction = (p.get("direction") or "").strip()
    bench = p.get("benchmark")

    if action == "outline":
        user = f"""주제: {topic}
카테고리: {category}
타깃: 40~60대
함께 노출할 키워드: {_kw_text(keywords)}
사용자 요청/방향: {direction or "(없음)"}
{_bench_text(bench)}

이 주제로 네이버 블로그 글 3편의 기획안을 서로 다른 각도로 만드세요.
- 검색형(궁금증 해결)과 홈판형(읽고 싶게) 각도가 섞이게.
- 각 기획안은 소제목 3~4개와 각 소제목에서 다룰 포인트 2개를 가집니다.
- questions는 독자가 실제로 검색할 법한 질문 4개.

JSON 형식:
{{"plans":[{{"angle":"한 줄 각도","target":"이 글을 찾는 독자 상황","mainKeyword":"핵심 키워드",
"questions":["질문1","질문2","질문3","질문4"],
"structure":[{{"h2":"소제목","points":["포인트1","포인트2"]}}],
"keywords":["키워드1","키워드2","키워드3","키워드4","키워드5"]}}]}}"""
        return user

    if action == "titles":
        plan = p.get("plan") or {}
        user = f"""주제: {topic}
카테고리: {category}
선택한 기획안 각도: {plan.get("angle") or "(없음)"}
독자 상황: {plan.get("target") or "(없음)"}
핵심 키워드: {_kw_text(plan.get("keywords") or keywords)}
사용자 요청: {direction or "(없음)"}

네이버 블로그 제목 5개를 만드세요. 조건:
- 길이 25~35자 (공백 포함). 40자를 넘으면 모바일에서 잘립니다.
- '총정리' 금지. 낚시·과장 금지.
- 5개 중 최소 2개는 숫자(연도·금액·개수) 포함, 최소 1개는 질문/궁금증형, 최소 1개는 말줄임표(…)로 끝맺음.
- 서로 다른 유형이어야 합니다.

JSON 형식:
{{"titles":[{{"title":"제목","type":"숫자형|질문형|비교형|기준형|말줄임형","reason":"왜 이 제목이 통하는지 한 줄"}}]}}"""
        return user

    if action == "post":
        plan = p.get("plan") or {}
        title = p.get("title") or ""
        structure = plan.get("structure") or []
        st = "; ".join("%s (%s)" % (s.get("h2", ""), ", ".join(s.get("points") or [])) for s in structure if s.get("h2"))
        user = f"""주제: {topic}
카테고리: {category}
확정 제목: {title or "(제목 미정 — 가장 알맞은 제목도 함께 제안)"}
기획안: {plan.get("angle") or "(없음)"} / 독자: {plan.get("target") or "(없음)"}
소제목 계획: {st or "(없음 — 3~4개로 직접 구성)"}
참고 키워드: {_kw_text(plan.get("keywords") or keywords)}
사용자 요청: {direction or "(없음)"}
{_bench_text(bench)}

본문을 쓰세요. 조건:
- 공백 제외 2,000~2,500자. 너무 짧으면 정보가 부족하고, 3,000자를 넘으면 모바일에서 이탈합니다.
- 한 문장 한 줄, 문단 사이 빈 줄.
- 소제목 3~4개를 '## '로 시작하는 줄로. 소제목은 24px 굵게 표시될 자리입니다.
- 소제목 아래 첫 문장은 결론부터. 그다음 근거·조건·예시.
- 최소 1곳에 '> ' 인용 줄로 핵심 조건을 한 줄 요약.
- 실제 경험담 금지. 정책·공고 요약형.
- 마지막에 "신청 전 공고문에서 확인할 것" 성격의 짧은 마무리.
- 태그 10개: 핵심 키워드 + 롱테일, 띄어쓰기 없는 단일 태그.

JSON 형식:
{{"title":"제목","body":"## 소제목\\n문장.\\n문장.\\n\\n## 소제목2\\n...","tags":["태그1","태그2"],"summary":"이 글을 한 줄로"}}"""
        return user

    if action == "revise":
        body = p.get("body") or ""
        user = f"""아래 원고를 사용자 요청에 맞게 다듬으세요.

주제: {topic}
확정 제목: {p.get("title") or "(없음)"}
사용자 요청: {p.get("instruction") or "더 자연스럽고 읽기 쉽게 다듬어 주세요."}

[원고]
{body}

규칙: 사실은 바꾸지 말고 문장만 다듬습니다. 형식(한 문장 한 줄, '## ' 소제목, '> ' 인용)은 유지합니다.
JSON 형식: {{"body":"다듬은 원고","tags":["태그1","태그2"],"changes":"무엇을 바꿨는지 한 줄"}}"""
        return user

    raise ValueError("알 수 없는 action: %s" % action)


# ============================================================ 템플릿(키 없음) 대체

def _fit_title(t, min_len=25, max_len=35):
    t = re.sub(r"\s+", " ", (t or "").strip())
    pads = [" 확인", " 기준", " 정리", " 방법", " 조건"]
    i = 0
    while len(t) < min_len and i < len(pads):
        t += pads[i]
        i += 1
    if len(t) > max_len:
        t = t[:max_len - 1].rstrip() + "…"
    return t


def fallback_outline(p):
    topic = (p.get("topic") or "이번 주제").strip()
    kws = p.get("keywords") or []
    k1 = kws[0] if kws else topic
    plans = [
        {
            "angle": "조건 확인형 — '나는 받을 수 있나'를 먼저 해결",
            "target": "공고를 봐도 내가 대상인지 헷갈리는 40~60대",
            "mainKeyword": k1,
            "questions": [f"{topic} 신청 조건은?", f"{topic} 소득 기준은 얼마인가요?",
                          f"{topic} 재산 기준도 보나요?", f"{topic} 대상에서 빠지는 경우는?"],
            "structure": [
                {"h2": f"{topic}, 누가 받을 수 있나", "points": ["소득·재산·연령 기준을 항목별로", "가구원 수에 따라 달라지는 부분"]},
                {"h2": "내 상황에서 확인할 3가지", "points": ["건강보험료 기준", "중복 수급 제한"]},
                {"h2": "신청 전에 미리 챙길 서류", "points": ["필요 서류 목록", "발급처와 소요 시간"]},
            ],
            "keywords": [k1, f"{topic} 조건", f"{topic} 소득기준", f"{topic} 신청자격", "정부지원금"],
        },
        {
            "angle": "절차·일정형 — '언제 어떻게 신청하나'를 따라가기 쉽게",
            "target": "대상은 되는데 신청 시기와 방법을 놓칠까 봐 걱정하는 사람",
            "mainKeyword": f"{topic} 신청",
            "questions": [f"{topic} 신청 기간은?", f"{topic} 온라인으로 되나요?",
                          f"{topic} 결과는 언제 나오나요?", f"{topic} 지급은 어떻게 되나요?"],
            "structure": [
                {"h2": "신청 기간과 접수 방법", "points": ["온라인·방문 접수 차이", "마감 직전 몰리는 시간대"]},
                {"h2": "접수 후 진행 순서", "points": ["심사 단계", "보완 요청 대응"]},
                {"h2": "결과 확인과 지급", "points": ["결과 조회 방법", "지급 계좌·시기"]},
            ],
            "keywords": [f"{topic} 신청", f"{topic} 신청방법", f"{topic} 신청기간", f"{topic} 지급일", "지원금 신청"],
        },
        {
            "angle": "비교·주의형 — '몰라서 못 받는 경우'를 짚기",
            "target": "지원금은 많지만 뭐가 겹치고 뭐가 안 되는지 모르는 사람",
            "mainKeyword": f"{topic} 중복",
            "questions": [f"{topic} 다른 지원금과 같이 받을 수 있나요?", f"{topic} 환수되는 경우는?",
                          f"{topic} 신고해야 하나요?", f"{topic} 받으면 세금은?"],
            "structure": [
                {"h2": "겹쳐서 받을 수 있는 것과 없는 것", "points": ["중복 가능 조합", "불가 조합"]},
                {"h2": "받은 뒤에 생기는 일", "points": ["환수·정산 사례", "신고 의무"]},
                {"h2": "놓치기 쉬운 함정 3가지", "points": ["주소·세대 분리", "소급 적용 여부"]},
            ],
            "keywords": [f"{topic} 중복", f"{topic} 환수", f"{topic} 조건", f"{topic} 주의사항", "지원금 중복수급"],
        },
    ]
    return {"plans": plans}


def fallback_titles(p):
    topic = (p.get("topic") or "지원금").strip()
    plan = p.get("plan") or {}
    kws = plan.get("keywords") or p.get("keywords") or []
    k1 = kws[1] if len(kws) > 1 else (kws[0] if kws else topic)
    base = [
        (f"{topic}, 2026년 기준 조건부터 확인하세요", "기준형", "연도와 '조건'을 앞세우면 검색 의도와 바로 맞습니다."),
        (f"{topic} 얼마까지 받을까? 소득 기준 한 번에 보기", "질문형", "금액을 궁금해하는 검색을 그대로 받습니다."),
        (f"{topic} 신청 전에 꼭 봐야 할 서류 3가지", "숫자형", "숫자 3은 끝까지 읽게 만드는 가장 싼 장치입니다."),
        (f"{topic} 신청 기간과 방법, 이 순서만 따라 하세요", "절차형", "절차를 미리 알려 주면 저장·공유가 늘어납니다."),
        (f"{k1} 조건, 몰라서 못 받는 경우가 많습니다…", "말풍선형", "말줄임표로 뒷말을 남기면 홈판에서 클릭이 붙습니다."),
    ]
    return {"titles": [{"title": _fit_title(t), "type": ty, "reason": why} for t, ty, why in base]}


def fallback_post(p):
    topic = (p.get("topic") or "지원금").strip()
    title = _fit_title(p.get("title") or f"{topic}, 2026년 기준 조건과 신청 방법")
    plan = p.get("plan") or {}
    kws = plan.get("keywords") or p.get("keywords") or []
    structure = [s.get("h2") for s in (plan.get("structure") or []) if s.get("h2")][:4]
    defaults = [f"{topic} 먼저 확인할 것", "신청 대상과 조건", "신청 방법과 기간", "받은 뒤 확인할 것"]
    heads = [structure[i] if i < len(structure) and structure[i] else defaults[i] for i in range(4)]

    sections = [
        [
            f"{topic}은 해마다 공고 내용이 조금씩 달라집니다.",
            "작년에 받았다는 말만 믿고 준비하면 서류 단계에서 걸리는 경우가 많습니다.",
            "올해 공고문의 신청 대상과 소득 기준을 먼저 확인하는 것이 순서입니다.",
            "공고문에는 '신청 대상'과 '제외 대상'이 따로 적혀 있으니 두 항목을 함께 봐야 합니다.",
            "본인이 대상인지 애매하면 신청 전에 신청처에 먼저 물어보는 편이 빠릅니다.",
        ],
        [
            "지원금은 대부분 소득·재산·연령 기준이 함께 붙습니다.",
            "가구원 수에 따라 기준선이 달라지므로, 내 소득만 보고 판단하면 놓치기 쉽습니다.",
            "세대 구성이 최근에 바뀌었다면 기준을 다시 계산해 보세요.",
            "건강보험료나 소득 증빙 자료가 기준이 되는 경우가 흔합니다.",
            "기준선은 매년 조금씩 움직입니다. 작년 금액을 그대로 대입하면 안 됩니다.",
        ],
        [
            "신청은 보통 온라인 접수와 방문 접수로 나뉩니다.",
            "온라인 접수는 신청처 누리집이나 모바일 앱에서 이뤄지는 경우가 많습니다.",
            "필요 서류는 미리 발급받아 두면 마감일에 쫓기지 않습니다.",
            "주민등록등본처럼 최근 발급분을 요구하는 서류도 있습니다.",
            "마감 직전에는 접속이 몰리므로 첫날이나 마감 사흘 전에 넣는 편이 안전합니다.",
            "접수 후에는 보완 요청이 올 수 있으니 연락처를 확인해 두세요.",
        ],
        [
            "접수만 했다고 지급이 확정되는 것은 아닙니다.",
            "심사 과정에서 소득과 재산 확인이 다시 이뤄집니다.",
            "보완 요청을 기한 안에 넣지 않으면 접수가 취소될 수 있습니다.",
            "결과와 지급 시기는 신청처 안내로 확인하게 됩니다.",
            "지급 계좌는 본인 명의여야 하는 경우가 대부분입니다.",
        ],
        [
            "지원금을 받은 뒤에도 확인할 것이 남습니다.",
            "다른 지원금과 중복이 되면 환수 대상이 되는 경우가 있습니다.",
            "세금 처리나 신고 의무가 붙는 제도도 있으니 안내문을 끝까지 읽어 보세요.",
            "주소나 세대 구성이 바뀌면 신고해야 하는 경우가 있습니다.",
            "부정 수급으로 판단되면 돌려내야 하는 금액이 커질 수 있습니다.",
        ],
    ]

    blocks = [f"## {heads[0]}"]
    blocks.extend(sections[0])
    blocks.append("※ 여기에 공고명과 발표 기관, 확인 날짜를 적으세요.")
    blocks.append("")
    blocks.append("## " + heads[1])
    blocks.append("> 신청 전 공고문에서 '대상', '제외', '기간' 세 가지를 먼저 봅니다.")
    blocks.extend(sections[1])
    blocks.append("※ 여기에 올해 소득 기준과 지원 금액을 공고문 그대로 옮기세요.")
    blocks.append("")
    blocks.append("## " + heads[2])
    blocks.extend(sections[2])
    blocks.append("※ 여기에 접수 기간, 접수 주소, 문의처를 적으세요.")
    blocks.append("")
    blocks.append("## " + heads[3])
    blocks.extend(sections[3])
    blocks.extend(sections[4])
    blocks.append("※ 여기에 지급 시기와 지급 방식(현금·바우처·감면)을 적으세요.")
    blocks.append("")
    blocks.append("이 글은 공개된 공고와 제도를 기준으로 정리한 내용입니다.")
    blocks.append("세부 조건과 금액은 반드시 신청처 공고문에서 다시 확인하세요.")
    body = "\n".join(blocks)

    tags = []
    pool = [topic] + list(kws) + ["정부지원금", "지원금", "지원금신청", "신청방법", "2026년", "생활비지원",
                                "복지혜택", "신청조건", "지원금조회", "가계지원"]
    for k in pool:
        t = re.sub(r"\s+", "", str(k))
        if t and t not in tags:
            tags.append(t)
        if len(tags) >= 10:
            break

    note = ("API 키가 없어 템플릿 뼈대로 만들었습니다. 문장은 실제로 쓸 수 있지만 "
            "수치·기관명은 비어 있습니다. 설정에서 키를 연결하거나 [프롬프트 복사]로 AI에 넣으면 "
            "주제에 맞는 원고가 나옵니다.")
    return {"title": title, "body": body, "tags": tags[:10], "summary": note, "_note": note}


def fallback_revise(p):
    return {"body": p.get("body") or "", "tags": [], "changes": "키가 없어 원고를 그대로 돌려드렸습니다."}


# ============================================================ AI 호출

GEMINI_MODELS = ["gemini-2.5-flash", "gemini-2.0-flash", "gemini-1.5-flash"]
OPENAI_MODELS = ["gpt-4o-mini", "gpt-4.1-mini", "gpt-3.5-turbo"]


def _extract_json(text):
    if not text:
        return None
    t = text.strip()
    t = re.sub(r"^```(?:json)?\s*", "", t)
    t = re.sub(r"\s*```$", "", t).strip()
    try:
        return json.loads(t)
    except Exception:
        pass
    i, j = t.find("{"), t.rfind("}")
    if i != -1 and j > i:
        try:
            return json.loads(t[i:j + 1])
        except Exception:
            pass
    return None


def _friendly_api_error(provider, err):
    text = (err.body or "")[:1000]
    msg = text
    try:
        data = json.loads(text)
        msg = (data.get("error") or {}).get("message") or text
    except Exception:
        pass
    if err.code in (400, 401, 403):
        if "api key" in msg.lower() or "API_KEY" in msg or err.code == 401:
            return "API 키가 올바르지 않습니다. 설정에서 키를 다시 확인해 주세요."
        return "%s가 요청을 거부했습니다: %s" % (provider, msg[:200])
    if err.code == 404:
        return "모델 이름을 찾지 못했습니다. 설정에서 모델명을 바꿔 보세요. (%s)" % msg[:160]
    if err.code == 429:
        return "무료 사용 한도에 걸렸습니다. 잠시 뒤 다시 시도하거나 다른 키를 쓰세요."
    if err.code >= 500:
        return "%s 서버가 잠시 응답하지 않습니다. 다시 시도해 주세요." % provider
    return "%s 오류 (HTTP %s): %s" % (provider, err.code, msg[:200])


def call_gemini(api_key, model, system, user):
    candidates = [model] + [m for m in GEMINI_MODELS if m != model]
    last = None
    for m in candidates[:3]:
        url = ("https://generativelanguage.googleapis.com/v1beta/models/%s:generateContent?key=%s"
               % (m, urllib.parse.quote(api_key)))
        gen = {"temperature": 0.85, "topP": 0.95, "maxOutputTokens": 8192,
               "responseMimeType": "application/json"}
        if m.startswith("gemini-2.5") or m.startswith("gemini-3"):
            # 2.5 계열은 생각(thinking) 토큰을 꺼야 빠르고 길이도 충분합니다
            gen["thinkingConfig"] = {"thinkingBudget": 0}
        payload = {
            "systemInstruction": {"parts": [{"text": system}]},
            "contents": [{"role": "user", "parts": [{"text": user}]}],
            "generationConfig": gen,
        }
        try:
            try:
                data = http_post_json(url, payload, timeout=150)
            except ApiError as e:
                if e.code == 400 and "thinkingConfig" in (e.body or "") and "thinkingConfig" in gen:
                    gen.pop("thinkingConfig", None)
                    data = http_post_json(url, payload, timeout=150)
                else:
                    raise
        except ApiError as e:
            last = e
            if e.code == 404:
                continue
            raise
        except Exception as e:  # noqa: BLE001
            raise RuntimeError("구글 서버에 연결하지 못했습니다. (%s)" % type(e).__name__)
        text = ""
        for cand in (data.get("candidates") or []):
            for part in ((cand.get("content") or {}).get("parts") or []):
                text += part.get("text") or ""
        if not text.strip():
            fb = (data.get("promptFeedback") or {}).get("blockReason")
            if fb:
                raise RuntimeError("요청이 안전 필터에 걸렸습니다. 표현을 조금 바꿔 보세요.")
            raise RuntimeError("응답이 비어 있습니다. 다시 시도해 주세요.")
        return text, m
    if last:
        raise last
    raise RuntimeError("구글 모델 호출에 실패했습니다.")


def call_openai(api_key, model, system, user):
    candidates = [model] + [m for m in OPENAI_MODELS if m != model]
    last = None
    for m in candidates[:3]:
        payload = {
            "model": m,
            "messages": [{"role": "system", "content": system},
                         {"role": "user", "content": user}],
            "temperature": 0.85,
            "response_format": {"type": "json_object"},
        }
        try:
            data = http_post_json("https://api.openai.com/v1/chat/completions", payload,
                                  headers={"Authorization": "Bearer " + api_key}, timeout=150)
        except ApiError as e:
            last = e
            if e.code == 404:
                continue
            if e.code == 400 and "response_format" in (e.body or ""):
                payload.pop("response_format", None)
                data = http_post_json("https://api.openai.com/v1/chat/completions", payload,
                                      headers={"Authorization": "Bearer " + api_key}, timeout=150)
            else:
                raise
        except Exception as e:  # noqa: BLE001
            raise RuntimeError("OpenAI 서버에 연결하지 못했습니다. (%s)" % type(e).__name__)
        try:
            text = data["choices"][0]["message"]["content"]
        except Exception:
            raise RuntimeError("응답 형식이 예상과 다릅니다. 다시 시도해 주세요.")
        return text, m
    if last:
        raise last
    raise RuntimeError("OpenAI 모델 호출에 실패했습니다.")


def load_config():
    if not os.path.exists(CONFIG_PATH):
        return {}
    try:
        with open(CONFIG_PATH, "r", encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def save_config(data):
    tmp = CONFIG_PATH + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
    os.replace(tmp, CONFIG_PATH)


def config_public():
    cfg = load_config()
    key = cfg.get("apiKey") or ""
    provider = cfg.get("provider") or "gemini"
    return {
        "hasKey": bool(key),
        "provider": provider,
        "model": cfg.get("model") or "",
        "keyTail": ("…" + key[-4:]) if len(key) > 8 else "",
        "file": "config.json",
    }


def ai_payload(payload):
    action = payload.get("action") or "outline"
    provider = (payload.get("provider") or "gemini").lower()
    cfg = load_config()
    api_key = (payload.get("apiKey") or "").strip() or (cfg.get("apiKey") or "").strip()
    use_ai = bool(api_key) and provider in ("gemini", "openai") and action != "ping_offline"
    model = (payload.get("model") or "").strip() or cfg.get("model") or (
        "gemini-2.5-flash" if provider == "gemini" else "gpt-4o-mini")

    if action in ("outline", "titles", "post", "revise"):
        prompt = build_prompt(action, payload)
    elif action == "ping":
        prompt = '연결 확인입니다. {"ok":true} 만 출력하세요.'
    else:
        raise ValueError("알 수 없는 요청입니다: %s" % action)

    if not use_ai:
        fb = {"outline": fallback_outline, "titles": fallback_titles,
              "post": fallback_post, "revise": fallback_revise}.get(action)
        data = fb(payload) if fb else {"ok": True}
        return {"ok": True, "mode": "template", "provider": provider,
                "data": data, "prompt": {"system": SYSTEM_PROMPT, "user": prompt},
                "notice": "API 키가 없어 템플릿 모드로 만들었습니다."}

    try:
        if provider == "gemini":
            text, used = call_gemini(api_key, model, SYSTEM_PROMPT, prompt)
        else:
            text, used = call_openai(api_key, model, SYSTEM_PROMPT, prompt)
    except ApiError as e:
        return {"ok": False, "mode": "error", "provider": provider,
                "error": _friendly_api_error(provider, e),
                "prompt": {"system": SYSTEM_PROMPT, "user": prompt}}
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "mode": "error", "provider": provider, "error": str(e),
                "prompt": {"system": SYSTEM_PROMPT, "user": prompt}}

    if action == "ping":
        return {"ok": True, "mode": "ai", "provider": provider, "model": used,
                "data": {"ok": True}, "notice": "%s 연결 OK (%s)" % (provider, used)}

    data = _extract_json(text)
    if data is None:
        return {"ok": False, "mode": "error", "provider": provider, "model": used,
                "error": "AI 응답을 JSON으로 읽지 못했습니다. 다시 시도해 주세요.",
                "raw": text[:1500], "prompt": {"system": SYSTEM_PROMPT, "user": prompt}}

    return {"ok": True, "mode": "ai", "provider": provider, "model": used,
            "data": data, "prompt": {"system": SYSTEM_PROMPT, "user": prompt}}


# ============================================================ AI 이미지 생성

GEMINI_IMAGE_MODELS = [
    "imagen-4.0-generate-001",
    "imagen-3.0-generate-002",
    "imagen-4.0-fast-generate-001",
]
GEMINI_IMAGE_CHAT_MODELS = [
    "gemini-2.5-flash-image",
    "gemini-2.5-flash-image-preview",
    "gemini-2.0-flash-exp-image-generation",
]
OPENAI_IMAGE_MODELS = ["gpt-image-1", "dall-e-3"]


def _data_url(mime, b64):
    if not b64:
        return None
    b64 = "".join(str(b64).split())
    if len(b64) < 40:
        return None
    return "data:%s;base64,%s" % (mime or "image/png", b64)


def _url_to_data_url(url, timeout=45):
    """OpenAI가 URL로만 돌려줄 때: 서버에서 받아 data URL로 바꿉니다.
    (브라우저에서 URL 이미지를 canvas에 그리면 캔버스가 오염되어 저장이 막힙니다)"""
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "image/*"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        raw = r.read()
        ctype = r.headers.get("Content-Type") or "image/png"
    if not raw or len(raw) > MAX_IMAGE_BYTES:
        raise RuntimeError("이미지 파일이 너무 크거나 비어 있습니다.")
    mime = "image/png"
    if "jpeg" in ctype or "jpg" in ctype:
        mime = "image/jpeg"
    elif "webp" in ctype:
        mime = "image/webp"
    return "data:%s;base64,%s" % (mime, base64.b64encode(raw).decode("ascii"))


def _gemini_imagen(api_key, model, prompt, aspect):
    url = ("https://generativelanguage.googleapis.com/v1beta/models/%s:predict?key=%s"
           % (model, urllib.parse.quote(api_key)))
    payload = {
        "instances": [{"prompt": prompt}],
        "parameters": {"sampleCount": 1, "aspectRatio": aspect},
    }
    try:
        data = http_post_json(url, payload, timeout=120)
    except ApiError as e:
        if e.code == 400 and "aspectRatio" in (e.body or ""):
            payload["parameters"].pop("aspectRatio", None)
            data = http_post_json(url, payload, timeout=120)
        else:
            raise
    mime = None
    for pred in (data.get("predictions") or []):
        if not isinstance(pred, dict):
            continue
        b64 = pred.get("bytesBase64Encoded") or pred.get("bytes_base64_encoded")
        if b64:
            d = _data_url(pred.get("mimeType") or "image/png", b64)
            if d:
                return d, model
    if data.get("predictions"):
        raise RuntimeError("Imagen 응답에 이미지 데이터가 없습니다.")
    raise RuntimeError("Imagen이 이미지를 돌려주지 않았습니다.")


def _gemini_chat_image(api_key, model, prompt):
    url = ("https://generativelanguage.googleapis.com/v1beta/models/%s:generateContent?key=%s"
           % (model, urllib.parse.quote(api_key)))
    payload = {
        "contents": [{"role": "user", "parts": [{"text": prompt}]}],
        "generationConfig": {"responseModalities": ["IMAGE", "TEXT"]},
    }
    data = None
    last = None
    for modalities in (["IMAGE", "TEXT"], ["IMAGE"], ["TEXT", "IMAGE"]):
        payload["generationConfig"]["responseModalities"] = modalities
        try:
            data = http_post_json(url, payload, timeout=120)
            break
        except ApiError as e:
            last = e
            if e.code == 400 and ("responseModalities" in (e.body or "")
                                  or "response_modalities" in (e.body or "")):
                continue
            raise
    if data is None:
        raise last or RuntimeError("이미지 모델 호출에 실패했습니다.")

    for cand in (data.get("candidates") or []):
        parts = ((cand.get("content") or {}).get("parts") or [])
        for part in parts:
            if not isinstance(part, dict):
                continue
            inline = part.get("inlineData") or part.get("inline_data")
            if inline and inline.get("data"):
                d = _data_url(inline.get("mimeType") or inline.get("mime_type") or "image/png",
                              inline.get("data"))
                if d:
                    return d, model
    block = (data.get("promptFeedback") or {}).get("blockReason")
    if block:
        raise RuntimeError("요청이 안전 필터에 걸렸습니다. 표현을 조금 바꿔 보세요.")
    raise RuntimeError("이 모델이 이미지를 돌려주지 않았습니다(텍스트만 생성). 다른 설명으로 다시 시도해 보세요.")


def _openai_image(api_key, model, prompt, kind):
    if model.startswith("dall-e"):
        size = "1792x1024" if kind == "card" else "1024x1024"
    else:
        size = "1536x1024" if kind == "card" else "1024x1024"
    payload = {"model": model, "prompt": prompt, "n": 1, "size": size}
    if not model.startswith("gpt-image"):
        payload["response_format"] = "b64_json"
    try:
        data = http_post_json("https://api.openai.com/v1/images/generations", payload,
                              headers={"Authorization": "Bearer " + api_key}, timeout=120)
    except ApiError as e:
        body = e.body or ""
        if e.code == 400 and "size" in body and kind == "card":
            payload["size"] = "1024x1024"
            data = http_post_json("https://api.openai.com/v1/images/generations", payload,
                                  headers={"Authorization": "Bearer " + api_key}, timeout=120)
        elif e.code == 400 and "response_format" in body:
            payload.pop("response_format", None)
            data = http_post_json("https://api.openai.com/v1/images/generations", payload,
                                  headers={"Authorization": "Bearer " + api_key}, timeout=120)
        else:
            raise
    for item in (data.get("data") or []):
        if not isinstance(item, dict):
            continue
        d = _data_url("image/png", item.get("b64_json"))
        if d:
            return d, model
        if item.get("url"):
            return _url_to_data_url(item["url"]), model
    raise RuntimeError("OpenAI가 이미지를 돌려주지 않았습니다.")


def _api_key_error(e):
    if not isinstance(e, ApiError):
        return False
    body = (e.body or "").lower()
    return ("api key not valid" in body or "api_key_invalid" in body
            or "incorrect api key" in body or e.code == 401)


def _friendly_image_error(provider, e):
    if isinstance(e, ApiError):
        text = (e.body or "")[:800]
        msg = text
        try:
            data = json.loads(text)
            err = data.get("error")
            if isinstance(err, dict):
                msg = err.get("message") or text
            elif isinstance(err, str):
                msg = err
        except Exception:
            pass
        low = msg.lower()
        if "api key not valid" in low or "api_key_invalid" in low or "incorrect api key" in low:
            return "API 키가 올바르지 않습니다. ⚙ 설정에서 키를 다시 확인해 주세요."
        if e.code in (401, 403) and ("api key" in low or "api_key" in low or "invalid" in low):
            return "API 키가 올바르지 않습니다. ⚙ 설정에서 키를 다시 확인해 주세요."
        if e.code == 403 and ("billing" in low or "paid" in low or "plan" in low or "quota" in low):
            return ("이 키로는 이미지 생성이 열려 있지 않습니다(결제·플랜 제한). "
                    "Google AI Studio에서 이미지 모델 사용 가능 여부를 확인하거나, "
                    "아래 [🖼️ 내 사진 불러오기]로 사진을 넣어 주세요.")
        if e.code == 429:
            return ("이미지 생성 무료 한도에 걸렸습니다. 1~2분 뒤 다시 시도하거나, "
                    "다른 키를 쓰거나, [🖼️ 내 사진 불러오기]로 사진을 넣어 주세요.")
        if e.code == 404:
            return "이 키에서 쓸 수 있는 이미지 모델을 찾지 못했습니다. (모델명을 바꿔 보세요)"
        if e.code == 400 and ("safety" in low or "policy" in low or "blocked" in low):
            return "설명이 안전 정책에 걸렸습니다. 사람·브랜드 이름을 빼고 다시 시도해 보세요."
        if e.code >= 500:
            return "%s 서버가 잠시 응답하지 않습니다. 다시 시도해 주세요." % provider
        return "%s 이미지 오류 (HTTP %s): %s" % (provider, e.code, msg[:220])
    return str(e) or "이미지를 만들지 못했습니다."


def image_payload(payload):
    prompt = (payload.get("prompt") or "").strip()
    if not prompt:
        raise ValueError("어떤 사진을 만들지 한 줄로 적어 주세요.")
    if len(prompt) > 2000:
        prompt = prompt[:2000]
    kind = "card" if (payload.get("kind") or "") == "card" else "thumb"
    aspect = "16:9" if kind == "card" else "1:1"
    provider = (payload.get("provider") or "gemini").lower()

    cfg = load_config()
    api_key = (payload.get("apiKey") or "").strip() or (cfg.get("apiKey") or "").strip()
    if not api_key:
        return {"ok": False, "mode": "no_key",
                "error": ("AI 이미지를 만들려면 ⚙ 설정에서 Gemini 또는 OpenAI API 키를 먼저 넣어 주세요. "
                          "키가 없어도 [🖼️ 내 사진 불러오기]로 사진·AI 이미지를 그대로 배경에 넣고 저장할 수 있습니다.")}
    if provider not in ("gemini", "openai"):
        provider = "gemini" if api_key.startswith("AIza") else "openai"

    model = (payload.get("model") or "").strip()
    errors = []
    t0 = time.time()

    if provider == "gemini":
        imagen = ([model] if model and "imagen" in model.lower() else []) \
            + [m for m in GEMINI_IMAGE_MODELS if m != model]
        chat = ([model] if model and "image" in model.lower() and "imagen" not in model.lower() else []) \
            + [m for m in GEMINI_IMAGE_CHAT_MODELS if m != model]
        for m in imagen:
            try:
                data_url, used = _gemini_imagen(api_key, m, prompt, aspect)
                return {"ok": True, "mode": "ai", "provider": "gemini", "model": used,
                        "kind": kind, "dataUrl": data_url,
                        "elapsedMs": int((time.time() - t0) * 1000)}
            except ApiError as e:
                if _api_key_error(e):
                    return {"ok": False, "mode": "error", "provider": provider,
                            "error": _friendly_image_error(provider, e)}
                errors.append((e, m))
                if e.code in (400, 401, 403, 404):
                    continue
                raise
            except Exception as e:  # noqa: BLE001
                errors.append((e, m))
                continue
        for m in chat:
            try:
                data_url, used = _gemini_chat_image(api_key, m, prompt)
                return {"ok": True, "mode": "ai", "provider": "gemini", "model": used,
                        "kind": kind, "dataUrl": data_url,
                        "elapsedMs": int((time.time() - t0) * 1000)}
            except ApiError as e:
                if _api_key_error(e):
                    return {"ok": False, "mode": "error", "provider": provider,
                            "error": _friendly_image_error(provider, e)}
                errors.append((e, m))
                if e.code in (400, 401, 403, 404):
                    continue
                raise
            except Exception as e:  # noqa: BLE001
                errors.append((e, m))
                continue
    else:
        models = ([model] if model else []) + [m for m in OPENAI_IMAGE_MODELS if m != model]
        for m in models:
            try:
                data_url, used = _openai_image(api_key, m, prompt, kind)
                return {"ok": True, "mode": "ai", "provider": "openai", "model": used,
                        "kind": kind, "dataUrl": data_url,
                        "elapsedMs": int((time.time() - t0) * 1000)}
            except ApiError as e:
                if _api_key_error(e):
                    return {"ok": False, "mode": "error", "provider": provider,
                            "error": _friendly_image_error(provider, e)}
                errors.append((e, m))
                if e.code in (400, 403, 404):
                    continue
                raise
            except Exception as e:  # noqa: BLE001
                errors.append((e, m))
                continue

    if not errors:
        return {"ok": False, "mode": "error", "provider": provider,
                "error": "이미지를 만들지 못했습니다. 다시 시도해 주세요."}

    api_errs = [x for x in errors if isinstance(x[0], ApiError)]
    pick = api_errs[-1][0] if api_errs else errors[-1][0]
    # 403/429가 섞여 있으면 그쪽이 더 원인에 가깝습니다
    for pri in (403, 429, 401, 400, 404):
        for e, _m in errors:
            if isinstance(e, ApiError) and e.code == pri:
                pick = e
                break
        else:
            continue
        break
    return {"ok": False, "mode": "error", "provider": provider,
            "error": _friendly_image_error(provider, pick),
            "tried": [m for _e, m in errors]}


# ============================================================ 이미지 파일 저장

SAFE_NAME_RE = re.compile(r"[^0-9A-Za-z가-힣ㄱ-ㅎㅏ-ㅣ._()\[\] -]+")
DATA_URL_RE = re.compile(r"^data:image/(png|jpe?g|webp|gif);base64,", re.I)
DATE_DIR_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
DATE_DIR_SUB_RE = re.compile(r"^\d{4}-\d{2}-\d{2}_[0-9A-Za-z가-힣_-]{1,24}$")


def _safe_dir_name(folder):
    today = datetime.now(KST).strftime("%Y-%m-%d")
    folder = (folder or "").strip()
    if DATE_DIR_RE.match(folder) or DATE_DIR_SUB_RE.match(folder):
        return folder
    return today


def _safe_file_name(name, index):
    base = os.path.basename(str(name or "").replace("\\", "/").strip())
    base = SAFE_NAME_RE.sub("_", base).strip(" .")
    if not base:
        base = "image_%02d.png" % (index + 1)
    stem, ext = os.path.splitext(base)
    if ext.lower() not in (".png", ".jpg", ".jpeg", ".webp"):
        stem = (stem + ext).strip(" .")
        ext = ".png"
    stem = (stem or ("image_%02d" % (index + 1)))[:60]
    return stem + ext


def save_images_payload(payload):
    images = payload.get("images")
    if not isinstance(images, list) or not images:
        raise ValueError("저장할 이미지가 없습니다. 먼저 카드를 그려 주세요.")
    if len(images) > 40:
        raise ValueError("한 번에 40장까지만 저장할 수 있습니다.")

    day = _safe_dir_name(payload.get("folder"))
    root = os.path.join(BASE_DIR, SAVED_DIR_NAME)
    root_real = os.path.realpath(root)
    target = os.path.join(root, day)
    target_real = os.path.realpath(target)
    if target_real != root_real and not target_real.startswith(root_real + os.sep):
        raise ValueError("저장 경로가 올바르지 않습니다.")
    os.makedirs(target_real, exist_ok=True)

    saved = []
    used = set()
    for idx, item in enumerate(images):
        if not isinstance(item, dict):
            continue
        data_url = str(item.get("dataUrl") or "").strip()
        m = DATA_URL_RE.match(data_url)
        if not m:
            continue
        try:
            blob = base64.b64decode(data_url[m.end():], validate=False)
        except Exception:  # noqa: BLE001
            continue
        if not blob or len(blob) > MAX_IMAGE_BYTES:
            continue
        name = _safe_file_name(item.get("name"), idx)
        stem, ext = os.path.splitext(name)
        final = name
        n = 2
        while final.lower() in used:
            final = "%s_%d%s" % (stem, n, ext)
            n += 1
            if n > 200:
                break
        full = os.path.join(target_real, final)
        if not os.path.realpath(full).startswith(target_real + os.sep):
            continue
        tmp = full + ".tmp"
        with open(tmp, "wb") as f:
            f.write(blob)
        os.replace(tmp, full)
        used.add(final.lower())
        saved.append({"name": final, "bytes": len(blob), "path": "%s/%s/%s" % (SAVED_DIR_NAME, day, final)})

    if not saved:
        raise ValueError("이미지 데이터를 읽지 못했습니다. 카드를 다시 그린 뒤 저장해 주세요.")

    return {"ok": True, "dir": "%s/%s" % (SAVED_DIR_NAME, day),
            "absDir": target_real, "date": day, "count": len(saved), "files": saved}


def open_saved_folder_payload(payload):
    day = _safe_dir_name(payload.get("dir") or payload.get("folder"))
    root = os.path.join(BASE_DIR, SAVED_DIR_NAME)
    root_real = os.path.realpath(root)
    target = os.path.realpath(os.path.join(root, day))
    if target != root_real and not target.startswith(root_real + os.sep):
        raise ValueError("저장 경로가 올바르지 않습니다.")
    os.makedirs(target, exist_ok=True)
    try:
        if os.name == "nt":
            os.startfile(target)  # type: ignore[attr-defined]  # noqa: S606
        elif sys.platform == "darwin":
            subprocess.Popen(["open", target])
        else:
            subprocess.Popen(["xdg-open", target])
    except Exception:  # noqa: BLE001
        return {"ok": False, "dir": "%s/%s" % (SAVED_DIR_NAME, day), "absDir": target,
                "error": "폴더를 자동으로 열지 못했습니다. 이 경로를 직접 열어 주세요: %s" % target}
    return {"ok": True, "dir": "%s/%s" % (SAVED_DIR_NAME, day), "absDir": target}


# ============================================================ 서버

STATIC_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
    ".txt": "text/plain; charset=utf-8",
}


class Handler(BaseHTTPRequestHandler):
    server_version = "BlogStudio/" + APP_VERSION

    def log_message(self, fmt, *args):
        if os.environ.get("BS_DEBUG"):
            sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))

    # ---------------------------------------------------- helpers
    def _send(self, code, body, ctype="application/json; charset=utf-8"):
        if isinstance(body, str):
            body = body.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        try:
            self.wfile.write(body)
        except Exception:
            pass

    def _json(self, obj, code=200):
        self._send(code, json.dumps(obj, ensure_ascii=False))

    def _err(self, msg, code=400):
        self._json({"ok": False, "error": msg}, code)

    # ---------------------------------------------------- GET
    def do_GET(self):  # noqa: N802
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        qs = urllib.parse.parse_qs(parsed.query)

        if path in ("/", "/index.html"):
            return self._static("index.html")
        if path == "/favicon.ico":
            self.send_response(204)
            self.end_headers()
            return
        if path.startswith("/api/"):
            if path == "/api/health":
                self._json({"ok": True, "version": APP_VERSION,
                            "time": datetime.now(KST).isoformat(timespec="seconds")})
                return
            if path == "/api/config":
                self._json({"ok": True, "config": config_public()})
                return
            if path == "/api/keywords":
                q = (qs.get("q") or [""])[0]
                try:
                    self._json(keywords_payload(q))
                except ValueError as e:
                    self._err(str(e))
                except ApiError as e:
                    self._err("네이버 응답이 없습니다 (HTTP %s). 잠시 뒤 다시 시도해 주세요." % e.code, 502)
                except Exception as e:  # noqa: BLE001
                    self._err("키워드를 가져오지 못했어요 (%s)." % type(e).__name__, 502)
                return
            self._err("없는 주소입니다.", 404)
            return

        if path.startswith("/static/"):
            return self._static(path[len("/static/"):])
        self._err("없는 주소입니다.", 404)

    def _static(self, rel):
        safe = os.path.normpath(rel).replace("\\", "/")
        if safe.startswith("..") or os.path.isabs(safe):
            return self._err("잘못된 경로입니다.", 403)
        full = os.path.join(BASE_DIR, safe)
        if not os.path.isfile(full):
            return self._err("파일을 찾지 못했습니다: %s" % safe, 404)
        ext = os.path.splitext(full)[1].lower()
        ctype = STATIC_TYPES.get(ext, "application/octet-stream")
        with open(full, "rb") as f:
            data = f.read()
        self._send(200, data, ctype)

    # ---------------------------------------------------- POST
    def do_POST(self):  # noqa: N802
        parsed = urllib.parse.urlparse(self.path)
        length = int(self.headers.get("Content-Length") or 0)
        limit = MAX_BODY_IMAGES if parsed.path == "/api/save_images" else MAX_BODY
        if length > limit:
            return self._err("요청이 너무 큽니다. 이미지를 줄여서 다시 시도해 주세요.", 413)
        raw = self.rfile.read(length) if length else b"{}"
        try:
            payload = json.loads(raw.decode("utf-8") or "{}")
            if not isinstance(payload, dict):
                raise ValueError
        except Exception:
            return self._err("요청 형식이 올바르지 않습니다.")

        if parsed.path == "/api/ai":
            try:
                self._json(ai_payload(payload))
            except ValueError as e:
                self._err(str(e))
            except Exception as e:  # noqa: BLE001
                self._err("생성 중 문제가 생겼습니다 (%s)." % type(e).__name__, 500)
            return

        if parsed.path == "/api/image":
            try:
                self._json(image_payload(payload))
            except ValueError as e:
                self._err(str(e))
            except Exception as e:  # noqa: BLE001
                self._err("이미지를 만들지 못했습니다 (%s)." % type(e).__name__, 500)
            return

        if parsed.path == "/api/save_images":
            try:
                self._json(save_images_payload(payload))
            except ValueError as e:
                self._err(str(e))
            except Exception as e:  # noqa: BLE001
                self._err("이미지를 저장하지 못했습니다 (%s)." % type(e).__name__, 500)
            return

        if parsed.path == "/api/reveal_images":
            try:
                self._json(open_saved_folder_payload(payload))
            except ValueError as e:
                self._err(str(e))
            except Exception as e:  # noqa: BLE001
                self._err("폴더를 열지 못했습니다 (%s)." % type(e).__name__, 500)
            return

        if parsed.path == "/api/benchmark":
            try:
                self._json(benchmark_payload(payload))
            except ValueError as e:
                self._err(str(e))
            except ApiError as e:
                self._err("네이버 응답이 없습니다 (HTTP %s)." % e.code, 502)
            except Exception as e:  # noqa: BLE001
                self._err("분석하지 못했어요 (%s)." % type(e).__name__, 502)
            return

        if parsed.path == "/api/update":
            try:
                res = run_update(force=bool(payload.get("force")))
                self._json(res)
                if res.get("serverRestart"):
                    threading.Timer(
                        0.6,
                        lambda: os.execv(
                            sys.executable,
                            [sys.executable, os.path.abspath(__file__), "--no-update", "--no-browser"],
                        ),
                    ).start()
            except Exception as e:  # noqa: BLE001
                self._err("업데이트 확인 중 문제가 생겼습니다 (%s)." % type(e).__name__, 502)
            return

        if parsed.path == "/api/config":
            cfg = load_config()
            if payload.get("clear"):
                cfg.pop("apiKey", None)
            if "provider" in payload:
                cfg["provider"] = payload["provider"]
            if "model" in payload:
                cfg["model"] = payload["model"]
            if payload.get("apiKey"):
                cfg["apiKey"] = str(payload["apiKey"]).strip()
            if payload.get("saveToFile"):
                save_config(cfg)
                self._json({"ok": True, "saved": "config.json", "config": config_public()})
            else:
                self._json({"ok": True, "saved": "browser", "config": config_public()})
            return

        self._err("없는 주소입니다.", 404)


def pick_port(start):
    import socket
    for p in range(start, start + 12):
        s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        try:
            s.bind(("127.0.0.1", p))
            s.close()
            return p
        except OSError:
            continue
        finally:
            try:
                s.close()
            except Exception:
                pass
    return None


def run_update(force=False):
    ts = int(time.time())
    req = urllib.request.Request(
        "%s/version.json?t=%d" % (REPO_RAW_BASE, ts),
        headers={"User-Agent": UA, "Cache-Control": "no-cache"},
    )
    with urllib.request.urlopen(req, timeout=4) as resp:
        meta = json.loads(resp.read().decode("utf-8"))
    remote_ver = str(meta.get("version", "")).strip() or APP_VERSION
    if not force and remote_ver == APP_VERSION:
        return {"ok": True, "updated": False, "version": remote_ver, "serverRestart": False}
    files = meta.get("files") or ["index.html", "styles.css", "app.js", "server.py"]
    server_changed = False
    for fn in files:
        if "/" in fn or "\\" in fn or ".." in fn or fn == "config.json":
            continue
        f_req = urllib.request.Request(
            "%s/%s?t=%d" % (REPO_RAW_BASE, urllib.parse.quote(fn), ts),
            headers={"User-Agent": UA, "Cache-Control": "no-cache"},
        )
        with urllib.request.urlopen(f_req, timeout=6) as f_resp:
            data = f_resp.read()
        if not data:
            continue
        dst = os.path.join(BASE_DIR, fn)
        tmp = dst + ".tmp"
        with open(tmp, "wb") as out:
            out.write(data)
        os.replace(tmp, dst)
        if fn == "server.py":
            server_changed = True
    return {"ok": True, "updated": True, "version": remote_ver, "serverRestart": server_changed}


def auto_update():
    if "--no-update" in sys.argv or os.environ.get("NO_UPDATE") == "1":
        return
    try:
        res = run_update(force=False)
        if res.get("updated"):
            print("[업데이트] v%s 적용 완료!" % res.get("version"))
            if res.get("serverRestart"):
                os.execv(sys.executable, [sys.executable, os.path.abspath(__file__), "--no-update"] + sys.argv[1:])
    except Exception:  # noqa: BLE001
        pass


def main():
    auto_update()
    port = pick_port(PORT)
    if port is None:
        print("[안내] %d번부터 12개 포트가 모두 사용 중입니다. PORT 환경변수로 바꿔 주세요." % PORT)
        raise SystemExit(1)
    url = "http://127.0.0.1:%d/" % port
    try:
        server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
        server.daemon_threads = True
    except OSError as e:
        print("[안내] 서버를 열지 못했습니다: %s" % e)
        raise SystemExit(1)

    cfg = config_public()
    print("=" * 58)
    print(" 네이버 블로그 AI 스튜디오  v%s" % APP_VERSION)
    print(" 주소: %s" % url)
    print(" AI: %s" % ("연결됨 (%s)" % (cfg["provider"]) if cfg["hasKey"] else "템플릿 모드 (설정에서 API 키 입력)"))
    print(" 네이버 로그인·자동 발행 없음 · 공개 페이지만 읽습니다")
    print(" 끄는 방법: 이 창에서 Ctrl+C 또는 창 닫기")
    print("=" * 58)

    if "--no-browser" not in sys.argv:
        threading.Timer(1.0, lambda: webbrowser.open(url)).start()

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n서버를 종료합니다.")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
