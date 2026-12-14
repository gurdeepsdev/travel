# Verified city images in user itinerary lists

Authenticated `GET /api/v1/itineraries` and `GET /api/v1/itineraries/completed` add one field to each `data.itineraries[]` entry:

```json
{
  "cityImage": {
    "id": "<image-city-id>",
    "url": "https://media.artictern.com/<published-city-image>",
    "mimeType": "image/webp"
  }
}
```

`cityImage` is `null` when there is no matching active city/country, no admin-verified image, ambiguous legacy city identity, missing integration configuration, or an image-service outage. Frontend should show its normal placeholder. The image comes only from the existing dashboard verified city image resolver used by Explore. No fallback to city icons, attraction images, user verification evidence or client-supplied image URLs.

City identity is resolved from stored `itineraryJson.city_id`: local UUID first, exact provider ID second, then an unambiguous normalized city name/slug (spaces, underscores and hyphens). Optional two-letter `itineraryJson.country_code` disambiguates names. The editable itinerary title and `city_name` are never trusted for city matching. Unknown identifiers are not guessed or created.

Only rows already authorized and paginated by the existing itinerary list query are enriched. One parameterized local city query, unique city deduplication and batches of at most 20 cities reuse `ARTICTERN_IMAGE_API_URL` / `ARTICTERN_IMAGE_API_KEY`. Maximum list size remains 50, hence at most three concurrent image batches. No new configuration, database writes or migration.

Ordering, ownership/group-member access, lifecycle filters, cursor values, response envelope, itinerary JSON and all existing fields remain unchanged. Detail/save/update/share endpoints are not enriched. No code or image data is deployed by this change.

Tests mock the image integration and cover verified/null results, outages, deduplication, bounded batches, immutable payloads and unchanged pagination. `RUN_ITINERARY_CITY_IMAGES_DB_TESTS=1` enables a temporary isolated PostgreSQL lookup suite covering UUID, provider ID, slugs, country ambiguity, inactive records and SQL input safety; it does not access UAT.
