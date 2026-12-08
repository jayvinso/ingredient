import json
import math
import re
import unicodedata
from datetime import datetime, timedelta, timezone
from functools import lru_cache
from urllib.parse import quote, urlencode
from urllib.request import Request, urlopen

from django.http import JsonResponse
from django.views.decorators.http import require_GET

USER_AGENT = "Ingredient/1.0 (https://github.com/jayvinso/ingredient)"
STOP = set("a an and the of with for in s recipe recipes easy best homemade classic".split())
FOOD = re.compile(
    r"\b(food|dish|cuisine|recipe|bread|cake|soup|stew|sauce|salad|dessert|"
    r"pastry|pudding|sandwich|noodle|pasta|rice|meat|vegetable|fruit|drink)\b",
    re.I,
)


def normalized(text):
    text = re.sub(r"\([^)]*\)", "", text)
    text = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode()
    return " ".join(sorted(set(re.findall(r"[a-z]+", text.lower())) - STOP))


def fetch_json(url):
    request = Request(url, headers={"User-Agent": USER_AGENT, "Accept": "application/json"})
    with urlopen(request, timeout=8) as response:
        data = json.load(response)
    if "error" in data:
        raise OSError("Wikipedia returned an error.")
    return data


def search(query):
    params = {
        "action": "query", "generator": "search", "gsrsearch": query,
        "gsrlimit": 5, "gsrnamespace": 0, "prop": "extracts|pageprops",
        "ppprop": "disambiguation", "exintro": 1, "explaintext": 1,
        "exchars": 700, "exlimit": 5, "format": "json", "formatversion": 2,
    }
    data = fetch_json("https://en.wikipedia.org/w/api.php?" + urlencode(params))
    return [
        page for page in data.get("query", {}).get("pages", [])
        if "disambiguation" not in page.get("pageprops", {})
        and FOOD.search(page.get("extract", ""))
    ]


@lru_cache(maxsize=512)
def article_views(title, month):
    end = month - timedelta(days=1)
    start = end.replace(day=1)
    article = quote(title.replace(" ", "_"), safe="")
    url = (
        "https://wikimedia.org/api/rest_v1/metrics/pageviews/per-article/"
        f"en.wikipedia.org/all-access/user/{article}/daily/"
        f"{start:%Y%m%d}00/{end:%Y%m%d}00"
    )
    items = fetch_json(url).get("items", [])
    if len(items) != end.day:
        raise OSError("Complete page-view data is unavailable.")
    return sum(item["views"] for item in items) / len(items), end.strftime("%B %Y")


@lru_cache(maxsize=512)
def score_recipe(query, month):
    pages = search(" OR ".join(query.split()))
    if not pages:
        return None

    recipe_words = set(query.split())

    def similarity(page):
        article_words = set(normalized(page["title"]).split())
        return 2 * len(recipe_words & article_words) / (len(recipe_words) + len(article_words))

    page = max(pages, key=lambda p: (similarity(p), -p.get("index", 0)))
    match = similarity(page)
    if match < 0.2:
        return None

    views, period = article_views(page["title"], month)
    score = round(max(0, 100 - 25 * math.log10(1 + views * match ** 2)))
    return {
        "score": score,
        "article": page["title"],
        "url": "https://en.wikipedia.org/wiki/" + quote(page["title"].replace(" ", "_"), safe=""),
        "similarity": round(match, 3),
        "dailyViews": round(views, 1),
        "period": period,
    }


@require_GET
def obscurity(request):
    title = request.GET.get("title", "").strip()
    query = normalized(title)
    if not query or len(title) > 200:
        return JsonResponse(
            {"error": "Choose a recipe with a title of at most 200 characters."},
            status=400,
        )

    month = datetime.now(timezone.utc).date().replace(day=1)
    try:
        result = score_recipe(query, month)
    except (OSError, ValueError, KeyError, TypeError):
        return JsonResponse(
            {"error": "Wikipedia data is unavailable. Retry or choose another recipe."},
            status=503,
        )
    if result is None:
        return JsonResponse({"score": 100, "article": None})
    return JsonResponse(result)