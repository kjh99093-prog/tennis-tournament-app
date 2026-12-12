#!/usr/bin/env python3
"""Collect dated public tennis tournament listings for AURA.

A source is only marked successful when at least one dated event is parsed.
If a source is unavailable or its page structure changes, its previous events
are retained so a failed scrape cannot erase known data.
"""
import json
import re
from datetime import date, datetime, timezone
from pathlib import Path
from urllib.parse import urljoin, urlparse, parse_qs

import requests
from bs4 import BeautifulSoup
try:
    from playwright.sync_api import sync_playwright
except ImportError:  # Local runs can still use the requests fallback.
    sync_playwright = None

OUTPUT_PATH = Path("public/data/tournaments.json")
HEADERS = {
    "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/124.0 Safari/537.36",
    "Accept-Language": "en-US,en;q=0.9",
}
TIMEOUT = 25
CANADA_URL = "https://www.tenniscanada.com/tournaments/"
TENNIS_BC_URL = "https://new.tennisbc.org/tournaments/tournament-calendar/"
TC_SOFTWARE_URL = "https://tc.tournamentsoftware.com/find"
UTR_URLS = ["https://app.utrsports.net/rankings/tennis-tournaments/usa", "https://app.utrsports.net/rankings/tennis-tournaments/canada"]
USTA_URLS = [
    # National tournament discovery/search (official, filterable national index).
    "https://playtennis.usta.com/Tournaments",
    # National USTA tournament listing, which is server-rendered for crawlers.
    "https://playtennis.usta.com/competitions/USTA/Tournaments/",
]
ITF_URLS = [
    # Current official ITF calendar routes. The older slugs silently redirected
    # to a stale/default calendar view and returned past events only.
    "https://www.itftennis.com/en/tournament-calendar/mens-world-tennis-tour-calendar/",
    "https://www.itftennis.com/en/tournament-calendar/womens-world-tennis-tour-calendar/",
    "https://www.itftennis.com/en/tournament-calendar/world-tennis-tour-juniors-calendar/",
]
MONTHS = {m.lower(): i for i, m in enumerate(
    ["", "January", "February", "March", "April", "May", "June",
     "July", "August", "September", "October", "November", "December"]) if m}
AGE_RE = re.compile(r"\b(U8|U9|U10|U12|U14|U16|U18|18\+|30\+|35\+|40\+|45\+|50\+|Rising Stars)\b", re.I)
PROVINCE_RE = re.compile(r"\b(BC|AB|SK|MB|ON|QC|NB|NS|PE|NL|YT|NT|NU)\b", re.I)
US_STATE_RE = re.compile(r"\b(AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|DC)\b", re.I)
DATE_PATTERNS = [
    re.compile(r"\b(20\d{2}-\d{2}-\d{2})\s*(?:to|[-–—])\s*(20\d{2}-\d{2}-\d{2})\b", re.I),
    re.compile(r"\b(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{1,2})(?:\s*[-–—]\s*(\d{1,2}))?,?\s+(20\d{2})\b", re.I),
    re.compile(r"\b(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{1,2}),?\s*[-–—]\s*(January|February|March|April|May|June|July|August|September|October|November|December)?\s*(\d{1,2}),?\s+(20\d{2})\b", re.I),
    # ITF calendar format: "28 Sep to 03 Oct 2026".
    re.compile(r"\b(\d{1,2})\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\s*(?:to|[-–—])\s*(\d{1,2})\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\s+(20\d{2})\b", re.I)
]

def is_event_detail_url(url):
    """Reject generic calendars, login pages, and registration-only links."""
    parsed = urlparse(url or "")
    host = parsed.netloc.lower()
    path = parsed.path.rstrip("/")
    if host.endswith("tennisbc.org"):
        return bool(re.match(r"^/events?/[^/]+$", path, re.I))
    if host.endswith("itftennis.com"):
        return bool(re.match(r"^/en/tournament/[^/]+/[^/]+/20\\d{2}/[^/]+$", path, re.I))
    if host.endswith("playtennis.usta.com"):
        return bool(re.match(r"^/(?:competitions/USTA/Tournaments/overview|USTA/Tournaments/events)/[0-9a-f-]{20,}$", path, re.I))
    if host.endswith("utrsports.net"):
        return bool(re.match(r"^/events/\\d+$", path, re.I))
    if host.endswith("tournamentsoftware.com"):
        if re.match(r"^/sport/tournament\\.aspx$", path, re.I):
            return bool(parse_qs(parsed.query).get("id"))
        if re.match(r"^/box-ladder/[0-9a-f-]{30,}$", path, re.I):
            return True
    return False

