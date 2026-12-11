"""Create catalog entities and products in Strapi from a JSON spec.

Usage:
  python3 -I import_products.py spec.json --check     # validate spec, media and slugs; writes nothing
  python3 -I import_products.py spec.json             # create drafts (uk + ru), attach media
  python3 -I import_products.py spec.json --publish   # also publish products and their entities

Spec format: see ../SKILL.md, section "Spec file". Products whose uk slug already
exists are skipped, so a failed run can be repeated. Progress is stored next to
the spec in <spec>.state.json.
"""
import json
import os
import random
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from mcp_client import Mcp  # noqa: E402

CATEGORIES = {
    "hookah": "niocdq9rpuru1q0hy8jcokd8",
    "tobacco": "bw8lnloyvmi0uw1azkynxyq1",
    "coal": "sxsjebp46z4ox6swrcycjygl",
    "accessory": "bwhf0cwyummfigyoe25qf6bz",
    "pod": "jc2sklf7x484em65f7xw7brb",
}
POD_DEVICE_FIELDS = ("batteryMah", "powerW", "cartridgeMl")
POD_CARTRIDGE_FIELDS = ("resistanceOhm", "cartridgeMl", "compatibleSeries")
POD_SERIES = ("elfx", "s360", "t360", "ecoNano2", "ecoNanoPro")
POD_ENUMS = {
    "series": POD_SERIES, "compatibleSeries": POD_SERIES, "activation": ("draw", "button", "both"),
    "drawType": ("mtl", "rdl", "dtl"), "charging": ("typeC", "microUsb"),
}
POD_TYPE_SLUGS = {"pod-systemy": "pod device", "kartrydzhi": "cartridge"}
REQUIRED_DETAILS_LOCALES = ("uk", "ru")
MAX_LIKES = 40
LIKES_MEAN = 8


def random_likes():
    """1..40, mostly single digits; 40 comes up for well under 1% of products."""
    return min(MAX_LIKES, 1 + int(random.expovariate(1 / LIKES_MEAN)))


def fail(message):
    raise SystemExit(f"spec error: {message}")


def validate(spec):
    if spec.get("category") not in CATEGORIES:
        fail(f"category must be one of {sorted(CATEGORIES)}")
    if not spec.get("brand"):
        fail("brand documentId is required (create the brand first)")
    if spec["category"] in ("coal", "accessory", "pod") and not spec.get("type"):
        fail("coal, accessory and pod products need a type documentId")
    if spec["category"] == "pod" and spec.get("typeSlug") not in POD_TYPE_SLUGS:
        fail(f"pod specs need typeSlug, one of {sorted(POD_TYPE_SLUGS)} (one spec per type)")
    slugs = set()
    for m, model in enumerate(spec.get("models", [])):
        for loc in ("uk", "ru"):
            if not model.get("entity", {}).get(loc, {}).get("name"):
                fail(f"models[{m}].entity.{loc}.name is required")
        if not model.get("variants"):
            fail(f"models[{m}] has no variants")
        if spec["category"] == "pod":
            for loc in ("uk", "ru"):
                for key, allowed in POD_ENUMS.items():
                    value = model["entity"][loc].get(key)
                    if value is not None and value not in allowed:
                        fail(f"models[{m}].entity.{loc}.{key} must be one of {list(allowed)}, got {value!r}")
            entity = model["entity"]["uk"]
            is_cartridge = "resistanceOhm" in entity or "compatibleSeries" in entity
            kind = "cartridge" if is_cartridge else "pod device"
            if kind != POD_TYPE_SLUGS[spec["typeSlug"]]:
                fail(f"models[{m}] is a {kind} but typeSlug is {spec['typeSlug']}; use one spec per type")
            fields = POD_CARTRIDGE_FIELDS if is_cartridge else POD_DEVICE_FIELDS
            absent = [f for f in fields if entity.get(f) in (None, "")]
            if absent:
                fail(f"models[{m}].entity.uk ({kind}) needs {', '.join(absent)}")
        colored = [bool(v.get("color")) for v in model["variants"]]
        if len(model["variants"]) > 1 and not all(colored):
            fail(f"models[{m}] has several variants, so every variant needs a color")
        for v, variant in enumerate(model["variants"]):
            where = f"models[{m}].variants[{v}]"
            for key in ("price", "previewImage"):
                if variant.get(key) in (None, ""):
                    fail(f"{where}.{key} is required")
            for loc in REQUIRED_DETAILS_LOCALES:
                for key in ("name", "descriptionMarkdown"):
                    if not variant.get(loc, {}).get(key):
                        fail(f"{where}.{loc}.{key} is required")
                if variant[loc].get("descriptions"):
                    fail(f"{where}.{loc}.descriptions must stay empty; use descriptionMarkdown")
            if spec["category"] == "pod":
                try:
                    discount = float(variant.get("discount") or 0)
                except (TypeError, ValueError):
                    fail(f"{where}.discount must be a number")
                if discount != 0:
                    fail(f"{where}: pod products cannot have a discount")
            slug = variant["uk"].get("slug")
            if not slug or slug in slugs:
                fail(f"{where}.uk.slug missing or duplicated: {slug}")
            slugs.add(slug)


