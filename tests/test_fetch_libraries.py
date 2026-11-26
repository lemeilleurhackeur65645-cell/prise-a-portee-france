import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from scripts import fetch_libraries


class LibraryImportTests(unittest.TestCase):
    def test_selects_geojson_resource_and_prefers_latest(self):
        dataset = {
            "resources": [
                {"format": "CSV", "url": "https://example.test/old.csv", "last_modified": "2026-01-01"},
                {"format": "GeoJSON", "url": "https://example.test/new.geojson", "last_modified": "2026-02-01"},
            ]
        }
        self.assertEqual(fetch_libraries.find_geojson_url(dataset), "https://example.test/new.geojson")

    def test_reduces_valid_metropolitan_library_points_without_claiming_outlets(self):
        payload = {
            "type": "FeatureCollection",
            "features": [
                {
                    "type": "Feature",
                    "geometry": {"type": "Point", "coordinates": [2.35, 48.86]},
                    "properties": {"nom": "Bibliothèque test", "adresse": "1 rue de Test", "commune": "Paris"},
                },
                {
                    "type": "Feature",
                    "geometry": {"type": "Point", "coordinates": [-61.5, 16.2]},
                    "properties": {"nom": "Outre-mer"},
                },
                {
                    "type": "Feature",
                    "geometry": {"type": "Polygon", "coordinates": []},
                    "properties": {"nom": "Sans point"},
                },
            ],
        }
        features = fetch_libraries.reduce_features(payload)
        self.assertEqual(len(features), 1)
        feature = features[0]
        self.assertEqual(feature["properties"]["type"], "library")
        self.assertFalse(feature["properties"]["verified"])
        self.assertIn("Bibliothèque test", feature["properties"]["name"])
        self.assertEqual(feature["properties"]["address"], "1 rue de Test, Paris")

    def test_refresh_writes_atomically_and_fails_for_empty_source(self):
        payload = {
            "type": "FeatureCollection",
            "features": [{
                "type": "Feature",
                "geometry": {"type": "Point", "coordinates": [1.4, 43.6]},
                "properties": {"nom": "Bibliothèque"},
            }],
        }
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "data" / "libraries.geojson"
            with patch.object(fetch_libraries, "fetch_json", side_effect=[{"resources": [{
                "format": "GeoJSON", "url": "https://example.test/source.geojson"
            }]}, payload]):
                count = fetch_libraries.refresh(output)
            self.assertEqual(count, 1)
            written = json.loads(output.read_text(encoding="utf-8"))
            self.assertEqual(written["metadata"]["count"], 1)
            self.assertFalse(output.with_suffix(".geojson.tmp").exists())

            with patch.object(fetch_libraries, "fetch_json", side_effect=[{"resources": [{
                "format": "GeoJSON", "url": "https://example.test/source.geojson"
            }]}, {"type": "FeatureCollection", "features": []}]):
                with self.assertRaises(ValueError):
                    fetch_libraries.refresh(output)
            self.assertEqual(json.loads(output.read_text(encoding="utf-8"))["metadata"]["count"], 1)


if __name__ == "__main__":
    unittest.main()