def clean(value):
    return re.sub(r"\s+", " ", value or "").strip()

def fetch_html(url):
    """Fetch rendered public pages where tournament cards are populated by JavaScript."""
    if sync_playwright and any(domain in url for domain in ("playtennis.usta.com", "itftennis.com", "utrsports.net", "tenniscanada.com")):
        try:
            with sync_playwright() as p:
                browser = p.chromium.launch(headless=True)
                page = browser.new_page(locale="en-US")
                page.goto(url, wait_until="domcontentloaded", timeout=45000)
                page.wait_for_timeout(2500)
                # Public calendars often lazy-load results as the page is scrolled.
                # Scroll repeatedly and activate only explicit "load/show more" controls.
                previous_height = 0
                stable_rounds = 0
                # Public tournament pages often paginate via infinite scroll.
                # Scroll in viewport-sized increments and keep going until the
                # page stops growing repeatedly, rather than stopping after 12
                # passes (which can silently omit most state/region listings).
                for _ in range(50):
                    try:
                        for label in (r"load more", r"show more", r"view more", r"next"):
                            try:
                                page.get_by_role("button", name=re.compile(label, re.I)).first.click(timeout=350)
                                page.wait_for_timeout(500)
                                break
                            except Exception:
                                continue
                        height = page.evaluate("document.body.scrollHeight")
                        page.evaluate("window.scrollBy(0, Math.max(window.innerHeight * 0.85, 600))")
                        page.wait_for_timeout(900)
                        new_height = page.evaluate("document.body.scrollHeight")
                    except Exception:
                        break
                    if new_height <= previous_height:
                        stable_rounds += 1
                    else:
                        stable_rounds = 0
                    previous_height = max(previous_height, new_height)
                    if stable_rounds >= 5:
                        break
                page.evaluate("window.scrollTo(0, 0)")
                page.wait_for_timeout(1000)
                html = page.content()
                browser.close()
                if len(html) > 1000:
                    return BeautifulSoup(html, "html.parser"), ""
        except Exception as exc:
            print(f"[WARN] Browser fetch failed for {url}: {exc}; trying plain HTML.")
    try:
        response = requests.get(url, headers=HEADERS, timeout=TIMEOUT)
        response.raise_for_status()
        return BeautifulSoup(response.text, "html.parser"), ""
    except requests.RequestException as exc:
        print(f"[ERROR] {url}: {exc}")
        return None, str(exc)

def extract_labeled_details(text):
    """Extract only explicitly labeled details; never infer fees or deadlines."""
    text = clean(text)
    details = {"entryFee": "", "entryDeadline": "", "venueName": "", "matchFormat": ""}

    fee = re.search(
        r"\b(?:entry\s+fee|tournament\s+fee|registration\s+fee|entry\s+cost)\s*[:\-]?\s*((?:CAD|USD|US\$|C\$|\$)\s?\d[\d,.]*(?:\s?(?:CAD|USD))?|\d[\d,.]*\s?(?:CAD|USD))",
        text, re.I,
    )
    if fee:
        details["entryFee"] = clean(fee.group(1))

    deadline = re.search(
        r"\b(?:entry\s+deadline|registration\s+deadline|entries\s+close|entry\s+closes|registration\s+closes)\s*[:\-]?\s*([^|;]{3,45})",
        text, re.I,
    )
    if deadline:
        start, _ = parse_dates(deadline.group(1))
        if start:
            details["entryDeadline"] = start

    venue = re.search(
        r"\b(?:venue|site|club|host\s+club)\s*[:\-]\s*([^|;]{3,100}?)(?=\s+(?:entry\s+fee|registration|deadline|draw|format)\b|$)",
        text, re.I,
    )
    if venue:
        details["venueName"] = clean(venue.group(1)).strip(" ,.-")

    match_format = re.search(
        r"\b(?:match\s+format|format|scoring\s+format)\s*[:\-]\s*([^|;]{3,100})",
        text, re.I,
    )
    if match_format:
        details["matchFormat"] = clean(match_format.group(1)).strip(" ,.-")

    return details