def media_ids(mcp, names):
    found = {}
    for name in sorted(set(names)):
        rows = mcp.call("media_list_assets", {"name": os.path.splitext(name)[0], "pageSize": 100})
        rows = rows.get("results") or rows.get("data") or []
        match = [row["id"] for row in rows if row["name"] == name]
        if match:
            found[name] = match[0]
    return found


def existing_slugs(mcp, slugs):
    taken = set()
    for slug in slugs:
        if mcp.call("list_product", {"locale": "uk", "status": "draft", "filters": {"slug": {"$eq": slug}}})["results"]:
            taken.add(slug)
    return taken


def main():
    if len(sys.argv) < 2:
        raise SystemExit(__doc__)
    spec_path = sys.argv[1]
    check_only, publish = "--check" in sys.argv, "--publish" in sys.argv
    spec = json.load(open(spec_path, encoding="utf-8"))
    validate(spec)
    category = spec["category"]
    if CATEGORIES[category] is None and not check_only:
        raise SystemExit(f"create the {category} category in Strapi and set its documentId in CATEGORIES")
    mcp = Mcp()

    variants = [v for model in spec["models"] for v in model["variants"]]
    images = [v["previewImage"] for v in variants] + [g for v in variants for g in v.get("gallery", [])]
    media = media_ids(mcp, images)
    missing = sorted(set(images) - set(media))
    taken = existing_slugs(mcp, [v["uk"]["slug"] for v in variants])
    print(f"{len(spec['models'])} models, {len(variants)} products, {len(media)} images found, "
          f"{len(missing)} missing, {len(taken)} slugs already in Strapi")
    for name in missing:
        print("  missing image:", name)
    for slug in sorted(taken):
        print("  exists, will skip:", slug)
    if missing:
        raise SystemExit("upload the missing images first (scripts/upload_media.py)")
    if check_only:
        return

    state_path = f"{spec_path}.state.json"
    state = json.load(open(state_path)) if os.path.exists(state_path) else {}

    def save():
        json.dump(state, open(state_path, "w"), ensure_ascii=False, indent=1)

    for model in spec["models"]:
        key = model["entity"]["uk"]["name"]
        if key not in state and all(v["uk"]["slug"] in taken for v in model["variants"]):
            print("skip, already in Strapi:", key)
            continue
        st = state.setdefault(key, {"products": {}})
        entity = {loc: dict(model["entity"][loc]) for loc in ("uk", "ru")}
        if category == "hookah" and any(v.get("color") for v in model["variants"]):
            colors = [{"__component": "style.colors", "color": v["color"], "gallery": [media[v["previewImage"]]]}
                      for v in model["variants"]]
            for loc in ("uk", "ru"):
                entity[loc]["color"] = colors
        if "entity_doc" not in st:
            created = mcp.call(f"create_{category}", {"locale": "uk", "data": entity["uk"]})
            st["entity_doc"] = created["data"]["documentId"]
            mcp.call(f"update_{category}", {"documentId": st["entity_doc"], "locale": "ru", "data": entity["ru"]})
            for loc in ("uk", "ru"):
                mcp.call(f"publish_{category}", {"documentId": st["entity_doc"], "locale": loc})
            save()
            print("entity", key, st["entity_doc"], flush=True)

        for variant in model["variants"]:
            slug = variant["uk"]["slug"]
            if slug in st["products"] or slug in taken:
                continue
            stock = int(variant.get("stock", 0))
            common = {
                "likes": variant.get("likes") or random_likes(), "price": variant["price"],
                "discount": "0" if category == "pod" else str(variant.get("discount", "0")),
                "numberOf": stock, "stockBase": stock, "country": variant.get("country", "Ukraine"),
                "category": CATEGORIES[category], "brand": spec["brand"],
                "previewImage": media[variant["previewImage"]],
                "gallery": [media[name] for name in variant.get("gallery", [])],
            }
            if spec.get("type"):
                common["type"] = spec["type"]
            if variant.get("color"):
                common["additionalInfo"] = [{"__component": "additional.color", "colors": [variant["color"]]}]
            doc = None
            for loc in ("uk", "ru"):
                ref = {"documentId": st["entity_doc"], "locale": loc}
                data = dict(common, **{k: v for k, v in variant[loc].items() if k != "slug"})
                data.update({"slug": slug,
                             "product": [{"__component": f"products.{category}", category: ref}],
                             "currentProduct": {category: ref}})
                if loc == "uk":
                    doc = mcp.call("create_product", {"locale": "uk", "data": data})["data"]["documentId"]
                else:
                    mcp.call("update_product", {"documentId": doc, "locale": "ru", "data": data})
            st["products"][slug] = doc
            save()
            print("  product", variant["uk"]["name"], doc, "stock", stock, flush=True)

    if publish:
        for model in spec["models"]:
            st = state[model["entity"]["uk"]["name"]]
            for loc in ("uk", "ru"):
                mcp.call(f"publish_{category}", {"documentId": st["entity_doc"], "locale": loc})
            for doc in st["products"].values():
                for loc in ("uk", "ru"):
                    mcp.call("publish_product", {"documentId": doc, "locale": loc})
            print("published", model["entity"]["uk"]["name"], flush=True)
    print("done")


if __name__ == "__main__":
    main()
