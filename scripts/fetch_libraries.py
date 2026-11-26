#!/usr/bin/env python3
"""Download and minimize the open French public-libraries dataset."""

from __future__ import annotations

import argparse
import json
import re
import sys
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any


DATASET_URL = "https://www.data.gouv.fr/api/1/datasets/bibliotheques-publiques/"
DATASET_PAGE = "https://www.data.gouv.fr/datasets/bibliotheques-publiques"
SOURCE_LABEL = "data.gouv.fr — Bibliothèques publiques (Ministère de la Culture)"
USER_AGENT = "Prise-a-Portee/1.0 (open data refresh; https://github.com/lemeilleurhackeur65645-cell/prise-a-portee-france)"
FRANCE_METRO_BOUNDS = (-5.5, 41.0, 10.0, 52.0)


def fetch_json(url: str) -> Any:
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(request, timeout=90) as response:
        return json.load(response)


def find_geojson_url(dataset: dict[str, Any]) -> str:
    resources = dataset.get("resources", [])
    matching = [
        resource
        for resource in resources
        if resource.get("url")
        and (
            str(resource.get("format", "")).lower() in {"geojson", "json"}
            or urllib.parse.urlparse(resource["url"]).path.lower().endswith((".geojson", ".json"))
        )
    ]
    if not matching:
        raise ValueError("Aucune ressource GeoJSON/JSON n'est publiée dans le jeu de données.")
    matching.sort(
        key=lambda resource: (
            str(resource.get("format", "")).lower() == "geojson",
            resource.get("last_modified") or resource.get("created_at") or "",
        ),
        reverse=True,
    )
    return matching[0]["url"]


def property_value(properties: dict[str, Any], *names: str) -> str:
    normalized = {_normalize_key(key): value for key, value in properties.items()}
    for name in names:
        value = normalized.get(_normalize_key(name))
        if value not in (None, ""):
            return " ".join(str(value).split())
    for key, value in normalized.items():
        if any(len(alias := _normalize_key(name)) >= 5 and alias in key for name in names) and value not in (None, ""):
            return " ".join(str(value).split())
    return ""


def _normalize_key(value: Any) -> str:
    decomposed = unicodedata.normalize("NFKD", str(value).strip().lower())
    ascii_key = "".join(char for char in decomposed if not unicodedata.combining(char))
    return re.sub(r"[^a-z0-9]+", "_", ascii_key).strip("_")


def reduce_features(payload: dict[str, Any]) -> list[dict[str, Any]]:
    if payload.get("type") != "FeatureCollection" or not isinstance(payload.get("features"), list):
        raise ValueError("La ressource téléchargée n'est pas une FeatureCollection GeoJSON.")
    west, south, east, north = FRANCE_METRO_BOUNDS
    reduced: dict[str, dict[str, Any]] = {}
    for feature in payload["features"]:
        geometry = feature.get("geometry") or {}
        coordinates = geometry.get("coordinates")
        if geometry.get("type") != "Point" or not isinstance(coordinates, list) or len(coordinates) < 2:
            continue
        try:
            lon, lat = float(coordinates[0]), float(coordinates[1])
        except (TypeError, ValueError):
            continue
        if not (west <= lon <= east and south <= lat <= north):
            continue
        properties = feature.get("properties") or {}
        name = property_value(
            properties, "nom", "nom_usuel", "appellation_officielle", "name",
            "nom_de_la_bibliotheque", "denomination", "nom_de_l_etablissement"
        )
        address = property_value(properties, "adresse", "adresse_postale", "address", "adresse_complete")
        city = property_value(properties, "commune", "ville", "city", "nom_commune")
        postcode = property_value(properties, "code_postal", "codepostal", "postcode")
        source_id = property_value(properties, "identifiant", "id", "numero", "identifiant_de_la_bibliotheque")
        key = source_id or f"{lon:.6f},{lat:.6f}"
        normalized_address = ", ".join(part for part in (address, postcode, city) if part)
        reduced[key] = {
            "type": "Feature",
            "geometry": {"type": "Point", "coordinates": [lon, lat]},
            "properties": {
                "id": f"library-{key}",
                "type": "library",
                "name": name or "Bibliothèque publique",
                "address": normalized_address,
                "source": SOURCE_LABEL,
                "source_url": DATASET_PAGE,
                "license": "Licence Ouverte 2.0",
                "verified": False,
            },
        }
    return list(reduced.values())


def refresh(output: Path) -> int:
    dataset = fetch_json(DATASET_URL)
    if not isinstance(dataset, dict):
        raise ValueError("La réponse de data.gouv.fr n'est pas un objet JSON.")
    source_url = find_geojson_url(dataset)
    source_payload = fetch_json(source_url)
    features = reduce_features(source_payload)
    if not features:
        raise ValueError("Aucune bibliothèque avec coordonnées valides trouvée ; le fichier précédent est conservé.")
    output.parent.mkdir(parents=True, exist_ok=True)
    temporary = output.with_suffix(output.suffix + ".tmp")
    temporary.write_text(
        json.dumps(
            {
                "type": "FeatureCollection",
                "metadata": {
                    "source": SOURCE_LABEL,
                    "source_url": DATASET_PAGE,
                    "license": "Licence Ouverte 2.0",
                    "retrieved_from": source_url,
                    "count": len(features),
                },
                "features": features,
            },
            ensure_ascii=False,
            separators=(",", ":"),
        ),
        encoding="utf-8",
    )
    temporary.replace(output)
    return len(features)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=Path("site/data/bibliotheques.geojson"))
    args = parser.parse_args()
    try:
        count = refresh(args.output)
    except (OSError, ValueError, urllib.error.URLError, json.JSONDecodeError) as error:
        print(f"Erreur de mise à jour des bibliothèques : {error}", file=sys.stderr)
        return 1
    print(f"{count} bibliothèques publiées dans {args.output}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