def parse_dates(text):
    text = clean(text)
    m = DATE_PATTERNS[0].search(text)
    if m:
        return m.group(1), m.group(2)
    m = DATE_PATTERNS[1].search(text)
    if m:
        month = MONTHS[m.group(1).lower()]
        year, start = int(m.group(4)), int(m.group(2))
        end = int(m.group(3) or start)
        try:
            return date(year, month, start).isoformat(), date(year, month, end).isoformat()
        except ValueError:
            return "", ""
    m = DATE_PATTERNS[2].search(text)
    if m:
        sm = MONTHS[m.group(1).lower()]
        em = MONTHS[(m.group(3) or m.group(1)).lower()]
        year, start, end = int(m.group(5)), int(m.group(2)), int(m.group(4))
        try:
            return date(year, sm, start).isoformat(), date(year, em, end).isoformat()
        except ValueError:
            return "", ""
    m = DATE_PATTERNS[3].search(text)
    if m:
        month_map = {name[:3].lower(): number for number, name in enumerate(
            ["", "January", "February", "March", "April", "May", "June",
             "July", "August", "September", "October", "November", "December"]) if name}
        start_month = month_map.get(m.group(2).lower()[:3])
        end_month = month_map.get(m.group(4).lower()[:3])
        try:
            return date(int(m.group(5)), start_month, int(m.group(1))).isoformat(), date(int(m.group(5)), end_month, int(m.group(3))).isoformat()
        except (ValueError, TypeError):
            return "", ""
    iso = re.findall(r"\b20\d{2}-\d{2}-\d{2}\b", text)
    return (iso[0], iso[-1]) if iso else ("", "")

def parse_event_card(card, source_id, source_name, country, base_url):
    title_node = card.find(["h1", "h2", "h3", "h4", "a"])
    if not title_node:
        return None
    title = clean(title_node.get_text(" ", strip=True))
    if len(title) < 4 or title.lower() in {"learn more", "read more", "register"}:
        return None
    whole_text = clean(card.get_text(" ", strip=True))
    # ITF calendars are international; this app currently displays events
    # hosted in Canada or the United States only.
    if source_id == "itf" and not (
        re.search(r"\bCanada\b|\bCAN\b|\bUnited States\b|\bUSA\b|\bU\.S\.A\.\b", whole_text, re.I)
        or PROVINCE_RE.search(whole_text) or US_STATE_RE.search(whole_text)
    ):
        return None
    start, end = parse_dates(whole_text)
    if not start or not end:
        return None
    link_node = card if card.name == "a" and card.get("href") else card.find("a", href=True)
    if not link_node:
        return None
    official_url = urljoin(base_url, link_node["href"])
    if not is_event_detail_url(official_url):
        return None
    ages = sorted(set(x.upper() if x.lower() != "rising stars" else "RISING STARS"
                      for x in AGE_RE.findall(title + " " + whole_text)))
    city, region = "", ""
    # The card starts with the tournament title, which may itself contain
    # commas or location-like words. Parse the location only after the title.
    remainder = whole_text[len(title):].strip() if whole_text.startswith(title) else whole_text
    location_match = re.search(r"([A-ZÀ-Ý][A-Za-zÀ-ÿ .'-]{1,50}),\s*([A-Z]{2})\b", remainder)
    if location_match:
        city, region = clean(location_match.group(1)), location_match.group(2).upper()
    else:
        location_match = re.search(r"([A-ZÀ-Ý][A-Za-zÀ-ÿ .'-]{1,50}),\s*([A-Z]{2})\b", whole_text)
        if location_match:
            city, region = clean(location_match.group(1)), location_match.group(2).upper()

    # Tournament calendar cards expose event formats as explicit labels.
    format_labels = []
    for label in ("Singles", "Doubles", "Mixed doubles"):
        if re.search(rf"\b{re.escape(label)}\b", whole_text, re.I):
            format_labels.append(label)
    match_format = ", ".join(format_labels)

    # Some Tennis Canada listings include the host club after the month marker
    # in the event title (e.g. "... - OCT - Carrefour Multisports").
    venue_name = ""
    venue_match = re.search(
        r"\s-\s(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|SEPT|OCT|NOV|DEC)\s-\s(.+)$",
        title, re.I,
    )
    if venue_match and re.search(r"\b(?:Multisports|Tennis|Club|Centre|Center|Sport|Sports|Racquet|Racquets)\b", venue_match.group(1), re.I):
        venue_name = clean(venue_match.group(1))
    if country == "Canada" and not region:
        p = PROVINCE_RE.search(whole_text)
        region = p.group(1).upper() if p else ""
    if country == "United States" and not region:
        p = US_STATE_RE.search(whole_text)
        region = p.group(1).upper() if p else ""
    if country == "Canada":
        province = region
        state = ""
    else:
        province = ""
        state = region
    tags = whole_text[:600]
    category = "junior" if any(x.startswith("U") or x == "RISING STARS" for x in ages) else "adult"
    return {
        "title": title, "officialUrl": official_url, "sourceId": source_id,
        "sourceName": source_name, "startDate": start, "endDate": end,
        "entryDeadline": "", "venueName": venue_name, "city": city,
        "province": province, "state": state, "country": country,
        "ageDivisions": ages, "tags": tags, "category": category,
        "matchFormat": match_format, "entryFee": ""
    }

