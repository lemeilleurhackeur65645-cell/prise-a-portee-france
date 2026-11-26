(() => {
  "use strict";

  const OSM_ENDPOINTS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter"
  ];
  const FRANCE_BOUNDS = [[41.3, -5.3], [51.3, 9.8]];
  const MAX_QUERY_AREA = 0.18;
  const QUERY_TIMEOUT_MS = 45000;
  const LIBRARIES_URL = "./data/bibliotheques.geojson";
  const COMMUNITY_URL = "./data/community.json";

  const elements = {
    mapError: document.getElementById("map-error"),
    searchForm: document.getElementById("search-form"),
    placeSearch: document.getElementById("place-search"),
    locateButton: document.getElementById("locate-button"),
    loadButton: document.getElementById("load-button"),
    status: document.getElementById("status"),
    areaLabel: document.getElementById("area-label"),
    resultTitle: document.getElementById("result-title"),
    resultCount: document.getElementById("result-count"),
    resultList: document.getElementById("result-list"),
    filters: {
      outlets: document.getElementById("filter-outlets"),
      libraries: document.getElementById("filter-libraries"),
      community: document.getElementById("filter-community"),
      ev: document.getElementById("filter-ev")
    },
    counts: {
      outlets: document.getElementById("count-outlets"),
      libraries: document.getElementById("count-libraries"),
      community: document.getElementById("count-community"),
      ev: document.getElementById("count-ev")
    }
  };

  let map;
  let libraryFeatures = [];
  let communityFeatures = [];
  let outletFeatures = [];
  let evFeatures = [];
  let osmMarkers;
  let libraryMarkers;
  let communityMarkers;
  let currentRequest;
  let lastQueryAt = 0;

  function setStatus(message, kind = "info") {
    elements.status.dataset.kind = kind;
    elements.status.querySelector("p").textContent = message;
    elements.status.querySelector(".status-mark").textContent =
      kind === "loading" ? "…" : kind === "error" ? "!" : "↗";
  }

  function normalizeFeature(feature, fallbackType) {
    if (!feature || !Array.isArray(feature.geometry?.coordinates)) return null;
    const [lon, lat] = feature.geometry.coordinates;
    if (!Number.isFinite(lon) || !Number.isFinite(lat) || lat < 41 || lat > 52 || lon < -6 || lon > 10) return null;
    const props = feature.properties || {};
    return {
      id: String(props.id || feature.id || `${fallbackType}-${lon.toFixed(5)}-${lat.toFixed(5)}`),
      type: fallbackType,
      lat,
      lon,
      name: cleanText(props.name || props.nom || props.nom_usuel || props.appellation_officielle || props.label) || typeLabel(fallbackType),
      address: cleanText(props.address || props.adresse || props.adresse_postale || props.adresse_complete || ""),
      source: cleanText(props.source || ""),
      sourceUrl: cleanText(props.source_url || ""),
      contributor: cleanText(props.contributor || ""),
      observedAt: cleanText(props.observed_at || ""),
      osmType: props.osm_type || "",
      osmId: props.osm_id || "",
      tags: props.tags || {},
      verified: props.verified === true
    };
  }

  function cleanText(value) {
    return String(value || "").replace(/\s+/g, " ").trim();
  }

  function typeLabel(type) {
    return ({
      outlet: "Prise signalée",
      library: "Bibliothèque publique",
      community: "Lieu proposé par la communauté",
      ev: "Borne pour véhicule électrique"
    })[type] || "Lieu";
  }

  function kindForOsm(tags) {
    const amenity = (tags.amenity || "").toLowerCase();
    if (amenity === "charging_station" || tags["amenity:charging_station"]) return "ev";
    if (
      tags.power === "outlet" ||
      amenity === "power_supply" ||
      tags.power_supply ||
      tags["socket:typee"] ||
      tags["socket:typef"] ||
      tags["socket:typeg"] ||
      tags["socket:usb"] ||
      tags["socket:usbc"] ||
      tags["socket:typec"]
    ) return "outlet";
    return null;
  }

  function osmCoordinates(element) {
    if (Number.isFinite(element.lat) && Number.isFinite(element.lon)) return [element.lon, element.lat];
    if (element.center && Number.isFinite(element.center.lat) && Number.isFinite(element.center.lon)) {
      return [element.center.lon, element.center.lat];
    }
    return null;
  }

  function makeOverpassQuery(bounds) {
    const south = Math.max(FRANCE_BOUNDS[0][0], bounds.getSouth());
    const west = Math.max(FRANCE_BOUNDS[0][1], bounds.getWest());
    const north = Math.min(FRANCE_BOUNDS[1][0], bounds.getNorth());
    const east = Math.min(FRANCE_BOUNDS[1][1], bounds.getEast());
    const box = `${south.toFixed(5)},${west.toFixed(5)},${north.toFixed(5)},${east.toFixed(5)}`;
    return `[out:json][timeout:25];(nwr["power"="outlet"](${box});nwr["amenity"="power_supply"](${box});nwr["power_supply"](${box});nwr["socket:typee"](${box});nwr["socket:typef"](${box});nwr["socket:typeg"](${box});nwr["socket:usb"](${box});nwr["socket:usbc"](${box});nwr["amenity"="charging_station"](${box}););out center tags;`;
  }

  async function fetchOverpass(bounds, signal) {
    const query = makeOverpassQuery(bounds);
    const errors = [];
    for (const endpoint of OSM_ENDPOINTS) {
      const timeoutController = new AbortController();
      const timeout = window.setTimeout(() => timeoutController.abort(), QUERY_TIMEOUT_MS);
      const abortRequest = () => timeoutController.abort();
      signal?.addEventListener("abort", abortRequest, { once: true });
      try {
        const response = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
          body: `data=${encodeURIComponent(query)}`,
          signal: timeoutController.signal
        });
        if (!response.ok) throw new Error(`Le service cartographique répond ${response.status}.`);
        const payload = await response.json();
        if (!Array.isArray(payload.elements)) throw new Error("La réponse du service de données n'est pas exploitable.");
        return payload;
      } catch (error) {
        if (signal?.aborted) throw new DOMException("Recherche annulée.", "AbortError");
        errors.push(error);
      } finally {
        window.clearTimeout(timeout);
        signal?.removeEventListener("abort", abortRequest);
      }
    }
    throw new Error(errors.at(-1)?.name === "AbortError"
      ? "La recherche a dépassé le délai autorisé. Réduis la zone ou réessaie dans un instant."
      : errors.at(-1)?.message || "Les données OpenStreetMap sont momentanément indisponibles.");
  }

  function fromOsm(elementsFromOsm) {
    const found = new Map();
    for (const element of elementsFromOsm) {
      const tags = element.tags || {};
      const type = kindForOsm(tags);
      const coords = osmCoordinates(element);
      if (!type || !coords) continue;
      const [lon, lat] = coords;
      const item = {
        id: `osm-${element.type}-${element.id}`,
        type,
        lat,
        lon,
        name: cleanText(tags.name || tags.operator || typeLabel(type)),
        address: [tags["addr:housenumber"], tags["addr:street"], tags["addr:postcode"], tags["addr:city"]]
          .filter(Boolean).join(" "),
        source: "OpenStreetMap",
        osmType: element.type,
        osmId: element.id,
        tags,
        verified: false
      };
      found.set(item.id, item);
    }
    return [...found.values()];
  }

  function featureToItem(feature, type) {
    return normalizeFeature(feature, type);
  }

  function visibleInBounds(item) {
    return map.getBounds().contains([item.lat, item.lon]);
  }

  function iconFor(type) {
    const glyph = type === "outlet" ? "⌁" : type === "library" ? "▤" : type === "community" ? "+" : "⚡";
    return L.divIcon({
      className: "",
      html: `<span class="marker-pin ${type}" aria-hidden="true"><span>${glyph}</span></span>`,
      iconSize: [32, 38],
      iconAnchor: [16, 36],
      popupAnchor: [0, -32]
    });
  }

  function sourcePill(item) {
    if (item.type === "outlet") return '<span class="source-pill">Signalée dans OpenStreetMap</span>';
    if (item.type === "library") return '<span class="source-pill library">Bibliothèque · prise non garantie</span>';
    if (item.type === "community") return '<span class="source-pill community">Contribution communautaire · non certifiée</span>';
    return '<span class="source-pill ev">Recharge de véhicule électrique</span>';
  }

  function popupHtml(item) {
    const safeName = escapeHtml(item.name);
    const safeAddress = escapeHtml(item.address);
    const safeContributor = escapeHtml(item.contributor || "Communauté");
    const sourceLink = item.type === "outlet" && item.osmType && item.osmId
      ? `<p class="popup-line"><a href="https://www.openstreetmap.org/${encodeURIComponent(item.osmType)}/${encodeURIComponent(item.osmId)}" target="_blank" rel="noreferrer">Voir la fiche OpenStreetMap ↗</a></p>`
      : "";
    const librarySourceUrl = item.type === "library" ? safeHttpsUrl(item.sourceUrl) : "";
    const librarySourceLink = librarySourceUrl
      ? `<p class="popup-line"><a href="${escapeHtml(librarySourceUrl)}" target="_blank" rel="noreferrer">Source du répertoire ↗</a></p>`
      : "";
    let caution = "";
    if (item.type === "library") {
      caution = '<p class="popup-warning">La base indique une bibliothèque, pas la présence d’une prise. Vérifie les conditions d’accueil avant de te déplacer.</p>';
    } else if (item.type === "community") {
      caution = `<p class="popup-warning popup-community">Lieu proposé par ${safeContributor}. Information non certifiée par une source officielle${item.observedAt ? ` · observé le ${escapeHtml(item.observedAt)}` : ""}.</p>`;
    } else if (item.type === "ev") {
      caution = '<p class="popup-warning">Borne destinée aux véhicules électriques ; ce n’est pas nécessairement une prise accessible aux appareils personnels.</p>';
    } else {
      caution = '<p class="popup-warning">Information cartographiée par la communauté OSM, non vérifiée sur place par ce site. Demande l’autorisation au lieu.</p>';
    }
    return `<article><h3 class="popup-title">${safeName}</h3>${safeAddress ? `<p class="popup-line">${safeAddress}</p>` : ""}${sourcePill(item)}${caution}${sourceLink}${librarySourceLink}</article>`;
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (char) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    })[char]);
  }

  function safeHttpsUrl(value) {
    try {
      const url = new URL(value);
      return url.protocol === "https:" ? url.href : "";
    } catch {
      return "";
    }
  }

  function markerFor(item) {
    return L.marker([item.lat, item.lon], {
      icon: iconFor(item.type),
      title: item.name,
      itemId: item.id,
      riseOnHover: true
    })
      .bindPopup(popupHtml(item))
      .on("click", () => focusResult(item.id));
  }

  function addItemsToLayer(layer, items) {
    layer.clearLayers();
    for (const item of items) layer.addLayer(markerFor(item));
  }

  function updateMapLayers() {
    if (!map || !osmMarkers) return;
    const outlets = elements.filters.outlets.checked ? outletFeatures.filter(visibleInBounds) : [];
    const evs = elements.filters.ev.checked ? evFeatures.filter(visibleInBounds) : [];
    const community = elements.filters.community.checked ? communityFeatures.filter(visibleInBounds) : [];
    const libraries = elements.filters.libraries.checked && map.getZoom() >= 10
      ? libraryFeatures.filter(visibleInBounds) : [];
    addItemsToLayer(osmMarkers, [...outlets, ...evs]);
    addItemsToLayer(communityMarkers, community);
    addItemsToLayer(libraryMarkers, libraries);
    elements.counts.outlets.textContent = String(outlets.length);
    elements.counts.ev.textContent = String(evs.length);
    elements.counts.community.textContent = String(community.length);
    elements.counts.libraries.textContent = elements.filters.libraries.checked && map.getZoom() < 10
      ? "zoome" : String(libraries.length);
    renderResults([...outlets, ...libraries, ...community, ...evs]);
  }

  function renderResults(items) {
    elements.resultCount.textContent = String(items.length);
    elements.resultTitle.textContent = items.length ? "Dans cette zone" : "Rien de signalé ici";
    elements.resultList.replaceChildren();
    const ordered = [...items].sort((a, b) => distanceToCenter(a) - distanceToCenter(b)).slice(0, 60);
    if (!ordered.length) {
      const empty = document.createElement("li");
      empty.className = "empty-results";
      empty.textContent = outletFeatures.length || libraryFeatures.length || communityFeatures.length
        ? "Aucun résultat dans la zone visible. Déplace la carte ou ajuste les filtres."
        : "Lance une recherche dans la zone pour afficher les données disponibles.";
      elements.resultList.append(empty);
      return;
    }
    for (const item of ordered) {
      const li = document.createElement("li");
      li.className = "result-card";
      li.dataset.resultId = item.id;
      li.innerHTML = `<button type="button"><strong>${escapeHtml(item.name)}</strong><p>${escapeHtml(item.address || `${item.lat.toFixed(4)}, ${item.lon.toFixed(4)}`)}</p>${sourcePill(item)}</button>`;
      li.querySelector("button").addEventListener("click", () => {
        map.setView([item.lat, item.lon], Math.max(map.getZoom(), 16));
        const marker = findMarker(item.id);
        marker?.openPopup();
      });
      elements.resultList.append(li);
    }
    if (items.length > 60) {
      const more = document.createElement("li");
      more.className = "empty-results";
      more.textContent = `Affichage des 60 lieux les plus proches sur ${items.length}. Zoome pour réduire la zone.`;
      elements.resultList.append(more);
    }
  }

  function distanceToCenter(item) {
    const center = map.getCenter();
    return (center.lat - item.lat) ** 2 + (center.lng - item.lon) ** 2;
  }

  function findMarker(id) {
    let found = null;
    [osmMarkers, libraryMarkers, communityMarkers].forEach((group) => {
      group.eachLayer((layer) => {
        if (layer.options.itemId === id) found = layer;
      });
    });
    return found;
  }

  function getItemById(id) {
    return [...outletFeatures, ...libraryFeatures, ...communityFeatures, ...evFeatures].find((item) => item.id === id);
  }

  function focusResult(id) {
    document.querySelectorAll(".result-card").forEach((item) => {
      item.classList.toggle("selected", item.dataset.resultId === id);
    });
  }

  function updateAreaLabel() {
    const center = map.getCenter();
    elements.areaLabel.textContent = `${center.lat.toFixed(2)}°, ${center.lng.toFixed(2)}°`;
  }

  async function searchArea() {
    const bounds = map.getBounds();
    const area = (bounds.getNorth() - bounds.getSouth()) * (bounds.getEast() - bounds.getWest());
    if (area > MAX_QUERY_AREA) {
      setStatus("Zoome davantage : la zone est trop large pour interroger le service cartographique de façon responsable.", "error");
      return;
    }
    if (map.getZoom() < 11) {
      setStatus("Zoome au niveau d'un quartier avant de chercher les prises.", "error");
      return;
    }
    const now = Date.now();
    const wait = 10000 - (now - lastQueryAt);
    if (wait > 0) {
      setStatus(`Pour ménager le service de données, attends encore ${Math.ceil(wait / 1000)} s avant une autre recherche.`);
      return;
    }
    lastQueryAt = now;
    currentRequest?.abort();
    currentRequest = new AbortController();
    elements.loadButton.disabled = true;
    elements.loadButton.textContent = "Recherche…";
    setStatus("Recherche des données OpenStreetMap dans la zone affichée…", "loading");
    try {
      const payload = await fetchOverpass(bounds, currentRequest.signal);
      if (currentRequest.signal.aborted) return;
      const found = fromOsm(payload.elements);
      outletFeatures = found.filter((item) => item.type === "outlet");
      evFeatures = found.filter((item) => item.type === "ev");
      updateAreaLabel();
      updateMapLayers();
      const timestamp = payload.osm3s?.timestamp_osm_base;
      setStatus(`${found.length} lieu(x) cartographié(s) trouvé(s) dans la zone.${timestamp ? ` Données OSM au ${new Date(timestamp).toLocaleString("fr-FR")}.` : ""}`);
    } catch (error) {
      if (error.name === "AbortError") return;
      setStatus(error.message, "error");
    } finally {
      elements.loadButton.disabled = false;
      elements.loadButton.textContent = "Chercher dans cette zone";
    }
  }

  async function loadCommunityData() {
    try {
      const response = await fetch(COMMUNITY_URL, { cache: "no-cache" });
      if (!response.ok) throw new Error(`Chargement des contributions impossible (${response.status}).`);
      const raw = await response.json();
      if (!Array.isArray(raw)) throw new Error("Le fichier des contributions n'a pas le format attendu.");
      communityFeatures = raw.map((feature) => normalizeFeature(feature, "community")).filter(Boolean);
    } catch (error) {
      communityFeatures = [];
      setStatus(error.message, "error");
    }
  }

  async function loadLibraries() {
    try {
      const response = await fetch(LIBRARIES_URL, { cache: "no-cache" });
      if (!response.ok) throw new Error(`Le répertoire des bibliothèques n'est pas encore disponible (${response.status}).`);
      const raw = await response.json();
      if (raw.type !== "FeatureCollection" || !Array.isArray(raw.features)) {
        throw new Error("Le répertoire des bibliothèques n'a pas le format GeoJSON attendu.");
      }
      libraryFeatures = raw.features.map((feature) => featureToItem(feature, "library")).filter(Boolean);
      updateMapLayers();
    } catch (error) {
      elements.filters.libraries.disabled = true;
      elements.filters.libraries.parentElement.title = error.message;
      elements.counts.libraries.textContent = "indisponible";
    }
  }

  async function searchPlace(event) {
    event.preventDefault();
    const query = elements.placeSearch.value.trim();
    if (!query) {
      elements.placeSearch.focus();
      return;
    }
    setStatus("Recherche de l'adresse…", "loading");
    try {
      const url = new URL("https://nominatim.openstreetmap.org/search");
      url.search = new URLSearchParams({
        q: query,
        format: "jsonv2",
        limit: "1",
        countrycodes: "fr",
        viewbox: "-5.3,51.3,9.8,41.3",
        bounded: "1"
      });
      const response = await fetch(url);
      if (!response.ok) throw new Error(`Le service d'adresses répond ${response.status}.`);
      const results = await response.json();
      if (!results.length) throw new Error("Aucun lieu trouvé en France pour cette recherche.");
      const item = results[0];
      map.setView([Number(item.lat), Number(item.lon)], 14);
      elements.areaLabel.textContent = cleanText(item.display_name.split(",").slice(0, 2).join(","));
      setStatus("Zone trouvée. Lance la recherche des prises sur la carte.");
    } catch (error) {
      setStatus(error.message || "Le service de recherche d'adresses est indisponible.", "error");
    }
  }

  function locateUser() {
    if (!navigator.geolocation) {
      setStatus("La géolocalisation n'est pas disponible dans ce navigateur.", "error");
      return;
    }
    elements.locateButton.disabled = true;
    setStatus("En attente de l'autorisation de localisation…", "loading");
    navigator.geolocation.getCurrentPosition(
      (position) => {
        map.setView([position.coords.latitude, position.coords.longitude], 14);
        updateAreaLabel();
        elements.locateButton.disabled = false;
        setStatus("Position affichée. Elle n'est pas enregistrée ; la zone ne sera transmise au service cartographique que si tu lances la recherche.");
      },
      (error) => {
        elements.locateButton.disabled = false;
        const message = error.code === 1
          ? "Autorisation refusée. Tu peux aussi rechercher une ville ou une adresse."
          : "Position non déterminée. Réessaie ou recherche une adresse.";
        setStatus(message, "error");
      },
      { enableHighAccuracy: false, timeout: 10000, maximumAge: 60000 }
    );
  }

  function initMap() {
    if (!window.L) {
      elements.mapError.hidden = false;
      setStatus("La bibliothèque cartographique n'a pas pu être chargée. Vérifie ta connexion.", "error");
      elements.loadButton.disabled = true;
      return;
    }
    map = L.map("map", {
      preferCanvas: true,
      zoomControl: false,
      minZoom: 5,
      maxZoom: 19,
      maxBounds: L.latLngBounds(FRANCE_BOUNDS).pad(0.1),
      maxBoundsViscosity: 0.8
    })
      .fitBounds(FRANCE_BOUNDS);
    L.control.zoom({ position: "bottomright" }).addTo(map);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: ""
    }).addTo(map);
    osmMarkers = L.layerGroup();
    libraryMarkers = L.layerGroup();
    communityMarkers = L.layerGroup();
    map.addLayer(osmMarkers);
    map.addLayer(libraryMarkers);
    map.addLayer(communityMarkers);
    updateAreaLabel();
    map.on("moveend", () => {
      updateAreaLabel();
      updateMapLayers();
    });
    loadCommunityData().then(updateMapLayers);
    loadLibraries();
  }

  function attachEvents() {
    elements.searchForm.addEventListener("submit", searchPlace);
    elements.locateButton.addEventListener("click", locateUser);
    elements.loadButton.addEventListener("click", searchArea);
    Object.values(elements.filters).forEach((filter) => filter.addEventListener("change", updateMapLayers));
  }

  attachEvents();
  initMap();
})();
