# Image-backed Explore places

`GET /api/v1/explore/places` keeps its public query and response contract:
`latitude` and `longitude` together, optional `radiusKm` (default 50, maximum
500), `limit` (default 10, maximum 20). No cursor.
The success envelope contains `data: {locationApplied, places}`.

Each place includes `city.googleCityPlaceId`: the trimmed stored `provider_id`
of its actual parent `poi.cities` row, only when `provider='GOOGLE_PLACES'`.
Missing/blank/non-Google mappings return explicit `null`. `city.id` remains the
internal city UUID; neither that UUID nor the attraction's own provider ID is
substituted as a Google city ID. Frontend should use `city.googleCityPlaceId` for
the itinerary Google-city identifier, handling null as an unavailable mapping.

```json
{"city":{"id":"<internal city UUID>","googleCityPlaceId":"<parent city Google Place ID>","name":"Delhi","officialName":"Delhi"}}
```

This is an additive field in the shared Explore place mapper/schema (also used
by city places/feed). Existing fields, content, order, filtering and pagination
are retained. There is no external Google lookup, backfill or migration.

Only local open POIs in active cities matching the published image catalog are
eligible. The same catalog service as `/explore/cities/{cityId}/places` supplies
nonempty published title, description and image. Provider identity matching
remains unchanged; external catalog IDs are not substituted for local POI IDs.

With location, candidate cities must contain a local open POI within the existing
radius calculation. Without location, all cities with open POIs are candidates.
Catalog pages are followed to completion, with at most four concurrent cities.
Existing per-page Redis caching (90 seconds) and request coalescing are reused;
local eligibility and ranking are rechecked on every request.

The final existing PostgreSQL place query applies the image-backed local IDs,
location/radius filter, distance/rating/review-count/name ordering and then limit.
All other place fields, coordinate handling and distance rounding are unchanged.
Cities with no POIs and closed places remain excluded. Results may contain fewer
than limit or be empty when images/content are unavailable; image-less POIs are
not used as fallback. Catalog failures retain the shared city-catalog behavior
(empty result for a failed page); local database failures remain API errors.
Partial catalog availability can therefore produce fewer image-backed results.

Cold global requests can take longer because the upstream catalog is city-scoped;
warm requests reuse its existing cache. No Nginx, database migration, city listing,
trending-city, city-places pagination, deployment or environment changes are needed.