def parse_usta_cards(soup, source_name, base_url):
    """Parse USTA tournament cards even when the page uses generic div markup."""
    found, seen = [], set()
    date_text_re = re.compile(
        r"(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2}\s*(?:[-–—]|to)\s*(?:(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+)?\d{1,2},?\s+20\d{2}",
        re.I,
    )
    for node in soup.find_all(string=date_text_re):
        parent = node.parent
        for _ in range(6):
            if parent is None:
                break
            text_value = clean(parent.get_text(" ", strip=True))
            start, end = parse_dates(text_value)
            if start and end and len(text_value) < 1800:
                heading = parent.find(["h1", "h2", "h3", "h4"])
                title_node = heading
                if not title_node:
                    for link in parent.find_all("a", href=True):
                        label = clean(link.get_text(" ", strip=True))
                        if len(label) >= 8 and not re.search(r"show events|learn more|register|view details", label, re.I):
                            title_node = link
                            break
                if title_node:
                    title = clean(title_node.get_text(" ", strip=True))
                    if len(title) >= 8 and not re.search(r"upcoming tournaments|past tournaments|show events", title, re.I):
                        loc = re.search(r"([^,]{2,80}),\s*\d{1,6}\s+[^,]+,\s*([A-Z]{2}),\s*\d{5}", text_value)
                        city, state = (clean(loc.group(1)), loc.group(2)) if loc else ("", "")
                        detail_link = title_node if title_node.name == "a" and title_node.get("href") else next((a for a in parent.find_all("a", href=True) if is_event_detail_url(urljoin(base_url, a["href"]))), None)
                        if not detail_link:
                            break
                        event_url = urljoin(base_url, detail_link["href"])
                        if not is_event_detail_url(event_url):
                            break
                        event = {
                            "title": title, "officialUrl": event_url,
                            "sourceId": "usta", "sourceName": source_name,
                            "startDate": start, "endDate": end, "entryDeadline": "",
                            "venueName": "", "city": city, "province": "", "state": state,
                            "country": "United States", "ageDivisions": [],
                            "tags": text_value[:600], "category": "junior" if re.search(r"junior|boys|girls|\bU(?:10|12|14|16|18)\b", title, re.I) else "adult",
                            "entryFee": "",
                        }
                        key = (title.lower(), start, event["officialUrl"])
                        if key not in seen:
                            seen.add(key)
                            found.append(event)
                        break
            parent = parent.parent
    return found


