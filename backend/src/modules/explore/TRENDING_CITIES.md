# UAT trending cities

Public `GET /api/v1/explore/trending-cities` returns the top 10 worldwide by default.
Use `?countryCode=IN` or `?countryId=<uuid>` for country ranking (not both).
`limit` accepts integers 1–50; country codes are normalized to uppercase.

The standard success envelope contains `data.scope`, `isDemo: true`,
`countSource: UAT_DEMO`, nullable `country`, and `cities`.
Each city contains `rank`, `id`, `name`, nullable `officialName`, nullable
`latitude`/`longitude`, `country: {id,name,code}`, and `beenThereCount`.
Counts are synthetic, not tourism statistics or actual user visits.

Ranking: count descending, then city name and ID ascending. Country ranks start
at 1. Only active demo rows, cities and countries with positive counts appear.
No POI/image eligibility restriction; this endpoint does not fetch images.
Empty results return `cities: []`. Invalid query: 400; unknown/inactive country:
404 `EXPLORE.COUNTRY_NOT_FOUND`. Outside `NODE_ENV=uat`: 503
`EXPLORE.TRENDING_NOT_AVAILABLE`, without querying the database.

Migration 097 creates the empty demo-count table idempotently; the existing UAT
seed remains intact. It does not seed production or modify cities, visits,
collections or other Explore endpoints. Real-count integration is deferred.
