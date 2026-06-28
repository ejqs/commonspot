"use client";

import {
  APIProvider,
  Circle,
  InfoWindow,
  Map as GoogleMap,
  Marker,
  useMap,
  useMapsLibrary,
  type MapCameraChangedEvent,
} from "@vis.gl/react-google-maps";
import {
  Button,
  Card,
  Collapse,
  Divider,
  FormGroup,
  HTMLSelect,
  InputGroup,
  Navbar,
  NonIdealState,
  Slider,
  Switch,
  Tag,
  TextArea,
} from "@blueprintjs/core";
import {
  FormEvent,
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";

type PlaceKind = "place" | "chain";

type WantedPlace = {
  id: string;
  name: string;
  kind: PlaceKind;
  requiredInCoverage?: boolean;
};

type Location = {
  id: string;
  wantedPlaceId: string;
  searchArea: string;
  name: string;
  lat: number;
  lng: number;
  address?: string;
  rating?: number;
  ratingCount?: number;
  openNow?: boolean;
};

type Point = google.maps.LatLngLiteral;

type CommonSpot = {
  area: string;
  point: Point;
};

type SuggestedSpot = {
  id: string;
  searchArea: string;
  name: string;
  lat: number;
  lng: number;
  address?: string;
  rating: number;
  ratingCount: number;
};

type ReviewResult = {
  verdict: "recommended" | "mixed" | "not_recommended" | "insufficient_evidence";
  summary: string;
  whyPeopleLikeIt: string[];
  cautions: string[];
  bestFor: string;
  confidence: "high" | "medium" | "low";
  sources: Array<{ title: string; url: string }>;
  checkedAt: string;
};

type ReviewCheck = {
  status: "loading" | "success" | "error";
  data?: ReviewResult;
  error?: string;
};

type DiscoveryRequest = {
  id: number;
  areas: string[];
  places: WantedPlace[];
  searchRadiusMeters: number;
  includeSuggestions: boolean;
  recommendationCategory: string;
};

type SavedState = {
  version: 9;
  areas: string[];
  places: WantedPlace[];
  locations: Location[];
  suggestions: SuggestedSpot[];
  includeSuggestions: boolean;
  recommendationCategory: string;
  coverageRadiusMeters: number;
  searchRadiusMeters: number;
};

type ViewState = {
  zoom: number;
  bounds: google.maps.LatLngBoundsLiteral | null;
};

const defaultCenter: Point = { lat: 35.6764, lng: 139.6993 };
const apiKey = process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY ?? "";
const chainSignals = [
  "7-eleven",
  "bic camera",
  "don quijote",
  "familymart",
  "lawson",
  "loft",
  "mcdonald",
  "muji",
  "starbucks",
  "uniqlo",
  "yodobashi",
];
const colors = ["#2D72D2", "#D33D17", "#00A396", "#D1980B", "#C23060", "#238551"];
const coverageColor = "#D1980B";
const specificPlaceColor = "#FFC940";
const suggestionColor = "#7961DB";
const specificPlaceSearchArea = "__specific_place__";
const circleSymbolPath =
  "M 0,0 m -1,0 a 1,1 0 1,0 2,0 a 1,1 0 1,0 -2,0";
const recommendationCategories = [
  {
    id: "any",
    label: "Anything notable",
    query: "popular must-try restaurants cafes shops attractions",
  },
  { id: "food", label: "Food & restaurants", query: "highly rated restaurants food" },
  { id: "cafes", label: "Cafés & bakeries", query: "highly rated cafes bakeries" },
  {
    id: "culture",
    label: "Attractions & culture",
    query: "popular attractions museums cultural experiences",
  },
  { id: "shopping", label: "Shopping", query: "popular unique shopping stores" },
  {
    id: "outdoors",
    label: "Parks & viewpoints",
    query: "popular parks gardens viewpoints",
  },
  { id: "nightlife", label: "Nightlife", query: "highly rated bars nightlife" },
];
const initialPlaces: WantedPlace[] = [
  { id: "meiji-jingu", name: "Meiji Jingu", kind: "place" },
  { id: "uniqlo", name: "Uniqlo", kind: "chain" },
  { id: "muji", name: "Muji", kind: "chain" },
];

function makeId(prefix: string) {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function detectKind(name: string): PlaceKind {
  const normalized = name.toLowerCase();
  return chainSignals.some((signal) => normalized.includes(signal)) ? "chain" : "place";
}

function metersBetween(a: Point, b: Point) {
  const earthRadius = 6371000;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const lat1 = (a.lat * Math.PI) / 180;
  const lat2 = (b.lat * Math.PI) / 180;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;

  return 2 * earthRadius * Math.asin(Math.sqrt(h));
}

function destinationPoint(origin: Point, eastMeters: number, northMeters: number): Point {
  return {
    lat: origin.lat + northMeters / 111320,
    lng:
      origin.lng +
      eastMeters / (111320 * Math.cos((origin.lat * Math.PI) / 180)),
  };
}

function averagePoint(points: Point[]) {
  if (points.length === 0) return defaultCenter;
  return {
    lat: points.reduce((sum, point) => sum + point.lat, 0) / points.length,
    lng: points.reduce((sum, point) => sum + point.lng, 0) / points.length,
  };
}

function googleSearchUrl(query: string) {
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
}

function textSearch(
  service: google.maps.places.PlacesService,
  request: google.maps.places.TextSearchRequest,
): Promise<google.maps.places.PlaceResult[]> {
  return new Promise((resolve, reject) => {
    service.textSearch(request, (results, status) => {
      if (status === google.maps.places.PlacesServiceStatus.OK) {
        resolve(results ?? []);
      } else if (status === google.maps.places.PlacesServiceStatus.ZERO_RESULTS) {
        resolve([]);
      } else {
        reject(new Error(`Google Places search failed: ${status}`));
      }
    });
  });
}

function geocodeArea(
  geocoder: google.maps.Geocoder,
  area: string,
): Promise<{ center: Point; bounds?: google.maps.LatLngBounds } | null> {
  return new Promise((resolve) => {
    geocoder.geocode({ address: area }, (results, status) => {
      const result = results?.[0];
      if (status !== "OK" || !result) {
        resolve(null);
        return;
      }
      const location = result.geometry.location;
      resolve({
        center: { lat: location.lat(), lng: location.lng() },
        bounds: result.geometry.viewport ?? result.geometry.bounds,
      });
    });
  });
}

function dedupeLocations(locations: Location[]) {
  const seen = new Set<string>();
  return locations.filter((location) => {
    const key = `${location.searchArea}-${location.wantedPlaceId}-${location.id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

async function discoverLocations({
  request,
  geocoder,
  service,
  onStatus,
}: {
  request: DiscoveryRequest;
  geocoder: google.maps.Geocoder;
  service: google.maps.places.PlacesService;
  onStatus: (status: string) => void;
}) {
  const locations: Location[] = [];
  const suggestions: SuggestedSpot[] = [];
  const specificPlaces = request.places.filter((place) => place.kind === "place");
  const chainStores = request.places.filter((place) => place.kind === "chain");

  for (const place of specificPlaces) {
    onStatus(`Finding ${place.name}…`);
    const results = await textSearch(service, { query: place.name });
    const result = results.find((candidate) => candidate.geometry?.location);
    const location = result?.geometry?.location;
    if (!result || !location) continue;
    locations.push({
      id: result.place_id ?? makeId("location"),
      wantedPlaceId: place.id,
      searchArea: specificPlaceSearchArea,
      name: result.name ?? place.name,
      lat: location.lat(),
      lng: location.lng(),
      address: result.formatted_address ?? result.vicinity,
      rating: result.rating,
      ratingCount: result.user_ratings_total,
      openNow: result.opening_hours?.isOpen?.(),
    });
  }

  for (const area of request.areas) {
    onStatus(`Finding ${area}…`);
    const resolvedArea = await geocodeArea(geocoder, area);
    if (!resolvedArea) {
      onStatus(`Skipped “${area}” because it could not be found.`);
      continue;
    }

    for (const place of chainStores) {
      onStatus(`Searching for ${place.name} in ${area}…`);
      const results = await textSearch(service, {
        query: `${place.name} in ${area}`,
        location: resolvedArea.center,
        radius: request.searchRadiusMeters,
      });

      const usableResults = results.filter((result) => {
        const location = result.geometry?.location;
        if (!location) return false;
        return (
          metersBetween(resolvedArea.center, {
            lat: location.lat(),
            lng: location.lng(),
          }) <= request.searchRadiusMeters
        );
      });
      for (const result of usableResults) {
        const location = result.geometry?.location;
        if (!location) continue;
        locations.push({
          id: result.place_id ?? makeId("location"),
          wantedPlaceId: place.id,
          searchArea: area,
          name: result.name ?? place.name,
          lat: location.lat(),
          lng: location.lng(),
          address: result.formatted_address ?? result.vicinity,
          rating: result.rating,
          ratingCount: result.user_ratings_total,
          openNow: result.opening_hours?.isOpen?.(),
        });
      }
    }

    if (request.includeSuggestions) {
      const category =
        recommendationCategories.find(
          (candidate) => candidate.id === request.recommendationCategory,
        ) ?? recommendationCategories[0];
      onStatus(`Finding ${category.label.toLowerCase()} in ${area}…`);
      const results = await textSearch(service, {
        query: `${category.query} in ${area}`,
        location: resolvedArea.center,
        radius: request.searchRadiusMeters,
      });
      results
        .filter((result) => {
          const location = result.geometry?.location;
          return (
            location &&
            (result.rating ?? 0) >= 4.4 &&
            (result.user_ratings_total ?? 0) >= 200 &&
            metersBetween(resolvedArea.center, {
              lat: location.lat(),
              lng: location.lng(),
            }) <= request.searchRadiusMeters
          );
        })
        .sort(
          (a, b) =>
            (b.rating ?? 0) +
            Math.log10(b.user_ratings_total ?? 1) * 0.15 -
            ((a.rating ?? 0) +
              Math.log10(a.user_ratings_total ?? 1) * 0.15),
        )
        .slice(0, 5)
        .forEach((result) => {
          const location = result.geometry?.location;
          if (!location) return;
          suggestions.push({
            id: result.place_id ?? makeId("suggestion"),
            searchArea: area,
            name: result.name ?? "Suggested spot",
            lat: location.lat(),
            lng: location.lng(),
            address: result.formatted_address ?? result.vicinity,
            rating: result.rating ?? 0,
            ratingCount: result.user_ratings_total ?? 0,
          });
        });
    }
  }

  const seenSuggestions = new Set<string>();
  return {
    locations: dedupeLocations(locations),
    suggestions: suggestions.filter((suggestion) => {
      const key = `${suggestion.searchArea}-${suggestion.id}`;
      if (seenSuggestions.has(key)) return false;
      seenSuggestions.add(key);
      return true;
    }),
  };
}

function computeCommonCoverage(
  places: WantedPlace[],
  locations: Location[],
  radiusMeters: number,
) {
  const placeIds = new Set(places.map((place) => place.id));
  const relevantLocations = locations.filter((location) =>
    placeIds.has(location.wantedPlaceId),
  );
  if (
    places.length === 0 ||
    places.some(
      (place) =>
        !relevantLocations.some((location) => location.wantedPlaceId === place.id),
    )
  ) {
    return [] as Point[];
  }

  const points = relevantLocations.map(({ lat, lng }) => ({ lat, lng }));
  const center = averagePoint(points);
  const farthest = Math.max(...points.map((point) => metersBetween(center, point)));
  const extent = Math.min(Math.max(farthest + radiusMeters, radiusMeters * 2), 10000);
  const step = Math.max(100, Math.min(radiusMeters / 2.5, 260));
  const coverage: Point[] = [];

  for (let north = -extent; north <= extent; north += step) {
    for (let east = -extent; east <= extent; east += step) {
      const point = destinationPoint(center, east, north);
      const coversEveryPlace = places.every((place) =>
        relevantLocations.some(
          (location) =>
            location.wantedPlaceId === place.id &&
            metersBetween(point, location) <= radiusMeters,
        ),
      );
      if (coversEveryPlace) coverage.push(point);
    }
  }

  return coverage;
}

function isInsideBounds(point: Point, bounds: google.maps.LatLngBoundsLiteral | null) {
  if (!bounds) return true;
  const insideLatitude = point.lat >= bounds.south && point.lat <= bounds.north;
  const insideLongitude =
    bounds.west <= bounds.east
      ? point.lng >= bounds.west && point.lng <= bounds.east
      : point.lng >= bounds.west || point.lng <= bounds.east;
  return insideLatitude && insideLongitude;
}

function branchSelectionKey(area: string, chainId: string) {
  return `${area}::${chainId}`;
}

function DiscoveryRunner({
  request,
  onLocations,
  onSuggestions,
  onStatus,
}: {
  request: DiscoveryRequest | null;
  onLocations: (locations: Location[]) => void;
  onSuggestions: (suggestions: SuggestedSpot[]) => void;
  onStatus: (status: string) => void;
}) {
  const map = useMap();
  const placesLibrary = useMapsLibrary("places");

  useEffect(() => {
    if (!request || !map || !placesLibrary) return;
    let cancelled = false;

    discoverLocations({
      request,
      geocoder: new google.maps.Geocoder(),
      service: new placesLibrary.PlacesService(map),
      onStatus: (nextStatus) => {
        if (!cancelled) onStatus(nextStatus);
      },
    })
      .then((result) => {
        if (cancelled) return;
        onLocations(result.locations);
        onSuggestions(result.suggestions);
        const covered = new Set(
          result.locations.map((location) => location.wantedPlaceId),
        ).size;
        onStatus(
          `Found ${result.locations.length} locations covering ${covered} of ${request.places.length} places${result.suggestions.length > 0 ? `, plus ${result.suggestions.length} suggestions` : ""}.`,
        );
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          onStatus(error instanceof Error ? error.message : "Search failed.");
        }
      });

    return () => {
      cancelled = true;
    };
  }, [map, onLocations, onStatus, onSuggestions, placesLibrary, request]);

  return null;
}

function BoundsController({ locations }: { locations: Location[] }) {
  const map = useMap();

  useEffect(() => {
    if (!map || locations.length === 0) return;
    const bounds = new google.maps.LatLngBounds();
    locations.forEach(({ lat, lng }) => bounds.extend({ lat, lng }));
    map.fitBounds(bounds, 72);
  }, [locations, map]);

  return null;
}

function SelectionController({ point }: { point: Point | null }) {
  const map = useMap();

  useEffect(() => {
    if (!map || !point) return;
    map.panTo(point);
  }, [map, point]);

  return null;
}

function StoreLabelOverlay({
  color,
  lat,
  lng,
  meta,
  name,
  staggerIndex,
}: {
  color: string;
  lat: number;
  lng: number;
  meta: string;
  name: string;
  staggerIndex: number;
}) {
  const map = useMap();

  useEffect(() => {
    if (!map) return;
    const offsetLevels = [0, 44, 88, 132, 22, 66, 110];
    const offset = offsetLevels[staggerIndex % offsetLevels.length];
    const label = document.createElement("div");
    const accent = document.createElement("i");
    const heading = document.createElement("strong");
    const details = document.createElement("span");
    const shortName = name.length > 30 ? `${name.slice(0, 29)}…` : name;

    label.className = "store-label-card";
    label.style.setProperty("--label-offset", `${offset}px`);
    label.style.setProperty("--pin-color", color);
    accent.setAttribute("aria-hidden", "true");
    heading.textContent = shortName;
    heading.title = name;
    details.textContent = meta;
    label.append(accent, heading, details);

    class StoreOverlay extends google.maps.OverlayView {
      onAdd() {
        this.getPanes()?.markerLayer.appendChild(label);
      }

      draw() {
        const pixel = this.getProjection().fromLatLngToDivPixel({ lat, lng });
        if (!pixel) return;
        label.style.left = `${pixel.x}px`;
        label.style.top = `${pixel.y - 12 - offset}px`;
      }

      onRemove() {
        label.remove();
      }
    }

    const overlay = new StoreOverlay();
    overlay.setMap(map);
    return () => overlay.setMap(null);
  }, [color, lat, lng, map, meta, name, staggerIndex]);

  return null;
}

function MapCanvas({
  places,
  locations,
  suggestions,
  selectedSuggestionKey,
  coverageRadiusMeters,
  commonSpots,
  showStoreLabels,
  discoveryRequest,
  onLocations,
  onSuggestions,
  onStatus,
  onViewChange,
  onCoverageRadiusChange,
  onSelectedSuggestionKeyChange,
}: {
  places: WantedPlace[];
  locations: Location[];
  suggestions: SuggestedSpot[];
  selectedSuggestionKey: string;
  coverageRadiusMeters: number;
  commonSpots: CommonSpot[];
  showStoreLabels: boolean;
  discoveryRequest: DiscoveryRequest | null;
  onLocations: (locations: Location[]) => void;
  onSuggestions: (suggestions: SuggestedSpot[]) => void;
  onStatus: (status: string) => void;
  onViewChange: (view: ViewState) => void;
  onCoverageRadiusChange: (radius: number) => void;
  onSelectedSuggestionKeyChange: (key: string) => void;
}) {
  const [selectedLocationKey, setSelectedLocationKey] = useState("");
  const selectedLocation = locations.find(
    (location) => `${location.searchArea}:${location.id}` === selectedLocationKey,
  );
  const selectedSuggestion = suggestions.find(
    (suggestion) =>
      `${suggestion.searchArea}:${suggestion.id}` === selectedSuggestionKey,
  );

  function selectLocation(key: string) {
    onSelectedSuggestionKeyChange("");
    setSelectedLocationKey(key);
  }

  function selectSuggestion(key: string) {
    setSelectedLocationKey("");
    onSelectedSuggestionKeyChange(key);
  }

  return (
    <GoogleMap
      defaultCenter={defaultCenter}
      defaultZoom={13}
      gestureHandling="greedy"
      mapTypeControl={false}
      onBoundsChanged={(event: MapCameraChangedEvent) =>
        onViewChange({ zoom: event.detail.zoom, bounds: event.detail.bounds })
      }
      streetViewControl={false}
      style={{ height: "100%", minHeight: 520, width: "100%" }}
    >
      <DiscoveryRunner
        onLocations={onLocations}
        onSuggestions={onSuggestions}
        onStatus={onStatus}
        request={discoveryRequest}
      />
      <BoundsController locations={locations} />
      <SelectionController
        point={
          selectedSuggestion
            ? { lat: selectedSuggestion.lat, lng: selectedSuggestion.lng }
            : null
        }
      />

      {locations.map((location) => {
        const placeIndex = Math.max(
          places.findIndex((place) => place.id === location.wantedPlaceId),
          0,
        );
        const isSpecific = places[placeIndex]?.kind === "place";
        const color = isSpecific ? specificPlaceColor : colors[placeIndex % colors.length];
        const locationKey = `${location.searchArea}:${location.id}`;
        return (
          <Circle
            center={{ lat: location.lat, lng: location.lng }}
            clickable
            editable={selectedLocationKey === locationKey}
            fillColor={color}
            fillOpacity={isSpecific ? 0.2 : 0.1}
            key={`radius-${location.searchArea}-${location.wantedPlaceId}-${location.id}`}
            onClick={() => selectLocation(locationKey)}
            onRadiusChanged={
              selectedLocationKey === locationKey
                ? (radius) => onCoverageRadiusChange(Math.round(radius / 25) * 25)
                : undefined
            }
            radius={coverageRadiusMeters}
            strokeColor={isSpecific ? "#A66321" : color}
            strokeOpacity={selectedLocationKey === locationKey ? 0.95 : 0.68}
            strokeWeight={selectedLocationKey === locationKey ? 4 : isSpecific ? 3 : 2}
            zIndex={isSpecific ? 4 : 2}
          />
        );
      })}

      {locations.map((location, locationIndex) => {
        const placeIndex = Math.max(
          places.findIndex((place) => place.id === location.wantedPlaceId),
          0,
        );
        const isSpecific = places[placeIndex]?.kind === "place";
        const color = isSpecific ? specificPlaceColor : colors[placeIndex % colors.length];
        const locationKey = `${location.searchArea}:${location.id}`;
        const commonSpot = commonSpots.find(
          (candidate) => candidate.area === location.searchArea,
        );
        const commonSpotDistance = commonSpot
          ? metersBetween(location, commonSpot.point)
          : null;
        const walkingMinutes =
          commonSpotDistance === null ? null : Math.max(1, Math.ceil(commonSpotDistance / 80));
        return (
          <Fragment
            key={`${location.searchArea}-${location.wantedPlaceId}-${location.id}`}
          >
            <Marker
              clickable
              icon={{
                path: circleSymbolPath,
                fillColor: color,
                fillOpacity: 1,
                scale: selectedLocationKey === locationKey ? 12 : isSpecific ? 10 : 5,
                strokeColor: isSpecific ? "#5F3908" : "#ffffff",
                strokeWeight: isSpecific ? 3 : 2.5,
              }}
              onClick={() => selectLocation(locationKey)}
              position={{ lat: location.lat, lng: location.lng }}
              title={location.name}
              zIndex={10}
            />
            {showStoreLabels && !isSpecific ? (
              <StoreLabelOverlay
                color={color}
                lat={location.lat}
                lng={location.lng}
                meta={
                  commonSpotDistance === null
                    ? "Chain store"
                    : `${walkingMinutes} min walk · ${Math.round(commonSpotDistance).toLocaleString()} m`
                }
                name={location.name}
                staggerIndex={locationIndex}
              />
            ) : null}
          </Fragment>
        );
      })}

      {suggestions.map((suggestion) => {
        const suggestionKey = `${suggestion.searchArea}:${suggestion.id}`;
        const isSelected = selectedSuggestionKey === suggestionKey;
        return (
          <Marker
            clickable
            icon={{
              path: circleSymbolPath,
              fillColor: suggestionColor,
              fillOpacity: 1,
              scale: isSelected ? 11 : 7,
              strokeColor: "#ffffff",
              strokeWeight: isSelected ? 4 : 3,
            }}
            key={`suggestion-${suggestion.searchArea}-${suggestion.id}`}
            onClick={() => selectSuggestion(suggestionKey)}
            position={{ lat: suggestion.lat, lng: suggestion.lng }}
            title={`${suggestion.name} · ${suggestion.rating}★`}
            zIndex={isSelected ? 18 : 15}
          />
        );
      })}

      {commonSpots.map((commonSpot) => (
        <Marker
          icon={{
            path: circleSymbolPath,
            fillColor: coverageColor,
            fillOpacity: 1,
            scale: 10,
            strokeColor: "#ffffff",
            strokeWeight: 4,
          }}
          key={`common-${commonSpot.area}`}
          position={commonSpot.point}
          title={`Common spot · ${commonSpot.area}`}
          zIndex={20}
        />
      ))}

      {selectedLocation ? (
        <InfoWindow
          onCloseClick={() => setSelectedLocationKey("")}
          position={{ lat: selectedLocation.lat, lng: selectedLocation.lng }}
        >
          <div className="max-w-[250px] pb-1 pr-1 text-[#18211d]">
            <p className="text-sm font-bold">{selectedLocation.name}</p>
            {selectedLocation.address ? (
              <p className="mt-1 text-xs leading-5 text-[#68736e]">
                {selectedLocation.address}
              </p>
            ) : null}
            <div className="mt-2 flex items-center gap-2 text-xs">
              {selectedLocation.rating ? (
                <span className="font-semibold text-[#8a5700]">
                  ★ {selectedLocation.rating}
                  {selectedLocation.ratingCount
                    ? ` (${selectedLocation.ratingCount.toLocaleString()})`
                    : ""}
                </span>
              ) : null}
              {selectedLocation.openNow !== undefined ? (
                <span className={selectedLocation.openNow ? "text-[#08785d]" : "text-[#b42318]"}>
                  {selectedLocation.openNow ? "Open now" : "Closed"}
                </span>
              ) : null}
            </div>
            <a
              className="mt-3 inline-block text-xs font-bold text-[#155eef]"
              href={googleSearchUrl(
                `${selectedLocation.name} ${selectedLocation.address ?? ""}`,
              )}
              rel="noreferrer"
              target="_blank"
            >
              View in Google Maps ↗
            </a>
          </div>
        </InfoWindow>
      ) : null}

      {selectedSuggestion ? (
        <InfoWindow
          onCloseClick={() => onSelectedSuggestionKeyChange("")}
          position={{ lat: selectedSuggestion.lat, lng: selectedSuggestion.lng }}
        >
          <div className="max-w-[250px] pb-1 pr-1 text-[#18211d]">
            <span className="text-[10px] font-bold uppercase tracking-wide text-[#7961db]">
              Highly rated nearby
            </span>
            <p className="mt-1 text-sm font-bold">{selectedSuggestion.name}</p>
            {selectedSuggestion.address ? (
              <p className="mt-1 text-xs leading-5 text-[#68736e]">
                {selectedSuggestion.address}
              </p>
            ) : null}
            <p className="mt-2 text-xs font-semibold text-[#8a5700]">
              ★ {selectedSuggestion.rating.toFixed(1)} (
              {selectedSuggestion.ratingCount.toLocaleString()} reviews)
            </p>
            <a
              className="mt-3 inline-block text-xs font-bold text-[#155eef]"
              href={googleSearchUrl(
                `${selectedSuggestion.name} ${selectedSuggestion.address ?? selectedSuggestion.searchArea}`,
              )}
              rel="noreferrer"
              target="_blank"
            >
              View in Google Maps ↗
            </a>
          </div>
        </InfoWindow>
      ) : null}
    </GoogleMap>
  );
}

export default function Home() {
  const [places, setPlaces] = useState<WantedPlace[]>(initialPlaces);
  const [locations, setLocations] = useState<Location[]>([]);
  const [suggestions, setSuggestions] = useState<SuggestedSpot[]>([]);
  const [selectedSuggestionKey, setSelectedSuggestionKey] = useState("");
  const [includeSuggestions, setIncludeSuggestions] = useState(false);
  const [recommendationCategory, setRecommendationCategory] = useState("any");
  const [reviewChecks, setReviewChecks] = useState<Record<string, ReviewCheck>>({});
  const [areas, setAreas] = useState(["Shibuya, Tokyo"]);
  const [areaDraft, setAreaDraft] = useState("");
  const [specificPlaceDraft, setSpecificPlaceDraft] = useState("");
  const [chainStoreDraft, setChainStoreDraft] = useState("");
  const [coverageRadiusMeters, setCoverageRadiusMeters] = useState(700);
  const [searchRadiusMeters, setSearchRadiusMeters] = useState(5000);
  const [discoveryRequest, setDiscoveryRequest] = useState<DiscoveryRequest | null>(null);
  const [status, setStatus] = useState(
    apiKey ? "Ready to search" : "Add NEXT_PUBLIC_GOOGLE_MAPS_API_KEY to search.",
  );
  const [view, setView] = useState<ViewState>({ zoom: 13, bounds: null });
  const [hasLoaded, setHasLoaded] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [chainFilterId, setChainFilterId] = useState<string | null>(null);
  const [isChainOptimized, setIsChainOptimized] = useState(false);
  const [optimizedBranches, setOptimizedBranches] = useState<Record<string, string>>(
    {},
  );

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      const saved = window.localStorage.getItem("openitenrary.state");
      if (saved) {
        try {
          const parsed = JSON.parse(saved) as Partial<SavedState> & {
            area?: string;
            mainAreas?: string;
            candidates?: Array<Location & { placeId?: string }>;
          };
          if (Array.isArray(parsed.places)) {
            setPlaces(
              parsed.places.map((place) => ({
                id: place.id,
                name: place.name,
                kind:
                  "kind" in place && place.kind === "chain"
                    ? "chain"
                    : detectKind(place.name),
                requiredInCoverage: place.requiredInCoverage ?? false,
              })),
            );
          }
          const migratedAreas =
            parsed.areas ??
            parsed.mainAreas?.split("\n").map((area) => area.trim()).filter(Boolean) ??
            (parsed.area ? [parsed.area] : ["Shibuya, Tokyo"]);
          setAreas(migratedAreas);
          const migratedLocations = (
            parsed.locations ??
            parsed.candidates?.map((candidate) => ({
              ...candidate,
              wantedPlaceId: candidate.wantedPlaceId ?? candidate.placeId ?? "",
            }))
          )?.map((location) => ({
            ...location,
            searchArea:
              parsed.places?.find((place) => place.id === location.wantedPlaceId)?.kind ===
              "place"
                ? specificPlaceSearchArea
                : location.searchArea ?? migratedAreas[0] ?? "Shibuya, Tokyo",
          }));
          if (migratedLocations) setLocations(migratedLocations);
          if (parsed.suggestions) setSuggestions(parsed.suggestions);
          setIncludeSuggestions(parsed.includeSuggestions ?? false);
          setRecommendationCategory(parsed.recommendationCategory ?? "any");
          setCoverageRadiusMeters(parsed.coverageRadiusMeters ?? 700);
          setSearchRadiusMeters(parsed.searchRadiusMeters ?? 5000);
        } catch {
          window.localStorage.removeItem("openitenrary.state");
        }
      }
      setHasLoaded(true);
    });

    return () => window.cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    if (!hasLoaded) return;
    const savedState: SavedState = {
      version: 9,
      areas,
      places,
      locations,
      suggestions,
      includeSuggestions,
      recommendationCategory,
      coverageRadiusMeters,
      searchRadiusMeters,
    };
    window.localStorage.setItem("openitenrary.state", JSON.stringify(savedState));
  }, [
    areas,
    coverageRadiusMeters,
    hasLoaded,
    includeSuggestions,
    locations,
    places,
    recommendationCategory,
    searchRadiusMeters,
    suggestions,
  ]);

  const handleLocations = useCallback((nextLocations: Location[]) => {
    setLocations(nextLocations);
  }, []);
  const handleSuggestions = useCallback(
    (nextSuggestions: SuggestedSpot[]) => setSuggestions(nextSuggestions),
    [],
  );
  const handleStatus = useCallback((nextStatus: string) => setStatus(nextStatus), []);
  const handleViewChange = useCallback((nextView: ViewState) => setView(nextView), []);

  const counts = useMemo(() => {
    const nextCounts = new Map<string, number>();
    locations.forEach((location) =>
      nextCounts.set(
        location.wantedPlaceId,
        (nextCounts.get(location.wantedPlaceId) ?? 0) + 1,
      ),
    );
    return nextCounts;
  }, [locations]);
  const chainPlaces = useMemo(
    () => places.filter((place) => place.kind === "chain"),
    [places],
  );
  const coveragePlaces = useMemo(
    () =>
      places.filter(
        (place) => place.kind === "chain" || place.requiredInCoverage === true,
      ),
    [places],
  );
  const unoptimizedCoverageByArea = useMemo(
    () =>
      areas.map((area) => ({
        area,
        points: computeCommonCoverage(
          coveragePlaces,
          locations.filter(
            (location) =>
              location.searchArea === area ||
              location.searchArea === specificPlaceSearchArea,
          ),
          coverageRadiusMeters,
        ),
      })),
    [areas, coveragePlaces, coverageRadiusMeters, locations],
  );
  const optimizationAreas = useMemo(
    () =>
      unoptimizedCoverageByArea
        .filter(({ points }) => points.length > 0)
        .map(({ area, points }) => ({ area, point: averagePoint(points) })),
    [unoptimizedCoverageByArea],
  );
  const effectiveLocations = useMemo(() => {
    if (!isChainOptimized) return locations;
    return locations.filter((location) => {
      const place = places.find(
        (candidate) => candidate.id === location.wantedPlaceId,
      );
      if (place?.kind !== "chain") return true;
      const selectedId =
        optimizedBranches[
          branchSelectionKey(location.searchArea, location.wantedPlaceId)
        ];
      return selectedId === undefined || selectedId === location.id;
    });
  }, [isChainOptimized, locations, optimizedBranches, places]);
  const mapLocations = useMemo(
    () =>
      effectiveLocations.filter((location) => {
        const place = places.find(
          (candidate) => candidate.id === location.wantedPlaceId,
        );
        return place?.kind !== "chain" || !chainFilterId || place.id === chainFilterId;
      }),
    [chainFilterId, effectiveLocations, places],
  );
  const specificCoverageById = useMemo(() => {
    return new Map(
      places
        .filter((place) => place.kind === "place")
        .map((place) => {
          const landmark = effectiveLocations.find(
            (location) => location.wantedPlaceId === place.id,
          );
          const coveredChains = landmark
            ? chainPlaces
                .map((chain) => {
                  const nearbyIds = new Set(
                    effectiveLocations
                      .filter(
                        (location) =>
                          location.wantedPlaceId === chain.id &&
                          metersBetween(landmark, location) <= coverageRadiusMeters,
                      )
                      .map((location) => location.id),
                  );
                  return { chain, count: nearbyIds.size };
                })
                .filter(({ count }) => count > 0)
            : [];
          return [
            place.id,
            {
              found: Boolean(landmark),
              coveredChains,
              inOverlap:
                Boolean(landmark) &&
                chainPlaces.length > 0 &&
                coveredChains.length === chainPlaces.length,
              totalChains: chainPlaces.length,
            },
          ] as const;
        }),
    );
  }, [chainPlaces, coverageRadiusMeters, effectiveLocations, places]);
  const coverageByArea = useMemo(
    () =>
      areas.map((area) => ({
        area,
        points: computeCommonCoverage(
          coveragePlaces,
          effectiveLocations.filter(
            (location) =>
              location.searchArea === area ||
              location.searchArea === specificPlaceSearchArea,
          ),
          coverageRadiusMeters,
        ),
      })),
    [areas, coveragePlaces, coverageRadiusMeters, effectiveLocations],
  );
  const commonCoverage = useMemo(
    () => coverageByArea.flatMap(({ points }) => points),
    [coverageByArea],
  );
  const commonSpots = useMemo(
    () =>
      coverageByArea
        .filter(({ points }) => points.length > 0)
        .map(({ area, points }) => ({ area, point: averagePoint(points) })),
    [coverageByArea],
  );
  const commonSpotDetails = useMemo(
    () =>
      coverageByArea
        .filter(({ points }) => points.length > 0)
        .map(({ area, points }) => {
          const point = averagePoint(points);
          return {
            area,
            point,
            covered: places
              .map((place) => ({
                place,
                count: effectiveLocations.filter(
                  (location) =>
                    location.wantedPlaceId === place.id &&
                    (location.searchArea === area ||
                      location.searchArea === specificPlaceSearchArea) &&
                    metersBetween(point, location) <= coverageRadiusMeters,
                ).length,
              }))
              .filter(({ count }) => count > 0),
          };
        }),
    [coverageByArea, coverageRadiusMeters, effectiveLocations, places],
  );
  const visibleLocations = useMemo(
    () =>
      mapLocations.filter((location) =>
        isInsideBounds({ lat: location.lat, lng: location.lng }, view.bounds),
      ),
    [mapLocations, view.bounds],
  );
  const visiblePlaceIds = useMemo(
    () => new Set(visibleLocations.map((location) => location.wantedPlaceId)),
    [visibleLocations],
  );
  const foundPlaceCount = coveragePlaces.filter(
    (place) => (counts.get(place.id) ?? 0) > 0,
  ).length;
  const isOverview = view.zoom <= 13;
  const chainLocationsOnMap = mapLocations.filter((location) =>
    chainPlaces.some((place) => place.id === location.wantedPlaceId),
  ).length;
  const showStoreLabels =
    isChainOptimized ||
    (chainLocationsOnMap > 0 && chainLocationsOnMap <= 8) ||
    view.zoom >= 15;

  function resetBranchOptimization() {
    setIsChainOptimized(false);
    setOptimizedBranches({});
  }

  function optimizeBranches() {
    const nextSelections: Record<string, string> = {};
    optimizationAreas.forEach(({ area, point }) => {
      chainPlaces.forEach((chain) => {
        const candidates = locations.filter(
          (location) =>
            location.searchArea === area && location.wantedPlaceId === chain.id,
        );
        const closest = candidates.reduce<Location | null>((best, candidate) => {
          if (!best) return candidate;
          return metersBetween(point, candidate) < metersBetween(point, best)
            ? candidate
            : best;
        }, null);
        if (closest) {
          nextSelections[branchSelectionKey(area, chain.id)] = closest.id;
        }
      });
    });
    setOptimizedBranches(nextSelections);
    setIsChainOptimized(true);
    setStatus("Using the closest branch of each chain. You can switch branches below.");
  }

  function selectBranch(area: string, chainId: string, locationId: string) {
    setOptimizedBranches((current) => ({
      ...current,
      [branchSelectionKey(area, chainId)]: locationId,
    }));
  }

  async function verifySuggestion(suggestion: SuggestedSpot) {
    const key = `${suggestion.searchArea}:${suggestion.id}`;
    setSelectedSuggestionKey(key);
    setReviewChecks((current) => ({
      ...current,
      [key]: { status: "loading" },
    }));

    try {
      const category =
        recommendationCategories.find(
          (candidate) => candidate.id === recommendationCategory,
        ) ?? recommendationCategories[0];
      const response = await fetch("/api/reviews", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: suggestion.name,
          address: suggestion.address,
          area: suggestion.searchArea,
          category: category.label,
        }),
      });
      const result = (await response.json()) as ReviewResult & { error?: string };
      if (!response.ok) {
        throw new Error(result.error ?? "Could not verify this place.");
      }
      setReviewChecks((current) => ({
        ...current,
        [key]: { status: "success", data: result },
      }));
    } catch (error) {
      setReviewChecks((current) => ({
        ...current,
        [key]: {
          status: "error",
          error: error instanceof Error ? error.message : "Could not verify this place.",
        },
      }));
    }
  }

  function addPlaces(event: FormEvent<HTMLFormElement>, kind: PlaceKind) {
    event.preventDefault();
    const source = kind === "place" ? specificPlaceDraft : chainStoreDraft;
    const names = source
      .split("\n")
      .map((name) => name.trim())
      .filter(Boolean);
    if (names.length === 0) return;
    setPlaces((current) => [
      ...current,
      ...names.map((name) => ({ id: makeId(kind), name, kind })),
    ]);
    if (kind === "place") setSpecificPlaceDraft("");
    else setChainStoreDraft("");
    resetBranchOptimization();
  }

  function addAreas(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const nextAreas = areaDraft
      .split("\n")
      .map((area) => area.trim())
      .filter((area) => area && !areas.includes(area));
    if (nextAreas.length === 0) return;
    setAreas((current) => [...current, ...nextAreas]);
    setAreaDraft("");
    resetBranchOptimization();
  }

  function updateArea(index: number, value: string) {
    const previousArea = areas[index];
    setAreas((current) =>
      current.map((area, areaIndex) => (areaIndex === index ? value : area)),
    );
    setLocations((current) =>
      current.filter((location) => location.searchArea !== previousArea),
    );
    resetBranchOptimization();
  }

  function removeArea(index: number) {
    const removedArea = areas[index];
    setAreas((current) => current.filter((_, areaIndex) => areaIndex !== index));
    setLocations((current) =>
      current.filter((location) => location.searchArea !== removedArea),
    );
    resetBranchOptimization();
  }

  function updatePlace(id: string, patch: Partial<WantedPlace>) {
    setPlaces((current) =>
      current.map((place) => (place.id === id ? { ...place, ...patch } : place)),
    );
    setLocations((current) => current.filter((location) => location.wantedPlaceId !== id));
    resetBranchOptimization();
  }

  function updateCoverageRequirement(id: string, requiredInCoverage: boolean) {
    setPlaces((current) =>
      current.map((place) =>
        place.id === id ? { ...place, requiredInCoverage } : place,
      ),
    );
  }

  function removePlace(id: string) {
    setPlaces((current) => current.filter((place) => place.id !== id));
    setLocations((current) => current.filter((location) => location.wantedPlaceId !== id));
    if (chainFilterId === id) setChainFilterId(null);
    resetBranchOptimization();
  }

  function renderPlaceRows(kind: PlaceKind) {
    return (
      <div className="place-list">
        {places
          .filter((place) => place.kind === kind)
          .map((place) => {
            const index = places.findIndex((candidate) => candidate.id === place.id);
            const specificCoverage = specificCoverageById.get(place.id);
            return (
              <Card
                compact
                className={`place-row ${kind === "place" ? "specific-place-row" : ""}`}
                key={place.id}
              >
                <div className="place-row-main">
                  <span
                    className="place-swatch"
                    style={{
                      backgroundColor:
                        kind === "place"
                          ? specificPlaceColor
                          : colors[index % colors.length],
                    }}
                  />
                  <InputGroup
                    aria-label={kind === "place" ? "Specific place name" : "Chain store name"}
                    className="place-name"
                    onChange={(event) =>
                      updatePlace(place.id, { name: event.target.value })
                    }
                    small
                    value={place.name}
                  />
                  {kind === "chain" ? (
                    <span className="inline-location-count">
                      {isChainOptimized &&
                      effectiveLocations.some(
                        (location) => location.wantedPlaceId === place.id,
                      )
                        ? `${effectiveLocations.filter((location) => location.wantedPlaceId === place.id).length}/${counts.get(place.id) ?? 0}`
                        : counts.get(place.id) ?? 0}
                    </span>
                  ) : null}
                  {kind === "chain" ? (
                    <Button
                      active={chainFilterId === place.id}
                      aria-label={
                        chainFilterId === place.id
                          ? `Clear ${place.name} filter`
                          : `Temporarily show only ${place.name}`
                      }
                      aria-pressed={chainFilterId === place.id}
                      icon="filter"
                      intent={chainFilterId === place.id ? "primary" : "none"}
                      minimal
                      onClick={() =>
                        setChainFilterId((current) =>
                          current === place.id ? null : place.id,
                        )
                      }
                      small
                    />
                  ) : null}
                  <Button
                    aria-label={`Remove ${place.name}`}
                    icon="trash"
                    intent="danger"
                    minimal
                    onClick={() => removePlace(place.id)}
                    small
                  />
                </div>
                {kind === "place" ? (
                  <div className="place-row-meta place-row-count">
                    <Switch
                      checked={place.requiredInCoverage === true}
                      label="Require in overlap"
                      onChange={(event) =>
                        updateCoverageRequirement(place.id, event.currentTarget.checked)
                      }
                    />
                    <span>
                      {counts.get(place.id) ?? 0}{" "}
                      {(counts.get(place.id) ?? 0) === 1 ? "location" : "locations"}
                    </span>
                  </div>
                ) : null}
                {kind === "place" && specificCoverage?.found ? (
                  <div className="landmark-coverage">
                    <Tag
                      intent={specificCoverage.inOverlap ? "success" : "warning"}
                      minimal
                    >
                      {specificCoverage.inOverlap
                        ? "Inside chain overlap"
                        : `${specificCoverage.coveredChains.length}/${specificCoverage.totalChains} chains nearby`}
                    </Tag>
                    {specificCoverage.coveredChains.length > 0 ? (
                      <span>
                        {specificCoverage.coveredChains
                          .map(
                            ({ chain, count }) =>
                              `${chain.name}${count > 1 ? ` ×${count}` : ""}`,
                          )
                          .join(" · ")}
                      </span>
                    ) : null}
                  </div>
                ) : null}
              </Card>
            );
          })}
        {kind === "chain" && chainFilterId ? (
          <div className="chain-filter-status">
            <Tag icon="filter" intent="primary" minimal>
              Showing{" "}
              {places.find((place) => place.id === chainFilterId)?.name ?? "one chain"}
            </Tag>
            <Button minimal onClick={() => setChainFilterId(null)} small>
              Show all
            </Button>
          </div>
        ) : null}
      </div>
    );
  }

  function searchArea(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    const searchableAreas = areas.map((area) => area.trim()).filter(Boolean);
    if (searchableAreas.length === 0 || places.length === 0) {
      setStatus("Add a search area and at least one place.");
      return;
    }
    setLocations([]);
    setSuggestions([]);
    setReviewChecks({});
    setSelectedSuggestionKey("");
    setChainFilterId(null);
    resetBranchOptimization();
    setStatus("Starting search…");
    setDiscoveryRequest({
      id: Date.now(),
      areas: searchableAreas,
      places,
      searchRadiusMeters,
      includeSuggestions,
      recommendationCategory,
    });
  }

  return (
    <main className="app-shell">
      <Navbar className="app-navbar" fixedToTop>
        <Navbar.Group>
          <Navbar.Heading>Coverage map</Navbar.Heading>
          <Navbar.Divider />
          <span className="navbar-context">
            {areas.filter((area) => area.trim()).length} search{" "}
            {areas.filter((area) => area.trim()).length === 1 ? "area" : "areas"}
          </span>
        </Navbar.Group>
        <Navbar.Group align="right">
          <Tag minimal icon="map-marker">
            {locations.length} locations
          </Tag>
        </Navbar.Group>
      </Navbar>

      <div className="workspace">
        <aside className="control-panel">
          <div className="section-heading area-heading">
            <div>
              <h2>Search areas</h2>
              <p>Search the same places across multiple locations.</p>
            </div>
            <Tag minimal round>
              {areas.length}
            </Tag>
          </div>
          <form className="area-add-form" onSubmit={addAreas}>
            <FormGroup labelFor="area-draft">
              <InputGroup
                id="area-draft"
                leftIcon="map-marker"
                onChange={(event) => setAreaDraft(event.target.value)}
                placeholder="Add a city or neighborhood"
                rightElement={
                  <Button
                    aria-label="Add search area"
                    disabled={!areaDraft.trim()}
                    icon="plus"
                    minimal
                    type="submit"
                  />
                }
                small
                value={areaDraft}
              />
            </FormGroup>
          </form>
          <div className="area-list">
            {areas.map((area, index) => (
              <div className="area-row" key={`search-area-${index}`}>
                <InputGroup
                  aria-label={`Search area ${index + 1}`}
                  leftIcon="locate"
                  onChange={(event) => updateArea(index, event.target.value)}
                  small
                  value={area}
                />
                <Button
                  aria-label={`Remove ${area}`}
                  disabled={areas.length === 1}
                  icon="cross"
                  minimal
                  onClick={() => removeArea(index)}
                />
              </div>
            ))}
          </div>

          <Divider />

          <div className="section-heading place-section-heading">
            <div>
              <h2>Specific places</h2>
              <p>Resolved exactly as entered, independent of search areas.</p>
            </div>
            <Tag minimal round>
              {places.filter((place) => place.kind === "place").length}
            </Tag>
          </div>

          <form
            className="add-form add-composer"
            onSubmit={(event) => addPlaces(event, "place")}
          >
            <TextArea
              fill
              onChange={(event) => setSpecificPlaceDraft(event.target.value)}
              placeholder="Add specific places, one per line"
              rows={1}
              value={specificPlaceDraft}
            />
            <Button
              aria-label="Add specific places"
              disabled={!specificPlaceDraft.trim()}
              icon="plus"
              intent="primary"
              minimal
              type="submit"
            >
              Add
            </Button>
          </form>
          {renderPlaceRows("place")}

          <div className="subsection-divider" />

          <div className="section-heading place-section-heading">
            <div>
              <h2>Chain stores</h2>
              <p>Find every matching branch inside each search area.</p>
            </div>
            <Tag minimal round>
              {places.filter((place) => place.kind === "chain").length}
            </Tag>
          </div>

          <form
            className="add-form add-composer"
            onSubmit={(event) => addPlaces(event, "chain")}
          >
            <TextArea
              fill
              onChange={(event) => setChainStoreDraft(event.target.value)}
              placeholder="Add chain stores, one per line"
              rows={1}
              value={chainStoreDraft}
            />
            <Button
              aria-label="Add chain stores"
              disabled={!chainStoreDraft.trim()}
              icon="plus"
              intent="primary"
              minimal
              type="submit"
            >
              Add
            </Button>
          </form>
          {renderPlaceRows("chain")}

          <Divider />

          <Button
            alignText="left"
            fill
            icon="settings"
            minimal
            onClick={() => setSettingsOpen((open) => !open)}
            rightIcon={settingsOpen ? "chevron-up" : "chevron-down"}
          >
            Search settings
          </Button>
          <Collapse isOpen={settingsOpen}>
            <div className="settings-panel">
              <FormGroup
                helperText="Maximum distance from the area center."
                label="Search radius"
                labelInfo={`${searchRadiusMeters / 1000} km`}
              >
                <Slider
                  labelRenderer={false}
                  max={20_000}
                  min={1_000}
                  onChange={setSearchRadiusMeters}
                  stepSize={1_000}
                  value={searchRadiusMeters}
                />
              </FormGroup>
              <Switch
                checked={includeSuggestions}
                label="Suggest highly rated local spots"
                onChange={(event) => {
                  const checked = event.currentTarget.checked;
                  setIncludeSuggestions(checked);
                  if (!checked) {
                    setSuggestions([]);
                    setSelectedSuggestionKey("");
                  }
                }}
              />
              {includeSuggestions ? (
                <FormGroup
                  className="recommendation-category"
                  label="Recommendation type"
                  labelFor="recommendation-category"
                >
                  <HTMLSelect
                    fill
                    id="recommendation-category"
                    onChange={(event) => {
                      setRecommendationCategory(event.target.value);
                      setSuggestions([]);
                      setReviewChecks({});
                      setSelectedSuggestionKey("");
                      setStatus("Recommendation type changed. Find locations to refresh.");
                    }}
                    value={recommendationCategory}
                  >
                    {recommendationCategories.map((category) => (
                      <option key={category.id} value={category.id}>
                        {category.label}
                      </option>
                    ))}
                  </HTMLSelect>
                </FormGroup>
              ) : null}
              <p className="setting-note">
                Optional. Uses ratings and review volume; suggestions never affect overlap.
              </p>
            </div>
          </Collapse>

          <div className="search-actions">
            <Button
              className="search-button"
              disabled={
                !apiKey || !areas.some((area) => area.trim()) || places.length === 0
              }
              fill
              icon="search"
              intent="primary"
              onClick={() => searchArea()}
            >
              Find locations
            </Button>
            <p aria-live="polite" className="status-text">
              {status}
            </p>
          </div>
        </aside>

        <section className="map-panel">
          <div className="map-frame">
            {apiKey ? (
              <APIProvider apiKey={apiKey} libraries={["places"]}>
                <MapCanvas
                  commonSpots={commonSpots}
                  coverageRadiusMeters={coverageRadiusMeters}
                  discoveryRequest={discoveryRequest}
                  locations={mapLocations}
                  onCoverageRadiusChange={setCoverageRadiusMeters}
                  onLocations={handleLocations}
                  onSuggestions={handleSuggestions}
                  onStatus={handleStatus}
                  onViewChange={handleViewChange}
                  places={places}
                  selectedSuggestionKey={selectedSuggestionKey}
                  showStoreLabels={showStoreLabels}
                  suggestions={suggestions}
                  onSelectedSuggestionKeyChange={setSelectedSuggestionKey}
                />
              </APIProvider>
            ) : (
              <NonIdealState
                description="Set NEXT_PUBLIC_GOOGLE_MAPS_API_KEY and enable the Maps JavaScript and Places APIs."
                icon="map"
                title="Google Maps API key required"
              />
            )}

            <Card className="radius-control" elevation={3}>
              <div className="radius-control-header">
                <div>
                  <strong>Common radius</strong>
                  <span>Applied to every circle</span>
                </div>
                <InputGroup
                  aria-label="Common radius in meters"
                  className="radius-number-group"
                  id="coverage-radius-input"
                  inputClassName="radius-number-input"
                  max={2_000}
                  min={100}
                  onChange={(event) => {
                    const value = Number(event.target.value);
                    if (Number.isFinite(value)) {
                      setCoverageRadiusMeters(Math.min(2_000, Math.max(100, value)));
                    }
                  }}
                  rightElement={<Tag minimal>m</Tag>}
                  step={25}
                  type="number"
                  value={String(coverageRadiusMeters)}
                />
              </div>
              <Slider
                labelRenderer={false}
                max={2_000}
                min={100}
                onChange={setCoverageRadiusMeters}
                stepSize={25}
                value={coverageRadiusMeters}
              />
              <p>Select a circle and drag its edge to resize all circles.</p>
              {locations.length > 0 && chainPlaces.length > 0 ? (
                <div className="branch-optimization">
                  <div>
                    <strong>Chain branches</strong>
                    <span>
                      {isChainOptimized
                        ? "Closest branches selected"
                        : "Use one branch nearest each common spot"}
                    </span>
                  </div>
                  <Button
                    disabled={!isChainOptimized && optimizationAreas.length === 0}
                    icon={isChainOptimized ? "undo" : "route"}
                    intent={isChainOptimized ? "none" : "primary"}
                    onClick={
                      isChainOptimized ? resetBranchOptimization : optimizeBranches
                    }
                    outlined={!isChainOptimized}
                    small
                  >
                    {isChainOptimized ? "Use all" : "Optimize"}
                  </Button>
                </div>
              ) : null}
            </Card>

            {locations.length > 0 ? (
              <Card className="map-summary" elevation={3}>
                <div className="summary-line">
                  <span className="common-dot" />
                  <strong>
                    {commonSpots.length > 0
                      ? `${commonSpots.length} common ${commonSpots.length === 1 ? "spot" : "spots"}`
                      : "No common spots"}
                  </strong>
                </div>
                <p>
                  {commonCoverage.length > 0
                    ? `${commonSpots.length} of ${areas.length} areas within ${coverageRadiusMeters.toLocaleString()} m of every required place`
                    : foundPlaceCount < coveragePlaces.length
                      ? `${coveragePlaces.length - foundPlaceCount} required place${coveragePlaces.length - foundPlaceCount === 1 ? "" : "s"} missing`
                      : "Increase the radius until the circles overlap"}
                </p>
                {isChainOptimized ? (
                  <div className="branch-pickers">
                    <strong>Selected branches</strong>
                    {optimizationAreas.flatMap(({ area, point }) =>
                      chainPlaces.map((chain) => {
                        const candidates = locations
                          .filter(
                            (location) =>
                              location.searchArea === area &&
                              location.wantedPlaceId === chain.id,
                          )
                          .sort(
                            (a, b) =>
                              metersBetween(point, a) - metersBetween(point, b),
                          );
                        if (candidates.length === 0) return null;
                        return (
                          <label key={`${area}-${chain.id}`}>
                            <span>
                              {chain.name}
                              {areas.length > 1 ? ` · ${area}` : ""}
                            </span>
                            <HTMLSelect
                              fill
                              onChange={(event) =>
                                selectBranch(area, chain.id, event.target.value)
                              }
                              value={
                                optimizedBranches[
                                  branchSelectionKey(area, chain.id)
                                ] ?? ""
                              }
                            >
                              {candidates.map((location) => (
                                <option key={location.id} value={location.id}>
                                  {location.name}
                                  {location.address ? ` — ${location.address}` : ""} ·{" "}
                                  {Math.round(metersBetween(point, location))} m
                                </option>
                              ))}
                            </HTMLSelect>
                          </label>
                        );
                      }),
                    )}
                  </div>
                ) : null}
                {commonSpotDetails.map((detail) => (
                  <div className="covered-group" key={detail.area}>
                    <strong>{detail.area}</strong>
                    <div className="covered-list">
                      {detail.covered.map(({ place, count }) => {
                        const swatchColor =
                          place.kind === "place"
                            ? specificPlaceColor
                            : colors[
                                Math.max(
                                  places.findIndex(
                                    (candidate) => candidate.id === place.id,
                                  ),
                                  0,
                                ) % colors.length
                              ];
                        if (place.kind === "chain") {
                          const isFiltered = chainFilterId === place.id;
                          return (
                            <button
                              aria-label={
                                isFiltered
                                  ? `Clear ${place.name} filter`
                                  : `Temporarily show only ${place.name} branches`
                              }
                              aria-pressed={isFiltered}
                              className={isFiltered ? "is-filtered" : undefined}
                              key={place.id}
                              onClick={() =>
                                setChainFilterId((current) =>
                                  current === place.id ? null : place.id,
                                )
                              }
                              type="button"
                            >
                              <i style={{ backgroundColor: swatchColor }} />
                              {place.name}
                              {count > 1 ? ` ×${count}` : ""}
                            </button>
                          );
                        }
                        return (
                          <span className="covered-specific" key={place.id}>
                            <i style={{ backgroundColor: swatchColor }} />
                            {place.name}
                          </span>
                        );
                      })}
                    </div>
                  </div>
                ))}
                <Divider />
                <span className="summary-count">
                  {isOverview ? "Area" : "View"} · {visiblePlaceIds.size}/{places.length} places ·{" "}
                  {visibleLocations.length} locations
                  {chainFilterId ? " · filtered" : ""}
                </span>
              </Card>
            ) : apiKey ? (
              <Card className="empty-hint" elevation={2}>
                Add places, choose an area, then find locations.
              </Card>
            ) : null}

            {suggestions.length > 0 ? (
              <Card className="suggestions-card" elevation={3}>
                <div className="summary-line">
                  <span className="suggestion-dot" />
                  <strong>Highly rated nearby</strong>
                </div>
                <p>
                  {
                    (
                      recommendationCategories.find(
                        (category) => category.id === recommendationCategory,
                      ) ?? recommendationCategories[0]
                    ).label
                  }
                  {" · "}not used in overlap.
                </p>
                <div className="suggestion-list">
                  {suggestions.slice(0, 5).map((suggestion) => {
                    const key = `${suggestion.searchArea}:${suggestion.id}`;
                    const reviewCheck = reviewChecks[key];
                    return (
                      <div className="suggestion-item" key={key}>
                        <div className="suggestion-row">
                          <button
                            aria-pressed={selectedSuggestionKey === key}
                            className={`suggestion-select ${
                              selectedSuggestionKey === key ? "is-selected" : ""
                            }`}
                            onClick={() => setSelectedSuggestionKey(key)}
                            type="button"
                          >
                            <strong>{suggestion.name}</strong>
                            <span>
                              {suggestion.rating.toFixed(1)} ★ ·{" "}
                              {suggestion.ratingCount.toLocaleString()} reviews
                            </span>
                          </button>
                          <Button
                            aria-label={`Check web reviews for ${suggestion.name}`}
                            icon={reviewCheck?.status === "success" ? "refresh" : "search"}
                            loading={reviewCheck?.status === "loading"}
                            minimal
                            onClick={() => verifySuggestion(suggestion)}
                            small
                          >
                            {reviewCheck?.status === "success" ? "Recheck" : "Verify"}
                          </Button>
                        </div>

                        {reviewCheck?.status === "error" ? (
                          <div className="review-error" role="alert">
                            {reviewCheck.error}
                          </div>
                        ) : null}

                        {reviewCheck?.status === "success" && reviewCheck.data ? (
                          <div className="review-summary">
                            <div className="review-verdict">
                              <Tag
                                intent={
                                  reviewCheck.data.verdict === "recommended"
                                    ? "success"
                                    : reviewCheck.data.verdict === "mixed"
                                      ? "warning"
                                      : reviewCheck.data.verdict === "not_recommended"
                                        ? "danger"
                                        : "none"
                                }
                                minimal
                              >
                                {reviewCheck.data.verdict.replaceAll("_", " ")}
                              </Tag>
                              <span>{reviewCheck.data.confidence} confidence</span>
                            </div>
                            <p>{reviewCheck.data.summary}</p>
                            {reviewCheck.data.whyPeopleLikeIt.length > 0 ? (
                              <div>
                                <strong>Why people like it</strong>
                                <ul>
                                  {reviewCheck.data.whyPeopleLikeIt.map((item) => (
                                    <li key={item}>{item}</li>
                                  ))}
                                </ul>
                              </div>
                            ) : null}
                            {reviewCheck.data.cautions.length > 0 ? (
                              <div className="review-cautions">
                                <strong>Things to know</strong>
                                <ul>
                                  {reviewCheck.data.cautions.map((item) => (
                                    <li key={item}>{item}</li>
                                  ))}
                                </ul>
                              </div>
                            ) : null}
                            <p className="review-best-for">
                              <strong>Best for:</strong> {reviewCheck.data.bestFor}
                            </p>
                            {reviewCheck.data.sources.length > 0 ? (
                              <div className="review-sources">
                                <strong>Sources checked</strong>
                                <div>
                                  {reviewCheck.data.sources.map((source) => (
                                    <a
                                      href={source.url}
                                      key={source.url}
                                      rel="noreferrer"
                                      target="_blank"
                                    >
                                      {source.title} ↗
                                    </a>
                                  ))}
                                </div>
                              </div>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </Card>
            ) : null}
          </div>
        </section>
      </div>
    </main>
  );
}