def parse_itf_rows(soup, source_name, base_url):
    """Parse the official ITF calendar table rows."""
    found = []
    for row in soup.select("tr"):
        cells = [clean(cell.get_text(" ", strip=True)) for cell in row.find_all(["th", "td"])]
        if len(cells) < 4:
            continue
        row_text = " | ".join(cells)
        start, end = parse_dates(row_text)
        if not start or not end:
            continue
        title = cells[0]
        if not title or title.lower() in {"name", "tournament", "tournament name"}:
            continue
        # Some ITF rows repeat the tournament name in the title cell.
        title = re.sub(r"^(J(?:30|60|100|200|300|500)\s+.+?)\s+\1$", r"\1", title, flags=re.I)
        title = clean(title)
        host = cells[2] if len(cells) > 2 else ""
        city = cells[3] if len(cells) > 3 else ""
        category_label = cells[4] if len(cells) > 4 else ""
        # ITF row cells sometimes include their column labels in the text.
        host_clean = re.sub(r"^Host Nation:\s*", "", host, flags=re.I).strip()
        city = re.sub(r"^City/Town:\s*", "", city, flags=re.I).strip()
        category_label = re.sub(r"^Category:\s*", "", category_label, flags=re.I).strip()
        host_clean = re.sub(r"\s*\([^)]*\)\s*$", "", host_clean).strip()
        # Never save table labels as location values; these rows need re-parsing.
        if re.match(r"^(Host Nation|Country|City/Town|Category):", host_clean, re.I):
            continue
        if re.match(r"^City/Town:", city, re.I):
            continue
        country_map = {
            "USA": "United States", "United States": "United States",
            "U.S.A.": "United States", "US": "United States",
            "CAN": "Canada", "Canada": "Canada",
        }
        # This app currently supports Canada and the United States. Do not
        # mislabel international ITF events as Canadian events in the UI.
        country = country_map.get(host_clean)
        if not country:
            continue
        link = next((a for a in row.find_all("a", href=True) if is_event_detail_url(urljoin(base_url, a["href"]))), None)
        if not link:
            continue
        event_url = urljoin(base_url, link["href"])
        found.append({
            "title": title, "officialUrl": event_url, "sourceId": "itf",
            "sourceName": source_name, "startDate": start, "endDate": end,
            "entryDeadline": "", "venueName": "", "city": city,
            "province": "", "state": "", "country": country,
            "ageDivisions": [], "tags": row_text[:600],
            "category": "junior" if "juniors" in base_url.lower() or re.search(r"\bJ(?:30|60|100|200|300|M)\b", category_label + " " + title, re.I) else "adult",
            "entryFee": "",
        })
    return found


def parse_utr_cards(soup, source_name, base_url, country):
    """Extract public UTR event cards without using an API."""
    found, seen = [], set()
    month_map = {name[:3].lower(): number for number, name in enumerate(
        ["", "January", "February", "March", "April", "May", "June",
         "July", "August", "September", "October", "November", "December"]) if name}
    date_re = re.compile(
        r"\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\s+(\d{1,2})(?:\s*[-–—]\s*(?:(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\s+)?(\d{1,2}))?(?:,?\s+(20\d{2}))?\b",
        re.I,
    )
    for link in soup.find_all("a", href=True):
        href = link.get("href", "")
        if not re.search(r"/events?/|/event/|/tournament", href, re.I):
            continue
        title = clean(link.get_text(" ", strip=True))
        if len(title) < 5 or title.lower() in {"view event", "learn more", "register"}:
            continue
        node, card_text = link, ""
        for _ in range(5):
            if node.parent is None:
                break
            node = node.parent
            candidate = clean(node.get_text(" ", strip=True))
            if len(candidate) < 1800 and date_re.search(candidate):
                card_text = candidate
                break
        match = date_re.search(card_text)
        if not match:
            continue
        try:
            sm = month_map[match.group(1).lower()[:3]]
            start_day = int(match.group(2))
            em = month_map[(match.group(3) or match.group(1)).lower()[:3]]
            end_day = int(match.group(4) or start_day)
            year = int(match.group(5) or datetime.now(timezone.utc).year)
            start = date(year, sm, start_day)
            end = date(year + (1 if em < sm else 0), em, end_day)
        except (ValueError, TypeError, KeyError):
            continue
        detected_country = country
        location = re.search(r"([A-Za-zÀ-ÿ .'-]+),\s*(Canada|United States|USA)\b", card_text, re.I)
        city = clean(location.group(1)) if location else ""
        if location and location.group(2).lower() == "canada":
            detected_country = "Canada"
        elif location:
            detected_country = "United States"
        official_url = urljoin(base_url, href)
        if not is_event_detail_url(official_url):
            continue
        category = "junior" if re.search(r"\b(junior|boys|girls|U(?:10|12|14|16|18))\b", card_text + " " + title, re.I) else "adult"
        event = {
            "title": title, "officialUrl": official_url, "sourceId": "utr",
            "sourceName": source_name, "startDate": start.isoformat(), "endDate": end.isoformat(),
            "entryDeadline": "", "venueName": "", "city": city, "province": "", "state": "",
            "country": detected_country, "ageDivisions": [], "tags": card_text[:600],
            "category": category, "entryFee": "",
        }
        key = (title.lower(), event["startDate"], official_url)
        if key not in seen:
            seen.add(key)
            found.append(event)
    return found


def parse_cards(soup, source_id, source_name, country, base_url):
    found = parse_usta_cards(soup, source_name, base_url) if source_id == "usta" else []
    if source_id == "itf":
        found.extend(parse_itf_rows(soup, source_name, base_url))
    if source_id == "utr":
        found.extend(parse_utr_cards(soup, source_name, base_url, country))
    seen = set()
    # Prefer semantic cards; then inspect links/cards carrying date text.
    candidates = soup.select("article, li, tr, .event, .tournament, .competition, .card, [itemtype*=Event]")
    for node in candidates:
        event = parse_event_card(node, source_id, source_name, country, base_url)
        if event:
            key = (event["title"], event["startDate"], event["officialUrl"])
            if key not in seen:
                seen.add(key); found.append(event)
    # Also inspect structured event metadata, when the source provides it.
    for script in soup.select('script[type="application/ld+json"]'):
        try:
            payload = json.loads(script.string or script.get_text())
        except (json.JSONDecodeError, TypeError):
            continue
        objects = payload if isinstance(payload, list) else [payload]
        for obj in objects:
            if not isinstance(obj, dict):
                continue
            candidates_json = obj.get("@graph", []) if isinstance(obj.get("@graph"), list) else [obj]
            for item in candidates_json:
                if not isinstance(item, dict) or not any(k in item for k in ("startDate", "endDate")):
                    continue
                title = clean(item.get("name", ""))
                item_text = json.dumps(item, ensure_ascii=False)
                if source_id == "itf" and not (re.search(r"\bUnited States\b|\bUSA\b|\bU\.S\.A\.\b", item_text, re.I) or US_STATE_RE.search(item_text)):
                    continue
                start, end = parse_dates(f"{item.get('startDate', '')} {item.get('endDate', '')}")
                if not title or not start:
                    continue
                loc = item.get("location", {}) if isinstance(item.get("location"), dict) else {}
                addr = loc.get("address", {}) if isinstance(loc.get("address"), dict) else {}
                region = clean(addr.get("addressRegion", ""))
                city = clean(addr.get("addressLocality", ""))
                event = {"title": title, "officialUrl": urljoin(base_url, item.get("url", base_url)), "sourceId": source_id, "sourceName": source_name, "startDate": start, "endDate": end or start, "entryDeadline": "", "venueName": clean(loc.get("name", "")), "city": city, "province": region if country == "Canada" else "", "state": region if country == "United States" else "", "country": country, "ageDivisions": [], "tags": "", "category": "adult", "entryFee": ""}
                key = (event["title"], event["startDate"], event["officialUrl"])
                if key not in seen:
                    seen.add(key); found.append(event)
    if not found:
        for node in soup.find_all("a", href=True):
            parent = node
            for _ in range(3):
                if parent.parent is not None:
                    parent = parent.parent
            event = parse_event_card(parent, source_id, source_name, country, base_url)
            if event:
                key = (event["title"], event["startDate"], event["officialUrl"])
                if key not in seen:
                    seen.add(key); found.append(event)
    # Enrich only from explicitly labeled details visible in the official listing.
    # Missing or ambiguous values remain empty and are shown as "Check official listing".
    for event in found:
        source_text = event.get("tags", "")
        details = extract_labeled_details(source_text)
        for field, value in details.items():
            if value and not event.get(field):
                event[field] = value
    return found

def enrich_event_from_official_page(event):
    """Fill missing fields from each event's own official detail page."""
    url = event.get("officialUrl", "")
    if not url.startswith("https://"):
        return event
    missing = [key for key in ("entryFee", "entryDeadline", "venueName", "matchFormat") if not event.get(key)]
    if not missing:
        return event
    soup, error = fetch_html(url)
    if not soup:
        print(f"[DETAIL] Could not fetch {url}: {error}")
        return event

    page_text = clean(soup.get_text(" ", strip=True))
    details = extract_labeled_details(page_text)
    for field, value in details.items():
        if value and not event.get(field):
            event[field] = value

    # Detail pages often expose the venue as a heading/value pair rather than
    # the exact "Venue:" syntax handled by the generic label parser.
    if not event.get("venueName"):
        for label in ("Venue Name", "Tournament Venue", "Host Club", "Location"):
            match = re.search(rf"\b{re.escape(label)}\s*:?\s*(.{{3,120}}?)(?=\s+(?:Venue Address|Address|Entry Deadline|Entry Fee|Draw Size|Tournament Director)\b|$)", page_text, re.I)
            if match:
                candidate = clean(match.group(1)).strip(" ,.-")
                if candidate and not re.search(r"^(view in google maps|tbd|to be determined)$", candidate, re.I):
                    event["venueName"] = candidate
                    break

    # Accept only explicit singles/doubles event labels from the official page.
    if not event.get("matchFormat"):
        formats = []
        if re.search(r"\bMixed Doubles\b", page_text, re.I):
            formats.append("Mixed Doubles")
        else:
            if re.search(r"\bSingles\b", page_text, re.I):
                formats.append("Singles")
            if re.search(r"\bDoubles\b", page_text, re.I):
                formats.append("Doubles")
        event["matchFormat"] = ", ".join(formats)

    # Some official pages expose city/region/address in structured metadata.
    for script in soup.select('script[type="application/ld+json"]'):
        try:
            payload = json.loads(script.string or script.get_text())
        except (json.JSONDecodeError, TypeError):
            continue
        items = payload if isinstance(payload, list) else [payload]
        for item in items:
            if not isinstance(item, dict):
                continue
            location = item.get("location", {})
            if isinstance(location, list):
                location = location[0] if location else {}
            if not isinstance(location, dict):
                continue
            address = location.get("address", {})
            if not isinstance(address, dict):
                continue
            if not event.get("city"):
                event["city"] = clean(address.get("addressLocality", ""))
            region = clean(address.get("addressRegion", ""))
            if region and event.get("country") == "Canada" and not event.get("province"):
                event["province"] = region
            if region and event.get("country") == "United States" and not event.get("state"):
                event["state"] = region
            if not event.get("venueName") and location.get("name"):
                event["venueName"] = clean(location["name"])
    return event


def merge_known_details(new_event, old_event):
    """Do not throw away previously verified values when a source omits them."""
    if not old_event:
        return new_event
    for field in ("entryFee", "entryDeadline", "venueName", "city", "province", "state", "matchFormat", "address"):
        if not new_event.get(field) and old_event.get(field):
            new_event[field] = old_event[field]
    for field in ("ageDivisions", "tags"):
        if not new_event.get(field) and old_event.get(field):
            new_event[field] = old_event[field]
    return new_event


def dedupe(events):
    result, seen = [], set()
    for e in events:
        key = (clean(e.get("title")).lower(), e.get("startDate", ""), e.get("officialUrl", ""))
        if key not in seen:
            seen.add(key); result.append(e)
    return result

def load_previous():
    try:
        data = json.loads(OUTPUT_PATH.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {"events": [], "sources": []}
    except (OSError, json.JSONDecodeError) as exc:
        print(f"[INFO] No usable previous data: {exc}")
        return {"events": [], "sources": []}

def main():
    previous = load_previous()
    old_events = previous.get("events", [])
    events, source_results = [], []
    sources = [
        (CANADA_URL, "Tennis Canada", "tennis-canada", "Canada"),
        (TENNIS_BC_URL, "Tennis BC", "tennis-bc", "Canada"),
        (TC_SOFTWARE_URL, "Tennis Canada Tournament Software", "tennis-canada-tournamentsoftware", "Canada"),
        *[(url, "USTA Tournaments", "usta", "United States") for url in USTA_URLS],
        *[(url, "ITF Tournament Calendar", "itf", "International") for url in ITF_URLS],
        (UTR_URLS[0], "UTR US Tournament Listings", "utr", "United States"),
        (UTR_URLS[1], "UTR Canada Tournament Listings", "utr", "Canada"),
    ]
    successful_ids = set()
    # Collect from every official USTA/ITF route instead of stopping at the first
    # page that returns results; national and junior/pro calendars are different
    # collections and should be merged before deduplication.
    grouped = {}
    for url, name, source_id, country in sources:
        soup, error = fetch_html(url)
        found = parse_cards(soup, source_id, name, country, url) if soup else []
        bucket = grouped.setdefault(source_id, {"found": [], "errors": [], "urls": [], "names": []})
        bucket["urls"].append(url)
        bucket["names"].append(name)
        if found:
            bucket["found"].extend(found)
            print(f"[{name}] parsed {len(found)} events")
        else:
            bucket["errors"].append(error or "Page loaded but no dated tournament cards matched the parser.")
            print(f"[{name}] no dated events parsed")
    for source_id, bucket in grouped.items():
        found = dedupe(bucket["found"])
        old = [e for e in old_events if e.get("sourceId") == source_id]
        if found:
            events.extend(found)
            successful_ids.add(source_id)
            source_results.append({
                "name": bucket["names"][0],
                "url": bucket["urls"][0],
                "status": "success",
                "eventsCount": len(found),
                "note": f"Collected across {len(bucket['urls'])} official route(s); duplicate records removed."
            })
        else:
            events.extend(old)
            status = "error" if all("Page loaded but no dated" not in e for e in bucket["errors"]) else "no-events"
            note = "; ".join(bucket["errors"][:3]) + (" Previous records retained." if old else "")
            source_results.append({
                "name": bucket["names"][0],
                "url": bucket["urls"][0],
                "status": status,
                "eventsCount": len(old),
                "note": note
            })
            print(f"[{bucket['names'][0]}] {status}; retained {len(old)} previous events")
    # Keep prior records from any source that wasn't parsed this run.
    present_ids = {e.get("sourceId") for e in events}
    for event in old_events:
        sid = event.get("sourceId", "")
        if sid not in successful_ids and sid not in present_ids:
            events.append(event)
    events = dedupe(events)
    # Merge previously captured facts before enrichment so a sparse listing refresh
    # cannot erase details collected from an earlier official detail page.
    old_by_key = {
        (clean(e.get("title")).lower(), e.get("startDate", ""), e.get("officialUrl", "")): e
        for e in old_events
    }
    events = [
        merge_known_details(event, old_by_key.get((clean(event.get("title")).lower(), event.get("startDate", ""), event.get("officialUrl", ""))))
        for event in events
    ]

    # Follow official event links to fill fields absent from calendar cards.
    # Limit each run to 60 pages to keep scheduled scraping bounded.
    detail_checked = 0
    for event in events:
        if detail_checked >= 60:
            break
        if any(not event.get(field) for field in ("entryFee", "entryDeadline", "venueName", "matchFormat", "city", "province", "state")):
            enrich_event_from_official_page(event)
            detail_checked += 1
    print(f"[DETAIL] Checked {detail_checked} official event pages")

    # Highlight tournaments first discovered in this refresh; the badge clears on the next scheduled run.
    previous_ids = {str(e.get("id", "")) for e in old_events}
    for event in events:
        event["isNew"] = str(event.get("id", "")) not in previous_ids
    OUTPUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    output = {
        "updatedAt": datetime.now(timezone.utc).isoformat(),
        "sources": source_results,
        "events": sorted(events, key=lambda e: (e.get("startDate") or "9999-12-31", e.get("country", ""), e.get("title", ""))),
    }
    OUTPUT_PATH.write_text(json.dumps(output, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"Wrote {len(output['events'])} unique events to {OUTPUT_PATH}")
    for source in source_results:
        print(f" - {source['name']}: {source['status']} ({source['eventsCount']})")

if __name__ == "__main__":
    main()
